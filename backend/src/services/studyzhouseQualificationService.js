/**
 * StudyzHouse qualification inbox and snapshots.
 * Each accepted message carries the full state, so a missed message is healed by the next one or by
 * reconciliation. Ordering is by revision per (linkId, courseId), never by arrival time.
 */
const { pool } = require("../config/db");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { validateQualificationState, payloadHash, contentHash } = require("../utils/studyzhouseContract");

function rejection(code) {
  return Object.assign(new Error(code), { rejectCode: code });
}

/** Rejected events stay retryable: the same message is judged again after its cause is fixed. */
async function recordEvent(client, value, { hash, source, outcome, reasonCode = null }) {
  await client.query(
    `INSERT INTO studyzhouse_qualification_events
       (event_id, payload_hash, link_id, course_id, revision, source, outcome, reason_code)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (event_id) DO UPDATE
       SET outcome = EXCLUDED.outcome,
           reason_code = EXCLUDED.reason_code,
           attempts = studyzhouse_qualification_events.attempts + 1,
           updated_at = NOW()
       WHERE studyzhouse_qualification_events.payload_hash = EXCLUDED.payload_hash`,
    [value.eventId, hash, value.linkId, value.courseId, value.revision, source, outcome, reasonCode],
  );
}

/** Binds the student on the first message, then requires the same accounts, course and policy forever. */
async function resolveLink(client, value, config) {
  const { rows } = await client.query(
    `SELECT * FROM studyzhouse_account_links WHERE link_id = $1 FOR UPDATE`,
    [value.linkId],
  );
  const link = rows[0];
  if (!link) throw rejection("LINK_UNKNOWN");
  if (link.status === "revoked") throw rejection("LINK_REVOKED");
  if (link.orderz_subject_id !== value.orderzSubjectId) throw rejection("SUBJECT_MISMATCH");
  if (link.student_id && link.student_id !== value.studentId) throw rejection("STUDENT_MISMATCH");

  const known = config.coursePolicies.some(
    (p) => p.courseId === value.courseId && p.policyVersion === value.policyVersion,
  );
  if (!known) throw rejection("COURSE_POLICY_NOT_ACCEPTED");
  const { rows: grants } = await client.query(
    `SELECT 1 FROM studyzhouse_activation_grants WHERE link_id = $1 AND course_id = $2 LIMIT 1`,
    [value.linkId, value.courseId],
  );
  if (!grants[0]) throw rejection("COURSE_NOT_GRANTED");

  if (link.status === "pending") {
    const { rows: taken } = await client.query(
      `SELECT 1 FROM studyzhouse_account_links WHERE student_id = $1 AND status = 'active' LIMIT 1`,
      [value.studentId],
    );
    if (taken[0]) throw rejection("STUDENT_ALREADY_LINKED");
    await client.query(
      `UPDATE studyzhouse_account_links
          SET student_id = $2, status = 'active', confirmed_at = NOW(), updated_at = NOW()
        WHERE link_id = $1`,
      [value.linkId, value.studentId],
    );
  }
}

/** @returns {'applied'|'unchanged'|'stale'} */
async function applySnapshot(client, value) {
  const { rows } = await client.query(
    `SELECT * FROM studyzhouse_qualification_snapshots WHERE link_id = $1 AND course_id = $2 FOR UPDATE`,
    [value.linkId, value.courseId],
  );
  const current = rows[0];
  const hash = contentHash(value);
  if (current) {
    if (current.enrollment_id !== value.enrollmentId) throw rejection("ENROLLMENT_MISMATCH");
    const currentRevision = Number(current.revision);
    if (value.revision < currentRevision) return "stale";
    if (value.revision === currentRevision) {
      if (current.content_hash !== hash) throw rejection("REVISION_CONFLICT");
      await client.query(
        `UPDATE studyzhouse_qualification_snapshots
            SET last_synced_at = NOW(), last_sync_attempt_at = NOW(), last_sync_error_code = NULL
          WHERE link_id = $1 AND course_id = $2`,
        [value.linkId, value.courseId],
      );
      return "unchanged";
    }
    // Losing a qualification must be stated explicitly, never implied by a lower progress state.
    if (current.qualification_status === "qualified" && value.qualificationStatus === "not_qualified") {
      throw rejection("EXPLICIT_REVOCATION_REQUIRED");
    }
  }
  await client.query(
    `INSERT INTO studyzhouse_qualification_snapshots (
       link_id, course_id, enrollment_id, revision, content_hash, policy_version, enrollment_status,
       required_lessons, completed_required_lessons, required_tasks, passed_required_tasks,
       final_assessment_status, qualification_status, evidence_type, qualified_at,
       source_updated_at, last_event_id, last_synced_at, last_sync_attempt_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NOW(),NOW())
     ON CONFLICT (link_id, course_id) DO UPDATE SET
       revision = EXCLUDED.revision,
       content_hash = EXCLUDED.content_hash,
       policy_version = EXCLUDED.policy_version,
       enrollment_status = EXCLUDED.enrollment_status,
       required_lessons = EXCLUDED.required_lessons,
       completed_required_lessons = EXCLUDED.completed_required_lessons,
       required_tasks = EXCLUDED.required_tasks,
       passed_required_tasks = EXCLUDED.passed_required_tasks,
       final_assessment_status = EXCLUDED.final_assessment_status,
       qualification_status = EXCLUDED.qualification_status,
       evidence_type = EXCLUDED.evidence_type,
       qualified_at = EXCLUDED.qualified_at,
       source_updated_at = EXCLUDED.source_updated_at,
       last_event_id = EXCLUDED.last_event_id,
       last_synced_at = NOW(),
       last_sync_attempt_at = NOW(),
       last_sync_error_code = NULL,
       updated_at = NOW()`,
    [
      value.linkId,
      value.courseId,
      value.enrollmentId,
      value.revision,
      hash,
      value.policyVersion,
      value.enrollmentStatus,
      value.requiredLessons,
      value.completedRequiredLessons,
      value.requiredTasks,
      value.passedRequiredTasks,
      value.finalAssessmentStatus,
      value.qualificationStatus,
      value.evidenceType,
      value.qualifiedAt,
      value.updatedAt,
      value.eventId,
    ],
  );
  return "applied";
}

