/**
 * Readiness state model (pure). One server-side description of where a freelancer stands.
 * Training never stands in for identity, payment or company approval, and none of them stands in for
 * training. `orderEligibility` is the decision of the live gates, passed in; it is never derived here.
 * State model: docs/integrations/studyzhouse/READINESS_STATE_MODEL.md
 */

const PATHS = Object.freeze({
  profile: "/dashboard/freelancer/settings",
  identity: "/dashboard/freelancer/activate-account",
  packages: "/dashboard/freelancer/plans",
  orders: "/dashboard/freelancer/orders",
});

const PROTECTIVE_COHORTS = Object.freeze(["grandfathered_eligible", "paid_pending_start"]);

/** Training is not asked of this person, by a decision of the company: a protected cohort or a Super Admin approval. */
const isTrainingWaived = (reason) => reason === "admin_approved" || String(reason || "").startsWith("cohort_");

/** A first right to work needs a state verified within this window. */
const FRESH_HOURS = 24;

const QUALIFICATION_STATES = Object.freeze({
  REVOKED: "revoked",
  NOT_CONFIGURED: "track_unavailable",
  QUALIFIED: "qualified",
});
const ASSESSMENT_STATES = Object.freeze({
  NOT_CONFIGURED: "track_unavailable",
  AVAILABLE: "assessment_ready",
  IN_PROGRESS: "assessment_in_progress",
  FAILED: "assessment_failed",
  ATTEMPTS_EXHAUSTED: "assessment_cooldown",
  PASSED: "result_processing",
});

function linkingState(link, now) {
  if (link.status === "ENDING") return "link_ending";
  if (link.status === "AWAITING_OH_CONFIRMATION" && new Date(link.candidateExpiresAt) > now) return "link_confirm";
  return link.status === "PENDING" && link.grantOpen ? "link_pending" : "link_expired";
}

function progressState(snapshot) {
  if (!snapshot || snapshot.enrollmentStatus === "NONE") return "linked";
  if (QUALIFICATION_STATES[snapshot.qualificationStatus]) return QUALIFICATION_STATES[snapshot.qualificationStatus];
  if (ASSESSMENT_STATES[snapshot.finalAssessmentStatus]) return ASSESSMENT_STATES[snapshot.finalAssessmentStatus];
  if (snapshot.qualificationStatus === "REVISION_REQUIRED") return "tasks_revision";
  if (snapshot.completedRequiredLessons < snapshot.requiredLessons) return "lessons_in_progress";
  if (snapshot.passedRequiredTasks < snapshot.requiredTasks) return "tasks_in_progress";
  return "result_processing";
}

/** Local view of the last accepted StudyzHouse state. Unknown is never "qualified". */
function describeTraining({ trainingOpen, entitlement, link, snapshot, now = new Date() }) {
  const base = {
    status: "unavailable",
    qualified: false,
    linkStatus: link?.status || "NONE",
    linkReference: link?.reference || null,
    candidate: null,
    continueUrl: null,
    enrollmentStatus: null,
    progress: null,
    finalAssessment: null,
    qualifiedAt: null,
    lastSyncedAt: null,
    syncDelayed: false,
    verifiedForWork: false,
  };
  if (!link) {
    if (!trainingOpen) return base;
    return { ...base, status: entitlement?.entitled ? "not_linked" : "not_entitled" };
  }
  if (link.status !== "ACTIVE") {
    const status = linkingState(link, now);
    return {
      ...base,
      status,
      candidate: status === "link_confirm" ? { id: link.candidateId, expiresAt: link.candidateExpiresAt } : null,
    };
  }

  const status = progressState(snapshot);
  const qualified = status === "qualified";
  const verifiedMs = link.lastVerifiedAt ? new Date(link.lastVerifiedAt).getTime() : 0;
  const recent = now.getTime() - verifiedMs <= FRESH_HOURS * 60 * 60 * 1000;
  return {
    ...base,
    status,
    qualified,
    continueUrl: link.continueUrl || null,
    enrollmentStatus: snapshot?.enrollmentStatus || null,
    progress: snapshot
      ? {
          requiredLessons: snapshot.requiredLessons,
          completedRequiredLessons: snapshot.completedRequiredLessons,
          requiredTasks: snapshot.requiredTasks,
          passedRequiredTasks: snapshot.passedRequiredTasks,
        }
      : null,
    finalAssessment: snapshot?.finalAssessmentStatus || null,
    qualifiedAt: qualified ? snapshot.qualifiedAt : null,
    lastSyncedAt: link.lastVerifiedAt || null,
    // Shown as "last known"; an outage changes nothing for someone already accepted for work.
    syncDelayed: Boolean(link.lastSyncErrorCode) || (Boolean(snapshot) && !recent),
    verifiedForWork: qualified && (Boolean(link.workAcceptedAt) || recent),
  };
}

