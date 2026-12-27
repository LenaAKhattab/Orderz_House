/**
 * Stripe refunds / lost disputes on client marketplace order payments (fixed order, selected bid).
 *
 * Record only: the money already moved in Stripe. The payment is matched by its PaymentIntent.
 * - Full refund: the payment row and the order's payment_status become `refunded` (revenue sums count `paid` only).
 * - Partial refund / lost dispute: the payment stays `paid` and one Admin payment exception is opened.
 * The order's work status is never changed here. Safe to re-run for the same event.
 */

const { pool } = require("../../config/db");
const m = require("./money");
const { recordPaymentException } = require("./orderFinanceService");

const idOf = (v) => (typeof v === "string" ? v : v?.id || null);

async function lockClientOrderPayment(client, paymentIntentId) {
  const { rows: matched } = await client.query(
    `SELECT order_id FROM client_order_payments
      WHERE provider_payment_id = $1 AND purpose IN ('fixed_order_creation', 'selected_bid_payment')
     UNION
     SELECT id AS order_id FROM orders
      WHERE stripe_payment_intent_id = $1 AND source_type = 'client_created'
     LIMIT 1`,
    [paymentIntentId],
  );
  if (!matched[0]) return null;
  const orderId = Number(matched[0].order_id);
  await client.query(`SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
  const { rows: payments } = await client.query(
    `SELECT id FROM client_order_payments WHERE order_id = $1 AND provider_payment_id = $2 LIMIT 1`,
    [orderId, paymentIntentId],
  );
  return { orderId, paymentId: payments[0] ? Number(payments[0].id) : null };
}

/** Returns { status: "ignored" } for charges that are not client marketplace order payments. */
async function applyClientOrderRefundOrDispute(obj, eventType, { db = pool } = {}) {
  const isRefund = eventType === "charge.refunded";
  const isLostDispute = eventType === "charge.dispute.closed" && String(obj?.status || "") === "lost";
  if (!isRefund && !isLostDispute) return { status: "ignored", reason: "client_order_reversal_not_final" };
  const paymentIntentId = idOf(obj?.payment_intent);
  if (!paymentIntentId) return { status: "ignored", reason: "reversal_without_payment_intent" };

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const target = await lockClientOrderPayment(client, paymentIntentId);
    if (!target) {
      await client.query("COMMIT");
      return { status: "ignored", reason: "not_client_order_payment" };
    }

    const amountMinor = Number(obj.amount || 0);
    const refundedMinor = Number(obj.amount_refunded || 0);
    const fullRefund = isRefund && (obj.refunded === true || (amountMinor > 0 && refundedMinor >= amountMinor));
    if (fullRefund) {
      await client.query(
        `UPDATE client_order_payments SET status = 'refunded'
          WHERE order_id = $1 AND provider_payment_id = $2 AND status = 'paid'`,
        [target.orderId, paymentIntentId],
      );
      // Only when the refunded payment is the one that paid the order.
      await client.query(
        `UPDATE orders SET payment_status = 'refunded', updated_at = NOW()
          WHERE id = $1 AND stripe_payment_intent_id = $2 AND payment_status = 'paid'`,
        [target.orderId, paymentIntentId],
      );
      await client.query("COMMIT");
      return { status: "applied", outcome: "client_order_refunded" };
    }

    const currency = String(obj.currency || "JOD").toUpperCase();
    await recordPaymentException(client, {
      orderId: target.orderId,
      paymentId: target.paymentId,
      kind: isRefund ? "refund" : "dispute",
      amountMilli: m.stripeMinorToMilli(isRefund ? refundedMinor : amountMinor, currency),
      currency,
      detail: isRefund
        ? { chargeId: obj.id, amountMinor, amountRefundedMinor: refundedMinor, partial: true }
        : { disputeId: obj.id, status: obj.status, reason: obj.reason || null, event: eventType },
      sourceRef: isRefund ? `${obj.id}:${refundedMinor}` : `${obj.id}:${eventType}`,
    });
    await client.query("COMMIT");
    return { status: "applied", outcome: isRefund ? "client_order_partial_refund_recorded" : "client_order_dispute_loss_recorded" };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { applyClientOrderRefundOrDispute };
