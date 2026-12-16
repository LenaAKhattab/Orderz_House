/**
 * Staff (admin + super_admin) operational notifications that need a real Android push:
 *   - identity verification submitted / resubmitted (KYC queue);
 *   - genuine paid freelancer subscription purchase / renewal (Stripe-confirmed, committed).
 *
 * Canonical path only: notificationEventsService.notifyUsers → notificationService (deduped,
 * post-COMMIT realtime + FCM). Callers invoke these AFTER their transaction commits, wrapped in
 * safeNotify, so a notification failure never affects the business write.
 *
 * Privacy: titles/bodies are fixed copy plus an amount; no names, identity numbers, documents or
 * payment credentials ever enter the notification row or the push payload.
 * Dedupe: one key per KYC request / subscription purchase / Stripe invoice, per recipient — webhook,
 * confirm endpoint, payment_intent events and Stripe retries all collapse to a single notification.
 */

const { pool } = require("../config/db");
const notificationEventsService = require("./notificationEventsService");

const TYPES = Object.freeze({
  IDENTITY_SUBMITTED: "staff.identity.submitted",
  IDENTITY_RESUBMITTED: "staff.identity.resubmitted",
  SUBSCRIPTION_PAID: "staff.subscription.paid",
  SUBSCRIPTION_RENEWED: "staff.subscription.renewed",
});

const COPY = Object.freeze({
  identitySubmittedTitle: "طلب توثيق هوية جديد",
  identitySubmittedBody: "يوجد طلب بانتظار المراجعة.",
  identityResubmittedTitle: "إعادة إرسال طلب توثيق هوية",
  identityResubmittedBody: "أعاد مستقل إرسال وثائق الهوية — الطلب بانتظار المراجعة.",
  paidTitle: "اشتراك مدفوع جديد",
  paidBodyAmount: (amount, currency) => `تم تأكيد دفعة اشتراك بقيمة ${amount} ${currency}.`,
  paidBodyAmountPending: (amount, currency) =>
    `تم تأكيد دفعة اشتراك بقيمة ${amount} ${currency} — الحساب بانتظار التفعيل.`,
  paidBody: "تم تأكيد دفعة اشتراك جديدة.",
  renewedTitle: "تجديد اشتراك مدفوع",
  renewedBodyAmount: (amount, currency) => `تم تأكيد دفعة تجديد اشتراك بقيمة ${amount} ${currency}.`,
  renewedBody: "تم تأكيد دفعة تجديد اشتراك.",
});

/** Stripe zero/three-decimal handling for the currencies this product can see. */
const THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);
const ZERO_DECIMAL = new Set(["jpy", "krw", "vnd", "clp", "xaf", "xof"]);

function formatMinor(amountMinor, currency) {
  const minor = Number(amountMinor);
  const cur = String(currency || "").trim().toLowerCase();
  if (!Number.isFinite(minor) || minor <= 0 || !/^[a-z]{3}$/.test(cur)) return null;
  const digits = THREE_DECIMAL.has(cur) ? 3 : ZERO_DECIMAL.has(cur) ? 0 : 2;
  return { amount: (minor / 10 ** digits).toFixed(digits), currency: cur.toUpperCase() };
}

/** Per-role web links; the Android resolver maps both prefixes to the same native screens. */
function staffLinks(kind, { requestId, freelancerUserId } = {}) {
  if (kind === "identity") {
    return {
      admin: `/dashboard/admin/identity/${requestId}`,
      super_admin: `/dashboard/super-admin/freelancer-activation-requests/${requestId}`,
    };
  }
  const q = `?freelancerUserId=${encodeURIComponent(String(freelancerUserId))}`;
  return {
    admin: `/dashboard/admin/membership-activations${q}`,
    super_admin: `/dashboard/super-admin/subscriptions/activation${q}`,
  };
}

async function notifyStaff({ links, dedupeKey, ...payload }, client) {
  const out = [];
  for (const role of ["admin", "super_admin"]) {
    // eslint-disable-next-line no-await-in-loop
    const ids = await notificationEventsService.getRoleUserIds([role], client);
    if (!ids.length) continue;
    // eslint-disable-next-line no-await-in-loop
    const rows = await notificationEventsService.notifyUsers(
      { ...payload, userIds: ids, recipientRole: role, link: links[role], dedupeKey },
      client,
    );
    if (Array.isArray(rows)) out.push(...rows);
  }
  return out;
}

/**
 * Identity verification (KYC) submitted or resubmitted. Call after the submit transaction commits.
 * @param {{ requestId: number|string, freelancerUserId: number|string, resubmission?: boolean }} input
 */
