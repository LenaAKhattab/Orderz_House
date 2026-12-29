/**
 * StudyzHouse qualification inbox (contract V1-U1, section 6).
 * Each message carries the full state, ordered by revision and never by arrival. A state is accepted only for
 * a link that both sides confirmed; an event is never proof of account ownership.
 */
const { pool } = require("../config/db");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { validateSnapshot, snapshotHash } = require("../utils/studyzhouseContract");

const HTTP_STATUS = Object.freeze({
  LINK_NOT_FOUND: 404,
  LINK_NOT_CONFIRMED: 409,
  LINK_ENDED: 409,
  LINK_SUBJECT_MISMATCH: 409,
  EVENT_ID_CONFLICT: 409,
  REVISION_CONFLICT: 409,
});
const refusal = (code) => ({ outcome: "REJECTED", code, httpStatus: HTTP_STATUS[code] || 422 });

/** What this message means for the link and its newest accepted state. Pure. */
function judge({ value, hash, link, current, seen, coursePolicies }) {
  if (link.orderz_subject_id !== value.orderzSubjectId) return refusal("LINK_SUBJECT_MISMATCH");
  // A refused message does not reserve its id: it is judged again after its cause is fixed.
  if (seen && seen.outcome !== "REJECTED") {
    return seen.payload_hash === hash ? { outcome: "DUPLICATE", isCurrent: current?.event_id === value.eventId } : refusal("EVENT_ID_CONFLICT");
  }
  if (["PENDING", "AWAITING_OH_CONFIRMATION"].includes(link.status) || !link.student_id) return refusal("LINK_NOT_CONFIRMED");
  if (link.student_id !== value.studentId) return refusal("STUDENT_MISMATCH");
  if (link.course_id !== value.courseId) return refusal("COURSE_NOT_GRANTED");
  const recognised = coursePolicies.some((p) => p.courseId === value.courseId && p.policyVersion === value.policyVersion);
  // Ending a link must never depend on the current list of offered policies.
  if (Number(link.policy_version) !== value.policyVersion || (!recognised && value.qualificationStatus !== "REVOKED")) {
    return refusal("COURSE_POLICY_NOT_ACCEPTED");
  }
  if (value.enrollmentId !== null && value.enrollmentId !== link.enrollment_id) return refusal("ENROLLMENT_MISMATCH");
  if (value.qualificationStatus === "QUALIFIED" && value.enrollmentId === null) return refusal("QUALIFICATION_INCONSISTENT");

  const currentRevision = current ? Number(current.revision) : 0;
  if (value.revision < currentRevision) return { outcome: "STALE" };
  if (value.revision === currentRevision) return refusal("REVISION_CONFLICT");
  if (link.status !== "ACTIVE" && value.qualificationStatus !== "REVOKED") return refusal("LINK_ENDED");
  // Losing a qualification must be stated explicitly, never implied by a lower progress state.
  if (current?.qualification_status === "QUALIFIED" && !["QUALIFIED", "REVOKED"].includes(value.qualificationStatus)) {
    return refusal("EXPLICIT_REVOCATION_REQUIRED");
  }
  return { outcome: "APPLIED", isCurrent: true };
}

async function storeSnapshot(client, value, hash) {
  await client.query(
    `INSERT INTO studyzhouse_qualification_snapshots (
       link_id, event_id, revision, content_hash, enrollment_id, enrollment_status, required_lessons,
       completed_required_lessons, required_tasks, passed_required_tasks, final_assessment_status,
       qualification_status, evidence_type, qualified_at, source_updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (link_id) DO UPDATE SET
       event_id = EXCLUDED.event_id, revision = EXCLUDED.revision, content_hash = EXCLUDED.content_hash,
       enrollment_id = EXCLUDED.enrollment_id, enrollment_status = EXCLUDED.enrollment_status,
       required_lessons = EXCLUDED.required_lessons, completed_required_lessons = EXCLUDED.completed_required_lessons,
       required_tasks = EXCLUDED.required_tasks, passed_required_tasks = EXCLUDED.passed_required_tasks,
       final_assessment_status = EXCLUDED.final_assessment_status,
       qualification_status = EXCLUDED.qualification_status, evidence_type = EXCLUDED.evidence_type,
       qualified_at = EXCLUDED.qualified_at, source_updated_at = EXCLUDED.source_updated_at, updated_at = NOW()`,
    [
      value.linkId, value.eventId, value.revision, hash, value.enrollmentId, value.enrollmentStatus, value.requiredLessons,
      value.completedRequiredLessons, value.requiredTasks, value.passedRequiredTasks, value.finalAssessmentStatus,
      value.qualificationStatus, value.evidenceType, value.qualifiedAt, value.updatedAt,
    ],
  );
}

