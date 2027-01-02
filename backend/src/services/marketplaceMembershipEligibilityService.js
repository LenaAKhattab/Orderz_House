/**
 * Phase E1 — Marketplace Membership eligibility helpers.
 * Verification, training, project value, withdrawal, Starter recycle.
 *
 * Full account verification ("توثيق الحساب") in Orderz House =
 *   active Freelancer
 *   + email_verified, or approved for work by a Super Admin
 *   + subscription activation fee current when fee engine is enabled
 *     (رسوم توثيق الحساب — one-time verification fee)
 */

const { createAppError } = require("../utils/AppError");
const { pool } = require("../config/db");
const { STARTER_WITHDRAWAL, STARTER_EARNINGS_MODE } = require("../constants/marketplaceMembershipPlans");
const {
  isPurchasedPendingStartStatus,
  isPaidMarketplaceMembershipTier,
  isApplicationEligibleStatus,
} = require("../utils/marketplaceMembershipPendingStart");
const { isBenefitUsableStatus } = require("../constants/marketplaceMemberships");
const { assertExternalTraining } = require("./externalTrainingRequirementService");
const { emailAcceptedForWorkSql } = require("./freelancerAdminApprovalService");
const { isTrainingWaived } = require("../utils/freelancerReadinessModel");

async function assertMarketplaceVerificationComplete(client, freelancerUserId) {
  const runner = client || pool;
  const { rows } = await runner.query(
    `SELECT id, role, is_active, ${emailAcceptedForWorkSql("users")} AS email_verified
       FROM users WHERE id = $1`,
    [Number(freelancerUserId)],
  );
  const user = rows[0];
  if (!user || user.role !== "freelancer" || user.is_active !== true) {
    throw createAppError("Freelancer account is not eligible for Marketplace Membership.", 403, {
      exposeToClient: true,
      publicCode: "MEMBERSHIP_FREELANCER_INVALID",
    });
  }
  if (user.email_verified !== true) {
    throw createAppError("Account verification is required before Marketplace Membership activation.", 403, {
      exposeToClient: true,
      publicCode: "MEMBERSHIP_VERIFICATION_REQUIRED",
      meta: { missing: "email_verified" },
    });
  }

  // Canonical product "توثيق الحساب" fee (subscription activation fee).
  // Fail closed if fee status cannot be resolved (missing schema / settings failure).
  let feeStatus;
  try {
    const { getActivationFeeStatus } = require("./subscriptionActivationFeeService");
    feeStatus = await getActivationFeeStatus(freelancerUserId, runner);
  } catch (feeErr) {
    throw createAppError(
      "Account verification fee status could not be confirmed. Membership activation is blocked.",
      503,
      {
        exposeToClient: true,
        publicCode: "MEMBERSHIP_VERIFICATION_FEE_UNAVAILABLE",
        meta: { cause: feeErr?.code || feeErr?.message || "fee_status_failed" },
        cause: feeErr,
      },
    );
  }
  if (feeStatus?.enabled && feeStatus.needsPayment) {
    throw createAppError(
      "Full account verification fee must be paid before Marketplace Membership activation.",
      403,
      {
        exposeToClient: true,
        publicCode: "MEMBERSHIP_VERIFICATION_FEE_REQUIRED",
        meta: {
          missing: "activation_fee",
          amountJod: feeStatus.amountJod,
          needsPayment: true,
        },
      },
    );
  }

  return { user, feeStatus };
}

/**
 * Training gate before a paid activation. StudyzHouse is the only source of a qualification;
 * a protected cohort and a Super Admin approval do not need one.
 * Closed while the rule is off, so nobody is activated without a decision about training.
 */
async function assertPaidTrainingComplete(client, freelancerUserId) {
  const external = await assertExternalTraining(freelancerUserId, client);
  if (!external.applies && !isTrainingWaived(external.reason)) {
    throw createAppError("Paid membership activation needs the professional training to be available.", 409, {
      exposeToClient: true,
      publicCode: "MEMBERSHIP_TRAINING_NOT_CONFIGURED",
    });
  }
  return { completedAt: external.qualifiedAt || null, source: external.applies ? "studyzhouse" : external.reason };
}

