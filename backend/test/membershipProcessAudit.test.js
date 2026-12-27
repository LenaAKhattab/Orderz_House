/**
 * Membership / subscription process audit regressions (2026-12-27).
 * Mocked clients only: no database, Stripe or network.
 *
 * Run: node --test test/membershipProcessAudit.test.js
 */
process.env.DATABASE_URL = "postgresql://none:none@127.0.0.1:1/membership_process_audit_placeholder";

const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { pool } = require("../src/config/db");
const { instrumentClient } = require("../src/config/afterCommit");
const subs = require("../src/services/subscriptionsService");
const recurring = require("../src/services/stripeRecurringSubscriptionService");
const memberships = require("../src/services/marketplaceMembershipsService");
const cycles = require("../src/services/marketplaceMembershipCyclesService");
const checkout = require("../src/services/marketplaceMembershipCheckoutService");
const attempts = require("../src/services/marketplaceMembershipCheckoutAttemptsService");
const allowance = require("../src/services/marketplacePendingStartBidAllowanceService");
const accounting = require("../src/services/marketplaceBidCreditAccountingService");
const bidSchema = require("../src/utils/marketplaceBidCreditsSchema");
const identityGate = require("../src/services/freelancerIdentityGate");
const plansService = require("../src/services/plansService");
const planRange = require("../src/services/planOrderValueEligibility");

const DAY = 24 * 60 * 60 * 1000;
const past = (days) => new Date(Date.now() - days * DAY);
const future = (days) => new Date(Date.now() + days * DAY);

/** First matching [regex, rows | (params, sql) => rows] answers; anything else returns no rows. */
function fakeClient(handlers = []) {
  const calls = [];
  const client = {
    calls,
    release() {},
    async query(sql, params) {
      const text = String(typeof sql === "string" ? sql : sql?.text);
      calls.push({ sql: text, params });
      for (const [re, answer] of handlers) {
        if (re.test(text)) {
          const rows = typeof answer === "function" ? await answer(params, text) : answer;
          return { rows, rowCount: rows.length };
        }
      }
      return { rows: [], rowCount: 0 };
    },
    find: (re) => calls.find((c) => re.test(c.sql)),
  };
  return client;
}

function usePool(client) {
  mock.method(pool, "query", (sql, params) => client.query(sql, params));
  mock.method(pool, "connect", async () => client);
}

function subRow(overrides = {}) {
  return {
    id: 500,
    freelancer_user_id: 9,
    plan_id: 2,
    plan_name: "paid_plan",
    plan_duration_days: 30,
    status: "assigned_not_started",
    has_first_order: false,
    first_order_date: null,
    actual_start_date: null,
    expiry_date: null,
    is_current: true,
    source: "admin",
    payment_status: "paid",
    activation_status: "company_approved",
    billing_mode: null,
    notes: null,
    ...overrides,
  };
}

function membershipRow(overrides = {}) {
  return {
    id: 70,
    freelancer_user_id: 9,
    marketplace_plan_id: 4,
    is_current: true,
    status: "active",
    paid_term_starts_at: past(10),
    paid_term_ends_at: future(20),
    plan_tier_code: "silver",
    ...overrides,
  };
}

afterEach(() => mock.restoreAll());

describe("failed recurring renewal", () => {
  const failed = {
    isCurrent: true,
    paymentStatus: "failed",
    status: "active",
    activationStatus: "company_approved",
    expiryDate: future(3),
    billingMode: "recurring_stripe",
    stripeSubscriptionId: "sub_1",
  };

  it("keeps the row current but blocked until Stripe deletes the subscription", () => {
    assert.equal(subs.shouldRetainCurrentSubscription(failed), true);
    assert.equal(subs.evaluateFreelancerTakeOrdersEligibility(failed).reason, "payment_not_completed");
    assert.equal(subs.shouldRetainCurrentSubscription({ ...failed, status: "cancelled" }), false);
    assert.equal(
      subs.shouldRetainCurrentSubscription({ ...failed, billingMode: null, stripeSubscriptionId: null }),
      false,
    );
  });

  it("is eligible again once invoice.paid restores the payment status", () => {
    assert.equal(subs.evaluateFreelancerTakeOrdersEligibility({ ...failed, paymentStatus: "paid" }).eligible, true);
  });

  it("still counts as an existing subscription, so a second one cannot be bought", async () => {
    const client = fakeClient();
    await recurring.findActiveRecurringSubscriptionForPlan({ freelancerUserId: 9, planId: 2 }, client);
    assert.match(client.calls[0].sql, /payment_status IN \('paid', 'pending', 'failed'\)/);
  });
});

