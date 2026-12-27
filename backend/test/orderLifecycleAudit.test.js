/** Regression tests for the 2026-12 order lifecycle audit (no database: SQL is answered by a scripted fake). */
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Never a real database: every query is answered by the fake below.
process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:1/test";
const { pool } = require("../src/config/db");
const orders = require("../src/services/ordersService");
const commercial = require("../src/services/orderCommercialService");
const customers = require("../src/services/orderCustomerService");
const pantry = require("../src/services/pantryService");
const rules = require("../src/services/marketplaceNormalOrderRulesService");
const subscriptions = require("../src/services/subscriptionsService");
const restrictions = require("../src/services/freelancerAccountRestrictionsService");
const notifications = require("../src/services/notificationService");
const fairDist = require("../src/services/marketplaceFairDistributionService");
const { assertFreelancerAccountActive } = require("../src/utils/freelancerAccountActive");
const finance = require("../src/services/finance/orderFinanceService");

const src = (f) => fs.readFileSync(path.join(__dirname, "..", "src", "services", f), "utf8");
const FUTURE = new Date(Date.now() + 86400000);
const PAST = new Date(Date.now() - 60000);

let log;
let handlers;
let notes;
let restore;

/** handlers: [[RegExp, rows | (params) => rows]] — first match wins, everything else returns no rows. */
async function query(sql, params) {
  const text = String(sql?.text || sql).replace(/\s+/g, " ").trim();
  log.push({ text, params });
  for (const [re, out] of handlers) {
    if (re.test(text)) {
      const rows = typeof out === "function" ? out(params) : out;
      return { rows, rowCount: rows.length };
    }
  }
  return { rows: [], rowCount: 0 };
}

function stub(target, name, fn) {
  const original = target[name];
  target[name] = fn;
  restore.push(() => {
    target[name] = original;
  });
}

const ran = (re) => log.filter((q) => re.test(q.text));

beforeEach(() => {
  log = [];
  handlers = [];
  notes = [];
  restore = [];
  stub(pool, "query", query);
  stub(pool, "connect", async () => ({ query, release() {} }));
  const record = async (payload) => {
    notifications.normalizeCreateInput(payload); // same validation as Production (priority, ids, lengths)
    notes.push(payload);
    return payload;
  };
  stub(notifications, "createIfNotExists", record);
  stub(notifications, "createNotification", record);
  restrictions.clearSchemaCache();
});

afterEach(() => {
  restore.reverse().forEach((fn) => fn());
  restrictions.clearSchemaCache();
});

describe("closed applications keep received offers selectable", () => {
  const order = {
    id: 5, source_type: "client_created", created_by_user_id: 9, project_type: "bidding", bid_budget_min: 10, bid_budget_max: 50,
    order_status: "open_for_bids", is_published: true, is_open_for_pool: false, assigned_freelancer_id: null, currency_code: "JOD",
  };
  const bid = { id: 1, order_id: 5, freelancer_user_id: 7, amount: 20, status: "pending" };

  it("lists offers when the pool is closed, not when unpublished or assigned", async () => {
    let row = order;
    handlers = [[/FROM order_freelancer_bids/, [bid]], [/FROM orders/, () => [row]]];
    const open = await orders.listOrderBidsForClient({ clientUserId: 9, orderId: 5 });
    assert.equal(open.orderSummary.hasOpenPool, true);
    assert.equal(open.bids.length, 1);
    for (const patch of [{ is_published: false }, { assigned_freelancer_id: 7 }, { order_status: "cancelled" }]) {
      row = { ...order, ...patch };
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await orders.listOrderBidsForClient({ clientUserId: 9, orderId: 5 })).bids.length, 0);
    }
  });

  it("rejects an offer when the pool is closed", async () => {
    handlers = [[/^SELECT \* FROM order_freelancer_bids/, [bid]], [/FROM orders/, [order]]];
    assert.deepEqual(await orders.rejectFreelancerBidClient({ clientUserId: 9, orderId: 5, bidId: 1 }), { success: true });
  });

  it("checkout selection no longer depends on is_open_for_pool; new bids still do", () => {
    const s = src("stripeCheckoutService.js");
    const fn = s.slice(s.indexOf("async function openClientSelectedBidCheckoutAttempt"), s.indexOf("async function createClientSelectedBidCheckoutSession"));
    assert.doesNotMatch(fn, /!order\.is_open_for_pool/);
    assert.ok(fn.indexOf("return { paidBidId }") < fn.indexOf("assertFreelancerAccountActive"), "paid money is applied before the active check");
    const o = src("ordersService.js");
    assert.match(o.slice(o.indexOf("async function submitPoolOrderBid"), o.indexOf("async function claimPoolOrder")), /!order\.is_open_for_pool/);
  });
});