/**
 * Does training apply to this person, and is it met? Only an approved, named cohort or a Super Admin approval of this
 * person lifts it: a registration date alone never does. An approval is reported as "does not apply", not as qualified:
 * installed apps hold work back while training is required and StudyzHouse has not reported "qualified".
 */
function decideTrainingRequirement({ enforcementActive, cohort, adminApproval, training }) {
  if (!enforcementActive) return { applies: false, satisfied: true, reason: "enforcement_disabled" };
  if (cohort?.status === "approved" && PROTECTIVE_COHORTS.includes(cohort.code)) {
    return { applies: false, satisfied: true, reason: `cohort_${cohort.code}` };
  }
  if (training?.qualified === true && training.verifiedForWork) return { applies: true, satisfied: true, reason: "qualified" };
  if (adminApproval) return { applies: false, satisfied: true, reason: "admin_approved" };
  return { applies: true, satisfied: false, reason: training?.qualified === true ? "verification_stale" : training?.status || "unknown" };
}

const TRAINING_STAGES = Object.freeze({
  unavailable: ["not_available", null],
  not_entitled: ["not_available", null],
  not_linked: ["action_required", "start_training"],
  link_pending: ["action_required", "confirm_training_account"],
  link_confirm: ["action_required", "enter_confirmation_code"],
  link_expired: ["action_required", "restart_linking"],
  link_ending: ["waiting", null],
  linked: ["in_progress", "continue_training"],
  track_unavailable: ["not_available", null],
  lessons_in_progress: ["in_progress", "continue_lessons"],
  tasks_in_progress: ["in_progress", "continue_tasks"],
  tasks_revision: ["action_required", "review_tasks"],
  assessment_ready: ["action_required", "take_final_assessment"],
  assessment_in_progress: ["in_progress", "take_final_assessment"],
  assessment_failed: ["action_required", "review_assessment_result"],
  assessment_cooldown: ["waiting", null],
  result_processing: ["waiting", "refresh_training"],
  revoked: ["blocked", "contact_support"],
  qualified: ["complete", null],
});

/** The three parts of the training stage, from the same status. Nothing is shown as done unless StudyzHouse said so. */
function trainingSteps(training) {
  const { status, progress } = training;
  if (training.qualified) return ["link", "lessons_tasks", "assessment"].map((key) => ({ key, status: "complete" }));
  const linked = training.linkStatus === "ACTIVE";
  const linking = ["link_pending", "link_confirm", "link_expired"].includes(status);
  const workDone =
    Boolean(progress) &&
    progress.requiredLessons + progress.requiredTasks > 0 &&
    progress.completedRequiredLessons >= progress.requiredLessons &&
    progress.passedRequiredTasks >= progress.requiredTasks;
  return [
    { key: "link", status: linked ? "complete" : linking ? "in_progress" : status === "not_linked" ? "action_required" : "locked" },
    { key: "lessons_tasks", status: !linked ? "locked" : workDone ? "complete" : "in_progress" },
    { key: "assessment", status: linked && workDone ? TRAINING_STAGES[status]?.[0] || "locked" : "locked" },
  ];
}

/** An approved protected cohort is shown as exempt, never as trained. A Super Admin approval completes the step. */
function trainingStageStatus({ stage, training, requirement }) {
  if (requirement.reason === "admin_approved") return "complete";
  if (requirement.applies) return training.status === "not_entitled" ? "locked" : stage;
  const exempt = String(requirement.reason || "").startsWith("cohort_");
  return exempt && training.linkStatus !== "ACTIVE" ? "exempt" : stage;
}

/** Reasons returned by the live order gates → blocker shown to the freelancer. */
const GATE_BLOCKERS = Object.freeze({
  no_subscription: ["package_missing", "choose_package", PATHS.packages],
  payment_not_completed: ["payment_incomplete", "complete_payment", PATHS.packages],
  account_hold_payment_failed: ["payment_hold", "complete_payment", PATHS.packages],
  activation_fee_unpaid: ["activation_fee_unpaid", "complete_payment", PATHS.packages],
  MEMBERSHIP_VERIFICATION_FEE_REQUIRED: ["activation_fee_unpaid", "complete_payment", PATHS.packages],
  company_activation_pending: ["company_approval_pending", null, null],
  identity_not_verified: ["identity_not_verified", "verify_identity", PATHS.identity],
  expired: ["package_expired", "choose_package", PATHS.packages],
  status_cancelled: ["package_expired", "choose_package", PATHS.packages],
  status_inactive: ["package_expired", "choose_package", PATHS.packages],
  MEMBERSHIP_VERIFICATION_REQUIRED: ["email_not_verified", "verify_email", PATHS.profile],
  MEMBERSHIP_TRAINING_REQUIRED: ["training_required", "continue_training", null],
  TRAINING_STATUS_UNAVAILABLE: ["training_status_unavailable", "refresh_training", null],
});