describe("countdown start on an accepted order", () => {
  const at = new Date("2026-12-27T10:00:00.000Z");

  it("starts the current subscription although older orders exist", async () => {
    mock.method(memberships, "maybeStartMarketplaceMembershipOnFirstRealOrder", async () => null);
    const client = fakeClient([
      [/FROM orders/i, [{ "?column?": 1 }]],
      [/^SELECT[\s\S]*FROM freelancer_subscriptions/i, [subRow()]],
      [/UPDATE freelancer_subscriptions/i, (p) => [
        subRow({ status: p[4], has_first_order: true, actual_start_date: p[2], expiry_date: p[3] }),
      ]],
    ]);
    const out = await subs.activateCurrentSubscriptionOnFirstAcceptedOrder(
      { freelancerUserId: 9, orderId: 77, activatedAt: at },
      client,
    );
    assert.equal(out.status, "active");
    assert.equal(out.expiryDate.toISOString(), "2027-01-26T10:00:00.000Z");
  });

  it("does not move a subscription that already started", async () => {
    mock.method(memberships, "maybeStartMarketplaceMembershipOnFirstRealOrder", async () => null);
    const client = fakeClient([
      [/^SELECT[\s\S]*FROM freelancer_subscriptions/i, [
        subRow({ status: "active", has_first_order: true, first_order_date: past(5), actual_start_date: past(5), expiry_date: future(25) }),
      ]],
    ]);
    await subs.activateCurrentSubscriptionOnFirstAcceptedOrder({ freelancerUserId: 9, orderId: 78, activatedAt: at }, client);
    assert.equal(client.find(/UPDATE freelancer_subscriptions/i), undefined);
  });

  it("isolates a marketplace SQL error in a savepoint, including swallowed schema errors", async () => {
    for (const code of ["22P02", "42703"]) {
      const inner = fakeClient([
        [/FROM freelancer_marketplace_memberships/i, () => {
          throw Object.assign(new Error("boom"), { code });
        }],
        [/^SELECT[\s\S]*FROM freelancer_subscriptions/i, [subRow()]],
        [/UPDATE freelancer_subscriptions/i, [subRow({ status: "active" })]],
      ]);
      instrumentClient(inner);
      await inner.query("BEGIN");
      const out = await subs.activateCurrentSubscriptionOnFirstAcceptedOrder(
        { freelancerUserId: 9, orderId: 77, activatedAt: at },
        inner,
      );
      assert.equal(out.status, "active", code);
      const order = inner.calls.map((c) => c.sql);
      const rollback = order.findIndex((s) => /^ROLLBACK TO SAVEPOINT/.test(s));
      assert.ok(rollback > order.findIndex((s) => /^SAVEPOINT/.test(s)), code);
      assert.ok(rollback < order.findIndex((s) => /UPDATE freelancer_subscriptions/.test(s)), code);
    }
  });
});

