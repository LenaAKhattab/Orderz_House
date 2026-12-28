/**
 * Readiness projection for one freelancer. Reuses the live services and gates; decides nothing itself.
 */
const { pool } = require("../config/db");
const { getStudyzhouseConfig, isSafeBaseUrl } = require("../config/studyzhouseIntegration");
const { buildReadinessProjection } = require("../utils/freelancerReadinessModel");
const externalTraining = require("./externalTrainingRequirementService");
const { resolveTrainingEntitlement } = require("./studyzhouseAccountLinkService");

const NO_RECORDS = Object.freeze({ userCreatedAt: null, link: null, snapshots: [], cohort: null });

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
async function evaluateLiveOrderGate(freelancerUserId, membership) {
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
  return { eligible: true, reason: null };
}

async function getFreelancerReadiness(freelancerUserId, { now = new Date() } = {}) {
  const uid = Number(freelancerUserId);
  const config = getStudyzhouseConfig();
  const { getCurrentSubscriptionForFreelancer } = require("./subscriptionsService");
  const { getCanonicalIdentityState } = require("./freelancerIdentityGate");
  const { resolveCurrentMarketplaceMembershipForFreelancer } = require("./marketplaceMembershipsService");
  const { getEffectiveFreelancerRestrictions } = require("./freelancerAccountRestrictionsService");

  const [userResult, identity, subscription, membership, records, restrictions, planResult] = await Promise.all([
    pool.query(`SELECT first_name, family_name, email_verified, is_active FROM users WHERE id = $1`, [uid]),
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
  ]);
  const row = userResult.rows[0];
  if (!row) return null;
  const user = {
    firstName: row.first_name,
    familyName: row.family_name,
    emailVerified: row.email_verified === true,
    isActive: row.is_active === true,
  };
  const { training, requirement } = externalTraining.evaluateRecords(records, config, {
    entitlement: resolveTrainingEntitlement(user, config),
    now,
  });
  const gate = await evaluateLiveOrderGate(uid, membership);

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
    restrictionScopes: restrictions.effectiveScopes,
  });
  return {
    ...projection,
    training: {
      ...projection.training,
      offeredCourseId: config.integrationEnabled ? config.coursePolicies[0]?.courseId || null : null,
      learnerUrl: config.integrationEnabled && isSafeBaseUrl(config.learnerUrl) ? config.learnerUrl : null,
    },
    generatedAt: now.toISOString(),
    features: { training: config.integrationEnabled, legacyCoursesRetired: config.legacyCoursesRetired },
  };
}

module.exports = { getFreelancerReadiness, evaluateLiveOrderGate };