describe("late payment on an expired quote", () => {
  const quote = { id: 1, order_id: 5, version: 1, status: "expired", payment_status: "unpaid", total_amount: "10.00", currency: "JOD" };
  const session = { id: "cs_1", payment_status: "paid", amount_total: 10000, currency: "jod", payment_intent: "pi_1", metadata: { quoteId: "1", quoteVersion: "1" } };
  const run = async (otherLive) => {
    const exceptions = [];
    stub(finance, "recordPaymentException", async (_c, x) => exceptions.push(x));
    handlers = [
      [/^SELECT 1 FROM order_quotes WHERE order_id = \$1 AND id <> \$2/, otherLive ? [{}] : []],
      [/^SELECT \* FROM order_quotes WHERE id/, [quote]],
      [/^UPDATE client_order_payments/, [{ id: 3 }]],
      [/AS is_super/, [{ is_super: true }]],
      [/^SELECT id,.*FROM orders/, [{ id: 5, order_code: "OH-5", account_manager_admin_id: 2, customer_user_id: 9 }]],
    ];
    return { out: await commercial.applyQuoteCheckoutCompleted(session, pool, { stripe: null }), exceptions };
  };

  it("goes to the exception queue when a newer quote is live", async () => {
    const { out, exceptions } = await run(true);
    assert.equal(out.outcome, "paid_inactive");
    assert.equal(exceptions[0].kind, "paid_inactive");
    assert.equal(ran(/SET payment_status = 'paid',/).length, 0);
    assert.equal(notes[0].recipientRole, "super_admin");
    assert.equal(notes[0].link, "/dashboard/super-admin/orders?orderId=5");
  });

  it("is still accepted when no newer quote exists", async () => {
    const { out, exceptions } = await run(false);
    assert.equal(out.outcome, "paid");
    assert.equal(exceptions.length, 0);
  });
});