describe("expired free plan with a purchased membership", () => {
  const expiredFree = {
    plan_id: subs.ORDERZHOUSE_FREE_PLAN_ID,
    plan_name: "free",
    status: "active",
    payment_status: "not_required",
    has_first_order: true,
    actual_start_date: past(400),
    expiry_date: past(35),
  };

  async function run(sub, membership, { verified = true } = {}) {
    mock.method(identityGate, "getCanonicalIdentityState", async () => ({ verified, status: "x", source: "x" }));
    usePool(
      fakeClient([
        [/FROM freelancer_marketplace_memberships/i, membership ? [membership] : []],
        [/FROM freelancer_subscriptions/i, [subRow({ ...expiredFree, ...sub })]],
        [/subscription_activation_fee_paid_at/i, [{ user_paid_at: past(1), audit_paid_at: null }]],
      ]),
    );
    return subs.canFreelancerTakeOrders("9");
  }

  it("is satisfied by a pending-start or unfinished paid term", async () => {
    const pending = membershipRow({ status: "purchased_pending_start", paid_term_starts_at: null, paid_term_ends_at: null });
    assert.equal((await run({}, pending)).eligible, true);
    mock.restoreAll();
    assert.equal((await run({}, membershipRow())).reason, "marketplace_membership");
  });

  it("stays expired without a valid paid membership", async () => {
    for (const m of [null, membershipRow({ paid_term_ends_at: past(1) }), membershipRow({ plan_tier_code: "starter" })]) {
      assert.equal((await run({}, m)).reason, "expired");
      mock.restoreAll();
    }
  });

  it("keeps approval, identity and other plans unchanged", async () => {
    assert.equal((await run({ activation_status: "company_pending" }, membershipRow())).reason, "company_activation_pending");
    mock.restoreAll();
    assert.equal((await run({}, membershipRow(), { verified: false })).reason, "identity_not_verified");
    mock.restoreAll();
    assert.equal((await run({ plan_id: 2, plan_name: "paid_plan" }, membershipRow())).reason, "expired");
  });
});

describe("annual pending-start allowance", () => {
  const annual = { tierCode: "annual_basic", catalogCategory: "annual", monthlyBidAllowance: 480 };
  const now = new Date("2026-12-27T00:00:00.000Z");
  beforeEach(() => mock.method(bidSchema, "marketplaceBidCreditsSchemaReady", async () => true));

  async function ensure(plan, client, grant) {
    const spy = mock.method(accounting, "createBidCreditGrant", async (input) =>
      grant ? { created: false, idempotent: true, grant } : { created: true, idempotent: false, grant: { id: 1, ...input } });
    await allowance.ensurePurchasedPendingStartApplicationBidAllowance({
      client,
      freelancerUserId: 9,
      membership: { id: 55, status: "purchased_pending_start", plan },
      now,
    });
    return spy.mock.calls[0].arguments[0];
  }

  it("does not lapse while waiting; other tiers keep 90 days", async () => {
    const a = await ensure(annual, fakeClient());
    assert.ok(a.expiresAt - now > 3000 * DAY);
    assert.equal(a.amount, 480);
    mock.restoreAll();
    mock.method(bidSchema, "marketplaceBidCreditsSchemaReady", async () => true);
    const s = await ensure({ tierCode: "silver", monthlyBidAllowance: 40 }, fakeClient());
    assert.equal(s.expiresAt - now, 90 * DAY);
  });

  const lapsed = {
    id: 88, freelancer_user_id: 9, amount_granted: 480, amount_consumed: 5, amount_expired: 475,
    status: "expired", granted_at: past(120), expires_at: past(30), expired_at: past(30),
  };

  it("extends and restores an annual grant that already lapsed", async () => {
    const client = fakeClient([[/SELECT \* FROM marketplace_bid_credit_grants/i, [lapsed]]]);
    await ensure(annual, client, { id: "88", grantedAt: lapsed.granted_at, expiresAt: lapsed.expires_at, amountExpired: 475 });
    assert.ok(client.find(/SET expires_at = \$2/));
    assert.ok(client.find(/SET amount_expired = 0/));
    assert.equal(client.find(/INSERT INTO marketplace_bid_credit_ledger_entries/).params[2], 475);
  });

  it("restores the unused amount on adoption for annual only", async () => {
    for (const [plan, restored] of [[annual, 475], [{ tierCode: "silver" }, 0]]) {
      const client = fakeClient([[/FROM marketplace_bid_credit_grants/i, [lapsed]]]);
      const out = await allowance.adoptPendingStartAllowanceIntoActiveCycle({
        client, membershipId: 55, cycleId: 12, plan, paidTermEndsAt: future(365),
      });
      assert.equal(out.restoredAmount, restored);
      assert.equal(Boolean(client.find(/SET amount_expired = 0/)), restored > 0);
    }
  });
});

