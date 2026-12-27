/**
 * What each scheduled job WOULD do right now. Read-only: every query runs in one READ ONLY transaction,
 * which the database itself enforces, so this is safe on Production.
 *   node scripts/scheduledJobsDryRun.js        (ids and counts only, no names or contacts)
 */
const { pool } = require("../src/config/db");
const { decideDeadlineOutcome, getNormalOrderRules, countValidApplicants } = require("../src/services/marketplaceNormalOrderRulesService");
const cycles = require("../src/services/marketplaceMembershipCyclesService");
const { getMarketplaceMembershipPlanById } = require("../src/services/marketplaceMembershipPlansService");
const { getMarketplaceEconomySettings } = require("../src/services/marketplaceEconomySettingsService");

async function membershipReconcile(db, now) {
  const { rows } = await db.query(
    `SELECT m.*, (SELECT cycle_number FROM marketplace_membership_cycles c
                   WHERE c.membership_id = m.id AND c.status = 'active' AND c.ends_at > $1 LIMIT 1) AS live_cycle
       FROM freelancer_marketplace_memberships m
      WHERE m.is_current AND m.status IN ('active', 'cancel_at_period_end', 'suspended') ORDER BY m.id`,
    [now.toISOString()],
  );
  const out = { visited: rows.length, wouldExpire: [], wouldOpenNewCycle: [], unchanged: 0 };
  const plans = new Map();
  for (const m of rows) {
    const planId = Number(m.marketplace_plan_id);
    // eslint-disable-next-line no-await-in-loop
    if (!plans.has(planId)) plans.set(planId, await getMarketplaceMembershipPlanById(planId, db));
    const plan = plans.get(planId);
    const step = cycles.planMembershipReconcile(m, plan, now);
    if (step.expire) out.wouldExpire.push({ membershipId: String(m.id), freelancerId: String(m.freelancer_user_id), endedAt: m.paid_term_ends_at });
    else if (step.dueCycleNumber != null && Number(m.live_cycle) !== step.dueCycleNumber)
      out.wouldOpenNewCycle.push({ membershipId: String(m.id), cycle: step.dueCycleNumber });
    else out.unchanged += 1;
  }
  return out;
}

async function orderDeadlines(db, now) {
  const rules = await getNormalOrderRules(db);
  const { rows } = await db.query(
    `SELECT * FROM orders
      WHERE application_deadline_at IS NOT NULL AND application_deadline_at <= $1
        AND applications_closed_at IS NULL AND is_open_for_pool = TRUE AND order_status = 'open_for_bids'
      ORDER BY id`,
    [now.toISOString()],
  );
  const out = { due: rows.length, byAction: {}, orders: [] };
  for (const o of rows) {
    // eslint-disable-next-line no-await-in-loop
    const applicants = await countValidApplicants(db, o.id);
    const { action, target } = decideDeadlineOutcome(o, applicants, rules);
    out.byAction[action] = (out.byAction[action] || 0) + 1;
    out.orders.push({ orderId: String(o.id), action, applicants, target, deadline: o.application_deadline_at });
  }
  const open = await db.query(
    `SELECT COUNT(*)::int AS open, COUNT(application_deadline_at)::int AS with_deadline FROM orders WHERE order_status = 'open_for_bids'`,
  );
  return { ...out, openBiddingOrders: open.rows[0] };
}

const ONE_ROW = {
  bidGrantExpiry: `SELECT COUNT(*)::int AS grants, COALESCE(SUM(amount_granted - amount_consumed - amount_expired - COALESCE(amount_revoked,0) - COALESCE(amount_reserved,0)),0)::int AS bids
     FROM marketplace_bid_credit_grants WHERE status IN ('active','frozen') AND expires_at <= $1
      AND (amount_granted - amount_consumed - amount_expired - COALESCE(amount_revoked,0) - COALESCE(amount_reserved,0)) > 0`,
  bidDistributionMonths: `SELECT COUNT(*)::int AS open_months, COUNT(*) FILTER (WHERE window_ends_at <= $1)::int AS past_window FROM marketplace_membership_bid_distribution_months WHERE status = 'open'`,
  poolAllocationReturns: `SELECT COUNT(*)::int AS allocations FROM marketplace_bid_distribution_allocations a JOIN marketplace_bid_credit_grants g ON g.id = a.bid_credit_grant_id
     WHERE a.status = 'active' AND (a.expires_at <= $1 OR g.expires_at <= $1 OR g.status IN ('expired','exhausted','revoked'))`,
  bidCollectionRounds: `SELECT COUNT(*) FILTER (WHERE opportunity_type ILIKE '%pantry%')::int AS pantry, COUNT(*) FILTER (WHERE opportunity_type NOT ILIKE '%pantry%')::int AS articles
     FROM opportunity_bid_collection_rounds WHERE bid_collection_status = 'collecting' AND bid_collection_deadline_at <= $1`,
  referralHold: `SELECT COUNT(*)::int AS commissions, COALESCE(SUM(commission_minor - COALESCE(reversed_minor,0)),0)::bigint AS amount_minor FROM referral_commissions WHERE status = 'pending' AND hold_until <= $1`,
  referralPendingAll: `SELECT COUNT(*)::int AS pending FROM referral_commissions WHERE status = 'pending' AND created_at <= $1`,
  institutionalRelease: `SELECT COUNT(*)::int AS due_batches FROM institutional_release_batches b JOIN institutional_order_storages s ON s.id = b.storage_id
     WHERE b.status IN ('SCHEDULED','FAILED','PARTIALLY_RELEASED') AND b.scheduled_release_at <= $1 AND s.status = 'active'`,
  trainingRounds: `SELECT training_orders_enabled, automation_enabled, next_automation_run_at,
       (SELECT COUNT(*)::int FROM fake_order_round_items WHERE status = 'active' AND visible_until > $1) AS visible_items,
       (SELECT COUNT(*)::int FROM fake_order_round_items WHERE status = 'active' AND visible_until <= $1) AS items_to_expire FROM fake_order_settings WHERE id = 1`,
  eliteOfferExpiry: `SELECT COUNT(*)::int AS due_offers FROM elite_direct_offers WHERE status = 'pending' AND expires_at <= $1`,
};

async function runDryRun({ now = new Date(), db = pool } = {}) {
  const client = await db.connect();
  const report = { generatedAt: now.toISOString(), mode: "read_only" };
  const section = async (name, work) => {
    await client.query("SAVEPOINT s");
    try {
      report[name] = await work();
    } catch (err) {
      report[name] = { error: err.message };
    }
    await client.query("ROLLBACK TO SAVEPOINT s");
  };
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    await section("membershipReconcile", () => membershipReconcile(client, now));
    await section("orderDeadlines", () => orderDeadlines(client, now));
    for (const [name, sql] of Object.entries(ONE_ROW)) {
      // eslint-disable-next-line no-await-in-loop
      await section(name, async () => (await client.query(sql, [now.toISOString()])).rows[0]);
    }
    await section("settings", async () => {
      const s = await getMarketplaceEconomySettings(client);
      return Object.fromEntries(Object.entries(s || {}).filter(([k, v]) => /enabled|active/i.test(k) && typeof v === "boolean"));
    });
    return report;
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

module.exports = { runDryRun };

if (require.main === module) {
  runDryRun()
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
