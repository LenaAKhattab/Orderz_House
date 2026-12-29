/**
 * Who may be sent to StudyzHouse training. Separate from account status, qualification and work eligibility.
 * Which sources count is a management decision (STUDYZHOUSE_ENTITLEMENT_SOURCES); by default nobody is entitled.
 * StudyzHouse receives the grant only, never the reason.
 */
const { pool } = require("../config/db");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");

const denied = (reason) => ({ entitled: false, basis: null, reference: null, reason });

/** @returns {Promise<{ entitled: boolean, basis: string|null, reference: string|null, reason: string|null }>} */
async function resolveTrainingEntitlement(freelancerUserId, { config = getStudyzhouseConfig() } = {}) {
  if (config.entitlementSources.length === 0) return denied("policy_not_decided");
  const uid = Number(freelancerUserId);
  const { rows } = await pool.query(
    `SELECT u.is_active, u.email_verified,
            (SELECT p.id FROM training_package_purchases p WHERE p.user_id = u.id AND p.status = 'paid'
              ORDER BY p.paid_at NULLS LAST, p.id LIMIT 1) AS purchase_id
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