async function notifyStaffIdentitySubmitted({ requestId, freelancerUserId, resubmission = false } = {}, client) {
  const rid = Number(requestId);
  if (!Number.isInteger(rid) || rid < 1) return [];
  return notifyStaff(
    {
      actorUserId: null,
      type: resubmission ? TYPES.IDENTITY_RESUBMITTED : TYPES.IDENTITY_SUBMITTED,
      title: resubmission ? COPY.identityResubmittedTitle : COPY.identitySubmittedTitle,
      message: resubmission ? COPY.identityResubmittedBody : COPY.identitySubmittedBody,
      entityType: "freelancer_activation_request",
      entityId: rid,
      priority: "high",
      links: staffLinks("identity", { requestId: rid }),
      metadata: {
        requestId: String(rid),
        freelancerUserId: freelancerUserId != null ? String(freelancerUserId) : null,
        resubmission: resubmission === true,
      },
      dedupeKey: `staff_identity_submitted_${rid}`,
    },
    client,
  );
}

/**
 * Genuine paid subscription purchase. Reads the committed row: only Stripe-paid rows qualify — admin
 * assignments (source=admin, offline) are never announced as payments. Amount/currency = what Stripe
 * reports as captured on the paid Checkout Session / PaymentIntent the caller just verified.
 */
async function notifyStaffSubscriptionPaid({ subscriptionId, amountMinor = null, currency = null } = {}, client) {
  const sid = Number(subscriptionId);
  if (!Number.isInteger(sid) || sid < 1) return [];
  const runner = client || pool;
  const { rows } = await runner.query(
    `SELECT id, freelancer_user_id, plan_id, source, payment_status, activation_status,
            stripe_session_id, stripe_payment_intent_id, stripe_subscription_id
       FROM freelancer_subscriptions WHERE id = $1 LIMIT 1`,
    [sid],
  );
  const sub = rows[0];
  if (!sub || String(sub.payment_status) !== "paid") return [];
  const hasStripeRef = Boolean(sub.stripe_session_id || sub.stripe_payment_intent_id || sub.stripe_subscription_id);
  if (String(sub.source) === "admin" || !hasStripeRef) return [];

  const money = formatMinor(amountMinor, currency);
  const pending = String(sub.activation_status || "") === "company_pending";
  let message = COPY.paidBody;
  if (money) {
    message = pending
      ? COPY.paidBodyAmountPending(money.amount, money.currency)
      : COPY.paidBodyAmount(money.amount, money.currency);
  }
  return notifyStaff(
    {
      actorUserId: null,
      type: TYPES.SUBSCRIPTION_PAID,
      title: COPY.paidTitle,
      message,
      entityType: "subscription",
      entityId: sid,
      priority: "high",
      links: staffLinks("subscription", { freelancerUserId: sub.freelancer_user_id }),
      metadata: {
        subscriptionId: String(sid),
        freelancerUserId: String(sub.freelancer_user_id),
        planId: sub.plan_id != null ? String(sub.plan_id) : null,
        amount: money?.amount || null,
        currency: money?.currency || null,
        activationPending: pending,
      },
      dedupeKey: `staff_subscription_paid_${sid}`,
    },
    client,
  );
}

/**
 * Recurring renewal (Stripe invoice.paid with billing_reason=subscription_cycle). The first invoice of a
 * subscription is announced by the purchase path, so only cycle invoices are accepted here. Amount and
 * currency come from the paid invoice itself.
 */
async function notifyStaffSubscriptionRenewed({ subscriptionId, freelancerUserId, invoice } = {}, client) {
  const sid = Number(subscriptionId);
  const invoiceId = invoice?.id ? String(invoice.id) : "";
  if (!Number.isInteger(sid) || sid < 1 || !invoiceId) return [];
  if (String(invoice?.billing_reason || "") !== "subscription_cycle") return [];
  const money = formatMinor(invoice?.amount_paid, invoice?.currency);
  if (!money) return [];
  return notifyStaff(
    {
      actorUserId: null,
      type: TYPES.SUBSCRIPTION_RENEWED,
      title: COPY.renewedTitle,
      message: COPY.renewedBodyAmount(money.amount, money.currency),
      entityType: "subscription",
      entityId: sid,
      priority: "medium",
      links: staffLinks("subscription", { freelancerUserId }),
      metadata: {
        subscriptionId: String(sid),
        freelancerUserId: freelancerUserId != null ? String(freelancerUserId) : null,
        stripeInvoiceId: invoiceId,
        amount: money.amount,
        currency: money.currency,
      },
      dedupeKey: `staff_subscription_renewed_${invoiceId}`,
    },
    client,
  );
}

module.exports = {
  TYPES,
  COPY,
  formatMinor,
  notifyStaffIdentitySubmitted,
  notifyStaffSubscriptionPaid,
  notifyStaffSubscriptionRenewed,
};
