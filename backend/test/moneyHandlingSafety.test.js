/**
 * Money-handling regressions: claims, bonuses, refunds, webhook retries, role conversion.
 * Behavioural with an in-memory stand-in for the pg pool — never connects.
 *
 * Run: node --test test/moneyHandlingSafety.test.js
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/money_handling_placeholder";

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");

const { pool } = require("../src/config/db");
const claims = require("../src/services/financialClaimsService");
const center = require("../src/services/financialCenterService");
const conversion = require("../src/services/accountRoleConversionService");
const quoteFinance = require("../src/services/finance/quotePaymentFinance");
const { applyClientOrderRefundOrDispute } = require("../src/services/finance/clientOrderPaymentReversal");
const webhook = require("../src/controllers/stripeWebhookController");
const notificationEvents = require("../src/services/notificationEventsService");

const original = {
  query: pool.query,
  connect: pool.connect,
  owner: notificationEvents.notifyFinancialClaimOwner,
  admins: notificationEvents.notifySuperAdmins,
};
afterEach(() => {
  pool.query = original.query;
  pool.connect = original.connect;
  notificationEvents.notifyFinancialClaimOwner = original.owner;
  notificationEvents.notifySuperAdmins = original.admins;
});

/** routes: [[regex, (params, sql) => rows | {rows,rowCount}]]; unmatched SQL returns no rows and is recorded. */
function fakeDb(routes = []) {
  const calls = [];
  const query = async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ").trim();
    calls.push({ sql: text, params });
    for (const [re, handler] of routes) {
      if (!re.test(text)) continue;
      const out = await handler(params, text);
      const res = Array.isArray(out) ? { rows: out } : out;
      return { rowCount: res.rows?.length ?? 0, rows: [], ...res };
    }
    return { rows: [], rowCount: 0 };
  };
  const db = { calls, query, connect: async () => ({ query, release() {} }), ran: (re) => calls.filter((c) => re.test(c.sql)) };
  return db;
}
function usePool(db) {
  pool.query = db.query;
  pool.connect = db.connect;
  notificationEvents.notifyFinancialClaimOwner = async () => {};
  notificationEvents.notifySuperAdmins = async () => {};
}

const claimRow = (over = {}) => ({
  id: 5,
  freelancer_id: 9,
  order_number: "ORD-1",
  request_title: "t",
  categories: [],
  status: "accepted",
  payout_status: "not_due_yet",
  actual_completion_date: "2026-01-15",
  total_price_snapshot: "100",
  user_percentage_snapshot: "70",
  company_percentage_snapshot: "30",
  user_amount_snapshot: "70",
  paid_amount: "0",
  remaining_amount: "70",
  ...over,
});

describe("claims: a paid claim is closed", () => {
  const pricing = { actorUserId: 1, claimId: 5, totalPriceSnapshot: 200, userPercentageSnapshot: 60, companyPercentageSnapshot: 40 };

  for (const [name, row, allocated] of [
    ["status paid", claimRow({ status: "paid", paid_amount: "70", remaining_amount: "0" }), true],
    ["allocation only", claimRow(), true],
  ]) {
    it(`status and pricing changes are 409 and write nothing (${name})`, async () => {
      const db = fakeDb([
        [/FROM financial_claims WHERE id = \$1 FOR UPDATE/, () => [row]],
        [/financial_freelancer_payment_allocations WHERE claim_id/, () => (allocated ? [{}] : [])],
      ]);
      usePool(db);
      const closed = (e) => e.statusCode === 409 && e.publicCode === "FINANCIAL_CLAIM_ALREADY_PAID";
      await assert.rejects(claims.updateClaimStatusBySuperAdmin({ actorUserId: 1, claimId: 5, newStatus: "accepted" }), closed);
      await assert.rejects(claims.updateClaimPricingBySuperAdmin(pricing), closed);
      assert.equal(db.ran(/^UPDATE financial_claims/).length, 0);
      assert.equal(db.ran(/^ROLLBACK/).length, 2);
    });
  }

  it("repricing an unpaid claim locks it and records who, from what and to what", async () => {
    const db = fakeDb([
      [/FROM financial_claims WHERE id = \$1 FOR UPDATE/, () => [claimRow()]],
      [/^UPDATE financial_claims/, () => [claimRow({ total_price_snapshot: "200" })]],
    ]);
    usePool(db);
    await claims.updateClaimPricingBySuperAdmin(pricing);
    const [history] = db.ran(/INSERT INTO financial_claim_status_history/);
    assert.deepEqual(history.params.slice(0, 4), [5, "accepted", "accepted", 1]);
    assert.match(history.params[4], /100 JOD \(70%\).*200 JOD \(60%\).*120 JOD/);
  });
});

