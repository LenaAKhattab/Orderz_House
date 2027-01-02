/**
 * Who may be sent to StudyzHouse training. Separate from account status, qualification and work eligibility.
 * Which sources count is a management decision (STUDYZHOUSE_ENTITLEMENT_SOURCES); by default nobody is entitled.
 * StudyzHouse receives the grant only, never the reason.
 */
const { pool } = require("../config/db");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { emailAcceptedForWorkSql } = require("./freelancerAdminApprovalService");

const denied = (reason) => ({ entitled: false, basis: null, reference: null, reason });

/** @returns {Promise<{ entitled: boolean, basis: string|null, reference: string|null, reason: string|null }>} */
async function resolveTrainingEntitlement(freelancerUserId, { config = getStudyzhouseConfig() } = {}) {
  if (config.entitlementSources.length === 0) return denied("policy_not_decided");
  const uid = Number(freelancerUserId);
  const { rows } = await pool.query(
    `SELECT u.is_active, ${emailAcceptedForWorkSql("u")} AS email_verified,
            (SELECT p.id FROM training_package_purchases p WHERE p.user_id = u.id AND p.status = 'paid'
              ORDER BY p.paid_at NULLS LAST, p.id LIMIT 1) AS purchase_id,
            (SELECT m.id FROM freelancer_marketplace_memberships m
               JOIN marketplace_membership_plans mp ON mp.id = m.marketplace_plan_id
              WHERE m.freelancer_user_id = u.id AND m.is_current AND mp.tier_code <> 'starter'
                AND (m.status = 'purchased_pending_start'
                     OR (m.status IN ('active', 'cancel_at_period_end') AND m.paid_term_ends_at > NOW()))
              LIMIT 1) AS paid_membership_id
       FROM users u WHERE u.id = $1 AND u.role = 'freelancer'`,
    [uid],
  );
  const user = rows[0];
  if (!user || user.is_active !== true) return denied("account_inactive");
  if (user.email_verified !== true) return denied("email_not_verified");
  // A paid purchase is honoured on its own: no second payment and no other condition.
  if (config.entitlementSources.includes("training_purchase") && user.purchase_id) {
    return { entitled: true, basis: "training_purchase", reference: String(user.purchase_id), reason: null };
  }
  if (config.entitlementSources.includes("valid_package")) {
    // Paid for, including a term still waiting for the first real order. Work keeps its own identity and approval gates.
    if (user.paid_membership_id) {
      return { entitled: true, basis: "paid_membership", reference: String(user.paid_membership_id), reason: null };
    }
    const { getCanonicalIdentityState } = require("./freelancerIdentityGate");
    const { getValidPackage } = require("./subscriptionsService");
    if (!(await getCanonicalIdentityState(uid)).verified) return denied("identity_not_verified");
    const current = await getValidPackage(uid);
    if (current) return { entitled: true, basis: "valid_package", reference: String(current.id), reason: null };
    return denied("package_required");
  }
  return denied("no_entitlement");
}

module.exports = { resolveTrainingEntitlement };