describe("managed orders: offers, start of work and changes", () => {
  const order = {
    id: 5, order_code: "OH-5", source_type: "admin_created", customer_mode: "guest", order_status: "draft", project_type: "fixed", budget: "50",
    assigned_freelancer_id: null, account_manager_admin_id: 2, duration_value: 3, duration_unit: "days",
  };
  const offer = { id: 8, order_id: 5, freelancer_user_id: 7, status: "pending", expires_at: FUTURE, compensation_amount: "50.00" };
  const days = (d) => Math.round((new Date(d).getTime() - Date.now()) / 86400000);
  let activations;

  beforeEach(() => {
    activations = [];
    stub(subscriptions, "getFreelancerIdentitySnapshot", async () => ({ id: 7, isFreelancer: true, isActive: true, emailVerified: true }));
    stub(subscriptions, "canFreelancerTakeOrders", async () => ({ eligible: true }));
    stub(subscriptions, "activateCurrentSubscriptionOnFirstAcceptedOrder", async (a, c) => activations.push([a, Boolean(c)]));
    stub(restrictions, "assertOrderAssignmentAllowed", async () => ({ held: false }));
    stub(fairDist, "recordAwarded", async () => {});
    stub(fairDist, "recordEffectiveAssignment", async () => {});
    handlers = [
      [/^SELECT order_id FROM order_assignment_offers/, [{ order_id: 5 }]],
      [/^SELECT \* FROM order_assignment_offers/, [offer]],
      [/^SELECT \* FROM orders/, [order]],
      [/AS paid/, [{ paid: false, authorized: false }]],
      [/AS v FROM order_financial_terms/, [{ v: 1 }]],
    ];
  });

  it("starts the membership and stores no deadline while payment is pending", async () => {
    const out = await commercial.acceptOffer({ freelancerUserId: 7, offerId: 8 });
    assert.equal(out.workStarted, false);
    assert.equal(activations.length, 1);
    assert.deepEqual([activations[0][0].freelancerUserId, activations[0][0].orderId, activations[0][1]], ["7", 5, true]);
    assert.equal(ran(/^INSERT INTO order_financial_terms/)[0].params[5], null);
    assert.equal(notes[0].link, "/dashboard/admin/orders?orderId=5");
  });

  it("re-checks eligibility and account restrictions at acceptance", async () => {
    subscriptions.canFreelancerTakeOrders = async () => ({ eligible: false, reason: "identity_not_verified" });
    await assert.rejects(commercial.acceptOffer({ freelancerUserId: 7, offerId: 8 }), (e) => e.statusCode === 409 && e.publicCode === "SMART_ORDER_FREELANCER_NOT_ELIGIBLE");
    subscriptions.canFreelancerTakeOrders = async () => ({ eligible: true });
    restrictions.assertOrderAssignmentAllowed = async () => {
      throw Object.assign(new Error("restricted"), { publicCode: "ACCOUNT_ASSIGNMENT_RESTRICTED" });
    };
    await assert.rejects(commercial.acceptOffer({ freelancerUserId: 7, offerId: 8 }), /restricted/);
    await assert.rejects(commercial.createOffer({ orderId: 5, input: { freelancerUserId: 7 }, actorUserId: 2, actorRole: "admin" }), /restricted/);
    assert.equal(ran(/^COMMIT/).length, 0);
    assert.equal(activations.length, 0);
  });

  it("counts the duration from work start unless an approved change set a date", async () => {
    const assigned = { ...order, order_status: "assigned", assigned_freelancer_id: 7 };
    let change = [];
    handlers = [
      [/^SELECT \* FROM orders/, [assigned]],
      [/^SELECT id FROM order_assignment_offers/, [{ id: 8 }]],
      [/AS paid/, [{ paid: false, authorized: true }]],
      [/FROM order_financial_terms/, [{ due_at: PAST }]], // legacy rows store the acceptance-based date
      [/^SELECT new_due_at FROM order_commercial_changes/, () => change],
    ];
    await commercial.authorizeWork({ orderId: 5, reason: "approved by phone", actorUserId: 2, actorRole: "admin" });
    assert.equal(days(ran(/SET order_status = 'in_progress'/)[0].params[2]), 3);
    change = [{ new_due_at: new Date(Date.now() + 10 * 86400000) }];
    log = [];
    await commercial.authorizeWork({ orderId: 5, reason: "approved by phone", actorUserId: 2, actorRole: "admin" });
    assert.equal(days(ran(/SET order_status = 'in_progress'/)[0].params[2]), 10);
  });

  it("refuses compensation changes on closed orders and a second pending change", async () => {
    let row = { ...order, order_status: "completed" };
    handlers = [
      [/^SELECT \* FROM orders/, () => [row]],
      [/^SELECT \* FROM order_financial_terms/, [{ compensation_amount: "50.00", freelancer_user_id: 7, offer_id: 8, terms_version: 1 }]],
      [/status = 'pending_freelancer' LIMIT 1/, [{}]],
    ];
    const change = () => commercial.requestCompensationChange({ orderId: 5, newAmount: "40", reason: "scope reduced", actorUserId: 2, actorRole: "admin" });
    await assert.rejects(change(), (e) => e.statusCode === 409 && e.publicCode === "SMART_ORDER_ACTION_NOT_ALLOWED");
    row = { ...order, order_status: "in_progress" };
    await assert.rejects(change(), (e) => e.statusCode === 409 && e.publicCode === "SMART_ORDER_CHANGE_PENDING");
    assert.equal(ran(/^INSERT INTO order_commercial_changes/).length, 0);
  });

  it("refuses customer pricing edits while a quote is live or paid", async () => {
    handlers = [[/FROM order_quotes/, [{}]], [/FROM orders/, [order]]];
    await assert.rejects(
      customers.setCustomerPricing({ orderId: 5, priceAmount: "10", priceCurrency: "JOD", actorUserId: 2, actorRole: "admin" }),
      (e) => e.statusCode === 409,
    );
    assert.equal(ran(/^UPDATE orders/).length, 0);
  });

  it("notifies the freelancer on cancel, and the manager on expiry and on a change answer", async () => {
    handlers = [
      [/^UPDATE order_assignment_offers SET status = 'expired'/, [{ id: 6, order_id: 5, freelancer_user_id: 7 }]],
      [/^UPDATE order_assignment_offers SET status = 'cancelled'/, [{ id: 8, freelancer_user_id: 7 }]],
      [/^SELECT id, order_code, account_manager_admin_id FROM orders/, [order]],
      [/^SELECT \* FROM orders/, [order]],
      [/^SELECT order_id FROM order_commercial_changes/, [{ order_id: 5 }]],
      [/^SELECT \* FROM order_commercial_changes/, [{ id: 4, order_id: 5, status: "pending_freelancer" }]],
      [/^SELECT \* FROM order_financial_terms/, [{ freelancer_user_id: 7 }]],
    ];
    await commercial.cancelOffer({ orderId: 5, reason: "x", actorUserId: 2, actorRole: "admin" });
    await commercial.respondToChange({ freelancerUserId: 7, changeId: 4, approve: false });
    assert.deepEqual(notes.map((n) => [n.type, n.recipientUserId]), [
      ["order.assignment_offer.expired", 2],
      ["order.assignment_offer.cancelled", 7],
      ["order.compensation_change.responded", 2],
    ]);
    for (const n of notes) assert.ok(n.metadata.titleEn && n.metadata.messageEn);
  });
});