/**
 * @returns {Promise<{ outcome: 'applied'|'unchanged'|'stale'|'duplicate'|'rejected', code: string|null, httpStatus: number }>}
 */
async function ingestQualificationState(body, { source = "event", now = new Date(), config = getStudyzhouseConfig() } = {}) {
  const checked = validateQualificationState(body, { now });
  if (!checked.ok) return { outcome: "rejected", code: checked.code, httpStatus: 422 };
  const value = checked.value;
  const hash = payloadHash(value);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // One message at a time per event id, before the row exists.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 224))`, [value.eventId]);
    const { rows: seen } = await client.query(
      `SELECT payload_hash, outcome FROM studyzhouse_qualification_events WHERE event_id = $1`,
      [value.eventId],
    );
    if (seen[0] && seen[0].payload_hash !== hash) {
      await client.query("ROLLBACK");
      return { outcome: "rejected", code: "EVENT_ID_CONFLICT", httpStatus: 409 };
    }
    if (seen[0] && seen[0].outcome !== "rejected") {
      await client.query("COMMIT");
      return { outcome: "duplicate", code: null, httpStatus: 200 };
    }

    await client.query("SAVEPOINT apply_state");
    let result;
    try {
      await resolveLink(client, value, config);
      result = { outcome: await applySnapshot(client, value), code: null, httpStatus: 200 };
    } catch (err) {
      const code =
        err.rejectCode ||
        (err.code === "23505" && err.constraint === "studyzhouse_links_one_active_per_student_idx"
          ? "STUDENT_ALREADY_LINKED"
          : null);
      if (!code) throw err;
      await client.query("ROLLBACK TO SAVEPOINT apply_state");
      result = { outcome: "rejected", code, httpStatus: code === "REVISION_CONFLICT" ? 409 : 422 };
    }
    await recordEvent(client, value, { hash, source, outcome: result.outcome, reasonCode: result.code });
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Pull the current state for links not heard from recently (lost or out-of-order messages).
 * A failure is noted on the snapshot and changes nothing else: an outage is not an academic result.
 * Requests run outside any transaction.
 */
async function reconcileQualifications({ fetchState, olderThanHours = 24, limit = 50, config = getStudyzhouseConfig() } = {}) {
  const { rows } = await pool.query(
    `SELECT l.link_id, g.course_id
       FROM studyzhouse_account_links l
       JOIN (SELECT link_id, course_id, MAX(accepted_at) AS accepted_at
               FROM studyzhouse_activation_grants WHERE status = 'accepted'
              GROUP BY link_id, course_id) g ON g.link_id = l.link_id
       LEFT JOIN studyzhouse_qualification_snapshots s ON s.link_id = l.link_id AND s.course_id = g.course_id
      WHERE l.status <> 'revoked'
        AND COALESCE(s.last_sync_attempt_at, g.accepted_at) < NOW() - make_interval(hours => $1)
        -- A grant the learner never used is asked about for two weeks only.
        AND (s.link_id IS NOT NULL OR g.accepted_at > NOW() - INTERVAL '14 days')
      ORDER BY COALESCE(s.last_sync_attempt_at, g.accepted_at)
      LIMIT $2`,
    [olderThanHours, limit],
  );
  const totals = { checked: rows.length, applied: 0, unchanged: 0, stale: 0, duplicate: 0, rejected: 0, unavailable: 0 };
  for (const row of rows) {
    let outcome;
    let errorCode = null;
    try {
      const state = await fetchState({ linkId: row.link_id, courseId: row.course_id });
      if (state?.linkId !== row.link_id || state?.courseId !== row.course_id) {
        outcome = "rejected";
        errorCode = "RESPONSE_MISMATCH";
      } else {
        const result = await ingestQualificationState(state, { source: "reconcile", config });
        outcome = result.outcome;
        errorCode = result.code;
      }
    } catch (err) {
      outcome = "unavailable";
      errorCode = String(err.code || "UNAVAILABLE").slice(0, 64);
    }
    totals[outcome] += 1;
    await pool.query(
      `UPDATE studyzhouse_qualification_snapshots
          SET last_sync_attempt_at = NOW(),
              last_sync_error_code = $3::varchar,
              last_synced_at = CASE WHEN $3::varchar IS NULL THEN NOW() ELSE last_synced_at END
        WHERE link_id = $1 AND course_id = $2`,
      [row.link_id, row.course_id, errorCode],
    );
  }
  return totals;
}

module.exports = { ingestQualificationState, reconcileQualifications };