/**
 * @returns {Promise<{ outcome: 'APPLIED'|'DUPLICATE'|'STALE'|'REJECTED', code?: string, httpStatus: number,
 *   eventId?: string, revision?: number }>} The result is durable before this resolves.
 */
async function ingestSnapshot(body, { source = "EVENT", now = new Date(), config = getStudyzhouseConfig() } = {}) {
  const checked = validateSnapshot(body, { now });
  if (!checked.ok) return refusal(checked.code);
  const value = checked.value;
  const hash = snapshotHash(value);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // The link lock serialises every message about one learner.
    const { rows: links } = await client.query(`SELECT * FROM studyzhouse_account_links WHERE link_id = $1 FOR UPDATE`, [value.linkId]);
    const link = links[0];
    if (!link) {
      await client.query("ROLLBACK");
      return refusal("LINK_NOT_FOUND");
    }
    const { rows: seenRows } = await client.query(
      `SELECT payload_hash, outcome, link_id FROM studyzhouse_qualification_events WHERE event_id = $1`,
      [value.eventId],
    );
    const { rows: snapshots } = await client.query(`SELECT * FROM studyzhouse_qualification_snapshots WHERE link_id = $1`, [link.link_id]);
    const result = judge({ value, hash, link, current: snapshots[0], seen: seenRows[0], coursePolicies: config.coursePolicies });

    if (result.outcome === "APPLIED") {
      await storeSnapshot(client, value, hash);
      const revoked = value.qualificationStatus === "REVOKED";
      await client.query(
        `UPDATE studyzhouse_account_links
            SET work_accepted_at = CASE WHEN $2 THEN NULL ELSE work_accepted_at END,
                -- Ask at once whether the link itself ended or only the enrolment was revoked.
                next_sync_at = CASE WHEN $2 AND status <> 'ENDED' THEN NOW() ELSE next_sync_at END,
                updated_at = NOW()
          WHERE link_id = $1`,
        [link.link_id, revoked],
      );
    }
    if (result.isCurrent) {
      await client.query(
        `UPDATE studyzhouse_account_links SET last_verified_at = NOW(), last_sync_error_code = NULL WHERE link_id = $1`,
        [link.link_id],
      );
    }
    if (result.outcome !== "DUPLICATE" && result.code !== "EVENT_ID_CONFLICT") {
      await client.query(
        `INSERT INTO studyzhouse_qualification_events (event_id, payload_hash, link_id, revision, source, outcome, reason_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (event_id) DO UPDATE
           SET payload_hash = EXCLUDED.payload_hash, link_id = EXCLUDED.link_id, revision = EXCLUDED.revision,
               source = EXCLUDED.source, outcome = EXCLUDED.outcome, reason_code = EXCLUDED.reason_code,
               attempts = studyzhouse_qualification_events.attempts + 1, updated_at = NOW()
           WHERE studyzhouse_qualification_events.outcome = 'REJECTED'`,
        [value.eventId, hash, link.link_id, value.revision, source, result.outcome, result.code || null],
      );
    }
    await client.query("COMMIT");
    return { httpStatus: 200, ...result, eventId: value.eventId, revision: value.revision };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { ingestSnapshot };