describe("claims: payout status follows the calendar, not the last write", () => {
  it("a stored not_due_yet from a past month reads and filters as late", async () => {
    const db = fakeDb([[/FROM financial_claims fc/, () => [claimRow({ actual_completion_date: "2020-01-15" })]]]);
    usePool(db);
    const late = await claims.listClaimsForSuperAdmin({ payoutStatus: "late_after_payout_window" });
    assert.equal(late.length, 1);
    assert.equal(late[0].payoutStatus, "late_after_payout_window");
    assert.deepEqual(await claims.listClaimsForSuperAdmin({ payoutStatus: "not_due_yet" }), []);
  });
});

describe("claims: order linking", () => {
  const manual = (orderNumber) => ({
    mode: "manual",
    orderNumber,
    requestTitle: "typed title",
    categories: ["c"],
    durationMinutes: 10,
    actualCompletionDate: "2026-01-02",
  });
  const order = (over = {}) => ({
    id: 77, order_code: "ORD-20260101-AB12CD", title: "real title", order_status: "completed",
    budget: "25", payment_amount: "60", accepted_at: "2026-01-03T00:00:00Z", category_name: "design", ...over,
  });

  /** Only the KYC / membership gate is outside this test: answer it as an approved, verified freelancer. */
  function claimDb({ orderRow = null, assigned = true, partner = false, ownClaims = [], projectClaimed = false } = {}) {
    return fakeDb([
      [/SELECT activation_status/, () => [{ activation_status: "company_approved" }]],
      [/UPPER\(REGEXP_REPLACE\(order_code/, (p) =>
        orderRow && p[0] === claims.orderNumberKey(orderRow.order_code) ? [{ id: orderRow.id }] : []],
      [/FROM orders o LEFT JOIN categories/, () => (orderRow && assigned ? [orderRow] : [])],
      [/FROM fazat_settlements/, () => (partner ? [{}] : [])],
      [/FROM financial_claims WHERE freelancer_id = \$1 AND project_id/, () => (projectClaimed ? [{}] : [])],
      [/SELECT order_number FROM financial_claims/, () => ownClaims.map((order_number) => ({ order_number }))],
      [/INSERT INTO financial_claims/, (p) => [claimRow({ id: 1, project_id: p[1], order_number: p[2], total_price_snapshot: p[9] })]],
    ]);
  }
  async function create(db, payload) {
    usePool(db);
    const identity = require("../src/services/freelancerIdentityGate");
    const saved = identity.getCanonicalIdentityState;
    identity.getCanonicalIdentityState = async () => ({ verified: true, status: "approved" });
    try {
      return await claims.createFinancialClaimForFreelancer({ freelancerUserId: 9, payload });
    } finally {
      identity.getCanonicalIdentityState = saved;
    }
  }

  it("normalises typed numbers without merging different texts", () => {
    const key = claims.orderNumberKey;
    assert.equal(key(" #ord-123 "), key("ORD 123"));
    assert.equal(key("ORD-١٢٣"), key("ORD-123"));
    assert.notEqual(key("طلب 12"), key("مشروع 12"));
  });

  it("the picker and the stored claim use the same amount (budget first, accepted bid when no budget)", () => {
    assert.equal(claims.claimableOrderAmount({ budget: "25", payment_amount: "60" }), 25);
    assert.equal(claims.claimableOrderAmount({ budget: null, payment_amount: "40" }), 40);
    assert.equal(claims.claimableOrderAmount({ budget: null, payment_amount: null }), null);
  });

  it("a typed number of the caller's completed order becomes a linked claim", async () => {
    const claim = await create(claimDb({ orderRow: order() }), manual("#ord-20260101-ab12cd"));
    assert.equal(claim.projectId, "77");
    assert.equal(claim.orderNumber, "ORD-20260101-AB12CD");
    assert.equal(claim.totalPriceSnapshot, 25);
  });

  for (const [name, opts, statusCode] of [
    ["another freelancer's order", { orderRow: order(), assigned: false }, 403],
    ["an unfinished order", { orderRow: order({ order_status: "in_progress" }) }, 409],
    ["an already claimed order", { orderRow: order(), projectClaimed: true }, 409],
    ["an order whose partner settlement was already credited", { orderRow: order(), partner: true }, 409],
    ["a spelling variant of an own claim", { ownClaims: ["EXT 55"] }, 409],
  ]) {
    it(`rejects ${name}`, async () => {
      const db = claimDb(opts);
      await assert.rejects(create(db, manual(opts.orderRow ? "ORD-20260101-AB12CD" : "#ext-55")), (e) => {
        assert.equal(e.statusCode, statusCode, e.message);
        assert.doesNotMatch(e.message, /fazat|فزعات/i);
        return true;
      });
      assert.equal(db.ran(/INSERT INTO financial_claims/).length, 0);
    });
  }

  it("done-project list excludes claimed and partner-credited orders before LIMIT", async () => {
    const db = fakeDb();
    usePool(db);
    await claims.listDoneProjectsForFreelancer({ freelancerUserId: 9 });
    const { sql } = db.ran(/FROM orders o/)[0];
    assert.ok(sql.indexOf("NOT EXISTS ( SELECT 1 FROM financial_claims") > 0);
    assert.ok(sql.indexOf("FROM fazat_settlements") > 0 && sql.indexOf("FROM fazat_settlements") < sql.indexOf("LIMIT $2"));
  });
});

describe("bonus center: paid shares are preserved", () => {
  const bonusRow = (over = {}) => ({
    id: 3, title: "old", month_key: "2026-01", source_type: "manual", gross_amount: "100", stripe_deduction_enabled: false,
    stripe_percentage: "0", stripe_fixed_fee: "0", bonus_percentage: "50", bonus_pool_amount: "50", received_status: "received",
    status: "unpaid", ...over,
  });
  const share = (id, person, status, pct = "50") => ({
    id, bonus_row_id: 3, person_id: person, percentage_share: pct, calculated_amount: String(Number(pct) / 2),
    paid_status: status, paid_at: status === "paid" ? "2026-01-20T00:00:00.000Z" : null, note: null,
  });
  function centerDb(row, shares) {
    const db = fakeDb([
      [/^SELECT \* FROM financial_bonus_rows/, () => [row]],
      [/FROM financial_bonus_allocations a JOIN financial_people/, () => shares],
      [/^UPDATE financial_bonus_rows/, () => [row]],
    ]);
    usePool(db);
    return db;
  }
  const saved = (db) =>
    db.ran(/INSERT INTO financial_bonus_allocations/).map((c) => ({ person: c.params[1], status: c.params[4], paidAt: c.params[5] }));
  const uiShares = (a, b) => [{ personId: 1, percentageShare: a, note: null }, { personId: 2, percentageShare: b, note: null }];

  it("editing the title keeps the paid share paid", async () => {
    const db = centerDb(bonusRow(), [share(11, 1, "paid"), share(12, 2, "held")]);
    await center.updateBonusRow({ actorUserId: 1, id: 3, payload: { title: "new", grossAmount: 100, allocations: uiShares(50, 50) } });
    assert.deepEqual(saved(db), [
      { person: 1, status: "paid", paidAt: "2026-01-20T00:00:00.000Z" },
      { person: 2, status: "held", paidAt: null },
    ]);
    const [removed] = db.ran(/^DELETE FROM financial_bonus_allocations/);
    assert.deepEqual(removed.params[1], [1, 2], "only people taken off the row are deleted");
  });

  for (const [name, payload] of [
    ["amount", { grossAmount: 200 }],
    ["share", { allocations: uiShares(40, 60) }],
    ["removal", { allocations: [{ personId: 2, percentageShare: 50 }] }],
    ["cancel", { status: "cancelled" }],
  ]) {
    it(`blocks ${name} once a share is paid`, async () => {
      const db = centerDb(bonusRow(), [share(11, 1, "paid"), share(12, 2, "unpaid")]);
      await assert.rejects(center.updateBonusRow({ actorUserId: 1, id: 3, payload }), (e) => e.statusCode === 409);
      assert.equal(db.ran(/^(UPDATE|DELETE|INSERT)/).length, 0);
    });
  }

  it("marking the row paid pays every share except held ones", async () => {
    const db = centerDb(bonusRow(), [share(11, 1, "unpaid"), share(12, 2, "held")]);
    await center.transitionBonusRow({ actorUserId: 1, id: 3, action: "mark-paid" });
    assert.deepEqual(saved(db).map((a) => a.status), ["paid", "held"]);
    assert.ok(saved(db)[0].paidAt);
  });

  it("changing only the gross amount recalculates the stored shares", async () => {
    const db = centerDb(bonusRow(), [share(11, 1, "unpaid"), share(12, 2, "unpaid")]);
    await center.updateBonusRow({ actorUserId: 1, id: 3, payload: { grossAmount: 200 } });
    assert.deepEqual(db.ran(/INSERT INTO financial_bonus_allocations/).map((c) => c.params[3]), [50, 50]);
  });

  it("cancelled rows are left out of every money total", async () => {
    const db = fakeDb();
    usePool(db);
    await center.listPeople();
    await center.getSummary({ month: "2026-01" });
    const people = db.ran(/AS total_unpaid, MAX/)[0].sql;
    assert.equal((people.match(/FILTER \(WHERE br\.id IS NOT NULL/g) || []).length, 3);
    const summary = db.ran(/AS total_bonus_month/)[0].sql;
    assert.equal((summary.match(/br\.status != 'cancelled'/g) || []).length, 2);
    assert.match(summary, /br\.status NOT IN \('cancelled','draft'\)/);
  });
});

describe("refunds", () => {
  const charge = (over = {}) => ({ id: "ch_1", payment_intent: "pi_1", currency: "jod", amount: 50000, amount_refunded: 50000, refunded: true, ...over });

  it("a refund or lost dispute on an inactive quote is an exception only", async () => {
    for (const [status, adjustments] of [["paid_inactive", 0], ["paid", 2]]) {
      const db = fakeDb([
        [/FROM order_quotes q/, () => [{ id: 1, order_id: 7, version: 1, currency: "JOD", payment_status: status }]],
        [/COALESCE\(SUM\(amount_milli\)/, () => [{ s: "0" }]],
        [/FROM orders/, () => [{ id: 7 }]],
      ]);
      await quoteFinance.applyQuoteChargeRefundOrDispute(charge(), "charge.refunded", { db });
      await quoteFinance.applyQuoteChargeRefundOrDispute(
        { id: "dp_1", payment_intent: "pi_1", currency: "jod", amount: 50000, status: "lost" },
        "charge.dispute.closed",
        { db },
      );
      assert.equal(db.ran(/INSERT INTO order_financial_adjustments/).length, adjustments, status);
      assert.equal(db.ran(/INSERT INTO payment_exceptions/).length, 2, status);
    }
  });

  const orderDb = (found = true) =>
    fakeDb([
      [/UNION SELECT id AS order_id FROM orders/, () => (found ? [{ order_id: 7 }] : [])],
      [/SELECT id FROM client_order_payments/, () => [{ id: 70 }]],
    ]);

  it("full refund: payment and order become refunded, only from paid, work status untouched", async () => {
    const db = orderDb();
    const res = await applyClientOrderRefundOrDispute(charge(), "charge.refunded", { db });
    assert.equal(res.outcome, "client_order_refunded");
    const updates = db.ran(/^UPDATE/);
    assert.equal(updates.length, 2);
    for (const u of updates) {
      assert.match(u.sql, /= 'refunded'.*status = 'paid'/);
      assert.deepEqual(u.params, [7, "pi_1"]);
      assert.doesNotMatch(u.sql, /order_status/);
    }
    assert.equal(db.ran(/payment_exceptions/).length, 0);
  });

  it("partial refund / lost dispute: one idempotent exception, payment stays paid", async () => {
    const db = orderDb();
    await applyClientOrderRefundOrDispute(charge({ amount_refunded: 20000, refunded: false }), "charge.refunded", { db });
    await applyClientOrderRefundOrDispute(
      { id: "dp_1", payment_intent: "pi_1", currency: "jod", amount: 50000, status: "lost" },
      "charge.dispute.closed",
      { db },
    );
    assert.equal(db.ran(/^UPDATE/).length, 0);
    const ex = db.ran(/INSERT INTO payment_exceptions.*ON CONFLICT \(kind, source_ref\) DO NOTHING/);
    assert.deepEqual(ex.map((c) => [c.params[0], c.params[2], c.params[3], c.params[4], c.params[7]]), [
      [7, 70, "refund", "20000", "ch_1:20000"],
      [7, 70, "dispute", "50000", "dp_1:charge.dispute.closed"],
    ]);
  });

  it("ignores other charges and disputes that are not lost", async () => {
    assert.equal((await applyClientOrderRefundOrDispute(charge(), "charge.refunded", { db: orderDb(false) })).status, "ignored");
    const open = { id: "dp_1", payment_intent: "pi_1", status: "needs_response" };
    assert.equal((await applyClientOrderRefundOrDispute(open, "charge.dispute.created", { db: orderDb() })).status, "ignored");
  });

  it("a late paid event never re-opens a refunded order", async () => {
    const db = fakeDb([[/FROM orders WHERE id = \$1 FOR UPDATE/, () => [{ id: 7, payment_status: "refunded", order_status: "completed" }]]]);
    const metadata = { purpose: "client_fixed_order", orderId: "7" };
    const session = { id: "cs_1", payment_status: "paid", status: "complete", metadata };
    assert.equal((await webhook.applyCheckoutSessionCompleted(session, db)).status, "already_applied");
    assert.equal((await webhook.applyPaymentIntentOutcome({ id: "pi_1", metadata }, "paid", db)).status, "already_applied");
    assert.equal(db.ran(/^UPDATE/).length, 0);
  });
});

describe("webhook re-runs", () => {
  it("a subscription PaymentIntent already applied is not fulfilled twice", async () => {
    const db = fakeDb([[/FROM freelancer_subscriptions WHERE stripe_payment_intent_id/, () => [{ id: 4 }]]]);
    const pi = { id: "pi_9", metadata: { purpose: "freelancer_subscription_purchase", freelancerUserId: "9", planId: "2" } };
    assert.equal((await webhook.applyPaymentIntentOutcome(pi, "paid", db)).status, "already_applied");
    assert.equal(db.ran(/^(INSERT|UPDATE)/).length, 0);
  });

  it("a second failed attempt has its own notification key", async () => {
    const db = fakeDb([[/FROM orders WHERE id = \$1 FOR UPDATE/, () => [{ id: 7, created_by_user_id: 2, payment_status: "pending" }]]]);
    const notifications = require("../src/services/notificationService");
    const saved = notifications.createIfNotExists;
    const keys = [];
    notifications.createIfNotExists = async (_input, key) => keys.push(key);
    try {
      for (const id of ["pi_a", "pi_b"]) {
        await webhook.applyPaymentIntentOutcome({ id, metadata: { purpose: "client_fixed_order", orderId: "7" } }, "failed", db);
      }
    } finally {
      notifications.createIfNotExists = saved;
    }
    assert.deepEqual(keys, ["payment_failed_7_pi_a", "payment_failed_7_pi_b"]);
  });

  it("only events delivered long after creation count as delayed", () => {
    const now = Date.UTC(2026, 0, 1);
    assert.equal(webhook.isDelayedStripeEvent({ created: now / 1000 - 60 }, now), false);
    assert.equal(webhook.isDelayedStripeEvent({ created: now / 1000 - 3600 }, now), true);
    assert.equal(webhook.isDelayedStripeEvent({}, now), false);
  });

  it("a delayed subscription event is retried when the current state cannot be read", async () => {
    const key = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    const db = fakeDb();
    usePool(db);
    try {
      const sub = { id: "sub_1", status: "past_due" };
      assert.equal((await webhook.applyCustomerSubscriptionEvent(sub, "customer.subscription.updated", { delayed: true })).status, "retryable_failure");
      assert.equal((await webhook.applyInvoicePaymentFailedEvent({ subscription: "sub_1" }, { delayed: true })).status, "retryable_failure");
      assert.equal(db.calls.length, 0);
    } finally {
      if (key !== undefined) process.env.STRIPE_SECRET_KEY = key;
    }
  });
});

describe("webhook HTTP: an unfinished event is not acknowledged", () => {
  const Stripe = require("stripe");
  const secret = "whsec_test_placeholder";
  async function deliver(status) {
    const saved = { k: process.env.STRIPE_SECRET_KEY, w: process.env.STRIPE_WEBHOOK_SECRET };
    process.env.STRIPE_SECRET_KEY = "sk_test_placeholder";
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    const db = fakeDb([[/SELECT status FROM stripe_webhook_events/, () => [{ status }]]]);
    usePool(db);
    const payload = JSON.stringify({ id: "evt_1", object: "event", type: "charge.refunded", created: 1, data: { object: {} } });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    const res = { status(c) { this.code = c; return this; }, type() { return this; }, send() { return this; }, json(b) { this.body = b; return this; } };
    try {
      await webhook.handleStripeWebhook({ headers: { "stripe-signature": header }, body: Buffer.from(payload) }, res);
    } finally {
      for (const [name, v] of [["STRIPE_SECRET_KEY", saved.k], ["STRIPE_WEBHOOK_SECRET", saved.w]]) {
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
      }
    }
    return res;
  }
  it("in flight → 409 so Stripe retries; processed → 200 duplicate", async () => {
    assert.equal((await deliver("processing")).code, 409);
    const done = await deliver("processed");
    assert.equal(done.code, 200);
    assert.equal(done.body.duplicate, true);
  });
});

describe("role conversion never deletes money records", () => {
  const user = { id: 9, role: "freelancer", is_active: true, password_hash: bcrypt.hashSync("pw", 4) };
  const blockers = [
    ["financial_claims", /FROM financial_claims WHERE freelancer_id/, "ROLE_CONVERSION_FINANCIAL_HISTORY"],
    ["freelancer_payouts", /FROM financial_freelancer_payments WHERE/, "ROLE_CONVERSION_FINANCIAL_HISTORY"],
    ["payout_allocations", /FROM financial_freelancer_payment_allocations a JOIN/, "ROLE_CONVERSION_FINANCIAL_HISTORY"],
    ["bid_credit_purchases", /SELECT 1 FROM marketplace_bid_credit_purchases/, "ROLE_CONVERSION_FINANCIAL_HISTORY"],
    ["wallet_ledger", /FROM freelancer_cash_ledger_entries/, "ROLE_CONVERSION_FINANCIAL_HISTORY"],
    ["order_payments", /FROM client_order_payments p JOIN orders/, "ROLE_CONVERSION_FINANCIAL_HISTORY"],
    ["paid_orders", /FROM orders WHERE payment_status IN/, "ROLE_CONVERSION_FINANCIAL_HISTORY"],
    ["active_orders", /FROM orders WHERE order_status = ANY/, "ROLE_CONVERSION_ACTIVE_ORDERS"],
  ];
  const convertDb = (blocker, reason) =>
    fakeDb([
      // Eligibility page: every money check in one statement.
      [/^\(SELECT 'financial_claims' AS reason/, () => (reason && reason !== "active_orders" ? [{ reason }] : [])],
      ...(blocker ? [[blocker, () => [{}]]] : []),
      [/role_converted_at FROM users/, () => [{ role_converted_at: null }]],
      [/FROM users WHERE id/, () => [user]],
      [/FROM roles/, () => [{ id: 1 }]],
    ]);
  const convert = () => conversion.convertOwnAccountRole({ userId: 9, currentPassword: "pw", confirmation: "CONVERT" });

  for (const [reason, re, code] of blockers) {
    it(`${reason}: 409, nothing deleted, eligibility agrees`, async () => {
      const db = convertDb(re, reason);
      usePool(db);
      await assert.rejects(convert(), (e) => e.statusCode === 409 && e.publicCode === code);
      assert.equal(db.ran(/^(DELETE|UPDATE)/).length, 0);
      const eligibility = await conversion.getConversionEligibility(9);
      assert.equal(eligibility.canConvert, false);
      assert.equal(eligibility.blockedReason, reason);
      assert.equal(eligibility.blockedCode, code);
      assert.ok(eligibility.blockedMessage);
      if (reason !== "active_orders") assert.match(db.ran(/^\(SELECT 'financial_claims' AS reason/)[0].sql, re);
    });
  }

  it("a clean account still converts", async () => {
    const db = convertDb(null);
    usePool(db);
    assert.equal((await conversion.getConversionEligibility(9)).canConvert, true);
    assert.equal((await convert()).toRole, "client");
    assert.equal(db.ran(/^COMMIT/).length, 1);
  });
});