function describeMembership(membership) {
  if (!membership) return { status: "none", tierCode: null, countdown: "none", startsOn: null, endsAt: null };
  const common = { status: membership.status, tierCode: membership.tierCode || null };
  if (membership.status === "purchased_pending_start") {
    return { ...common, countdown: "waiting_first_order", startsOn: "first_qualifying_order", endsAt: null };
  }
  if (membership.status === "starter_pending_start") {
    return { ...common, countdown: "waiting_trial_start", startsOn: "trial_start", endsAt: null };
  }
  const running = ["active", "cancel_at_period_end"].includes(membership.status) && Boolean(membership.paidTermStartsAt);
  return { ...common, countdown: running ? "running" : "not_running", startsOn: null, endsAt: membership.paidTermEndsAt || null };
}

/**
 * @param {object} facts
 * @param {{ firstName, familyName, emailVerified, emailAdminApproved, isActive }} facts.user
 * @param {{ verified: boolean, status: string, source?: string, recaptureRequired?: boolean }} facts.identity
 * @param {{ paymentStatus, activationStatus, status, planTitle, planTitleEn }|null} facts.subscription
 * @param {object|null} facts.membership
 * @param {{ eligible: boolean, reason: string|null }} facts.gate  result of the live order gates
 * @param {{ applies, satisfied, reason }} facts.requirement
 * @param {object} facts.training  describeTraining()
 * @param {{ entitled, basis, reason }} facts.entitlement  the right to training, apart from everything else
 * @param {string[]} facts.restrictionScopes
 */
function buildReadinessProjection(facts) {
  const { user, identity, subscription, membership, gate, requirement, training, entitlement, restrictionScopes = [] } = facts;
  const filled = (v) => Boolean(String(v || "").trim());
  const profileDone = filled(user.firstName) && filled(user.familyName);
  const emailDone = user.emailVerified === true || user.emailAdminApproved === true;
  const trainingApproved = requirement.reason === "admin_approved";
  // Says who completed the step when it was not the freelancer's own evidence.
  const byAdmin = (yes) => (yes ? { source: "admin" } : {});
  const payment = String(subscription?.paymentStatus || "").toLowerCase();
  const activation = String(subscription?.activationStatus || "").toLowerCase();

  const identityStage = identity.verified
    ? "complete"
    : identity.status === "pending_review"
      ? "waiting"
      : "action_required";
  const packageStage = !subscription
    ? "action_required"
    : ["failed", "cancelled"].includes(payment) || ["expired", "package_expired"].includes(gate.reason)
      ? "action_required"
      : "complete";
  const companyStage =
    activation === "company_approved" ? "complete" : activation === "company_rejected" ? "blocked" : "waiting";
  const [trainingStage, stageAction] = TRAINING_STAGES[training.status] || TRAINING_STAGES.unavailable;
  // Someone already approved is not asked to start; a linked learner can still continue.
  const trainingAction = trainingApproved && training.linkStatus !== "ACTIVE" ? null : stageAction;

  const stages = [
    { key: "account", status: profileDone && emailDone ? "complete" : "action_required", ...byAdmin(profileDone && user.emailAdminApproved) },
    { key: "identity", status: identityStage, ...byAdmin(identity.verified && identity.source === "manual_admin") },
    { key: "package", status: packageStage },
    { key: "company_activation", status: companyStage },
    {
      key: "training",
      status: trainingStageStatus({ stage: trainingStage, training, requirement }),
      required: requirement.applies || trainingApproved,
      steps: requirement.applies || training.linkStatus === "ACTIVE" ? trainingSteps(training) : [],
      ...byAdmin(trainingApproved),
    },
    { key: "orders", status: gate.eligible ? "complete" : "locked" },
  ];

  const blockers = [];
  const add = (code, stage, action, target, blocksOrders = true) => {
    if (!blockers.some((b) => b.code === code)) blockers.push({ code, stage, action, target, blocksOrders });
  };
  if (user.isActive === false) add("account_inactive", "account", "contact_support", null);
  // The live gates do not check names, so a missing name is a to-do, not a block.
  if (!profileDone) add("profile_incomplete", "account", "complete_profile", PATHS.profile, false);
  if (!emailDone) add("email_not_verified", "account", "verify_email", PATHS.profile, !gate.eligible);
  if (identityStage === "action_required") {
    const code = identity.recaptureRequired
      ? "identity_recapture_required"
      : identity.status === "rejected"
        ? "identity_rejected"
        : "identity_not_verified";
    add(code, "identity", "verify_identity", PATHS.identity);
  } else if (identityStage === "waiting") {
    add("identity_under_review", "identity", null, null);
  }
  if (activation === "company_rejected") add("company_approval_rejected", "company_activation", "contact_support", null);
  if (!gate.eligible && gate.reason) {
    const [code, action, target] = GATE_BLOCKERS[gate.reason] || ["not_eligible", "contact_support", null];
    const covered =
      (code === "identity_not_verified" && blockers.some((b) => b.stage === "identity")) ||
      (code === "company_approval_pending" && activation === "company_rejected");
    if (!covered) add(code, stageForBlocker(code), action, target);
  }
  if (requirement.applies && !requirement.satisfied) {
    const stale = requirement.reason === "verification_stale";
    const blocker = { code: stale ? "training_verification_stale" : "training_required", action: stale ? "refresh_training" : trainingAction };
    const existing = blockers.find((b) => b.code === "training_required");
    if (existing) Object.assign(existing, blocker);
    else add(blocker.code, "training", blocker.action, null);
  }
  if (restrictionScopes.length > 0) add("account_restricted", "orders", "contact_support", null, false);

  // The steps stay until every one that applies is done. The first real order is not one of them.
  const onboarded = stages.every((s) => (s.key === "training" ? !s.required || requirement.satisfied : s.status === "complete"));

  return {
    version: 1,
    phase: onboarded ? "operational" : "journey",
    stages,
    blockers,
    nextAction: pickNextAction({ blockers, gate, requirement, trainingAction: trainingApproved ? null : trainingAction, trainingStage }),
    identity: { verified: identity.verified, status: identity.status, recaptureRequired: Boolean(identity.recaptureRequired) },
    package: {
      planTitle: subscription?.planTitle || null,
      planTitleEn: subscription?.planTitleEn || null,
      paymentStatus: subscription?.paymentStatus || null,
      companyActivation: subscription?.activationStatus || null,
    },
    training: {
      ...training,
      required: requirement.applies,
      requirementReason: requirement.reason,
      // Offered in the training card even when another step comes first, or when training is optional.
      action: trainingStage === "blocked" ? null : trainingAction,
    },
    trainingEntitlement: { entitled: entitlement?.entitled === true, basis: entitlement?.basis || null, reason: entitlement?.reason || null },
    restrictions: { active: restrictionScopes.length > 0, scopes: restrictionScopes },
    membership: describeMembership(membership),
    orderEligibility: { eligible: gate.eligible, reason: gate.eligible ? null : gate.reason },
  };
}

