/**
 * Daily entitlement maintenance and the staff follow-up list.
 * Run: node --test test/entitlementMaintenanceAndFollowUp.test.js
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/follow_up_placeholder";

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { pool } = require("../src/config/db");
const { runEntitlementMaintenance } = require("../scripts/entitlementMaintenance");
const { reconcileEndedBidCredits } = require("../src/services/marketplaceBidCreditDistributionService");
const { listOrderFollowUp, kindsFor } = require("../src/services/orderFollowUpService");
const { buildReminder } = require("../scripts/sendClaimReminders");
const adminOrdersRoutes = require("../src/routes/adminOrdersRoutes");

const original = { query: pool.query, connect: pool.connect };
afterEach(() => Object.assign(pool, original));

describe("entitlement maintenance", () => {
  const deps = (results) => {
    const calls = [];
    return {
      calls,
      memberships: async () => (calls.push("memberships"), { processed: results.length, results }),
      bidCredits: async () => (calls.push("bidCredits"), { monthsClosed: 1 }),
      preview: async () => (calls.push("preview"), {}),
    };
  };
  it("previews by default and applies nothing", async () => {
    const d = deps([]);
    assert.equal((await runEntitlementMaintenance({ deps: d })).mode, "preview");
    assert.deepEqual(d.calls, ["preview"]);
  });
  it("runs memberships first, then bid credits", async () => {
    const d = deps([{ membershipId: "1", ok: true, expired: true }]);
    const r = await runEntitlementMaintenance({ commit: true, deps: d });
    assert.deepEqual(d.calls, ["memberships", "bidCredits"]);
    assert.deepEqual(r.memberships.expired, ["1"]);
  });
  it("skips bid credits when a membership failed", async () => {
    const d = deps([{ membershipId: "1", ok: false }]);
    const r = await runEntitlementMaintenance({ commit: true, deps: d });
    assert.equal(r.ok, false);
    assert.deepEqual(d.calls, ["memberships"]);
  });
  it("the bid credit clean-up never grants, and touches no order or collection", async () => {
    const seen = [];
    pool.connect = async () => ({
      release() {},
      query: async (sql) => {
        const text = String(sql).replace(/\s+/g, " ").trim();
        seen.push(text);
        return { rows: /to_regclass/.test(text) ? [{ grants: "x", ledger: "x", dist: "x", packages: "x" }] : [], rowCount: 0 };
      },
    });
    pool.query = async () => ({ rows: [], rowCount: 0 });
    await reconcileEndedBidCredits({});
    const writes = seen.filter((s) => /^(INSERT|UPDATE|DELETE)/i.test(s));
    assert.equal(writes.length, 1, writes.join("\n"));
    assert.match(writes[0], /UPDATE marketplace_membership_bid_distribution_months .*window_ends_at <= \$1 AND NOT EXISTS/);
    assert.equal(seen.at(-1), "COMMIT");
  });
});

describe("order follow-up", () => {
  it("only super admins see client orders", async () => {
    assert.deepEqual(kindsFor(false), ["overdue_review", "overdue_active", "completed_without_claim"]);
    assert.equal(kindsFor(true).length, 5);
    await assert.rejects(listOrderFollowUp({ kind: "unpaid_client", isSuperAdmin: false }), { statusCode: 400 });
    const seen = [];
    pool.query = async (sql) => (seen.push(sql), { rows: [{}], rowCount: 0 });
    await listOrderFollowUp({ isSuperAdmin: false }).catch(() => {});
    assert.equal(seen.some((s) => /AS unpaid_client|AS old_bidding/.test(s)), false);
  });
  it("the list route is not swallowed by /orders/:id", () => {
    const paths = adminOrdersRoutes.stack.filter((l) => l.route?.methods.get).map((l) => l.route.path);
    assert.ok(paths.indexOf("/orders/follow-up") < paths.indexOf("/orders/:id"));
  });
  it("one reminder names every order of the freelancer", () => {
    const { message } = buildReminder([{ id: "1", orderCode: "A-1" }, { id: "2", orderCode: null }]);
    assert.match(message, /A-1، #2/);
  });
});
