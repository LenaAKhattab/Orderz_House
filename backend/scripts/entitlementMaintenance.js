/**
 * Daily entitlement maintenance. Two steps, in this order:
 *   1. memberships: expire ended marketplace memberships and close their cycles (audited per membership).
 *   2. bid credits: close ended allowance months that no usable membership owns, and expire credits past their
 *      own expiry date. Never grants anything, and never touches orders, articles or Elite offers.
 *   node scripts/entitlementMaintenance.js            read-only preview
 *   node scripts/entitlementMaintenance.js --commit   apply
 * Scheduled by scripts/orderzhouse-entitlement-maintenance-cron.sh. Ids and counts only.
 */
const { pool } = require("../src/config/db");
const { reconcileAllMarketplaceMembershipCycles } = require("../src/services/marketplaceMembershipCyclesService");
const { reconcileEndedBidCredits } = require("../src/services/marketplaceBidCreditDistributionService");
const { runDryRun } = require("./scheduledJobsDryRun");

async function runEntitlementMaintenance({ commit = false, now = new Date(), deps = {} } = {}) {
  const {
    memberships = reconcileAllMarketplaceMembershipCycles,
    bidCredits = reconcileEndedBidCredits,
    preview = runDryRun,
  } = deps;
  if (!commit) {
    const p = await preview({ now });
    return {
      ok: true,
      mode: "preview",
      memberships: p.membershipReconcile,
      endedBidMonths: p.bidDistributionMonths,
      expiredBidGrants: p.bidGrantExpiry,
    };
  }
  const m = await memberships({ now });
  const failed = m.results.filter((r) => !r.ok).map((r) => r.membershipId);
  const out = {
    ok: failed.length === 0,
    mode: "commit",
    memberships: {
      processed: m.processed,
      expired: m.results.filter((r) => r.expired).map((r) => r.membershipId),
      newCycles: m.results.filter((r) => r.created).map((r) => r.membershipId),
      failed,
    },
    bidCredits: null,
  };
  // Allowances depend on the membership state: wait for a clean first step.
  if (out.ok) out.bidCredits = await bidCredits({ now });
  return out;
}

module.exports = { runEntitlementMaintenance };

if (require.main === module) {
  const commit = process.argv.includes("--commit");
  runEntitlementMaintenance({ commit })
    .then((r) => {
      console.log(JSON.stringify(r));
      if (!r.ok) process.exitCode = 2;
    })
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