function stageForBlocker(code) {
  if (code.startsWith("identity")) return "identity";
  if (code.startsWith("company")) return "company_activation";
  if (code.startsWith("training")) return "training";
  if (code.startsWith("email")) return "account";
  if (code === "not_eligible") return "orders";
  return "package";
}

/** The first thing the freelancer can do now; while only waiting remains, offer optional training. */
function pickNextAction({ blockers, gate, requirement, trainingAction, trainingStage }) {
  const actionable = blockers.find((b) => b.action && b.action !== "contact_support" && (b.blocksOrders || !gate.eligible || b.stage === "account"));
  if (actionable) return { code: actionable.action, stage: actionable.stage, target: actionable.target };
  const support = blockers.find((b) => b.action === "contact_support" && b.blocksOrders);
  if (support) return { code: "contact_support", stage: support.stage, target: null };
  const canTrain = trainingAction && trainingStage !== "blocked";
  if (!gate.eligible && canTrain) return { code: trainingAction, stage: "training", target: null };
  if (gate.eligible && (!requirement.applies || requirement.satisfied)) {
    return { code: "browse_orders", stage: "orders", target: PATHS.orders };
  }
  const stage = blockers[0]?.stage || "company_activation";
  return { code: stage === "training" ? "wait_for_training" : "wait_for_review", stage, target: null };
}

/** Shadow comparison of today's decision with the one external training would give. */
function compareShadowDecision({ currentlyEligible, trainingQualified, protectedByCohort }) {
  if (!currentlyEligible) return trainingQualified ? "qualified_but_blocked_elsewhere" : "not_eligible_either_way";
  if (trainingQualified) return "same_eligible";
  return protectedByCohort ? "protected_by_cohort" : "would_be_blocked";
}

/** Primary cohort for planning. Only the first two carry protection, and only after owner approval. */
function classifyMigrationCohort({ eligibleNow, membershipStatus, activationStatus }) {
  if (membershipStatus === "purchased_pending_start") return "paid_pending_start";
  if (eligibleNow) return "grandfathered_eligible";
  if (activationStatus === "company_approved") return "approved_not_eligible";
  if (membershipStatus === "starter_pending_start") return "starter_pending_not_approved";
  return "no_acquired_right";
}

module.exports = {
  PROTECTIVE_COHORTS,
  FRESH_HOURS,
  isTrainingWaived,
  describeTraining,
  decideTrainingRequirement,
  describeMembership,
  buildReadinessProjection,
  compareShadowDecision,
  classifyMigrationCohort,
};