describe("direct assignment, deactivated freelancers and completion", () => {
  it("direct assignment starts the membership before notifying", () => {
    const s = src("ordersService.js");
    const fn = s.slice(s.indexOf("async function createInternalOrderInTransaction"), s.indexOf("async function createInternalOrder({"));
    const at = fn.indexOf("activateCurrentSubscriptionOnFirstAcceptedOrder");
    assert.ok(at > 0 && at < fn.indexOf('type: "order.freelancer.assigned"'));
  });

  it("refuses an inactive or missing freelancer, and every award path checks it", async () => {
    for (const rows of [[], [{ is_active: false }]]) {
      handlers = [[/SELECT is_active FROM users/, rows]];
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(assertFreelancerAccountActive(7), (e) => e.publicCode === "FREELANCER_ACCOUNT_INACTIVE" && e.statusCode === 409);
    }
    handlers = [[/SELECT is_active FROM users/, [{ is_active: true }]]];
    await assertFreelancerAccountActive(7);
    const s = src("ordersService.js");
    for (const name of ["claimPoolOrder", "approvePoolClaimAdmin", "approveInternalPricedBidAdmin", "approvePoolClaimClient"]) {
      const from = s.indexOf(`async function ${name}(`);
      assert.match(s.slice(from, s.indexOf("\nasync function ", from + 20)), /assertFreelancerAccountActive\(/, name);
    }
  });

  it("client order list excludes held bids from names and count", () => {
    const s = src("ordersService.js");
    const fn = s.slice(s.indexOf("async function listClientOrders"), s.indexOf("const POOL_LIST_DEFAULT_LIMIT"));
    assert.equal(fn.split("= ANY($1::bigint[])${bidModerationFilter}").length - 1, 2);
  });
});

describe("uploads that hold the order lock", () => {
  const owner = { id: 5, source_type: "admin_created", created_by_user_id: 9 };
  const flows = {
    delivery: () => orders.submitFreelancerOrderDelivery({ freelancerUserId: 7, orderId: 5, uploadedFiles: [] }),
    "admin revision": () => orders.adminRequestInternalDeliveryRevision({ orderId: 5, note: "n", staffUserId: 2, revisionRequestedByRole: "admin" }),
    "client revision": () => orders.clientRequestDeliveryRevision({ clientUserId: 9, orderId: 5, note: "n" }),
  };
  const failLock = (code, source = "admin_created") => {
    handlers = [
      [/FROM orders WHERE id = \$1 FOR UPDATE/, () => {
        throw Object.assign(new Error("lock"), { code });
      }],
      [/FROM orders/, [{ ...owner, source_type: source }]],
    ];
  };
  for (const [name, run] of Object.entries(flows)) {
    it(`${name}: a concurrent upload gives 409 DELIVERY_IN_PROGRESS`, async () => {
      failLock("55P03", name === "client revision" ? "client_created" : "admin_created");
      await assert.rejects(run(), (e) => e.statusCode === 409 && e.publicCode === "DELIVERY_IN_PROGRESS");
      assert.equal(ran(/^SET LOCAL lock_timeout = '4s'$/).length, 1);
      assert.equal(ran(/^ROLLBACK$/).length, 1);
      assert.equal(ran(/^(COMMIT|INSERT|UPDATE)/).length, 0);
    });
  }

  it("other lock errors are not disguised, and the timeout is reset once the lock is held", async () => {
    failLock("57014");
    await assert.rejects(flows.delivery(), (e) => e.code === "57014");
    log = [];
    handlers = [[/^SELECT \* FROM orders/, [{ ...owner, assigned_freelancer_id: 7, order_status: "in_progress" }]]];
    await assert.rejects(flows.delivery(), (e) => e.statusCode === 400); // no files: past the lock
    const i = log.findIndex((q) => /FOR UPDATE/.test(q.text));
    assert.match(log[i + 1].text, /^SET LOCAL lock_timeout TO DEFAULT$/);
  });
});

describe("order economics", () => {
  const base = { id: 5, source_type: "admin_created", assigned_freelancer_id: null, order_status: "published", project_type: "fixed" };
  for (const [name, patch] of [
    ["client order", { source_type: "client_created" }],
    ["assigned order", { assigned_freelancer_id: 7 }],
    ["completed order", { order_status: "completed" }],
  ]) {
    it(`refuses a ${name} with 409`, async () => {
      rules.clearNormalOrderRulesSchemaCache();
      handlers = [[/^SELECT \* FROM orders/, [{ ...base, ...patch }]], [/to_regclass|information_schema/, [{ t: "x", ok: true, c: 99, n: 99 }]]];
      await assert.rejects(rules.patchPublishedOrderEconomicFields({ orderId: 5, patch: { budget: 1 } }), (e) => e.statusCode === 409);
      assert.equal(ran(/^UPDATE orders/).length, 0);
      rules.clearNormalOrderRulesSchemaCache();
    });
  }
});

describe("deadline reconcile", () => {
  it("uses one transaction per order: a failure rolls back that order only", async () => {
    rules.clearNormalOrderRulesSchemaCache();
    const row = (id) => ({ id, order_status: "open_for_bids", application_deadline_at: PAST, applications_closed_at: null });
    handlers = [
      [/^SELECT id FROM orders/, [{ id: 1 }, { id: 2 }, { id: 3 }]],
      [/^SELECT \* FROM orders/, ([id]) => {
        if (Number(id) === 1) throw new Error("boom");
        return [Number(id) === 3 ? { ...row(3), order_status: "awaiting_payment_after_bid_selection" } : row(2)];
      }],
      [/^UPDATE orders SET is_open_for_pool = FALSE/, [{ id: 2 }]],
      [/to_regclass|information_schema/, [{ t: "x", ok: true, c: 99, n: 99 }]],
    ];
    const out = await rules.reconcileNormalOrderApplicationDeadlines({});
    rules.clearNormalOrderRulesSchemaCache();
    assert.deepEqual(out.results.map((r) => r.reason || r.action), ["error", "close_applications_continue", "not_open_for_bids"]);
    const tx = log.map((q) => q.text).filter((t) => /^(BEGIN|COMMIT|ROLLBACK)$/.test(t));
    assert.deepEqual(tx, ["BEGIN", "ROLLBACK", "BEGIN", "COMMIT", "BEGIN", "COMMIT"]);
    assert.equal(ran(/^UPDATE orders SET is_open_for_pool = FALSE/).length, 1);
  });
});

describe("pantry", () => {
  const request = { id: 3, title: "T", status: "assigned", assigned_freelancer_id: 7, assigned_freelancer_name: "Winner", accepted_bid_id: 4, internal_notes: "secret", created_by_admin_id: 2 };

  it("hides staff notes from everyone and the winner from other bidders", async () => {
    handlers = [[/FROM pantry_requests r/, [request]]];
    const [loser] = await pantry.listMyWork(8);
    assert.equal("internalNotes" in loser, false);
    assert.deepEqual([loser.assignedFreelancerId, loser.assignedFreelancerName, loser.acceptedBidId], [null, null, null]);
    const [winner] = await pantry.listMyWork(7);
    assert.equal(winner.assignedFreelancerId, "7");
    assert.equal("internalNotes" in winner, false);
  });

  it("refuses a second delivery when the locked row already moved on", async () => {
    handlers = [[/FROM pantry_requests r/, [request]], [/^SELECT \* FROM pantry_requests WHERE id = \$1 FOR UPDATE/, [{ ...request, status: "submitted" }]]];
    await assert.rejects(pantry.submitDelivery(3, 7, { message: "x" }), (e) => e.statusCode === 409);
    assert.equal(ran(/^INSERT INTO pantry_deliveries/).length, 0);
  });

  it("delivers once and links the creator to their own dashboard", async () => {
    handlers = [
      [/FROM pantry_requests r/, [request]],
      [/^SELECT \* FROM pantry_requests WHERE id = \$1 FOR UPDATE/, [request]],
      [/^INSERT INTO pantry_deliveries/, [{ id: 11, pantry_request_id: 3, freelancer_id: 7, status: "submitted" }]],
    ];
    await pantry.submitDelivery(3, 7, { message: "x" });
    assert.equal(notes[0].link, "/dashboard/admin/pantry");
    assert.equal(notes[0].recipientRole, "admin");
  });

  it("never reopens an approved request through a leftover delivery", async () => {
    const delivery = { id: 12, pantry_request_id: 3, freelancer_id: 7, status: "submitted" };
    handlers = [[/FROM pantry_deliveries/, [delivery]], [/FROM pantry_requests/, [{ ...request, status: "approved" }]]];
    await assert.rejects(pantry.requestRevision(12, 2, "again"), (e) => e.statusCode === 409);
    await assert.rejects(pantry.approveDelivery(12, 2), (e) => e.statusCode === 409);
    assert.equal(ran(/^UPDATE pantry_/).length, 0);
  });

  it("a delivery approval notification is valid and sent", async () => {
    const delivery = { id: 12, pantry_request_id: 3, freelancer_id: 7, status: "submitted" };
    handlers = [[/FROM pantry_deliveries/, [delivery]], [/FROM pantry_requests/, [{ ...request, status: "submitted" }]]];
    await pantry.approveDelivery(12, 2);
    assert.equal(notes[0].type, "pantry_delivery_approved");
  });

  it("loses the race cleanly when a bid or request changed state", async () => {
    handlers = [[/FROM pantry_bids b/, [{ id: 4, status: "pending" }]], [/FROM pantry_requests r/, [{ ...request, status: "draft" }]]];
    await assert.rejects(pantry.rejectBid(3, 4), (e) => e.statusCode === 409);
    await assert.rejects(pantry.publishRequest(3), (e) => e.statusCode === 409);
    handlers = [[/FROM pantry_requests r/, [request]]];
    await assert.rejects(pantry.updateRequest(3, { title: "new title" }), (e) => e.statusCode === 409);
  });
});