describe("paid checkout after an admin plan change", () => {
  const session = {
    id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 19000, currency: "jod",
    metadata: {
      purpose: "marketplace_membership", flow: "marketplace_membership", freelancerUserId: "42",
      marketplacePlanId: "11", planCode: "silver", durationDays: "30", expectedAmountMinor: "19000",
    },
  };
  const { MARKETPLACE_MEMBERSHIP_CHECKOUT_PURPOSE, MARKETPLACE_MEMBERSHIP_CHECKOUT_FLOW } =
    require("../src/constants/marketplaceMembershipCheckout");
  session.metadata.purpose = MARKETPLACE_MEMBERSHIP_CHECKOUT_PURPOSE;
  session.metadata.flow = MARKETPLACE_MEMBERSHIP_CHECKOUT_FLOW;
  const attempt = { id: 5, freelancer_user_id: 42, marketplace_plan_id: 11, amount_minor: 19000, currency: "JOD" };

  async function apply(planPatch, attemptRow, sess = session) {
    const grants = [];
    const plan = { id: 11, tierCode: "silver", isActive: true, monthlyPriceJod: 19, cycleDurationDays: 30, saleEnabled: false, ...planPatch };
    const db = fakeClient([[/checkout_attempts/i, attemptRow ? [attemptRow] : []]]);
    const out = await checkout.applyMarketplaceMembershipCheckoutSessionCompleted(sess, sess.metadata, db, {
      getPlanById: async () => plan,
      createPurchasedPendingStartMembership: async (input) => {
        grants.push(input);
        return { membership: { id: "1" }, created: true };
      },
    });
    return { out, grants, db };
  }

  it("grants when the payment matches the stored attempt", async () => {
    for (const patch of [{ monthlyPriceJod: 25 }, { isActive: false }, { monthlyPriceJod: 0 }]) {
      const { out, grants } = await apply(patch, attempt);
      assert.equal(out.status, "applied", JSON.stringify(patch));
      assert.equal(grants[0].allowInactivePlan, patch.isActive === false);
    }
  });

  it("rejects without an attempt or when user, plan, amount or currency differ", async () => {
    const bad = [null, { ...attempt, freelancer_user_id: 1 }, { ...attempt, marketplace_plan_id: 2 },
      { ...attempt, amount_minor: 18000 }, { ...attempt, currency: "USD" }];
    for (const row of bad) {
      const { out, grants } = await apply({ monthlyPriceJod: 25 }, row);
      assert.equal(out.status, "ignored");
      assert.equal(grants.length, 0);
    }
  });

  it("does not guess a changed duration, and adds no query on the normal path", async () => {
    assert.equal((await apply({ cycleDurationDays: 60 }, attempt)).out.reason, "marketplace_membership_duration_mismatch");
    const normal = await apply({}, attempt);
    assert.equal(normal.out.status, "applied");
    assert.equal(normal.db.calls.length, 0);
    assert.equal(typeof attempts.findAttemptMatchingPaidSession, "function");
  });
});

