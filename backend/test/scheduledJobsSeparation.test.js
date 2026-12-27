/**
 * Scheduled jobs: shared decision rules, one switch per job, and a dry run that cannot write.
 * Run: node --test test/scheduledJobsSeparation.test.js
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/scheduled_jobs_placeholder";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { decideDeadlineOutcome } = require("../src/services/marketplaceNormalOrderRulesService");
const { planMembershipReconcile } = require("../src/services/marketplaceMembershipCyclesService");
const router = require("../src/routes/internalAutomationRoutes");
const { runDryRun } = require("../scripts/scheduledJobsDryRun");

const NOW = new Date("2026-12-27T00:00:00Z");

describe("order deadline outcome", () => {
  const rules = { deadlineIncompleteTargetPolicy: "cancel_and_refund" };
  it("follows the order's own policy, then the platform rule", () => {
    assert.equal(decideDeadlineOutcome({ target_applicant_count: 3 }, 3, rules).action, "close_applications_continue");
    assert.equal(decideDeadlineOutcome({ target_applicant_count: 3 }, 1, rules).action, "cancel_and_refund");
    const own = (p) => decideDeadlineOutcome({ target_applicant_count: 3, deadline_incomplete_target_policy: p }, 1, rules).action;
    assert.equal(own("continue_with_received"), "close_applications_continue");
    assert.equal(own("require_admin_review"), "close_require_admin_review");
    assert.equal(decideDeadlineOutcome({}, 0, {}).action, "close_applications_continue");
  });
});

describe("membership reconcile plan", () => {
  const mem = { status: "active", started_at: "2026-10-15T00:00:00Z", paid_term_ends_at: "2027-01-15T00:00:00Z", cycle_anchor_day: 15 };
  it("expires only a finished term", () => {
    assert.equal(planMembershipReconcile({ ...mem, paid_term_ends_at: "2026-12-26T00:00:00Z" }, {}, NOW).expire, true);
    assert.deepEqual(planMembershipReconcile(mem, {}, NOW), { expire: false, dueCycleNumber: 3 });
  });
  it("a membership waiting for its first order is never expired", () => {
    const waiting = { status: "starter_pending_start", started_at: null, paid_term_ends_at: "2026-01-01T00:00:00Z" };
    assert.equal(planMembershipReconcile(waiting, {}, NOW).expire, false);
  });
});

describe("one switch per job", () => {
  const call = async (path, headers = {}) => {
    const layer = router.stack.find((l) => l.route?.path === path);
    const out = {};
    const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
    await layer.route.stack[0].handle({ headers, body: {} }, res, (e) => { out.err = e; });
    return out;
  };
  it("the bid credits secret does not open the order deadline job", async () => {
    process.env.MARKETPLACE_BID_CREDIT_RECONCILE_SECRET = "bid-credit-secret-0123456789";
    delete process.env.ORDER_DEADLINE_RECONCILE_SECRET;
    assert.equal((await call("/order-deadlines/reconcile-tick")).body.code, "ORDER_DEADLINE_RECONCILE_NOT_CONFIGURED");
    process.env.ORDER_DEADLINE_RECONCILE_SECRET = "order-deadline-secret-0123";
    const wrong = await call("/order-deadlines/reconcile-tick", { "x-order-deadline-reconcile-secret": "bid-credit-secret-0123456789" });
    assert.equal(wrong.status, 401);
    delete process.env.ORDER_DEADLINE_RECONCILE_SECRET;
  });
});

describe("dry run", () => {
  it("runs inside one read-only transaction, never writes and always rolls back", async () => {
    const seen = [];
    const db = { connect: async () => ({ release() {}, query: async (sql) => { seen.push(String(sql).trim()); return { rows: /FROM marketplace_economy_settings/.test(sql) ? [{ id: 1 }] : [], rowCount: 0 }; } }) };
    const report = await runDryRun({ now: NOW, db });
    assert.equal(report.mode, "read_only");
    assert.equal(seen[0], "BEGIN TRANSACTION READ ONLY");
    assert.equal(seen.at(-1), "ROLLBACK");
    assert.equal(seen.some((s) => /^(INSERT|UPDATE|DELETE|COMMIT)/i.test(s)), false);
  });
});

describe("partner events", () => {
  it("an order that is not a partner order is reported as such and sends nothing", async () => {
    const { pool } = require("../src/config/db");
    const original = pool.query;
    const seen = [];
    pool.query = async (sql) => { seen.push(String(sql)); return { rows: [], rowCount: 0 }; };
    try {
      const { notifyIfPartnerOrderByOrderzId } = require("../src/services/fazatWebhookOutboundService");
      assert.equal(await notifyIfPartnerOrderByOrderzId(5, "orderz.partner_delivery.submitted", { status: "x" }), false);
      assert.equal(seen.length, 1);
    } finally {
      pool.query = original;
    }
  });
});
