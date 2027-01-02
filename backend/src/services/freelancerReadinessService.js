/**
 * Readiness projection for one freelancer. Reuses the live services and gates; decides nothing itself.
 */
const { pool } = require("../config/db");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { buildReadinessProjection } = require("../utils/freelancerReadinessModel");
const externalTraining = require("./externalTrainingRequirementService");
const { emailAcceptedForWorkSql } = require("./freelancerAdminApprovalService");
const { resolveTrainingEntitlement } = require("./trainingEntitlementService");

const NO_RECORDS = Object.freeze({ link: null, snapshot: null, cohort: null, adminApproval: null });

/** The projection must keep working where migration 224 is not applied yet. */
async function loadRecordsIfPresent(freelancerUserId) {
  try {
    return await externalTraining.loadExternalTrainingRecords(freelancerUserId);
  } catch (err) {
    if (err?.code === "42P01") return NO_RECORDS;
    throw err;
  }
}

/** Same checks, in the same order, as orderAuthorizationService before an order is chosen. */
async function evaluateLiveOrderGate(freelancerUserId, membership, { recordAcceptance = true } = {}) {
  const { canFreelancerTakeOrders } = require("./subscriptionsService");
  const { assertMarketplaceApplyGates } = require("./marketplaceMembershipEligibilityService");
  const base = await canFreelancerTakeOrders(String(freelancerUserId));
  if (!base.eligible) return { eligible: false, reason: base.reason || "not_eligible" };
  try {
    if (membership) await assertMarketplaceApplyGates(null, freelancerUserId, { membership });
    else await externalTraining.assertExternalTraining(freelancerUserId);
  } catch (err) {
    if (!err.publicCode) throw err;
    return { eligible: false, reason: err.publicCode };
  }
  if (recordAcceptance) await externalTraining.noteWorkAccepted(freelancerUserId);
  return { eligible: true, reason: null };
}

async function getFreelancerReadiness(freelancerUserId, { now = new Date(), recordAcceptance = true } = {}) {
  const uid = Number(freelancerUserId);
  const config = getStudyzhouseConfig();
  const { getCurrentSubscriptionForFreelancer } = require("./subscriptionsService");
  const { getCanonicalIdentityState } = require("./freelancerIdentityGate");
  const { resolveCurrentMarketplaceMembershipForFreelancer } = require("./marketplaceMembershipsService");
  const { getEffectiveFreelancerRestrictions } = require("./freelancerAccountRestrictionsService");

  const [userResult, identity, subscription, membership, records, restrictions, planResult, entitlement] = await Promise.all([
    pool.query(
      `SELECT u.first_name, u.family_name, u.email_verified, u.is_active, ${emailAcceptedForWorkSql("u")} AS email_accepted
         FROM users u WHERE u.id = $1`,
      [uid],
    ),
    getCanonicalIdentityState(uid),
    getCurrentSubscriptionForFreelancer(uid),
    resolveCurrentMarketplaceMembershipForFreelancer(uid, { now }),
    loadRecordsIfPresent(uid),
    getEffectiveFreelancerRestrictions(uid),
    pool.query(
      `SELECT p.title_en FROM freelancer_subscriptions fs JOIN plans p ON p.id = fs.plan_id
        WHERE fs.freelancer_user_id = $1 AND fs.is_current LIMIT 1`,
      [uid],
    ),
    resolveTrainingEntitlement(uid, { config }),
  ]);
  const row = userResult.rows[0];
  if (!row) return null;
  const user = {
    firstName: row.first_name,
    familyName: row.family_name,
    emailVerified: row.email_verified === true,
    emailAdminApproved: row.email_verified !== true && row.email_accepted === true,
    isActive: row.is_active === true,
  };
  const { training, requirement } = externalTraining.evaluateRecords(records, config, {
    entitlement,
    now,
  });
  const gate = await evaluateLiveOrderGate(uid, membership, { recordAcceptance });

  const projection = buildReadinessProjection({
    user,
    identity,
    subscription: subscription && {
      paymentStatus: subscription.paymentStatus,
      activationStatus: subscription.activationStatus,
      status: subscription.status,
      planTitle: subscription.plan?.title || null,
      planTitleEn: planResult.rows[0]?.title_en || null,
    },
    membership: membership && {
      status: membership.status,
      tierCode: membership.plan?.tierCode || null,
      paidTermStartsAt: membership.paidTermStartsAt,
      paidTermEndsAt: membership.paidTermEndsAt,
    },
    gate,
    requirement,
    training,
    entitlement,
    restrictionScopes: restrictions.effectiveScopes,
  });
  return {
    ...projection,
    generatedAt: now.toISOString(),
    features: { training: config.trainingOpen || Boolean(records.link), legacyCoursesRetired: true },
  };
}

/** Just the training status, so a waiting page can tell in one query whether anything changed. */
async function getTrainingStatus(freelancerUserId) {
  const config = getStudyzhouseConfig();
  const records = await loadRecordsIfPresent(freelancerUserId);
  const entitlement = records.link ? null : await resolveTrainingEntitlement(freelancerUserId, { config });
  return externalTraining.evaluateRecords(records, config, { entitlement }).training.status;
}

module.exports = { getFreelancerReadiness, getTrainingStatus, evaluateLiveOrderGate };
