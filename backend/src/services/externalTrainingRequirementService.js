/**
 * Single training gate for new work.
 * With enforcement off (the default) it answers without touching the database, so every existing gate behaves
 * exactly as before. It only reads local rows; it never calls StudyzHouse.
 *
 * New work means bidding, claiming, articles, pantry, Starter, activation, assignment by staff, WhatsApp, offers and
 * partners, and being selected. Work already assigned, its delivery and its settlement never come here.
 */
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { describeTraining, decideTrainingRequirement, FRESH_HOURS } = require("../utils/freelancerReadinessModel");

/** Installed apps without a training screen show this text, so it says where to go. */
const TRAINING_REQUIRED_MESSAGE = "أكمل التدريب المهني أولاً من حسابك على orderzhouse.com ثم قدّم على الطلبات.";
const MISSING_SCHEMA = new Set(["42P01", "42703"]);
const DISABLED = Object.freeze({ applies: false, satisfied: true, reason: "enforcement_disabled" });
const enforcementActive = (config, now = new Date()) =>
  Boolean(config.enforcementEnabled && config.enforcementStartsAt && config.enforcementStartsAt <= now);

/** One round trip. Ended links are history and never count. */
async function loadExternalTrainingRecords(freelancerUserId, client = null) {
  const { rows } = await (client || pool).query(
    `SELECT l.status, l.candidate_id, l.candidate_expires_at, l.continue_url, l.work_accepted_at, l.last_verified_at,
            l.last_sync_error_code, l.link_id, l.course_id,
            EXISTS (SELECT 1 FROM studyzhouse_activation_grants g
                     WHERE g.link_id = l.link_id AND g.status = 'ISSUED' AND g.expires_at > NOW()) AS grant_open,
            s.revision, s.enrollment_status, s.required_lessons, s.completed_required_lessons, s.required_tasks,
            s.passed_required_tasks, s.final_assessment_status, s.qualification_status, s.qualified_at,
            c.cohort_code, a.approved_at AS admin_approved_at
       FROM users u
       LEFT JOIN studyzhouse_account_links l ON l.freelancer_user_id = u.id AND l.status <> 'ENDED'
       LEFT JOIN studyzhouse_qualification_snapshots s ON s.link_id = l.link_id
       LEFT JOIN freelancer_training_cohorts c ON c.freelancer_user_id = u.id AND c.status = 'approved'
       LEFT JOIN freelancer_admin_approvals a
         ON a.freelancer_user_id = u.id AND a.requirement = 'training' AND a.status = 'approved'
      WHERE u.id = $1`,
    [Number(freelancerUserId)],
  );
  const row = rows[0] || {};
  return {
    link: row.link_id
      ? {
          status: row.status,
          candidateId: row.candidate_id,
          candidateExpiresAt: row.candidate_expires_at,
          grantOpen: row.grant_open,
          continueUrl: row.continue_url,
          workAcceptedAt: row.work_accepted_at,
          lastVerifiedAt: row.last_verified_at,
          lastSyncErrorCode: row.last_sync_error_code,
          reference: String(row.link_id).slice(-6).toUpperCase(),
        }
      : null,
    snapshot: row.revision
      ? {
          enrollmentStatus: row.enrollment_status,
          requiredLessons: row.required_lessons,
          completedRequiredLessons: row.completed_required_lessons,
          requiredTasks: row.required_tasks,
          passedRequiredTasks: row.passed_required_tasks,
          finalAssessmentStatus: row.final_assessment_status,
          qualificationStatus: row.qualification_status,
          qualifiedAt: row.qualified_at,
        }
      : null,
    cohort: row.cohort_code ? { code: row.cohort_code, status: "approved" } : null,
    /** A Super Admin's decision. Independent of the link and of anything StudyzHouse reports. */
    adminApproval: row.admin_approved_at ? { approvedAt: row.admin_approved_at } : null,
  };
}

