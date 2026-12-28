/**
 * Single replacement point for the internal training dependency.
 * With enforcement off (the default) it answers without touching the database, so every existing gate
 * behaves exactly as before. It only reads local rows; it never calls StudyzHouse.
 */
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { describeTraining, decideTrainingRequirement } = require("../utils/freelancerReadinessModel");

/**
 * Where the requirement applies once enforcement is on. "unchanged" paths have no training check today;
 * adding one is a management decision, so they are listed and deliberately not wired.
 */
const TRAINING_PATH_POLICY = Object.freeze({
  bid: "enforce",
  claim: "enforce",
  article_application: "enforce",
  pantry_membership_bid: "enforce",
  starter_trial: "enforce",
  membership_activation_request: "enforce",
  direct_admin_assignment: "unchanged",
  whatsapp_assignment: "unchanged",
  assignment_offer: "unchanged",
  fazat_assignment: "unchanged",
  pantry_legacy_bid: "unchanged",
  elite_and_priority: "unchanged",
  staff_award_of_existing_bid: "unchanged",
  practice_order: "unchanged",
});

const EMPTY = Object.freeze({ link: null, snapshot: null, cohort: null });

function mapSnapshot(row) {
  if (!row?.snapshot_course_id) return null;
  return {
    courseId: row.snapshot_course_id,
    policyVersion: row.policy_version,
    enrollmentStatus: row.enrollment_status,
    requiredLessons: row.required_lessons,
    completedRequiredLessons: row.completed_required_lessons,
    requiredTasks: row.required_tasks,
    passedRequiredTasks: row.passed_required_tasks,
    finalAssessmentStatus: row.final_assessment_status,
    qualificationStatus: row.qualification_status,
    qualifiedAt: row.qualified_at,
    lastSyncedAt: row.last_synced_at,
    lastSyncErrorCode: row.last_sync_error_code,
  };
}

/** One round trip. A qualified course wins over a more recent unfinished one. */
async function loadExternalTrainingRecords(freelancerUserId, client = null) {
  const { rows } = await (client || pool).query(
    `SELECT u.created_at AS user_created_at,
            l.link_id, l.status AS link_status,
            s.course_id AS snapshot_course_id, s.policy_version, s.enrollment_status, s.required_lessons,
            s.completed_required_lessons, s.required_tasks, s.passed_required_tasks, s.final_assessment_status,
            s.qualification_status, s.qualified_at, s.last_synced_at, s.last_sync_error_code,
            c.cohort_code, c.status AS cohort_status
       FROM users u
       LEFT JOIN studyzhouse_account_links l ON l.freelancer_user_id = u.id AND l.status <> 'revoked'
       LEFT JOIN studyzhouse_qualification_snapshots s ON s.link_id = l.link_id
       LEFT JOIN freelancer_training_cohorts c ON c.freelancer_user_id = u.id AND c.status = 'approved'
      WHERE u.id = $1
      ORDER BY s.updated_at DESC NULLS LAST`,
    [Number(freelancerUserId)],
  );
  if (!rows[0]) return { ...EMPTY, userCreatedAt: null, snapshots: [] };
  return {
    userCreatedAt: rows[0].user_created_at,
    link: rows[0].link_id ? { status: rows[0].link_status } : null,
    snapshots: rows.map(mapSnapshot).filter(Boolean),
    cohort: rows[0].cohort_code ? { code: rows[0].cohort_code, status: rows[0].cohort_status } : null,
  };
}

function evaluateRecords(records, config, { entitlement = null, now = new Date() } = {}) {
  const views = (records.snapshots.length ? records.snapshots : [null]).map((snapshot) =>
    describeTraining({
      integrationEnabled: config.integrationEnabled,
      entitlement,
      link: records.link,
      snapshot,
      coursePolicies: config.coursePolicies,
      now,
    }),
  );
  const training = views.find((v) => v.qualified) || views[0];
  const requirement = decideTrainingRequirement({
    enforcementEnabled: config.enforcementEnabled,
    newUsersFrom: config.enforcementNewUsersFrom,
    userCreatedAt: records.userCreatedAt,
    cohort: records.cohort,
    training,
  });
  return { training, requirement };
}

/** @returns {Promise<{ applies: boolean, satisfied: boolean, reason: string, qualifiedAt?: * }>} */
async function getExternalTrainingRequirement(freelancerUserId, client = null, config = getStudyzhouseConfig()) {
  if (!config.enforcementEnabled || !config.enforcementNewUsersFrom) {
    return { applies: false, satisfied: true, reason: "enforcement_disabled" };
  }
  const { training, requirement } = evaluateRecords(await loadExternalTrainingRecords(freelancerUserId, client), config);
  return { ...requirement, qualifiedAt: training.qualifiedAt };
}

/** The web translates the code; installed apps show the message as it is. Resolves to the requirement otherwise. */
async function assertExternalTraining(freelancerUserId, client = null) {
  const requirement = await getExternalTrainingRequirement(freelancerUserId, client);
  if (requirement.applies && !requirement.satisfied) {
    throw createAppError("أكمل التدريب المهني أولاً.", 403, {
      exposeToClient: true,
      publicCode: "MEMBERSHIP_TRAINING_REQUIRED",
      meta: { provider: "studyzhouse", state: requirement.reason },
    });
  }
  return requirement;
}

module.exports = {
  TRAINING_PATH_POLICY,
  loadExternalTrainingRecords,
  evaluateRecords,
  getExternalTrainingRequirement,
  assertExternalTraining,
};