describe("approval never writes a payment", () => {
  it("self-service activation of an approved account records no fee", async () => {
    mock.method(memberships, "resolveCurrentMarketplaceMembershipForFreelancer", async () => ({ id: "1", plan: {} }));
    const client = fakeClient([
      [/FROM freelancer_subscriptions/i, [
        subRow({ status: "active", has_first_order: true, first_order_date: past(5), actual_start_date: past(5), expiry_date: future(5) }),
      ]],
    ]);
    const out = await subs.selfActivateFreelancerAccount({ freelancerUserId: 9 }, client);
    assert.equal(out.alreadyActive, true);
    assert.equal(client.find(/^\s*(INSERT|UPDATE)/i), undefined);
  });

  it("neither approval statement sets paid, and approved pending / not_required stay eligible", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/services/subscriptionsService.js"), "utf8");
    assert.doesNotMatch(src, /THEN 'paid'/);
    for (const paymentStatus of ["pending", "not_required", "paid"]) {
      const sub = { isCurrent: true, paymentStatus, activationStatus: "company_approved", status: "assigned_not_started" };
      assert.equal(subs.evaluateFreelancerTakeOrdersEligibility(sub).eligible, true);
      assert.equal(subs.shouldRetainCurrentSubscription(sub), true);
    }
  });
});

describe("admin package activation", () => {
  async function activate(current, months) {
    mock.method(identityGate, "getCanonicalIdentityState", async () => ({ verified: true }));
    mock.method(plansService, "resolveAssignableSubscriptionPlanId", async () => ({ assignmentPlanId: 2, selectedPlanId: 2 }));
    const client = fakeClient([
      [/INSERT INTO freelancer_subscriptions/i, [subRow({ id: 501, payment_status: "not_required" })]],
      [/UPDATE freelancer_subscriptions[\s\S]*RETURNING/i, (p) => [subRow({ ...current, expiry_date: p[3] })]],
      [/FROM freelancer_subscriptions/i, [subRow(current)]],
      [/FROM plans/i, [{ id: 2, name: "p", price_jod: 1, duration_days: 30, is_active: true }]],
      [/FROM users/i, [{ id: 9, role: "freelancer", legacy_role: "freelancer", is_active: true, email_verified: true, is_freelancer: true, has_freelancer_role: true, user_paid_at: past(1) }]],
    ]);
    usePool(client);
    const out = await subs.activateAdminPackageEntitlement({ actorUserId: 1, freelancerUserId: 9, planId: 2, durationMonths: months });
    return { out, client };
  }
  const started = (days, left, extra = {}) => ({
    status: "active", has_first_order: true, first_order_date: past(days), actual_start_date: past(days), expiry_date: future(left), ...extra,
  });

  it("preserves a live countdown", async () => {
    const { out, client } = await activate(started(10, 20), 3);
    assert.equal(out.preservedCountdown, true);
    assert.equal(client.find(/INSERT INTO freelancer_subscriptions/), undefined);
  });

  it("creates a pending-start row when the old start would already be over, or the row is not live", async () => {
    for (const current of [
      started(240, 125),
      started(40, -10),
      started(10, 20, { status: "cancelled" }),
      started(10, 20, { status: "inactive" }),
      started(10, 20, { status: "expired" }),
    ]) {
      const { out, client } = await activate(current, 3);
      assert.equal(out.preservedCountdown, undefined, JSON.stringify(current));
      assert.equal(out.startsAt, null);
      assert.ok(client.find(/INSERT INTO freelancer_subscriptions/));
      mock.restoreAll();
    }
  });
});