function evaluateRecords(records, config, { entitlement = null, now = new Date() } = {}) {
  const training = describeTraining({
    trainingOpen: config.trainingOpen,
    entitlement,
    link: records.link,
    snapshot: records.snapshot,
    now,
  });
  const requirement = decideTrainingRequirement({
    enforcementActive: enforcementActive(config, now),
    cohort: records.cohort,
    adminApproval: records.adminApproval,
    training,
  });
  return { training, requirement };
}

/** @returns {Promise<{ applies: boolean, satisfied: boolean, reason: string, qualifiedAt?: * }>} */
async function getExternalTrainingRequirement(freelancerUserId, client = null, config = getStudyzhouseConfig()) {
  if (!enforcementActive(config)) return DISABLED;
  let records;
  try {
    records = await loadExternalTrainingRecords(freelancerUserId, client);
  } catch (err) {
    if (!MISSING_SCHEMA.has(err?.code)) throw err;
    // Older gates treat a missing table as "feature not installed" and let people through. Here it must stop them.
    throw createAppError("تعذّر التحقق من التدريب الآن. حاول بعد قليل.", 503, {
      exposeToClient: true,
      publicCode: "TRAINING_STATUS_UNAVAILABLE",
      cause: err,
    });
  }
  const { training, requirement } = evaluateRecords(records, config);
  return { ...requirement, qualifiedAt: training.qualifiedAt };
}

/** For the freelancer's own action. Installed apps show the message as it is; the web translates the code. */
async function assertExternalTraining(freelancerUserId, client = null) {
  const requirement = await getExternalTrainingRequirement(freelancerUserId, client);
  if (requirement.applies && !requirement.satisfied) {
    // Not 403: installed apps replace the text of a 403 on articles with "no permission".
    throw createAppError(TRAINING_REQUIRED_MESSAGE, 409, {
      exposeToClient: true,
      publicCode: "MEMBERSHIP_TRAINING_REQUIRED",
      meta: { provider: "studyzhouse", state: requirement.reason },
    });
  }
  return requirement;
}

/**
 * For someone else choosing the freelancer. An application sent before the rule started is honoured.
 * The message may reach a client, so it does not say why.
 */
async function assertSelectableForNewWork(freelancerUserId, client = null, { appliedAt = null } = {}) {
  const config = getStudyzhouseConfig();
  if (!enforcementActive(config)) return;
  if (appliedAt && new Date(appliedAt) < config.enforcementStartsAt) return;
  const requirement = await getExternalTrainingRequirement(freelancerUserId, client, config);
  if (!requirement.applies || requirement.satisfied) return;
  throw createAppError("هذا المستقل غير متاح لاستلام عمل جديد حالياً.", 409, {
    exposeToClient: true,
    publicCode: "FREELANCER_NOT_AVAILABLE_FOR_NEW_WORK",
  });
}

/**
 * Call after every other gate passed. The first time, the qualification must have been verified within 24 hours;
 * from then on an outage at StudyzHouse does not take the right away. A revocation clears it.
 */
async function noteWorkAccepted(freelancerUserId, client = null) {
  if (!enforcementActive(getStudyzhouseConfig())) return;
  await (client || pool).query(
    `UPDATE studyzhouse_account_links l SET work_accepted_at = NOW()
      WHERE l.freelancer_user_id = $1 AND l.status = 'ACTIVE' AND l.work_accepted_at IS NULL
        AND l.last_verified_at > NOW() - make_interval(hours => $2)
        AND EXISTS (SELECT 1 FROM studyzhouse_qualification_snapshots s
                     WHERE s.link_id = l.link_id AND s.qualification_status = 'QUALIFIED')`,
    [Number(freelancerUserId), FRESH_HOURS],
  );
}

module.exports = {
  TRAINING_REQUIRED_MESSAGE,
  loadExternalTrainingRecords,
  evaluateRecords,
  getExternalTrainingRequirement,
  assertExternalTraining,
  assertSelectableForNewWork,
  noteWorkAccepted,
};
