/**
 * Run: node --test backend/test/freelancerDashboardAggregates.test.js
 */
const { describe, it } = require("node:test");
const assert = require("node:assert");
const {
  aggregateFinancialClaims,
  buildPendingActions,
  computeActiveWorkloadCount,
} = require("../src/services/freelancerDashboardAggregates");

describe("freelancerDashboardAggregates", () => {
  it("computeActiveWorkloadCount excludes revisionRequired double-count", () => {
    const n = computeActiveWorkloadCount({
      assigned: 2,
      inProgress: 3,
      waitingClientApproval: 1,
      revisionRequired: 4,
    });
    assert.strictEqual(n, 6);
  });

  it("aggregateFinancialClaims uses paid and remaining amounts", () => {
    const agg = aggregateFinancialClaims([
      { status: "paid", paidAmount: 50, remainingAmount: 0, updatedAt: "2026-01-01" },
      { status: "pending", paidAmount: 0, remainingAmount: 30, userAmountSnapshot: 30, updatedAt: "2026-02-01" },
    ]);
    assert.strictEqual(agg.paidTotalJod, 50);
    assert.strictEqual(agg.pendingTotalJod, 30);
    assert.strictEqual(agg.openClaimsCount, 1);
    assert.ok(agg.latestClaim);
  });

  it("buildPendingActions includes payment pending", () => {
    const actions = buildPendingActions({
      subscription: { paymentStatus: "pending", activationStatus: "company_pending", status: "assigned_not_started" },
      eligibility: { eligible: false, reason: "payment_not_completed" },
      counts: {},
      claims: [],
      recentOrders: [],
    });
    assert.ok(actions.some((a) => a.type === "payment_pending"));
  });
});