describe("admin subscription edits", () => {
  async function patchRow(existing, patch) {
    const client = fakeClient([
      [/FROM plans/i, [{ duration_days: 30, is_active: true }]],
      [/UPDATE freelancer_subscriptions/i, (p) => [
        { ...existing, has_first_order: p[1], first_order_date: p[2], actual_start_date: p[3], expiry_date: p[4], notes: p[5], status: p[6] },
      ]],
      [/FROM freelancer_subscriptions/i, [existing]],
    ]);
    usePool(client);
    const out = await subs.updateSubscription({ actorUserId: 1, subscriptionId: existing.id, patch });
    return { out, updates: client.calls.filter((c) => /UPDATE freelancer_subscriptions/.test(c.sql)) };
  }
  const start = past(10);
  const end = future(80);
  const startedRow = subRow({ status: "active", has_first_order: true, first_order_date: start, actual_start_date: start, expiry_date: end });
  const datedEntitlement = subRow({ status: "active", payment_status: "not_required", actual_start_date: start, expiry_date: end });

  it("status and notes edits keep the stored period", async () => {
    for (const patch of [{ notes: "x" }, { status: "cancelled" }, { status: "inactive" }, { status: "active" }]) {
      const { out, updates } = await patchRow(startedRow, patch);
      assert.equal(updates.length, 1);
      assert.equal(out.actualStartDate, start);
      assert.equal(out.expiryDate, end);
      assert.equal(out.status, patch.status || "active");
      mock.restoreAll();
    }
  });

  it("notes on a dated entitlement keep its window; closing it records the window in notes", async () => {
    const noted = await patchRow(datedEntitlement, { notes: "x" });
    assert.equal(noted.out.expiryDate, end);
    mock.restoreAll();
    const closed = await patchRow(datedEntitlement, { status: "cancelled" });
    assert.equal(closed.out.status, "cancelled");
    assert.equal(closed.out.expiryDate, null, "required by freelancer_subscriptions_check");
    assert.ok(closed.out.notes.includes(end.toISOString()));
  });

  it("a recurring row keeps the Stripe period end", async () => {
    const row = { ...startedRow, billing_mode: "recurring_stripe", current_period_end: end };
    const { out } = await patchRow(row, { hasFirstOrder: true, firstOrderDate: past(3).toISOString() });
    assert.equal(out.expiryDate, end);
  });

  it("a changed first-order date still recalculates", async () => {
    const { updates } = await patchRow(startedRow, { hasFirstOrder: true, firstOrderDate: past(3).toISOString() });
    assert.ok(updates.length > 1);
  });
});

describe("ended marketplace terms", () => {
  it("are not returned as current (article and course access)", async () => {
    const ended = fakeClient([[/FROM freelancer_marketplace_memberships/i, [membershipRow({ paid_term_ends_at: past(60) })]]]);
    assert.equal(await memberships.resolveCurrentMarketplaceMembershipForFreelancer(9, { client: ended }), null);
    assert.ok(await memberships.resolveCurrentMarketplaceMembershipForFreelancer(9, { client: ended, includeEnded: true }));
    const live = fakeClient([[/FROM freelancer_marketplace_memberships/i, [membershipRow()]]]);
    assert.ok(await memberships.resolveCurrentMarketplaceMembershipForFreelancer(9, { client: live }));
  });

  it("give no annual value band", async () => {
    const client = fakeClient();
    await planRange.resolveCurrentAnnualMembershipOrderValueRange(9, client);
    assert.match(client.calls[0].sql, /paid_term_ends_at IS NULL OR m\.paid_term_ends_at > NOW\(\)/);
  });

  it("are reconciled past the first page, and one failure does not stop the batch", async () => {
    const ids = [1, 2, 3, 4, 5];
    const client = fakeClient([
      [/SELECT id FROM freelancer_marketplace_memberships/i, ([lim, after]) => ids.filter((id) => id > after).slice(0, lim).map((id) => ({ id }))],
      [/SELECT \* FROM freelancer_marketplace_memberships/i, ([id]) => {
        if (id === 2) throw new Error("row failure");
        return [membershipRow({ id, paid_term_ends_at: past(60) })];
      }],
    ]);
    usePool(client);
    mock.method(console, "error", () => {});
    const out = await cycles.reconcileAllMarketplaceMembershipCycles({ limit: 2 });
    assert.equal(out.processed, 5);
    assert.equal(out.results.filter((r) => r.expired).length, 4);
    assert.equal(out.results[1].reason, "reconcile_failed");
  });
});

describe("course completion", () => {
  it("counts progress only for active lessons at every site", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/services/coursesService.js"), "utf8");
    const counted = src.match(/COUNT\(\*\)[\s\S]{0,260}?FROM course_lesson_progress[\s\S]{0,140}/g) || [];
    assert.equal(counted.length, 6);
    for (const sql of counted) assert.match(sql, /l\.is_active/);
  });
});