function evaluateProjectValueEligibility(plan, projectValueJod) {
  const value = Number(projectValueJod);
  if (!Number.isFinite(value)) {
    return { eligible: false, reason: "INVALID_PROJECT_VALUE" };
  }
  const min = plan.projectMinValueJod != null ? Number(plan.projectMinValueJod) : 1;
  if (value < min) {
    return { eligible: false, reason: "BELOW_MIN", min, max: plan.maxRealOrderValueJod };
  }
  if (plan.unlimitedRealOrderValue) {
    return { eligible: true, reason: null, min, max: null };
  }
  const max = plan.maxRealOrderValueJod != null ? Number(plan.maxRealOrderValueJod) : null;
  if (max != null && value > max) {
    return { eligible: false, reason: "ABOVE_MAX", min, max };
  }
  return { eligible: true, reason: null, min, max };
}

function assertProjectValueEligible(plan, projectValueJod) {
  const out = evaluateProjectValueEligibility(plan, projectValueJod);
  if (!out.eligible) {
    throw createAppError("This project value is outside your Marketplace Membership eligibility.", 403, {
      exposeToClient: true,
      publicCode: "MEMBERSHIP_PROJECT_VALUE_BLOCKED",
      meta: out,
    });
  }
  return out;
}

function evaluateMembershipWithdrawalEligibility(plan) {
  if (!plan) {
    return {
      allowed: false,
      reason: "NO_ACTIVE_MEMBERSHIP",
      starterWithdrawal: STARTER_WITHDRAWAL,
      starterEarningsMode: null,
    };
  }
  const tier = String(plan.tierCode || "").toLowerCase();
  const withdrawalEnabled = plan.withdrawalEnabled !== false && tier !== "starter";
  if (!withdrawalEnabled) {
    return {
      allowed: false,
      reason: "STARTER_WITHDRAWAL_BLOCKED",
      starterWithdrawal: STARTER_WITHDRAWAL,
      starterEarningsMode: plan.starterEarningsMode || STARTER_EARNINGS_MODE,
    };
  }
  return {
    allowed: true,
    reason: null,
    starterWithdrawal: STARTER_WITHDRAWAL,
    starterEarningsMode: plan.starterEarningsMode || "standard",
  };
}

async function assertStarterNotAlreadyConsumed(client, freelancerUserId) {
  const runner = client || pool;
  const { rows } = await runner.query(
    `SELECT m.id
       FROM freelancer_marketplace_memberships m
       JOIN marketplace_membership_plans p ON p.id = m.marketplace_plan_id
      WHERE m.freelancer_user_id = $1
        AND p.tier_code = 'starter'
      LIMIT 1`,
    [Number(freelancerUserId)],
  );
  if (rows[0]) {
    throw createAppError("Starter membership entitlement was already used and cannot be recycled.", 409, {
      exposeToClient: true,
      publicCode: "STARTER_ENTITLEMENT_ALREADY_USED",
    });
  }
}

/** Gates for applying, bidding and claiming: verified account, and StudyzHouse training where it applies. */
async function assertMarketplaceApplyGates(client, freelancerUserId) {
  await assertMarketplaceVerificationComplete(client, freelancerUserId);
  const external = await assertExternalTraining(freelancerUserId, client);
  return { verificationOk: true, trainingRequired: external.applies, trainingOk: true };
}

/**
 * Whether a membership status may apply (entitlement only — gates checked separately).
 */
function membershipStatusAllowsApplication(status) {
  return isApplicationEligibleStatus(status);
}

/**
 * Snapshot helper: canApply requires application-eligible status + gates.
 * Pure evaluation when gate results are provided; otherwise returns null canApply.
 */
function evaluatePendingStartApplyCapability({
  membershipStatus,
  verificationComplete = null,
  trainingComplete = null,
  tierCode = null,
} = {}) {
  const status = String(membershipStatus || "");
  const termStarted = isBenefitUsableStatus(status);
  const entitled = isApplicationEligibleStatus(status);
  const needsTraining =
    isPurchasedPendingStartStatus(status) || isPaidMarketplaceMembershipTier(tierCode);

  let canApply = null;
  if (verificationComplete != null && (!needsTraining || trainingComplete != null)) {
    canApply =
      entitled &&
      verificationComplete === true &&
      (needsTraining ? trainingComplete === true : true);
  }

  return {
    entitled,
    termStarted,
    needsTraining,
    canApply,
    status,
  };
}

module.exports = {
  assertMarketplaceVerificationComplete,
  assertPaidTrainingComplete,
  assertMarketplaceApplyGates,
  membershipStatusAllowsApplication,
  evaluatePendingStartApplyCapability,
  evaluateProjectValueEligibility,
  assertProjectValueEligible,
  evaluateMembershipWithdrawalEligibility,
  assertStarterNotAlreadyConsumed,
};
