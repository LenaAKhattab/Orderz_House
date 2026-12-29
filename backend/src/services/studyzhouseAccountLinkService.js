/**
 * Two-sided account linking (contract V1-U1, sections 4, 7 and 8).
 * The freelancer agrees here, signs in to StudyzHouse and agrees there, then types the code shown in that session
 * back here. Only then is a link ACTIVE. Email addresses are never compared or transferred.
 *
 * Network calls run outside transactions. Every answer from StudyzHouse, whatever triggered it, goes through
 * applyLinkState, so a lost response is repaired by the next read.
 */
const crypto = require("node:crypto");
const bcrypt = require("bcrypt");
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const { getStudyzhouseConfig, assertStudyzhouseOutboundReady } = require("../config/studyzhouseIntegration");
const { REVOKE_REASONS } = require("../utils/studyzhouseContract");
const { resolveTrainingEntitlement } = require("./trainingEntitlementService");
const { ingestSnapshot } = require("./studyzhouseQualificationService");
const studyzhouse = require("./studyzhouseClient");

const CONSENT_VERSION = "2026-12-v2";
const GRANT_TTL_HOURS = 72;
/** StudyzHouse refuses to create a grant issued more than 5 minutes ago, so an unanswered one is reused only briefly. */
const UNANSWERED_GRANT_REUSE_MS = 4 * 60 * 1000;
const RECENT_AUTH_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 20;
const LINKING_PATH = "/integrations/orderzhouse";

const publicError = (message, statusCode, publicCode) => createAppError(message, statusCode, { exposeToClient: true, publicCode });
const ERRORS = {
  consent: () => publicError("وافق على ربط الحسابين للمتابعة.", 400, "STUDYZHOUSE_CONSENT_REQUIRED"),
  notEntitled: () => publicError("التدريب غير متاح لحسابك حالياً.", 403, "STUDYZHOUSE_NOT_ENTITLED"),
  noCourse: () => publicError("التدريب غير متاح حالياً.", 404, "STUDYZHOUSE_COURSE_UNAVAILABLE"),
  alreadyLinked: () => publicError("حسابك مرتبط بالفعل.", 409, "STUDYZHOUSE_ALREADY_LINKED"),
  ending: () => publicError("يجري إنهاء الربط السابق. حاول بعد قليل.", 409, "STUDYZHOUSE_LINK_ENDING"),
  noCandidate: () => publicError("انتهت مهلة التأكيد. ابدأ الربط من جديد.", 409, "STUDYZHOUSE_CONFIRMATION_EXPIRED"),
  badCode: () => publicError("الرمز غير صحيح. تحقق منه في StudyzHouse.", 400, "STUDYZHOUSE_CODE_INVALID"),
  reauth: () => publicError("أدخل كلمة المرور لتأكيد أنك صاحب الحساب.", 403, "STUDYZHOUSE_REAUTH_REQUIRED"),
  refused: () => publicError("تعذّر ربط هذين الحسابين. تواصل مع الدعم.", 409, "STUDYZHOUSE_LINK_REFUSED"),
  unavailable: () => publicError("StudyzHouse لا يستجيب الآن. حاول بعد قليل.", 503, "STUDYZHOUSE_UNAVAILABLE"),
};

async function inTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const one = async (runner, sql, params) => (await runner.query(sql, params)).rows[0] || null;
const openLinkOf = (runner, userId, lock = "") =>
  one(runner, `SELECT * FROM studyzhouse_account_links WHERE freelancer_user_id = $1 AND status <> 'ENDED' ${lock}`, [Number(userId)]);

/** 30 s, 1 min, 2 min … up to an hour, spread by up to 20 %. */
function retryDelaySec(attempts, retryAfterSec = null) {
  const base = Math.min(3600, 30 * 2 ** Math.max(0, Math.min(attempts, 12) - 1));
  return Math.max(retryAfterSec || 0, Math.round(base * (1 + Math.random() * 0.2)));
}

/** Passwords are typed again unless the person signed in during the last 15 minutes. */
async function assertRecentAuthentication({ userId, authenticatedAt, currentPassword }) {
  if (authenticatedAt && Date.now() - authenticatedAt.getTime() <= RECENT_AUTH_MS) return;
  const row = currentPassword ? await one(pool, `SELECT password_hash FROM users WHERE id = $1`, [Number(userId)]) : null;
  if (!row?.password_hash || !(await bcrypt.compare(String(currentPassword), row.password_hash))) throw ERRORS.reauth();
}

/* ------------------------------------------------------------------ */
/* State reported by StudyzHouse                                       */
/* ------------------------------------------------------------------ */

function safeContinueUrl(raw, config = getStudyzhouseConfig()) {
  try {
    const url = new URL(raw);
    const clean = !url.username && !url.password && !url.search && !url.hash;
    return url.origin === config.browserOrigin && clean ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Only the agreed linking page on the configured StudyzHouse origin is ever opened. */
function safeActivationUrl(raw, config = getStudyzhouseConfig()) {
  try {
    const url = new URL(raw);
    const agreed = url.origin === config.browserOrigin && url.pathname === LINKING_PATH && !url.username && !url.search;
    return agreed && /^#token=[A-Za-z0-9._~-]{16,}$/.test(url.hash) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** A student stays with the first subject confirmed on both sides, even after an unlink. */
async function claimStudent(client, link, studentId) {
  await client.query(
    `INSERT INTO studyzhouse_student_owners (student_id, orderz_subject_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [studentId, link.orderz_subject_id],
  );
  const owner = await one(client, `SELECT orderz_subject_id FROM studyzhouse_student_owners WHERE student_id = $1`, [studentId]);
  return owner.orderz_subject_id === link.orderz_subject_id;
}

async function markEnded(client, link, origin) {
  await client.query(
    `UPDATE studyzhouse_account_links
        SET status = 'ENDED', candidate_id = NULL, candidate_student_id = NULL, candidate_expires_at = NULL,
            continue_url = NULL, work_accepted_at = NULL, end_origin = COALESCE(end_origin, $2),
            ended_at = COALESCE(ended_at, NOW()), updated_at = NOW()
      WHERE link_id = $1`,
    [link.link_id, origin],
  );
  await client.query(
    `UPDATE studyzhouse_activation_grants SET status = 'REVOKED', updated_at = NOW()
      WHERE link_id = $1 AND status IN ('SENDING', 'ISSUED', 'AWAITING_CONFIRMATION')`,
    [link.link_id],
  );
  await client.query(
    `UPDATE studyzhouse_link_operations
        SET status = CASE WHEN kind = 'REVOKE' THEN 'SUCCEEDED' ELSE 'FAILED' END, updated_at = NOW()
      WHERE link_id = $1 AND status = 'PENDING'`,
    [link.link_id],
  );
}

/** @returns {Promise<string>} the local status after applying the signed answer */
async function applyLinkState(state) {
  return inTransaction(async (client) => {
    const link = await one(client, `SELECT * FROM studyzhouse_account_links WHERE link_id = $1 FOR UPDATE`, [state.linkId]);
    const grant = await one(client, `SELECT * FROM studyzhouse_activation_grants WHERE grant_id = $1 AND link_id = $2`, [
      state.grantId,
      state.linkId,
    ]);
    const bound =
      link &&
      grant &&
      link.orderz_subject_id === state.orderzSubjectId &&
      link.course_id === state.courseId &&
      Number(link.policy_version) === state.policyVersion &&
      (!link.student_id || state.studentId === link.student_id);
    if (!bound) throw studyzhouse.clientError("RESPONSE_MISMATCH");
    if (link.status === "ENDED") return "ENDED";
    if (state.linkStatus === "ENDED") {
      await markEnded(client, link, "STUDYZHOUSE");
      return "ENDED";
    }
    // Blocked here first: nothing StudyzHouse still says can reopen it.
    if (link.status === "ENDING") return "ENDING";

    if (state.linkStatus === "ACTIVE") {
      const operation = await one(
        client,
        `SELECT * FROM studyzhouse_link_operations
          WHERE operation_id = $1 AND link_id = $2 AND kind = 'CONFIRM' AND grant_id = $3 AND student_id = $4`,
        [state.confirmationOperationId, link.link_id, state.grantId, state.studentId],
      );
      // Active over there without a confirmation that was made here: never accepted.
      if (!operation) throw studyzhouse.clientError("LINK_NOT_CONFIRMED_LOCALLY");
      if (link.enrollment_id && link.enrollment_id !== state.enrollmentId) throw studyzhouse.clientError("ENROLLMENT_MISMATCH");
      if (!(await claimStudent(client, link, state.studentId))) throw studyzhouse.clientError("STUDENT_ALREADY_LINKED");
      await client.query(
        `UPDATE studyzhouse_account_links
            SET status = 'ACTIVE', student_id = $2, enrollment_id = $3, confirmation_operation_id = $4,
                confirmed_at = COALESCE(confirmed_at, NOW()), continue_url = $5,
                candidate_id = NULL, candidate_student_id = NULL, candidate_expires_at = NULL,
                next_sync_at = CASE WHEN status = 'ACTIVE' THEN next_sync_at ELSE NOW() END, updated_at = NOW()
          WHERE link_id = $1`,
        [link.link_id, state.studentId, state.enrollmentId, operation.operation_id, safeContinueUrl(state.continueUrl)],
      );
      await client.query(
        `UPDATE studyzhouse_link_operations SET status = 'SUCCEEDED', last_error_code = NULL, updated_at = NOW() WHERE operation_id = $1`,
        [operation.operation_id],
      );
      await client.query(`UPDATE studyzhouse_activation_grants SET status = 'CONSUMED', updated_at = NOW() WHERE grant_id = $1`, [grant.grant_id]);
      return "ACTIVE";
    }

    if (link.status === "ACTIVE") throw studyzhouse.clientError("LINK_STATE_REGRESSION");
    const openGrant = ["SENDING", "ISSUED", "AWAITING_CONFIRMATION"].includes(grant.status);
    if (state.linkStatus === "AWAITING_OH_CONFIRMATION") {
      // An answer about a replaced grant must not bring its candidate back.
      if (!openGrant) return link.status;
      await client.query(
        `UPDATE studyzhouse_account_links
            SET status = 'AWAITING_OH_CONFIRMATION', candidate_id = $2, candidate_student_id = $3,
                candidate_expires_at = $4, updated_at = NOW()
          WHERE link_id = $1`,
        [link.link_id, state.candidateId, state.studentId, state.confirmationExpiresAt],
      );
      await client.query(
        `UPDATE studyzhouse_activation_grants SET status = 'AWAITING_CONFIRMATION', updated_at = NOW() WHERE grant_id = $1`,
        [grant.grant_id],
      );
      return "AWAITING_OH_CONFIRMATION";
    }

    // PENDING: nobody has agreed on StudyzHouse yet, or a candidate expired there and needs a new grant.
    if (openGrant && grant.status === "AWAITING_CONFIRMATION") {
      await client.query(`UPDATE studyzhouse_activation_grants SET status = 'EXPIRED', updated_at = NOW() WHERE grant_id = $1`, [grant.grant_id]);
    }
    await client.query(
      `UPDATE studyzhouse_account_links
          SET status = 'PENDING', candidate_id = NULL, candidate_student_id = NULL, candidate_expires_at = NULL, updated_at = NOW()
        WHERE link_id = $1`,
      [link.link_id],
    );
    return "PENDING";
  });
}

/* ------------------------------------------------------------------ */
/* Step A: consent and grant                                           */
/* ------------------------------------------------------------------ */

async function prepareGrant({ freelancerUserId, restart }) {
  const config = assertStudyzhouseOutboundReady();
  const entitlement = await resolveTrainingEntitlement(freelancerUserId, { config });
  return inTransaction(async (client) => {
    // Locks the user row, so two clicks cannot create two links.
    const user = await one(client, `SELECT id, role FROM users WHERE id = $1 FOR NO KEY UPDATE`, [Number(freelancerUserId)]);
    if (!user || user.role !== "freelancer") throw publicError("هذه الصفحة للمستقلين فقط.", 403, "FREELANCER_REQUIRED");
    let link = await openLinkOf(client, user.id, "FOR UPDATE");
    if (link?.status === "ACTIVE") throw ERRORS.alreadyLinked();
    if (link?.status === "ENDING") throw ERRORS.ending();
    if (!entitlement.entitled) throw ERRORS.notEntitled();

    if (!link) {
      const course = config.coursePolicies[0];
      if (!course) throw ERRORS.noCourse();
      await client.query(
        `INSERT INTO studyzhouse_subjects (freelancer_user_id, orderz_subject_id) VALUES ($1, $2) ON CONFLICT (freelancer_user_id) DO NOTHING`,
        [user.id, crypto.randomUUID()],
      );
      link = await one(
        client,
        `INSERT INTO studyzhouse_account_links
           (link_id, freelancer_user_id, orderz_subject_id, course_id, policy_version, consented_at, consent_version)
         SELECT $1, freelancer_user_id, orderz_subject_id, $3, $4, NOW(), $5
           FROM studyzhouse_subjects WHERE freelancer_user_id = $2 RETURNING *`,
        [crypto.randomUUID(), user.id, course.courseId, course.policyVersion, CONSENT_VERSION],
      );
    } else if (!config.coursePolicies.some((p) => p.courseId === link.course_id && p.policyVersion === Number(link.policy_version))) {
      throw ERRORS.noCourse();
    }

    let grant = await one(
      client,
      `SELECT * FROM studyzhouse_activation_grants
        WHERE link_id = $1 AND status IN ('SENDING', 'ISSUED', 'AWAITING_CONFIRMATION') FOR UPDATE`,
      [link.link_id],
    );
    const age = grant ? Date.now() - grant.issued_at.getTime() : 0;
    const reusable =
      grant && !restart && grant.expires_at > new Date() && (grant.status !== "SENDING" || age < UNANSWERED_GRANT_REUSE_MS);
    if (!reusable) {
      if (grant) {
        await client.query(`UPDATE studyzhouse_activation_grants SET status = 'SUPERSEDED', updated_at = NOW() WHERE grant_id = $1`, [grant.grant_id]);
      }
      // Whole seconds, so the stored value and every resend are the same text.
      grant = await one(
        client,
        `INSERT INTO studyzhouse_activation_grants (grant_id, link_id, entitlement_basis, entitlement_reference, issued_at, expires_at)
         VALUES ($1, $2, $3, $4, date_trunc('second', NOW()), date_trunc('second', NOW()) + make_interval(hours => $5)) RETURNING *`,
        [crypto.randomUUID(), link.link_id, entitlement.basis, entitlement.reference, GRANT_TTL_HOURS],
      );
      link = await one(
        client,
        `UPDATE studyzhouse_account_links
            SET status = 'PENDING', candidate_id = NULL, candidate_student_id = NULL, candidate_expires_at = NULL,
                consented_at = NOW(), consent_version = $2, updated_at = NOW()
          WHERE link_id = $1 RETURNING *`,
        [link.link_id, CONSENT_VERSION],
      );
    }
    return { link, grant };
  });
}

/**
 * Start or resume linking. `restart` drops an unfinished attempt, for example after signing in to the wrong account.
 * @returns {Promise<{ activationUrl: string|null, activationExpiresAt: string|null }>} The URL is never stored or logged.
 */
async function startLink({ freelancerUserId, consent, restart = false, client = studyzhouse }) {
  if (consent !== true) throw ERRORS.consent();
  const { link, grant } = await prepareGrant({ freelancerUserId, restart });
  let answer;
  try {
    answer = await client.sendGrant({
      schemaVersion: 1,
      grantId: grant.grant_id,
      linkId: link.link_id,
      orderzSubjectId: link.orderz_subject_id,
      courseId: link.course_id,
      policyVersion: Number(link.policy_version),
      issuedAt: grant.issued_at.toISOString(),
      expiresAt: grant.expires_at.toISOString(),
    });
  } catch (err) {
    if (!err.peer) throw err;
    await pool.query(
      `UPDATE studyzhouse_activation_grants
          SET last_error_code = $2, status = CASE WHEN $3 OR status <> 'SENDING' THEN status ELSE 'FAILED' END, updated_at = NOW()
        WHERE grant_id = $1`,
      [grant.grant_id, err.code, err.retryable],
    );
    throw err.retryable ? ERRORS.unavailable() : ERRORS.refused();
  }
  await pool.query(
    `UPDATE studyzhouse_activation_grants SET status = $2, last_error_code = NULL, updated_at = NOW()
      WHERE grant_id = $1 AND status IN ('SENDING', 'ISSUED', 'AWAITING_CONFIRMATION')`,
    [grant.grant_id, answer.grantStatus],
  );
  if (answer.grantStatus === "ISSUED") {
    const activationUrl = safeActivationUrl(answer.activationUrl);
    if (!activationUrl) throw ERRORS.unavailable();
    await pool.query(`UPDATE studyzhouse_account_links SET next_sync_at = NOW() + INTERVAL '10 minutes' WHERE link_id = $1`, [link.link_id]);
    return { activationUrl, activationExpiresAt: answer.activationExpiresAt };
  }
  if (["EXPIRED", "SUPERSEDED", "REVOKED"].includes(answer.grantStatus) && !restart) {
    return startLink({ freelancerUserId, consent, restart: true, client });
  }
  await syncLink(link.link_id, { client });
  return { activationUrl: null, activationExpiresAt: null };
}

/* ------------------------------------------------------------------ */
/* Reading the state back                                              */
/* ------------------------------------------------------------------ */

/**
 * Read the link and, once bound, its qualification. A failure is noted and changes nothing else:
 * an outage is not an academic result.
 */
async function syncLink(linkId, { client = studyzhouse } = {}) {
  let errorCode = null;
  let retryAfterSec = null;
  let status = null;
  try {
    status = await applyLinkState(await client.fetchLinkState(linkId));
    const link = await one(pool, `SELECT * FROM studyzhouse_account_links WHERE link_id = $1`, [linkId]);
    if (link.student_id && link.status !== "ENDING") {
      try {
        const result = await ingestSnapshot(await client.fetchQualification({ linkId, courseId: link.course_id }), { source: "RECONCILE" });
        if (result.outcome === "REJECTED") errorCode = result.code;
      } catch (err) {
        // Linked, but StudyzHouse has not published a first state yet.
        if (err.code !== "QUALIFICATION_NOT_FOUND") throw err;
      }
    }
  } catch (err) {
    if (!err.peer) throw err;
    errorCode = err.code;
    retryAfterSec = err.retryAfterSec;
  }
  // Active links hourly. An unfinished attempt while its grant lives. An ended one until its last state is REVOKED.
  await pool.query(
    `UPDATE studyzhouse_account_links l
        SET last_sync_error_code = $2::varchar, updated_at = NOW(),
            next_sync_at = CASE
              WHEN $2::varchar IS NOT NULL AND l.status <> 'ENDED' THEN NOW() + make_interval(secs => $3)
              WHEN l.status = 'ACTIVE' THEN NOW() + make_interval(mins => 45 + floor(random() * 15)::int)
              WHEN l.status IN ('PENDING', 'AWAITING_OH_CONFIRMATION') AND EXISTS (
                SELECT 1 FROM studyzhouse_activation_grants g
                 WHERE g.link_id = l.link_id AND g.status IN ('ISSUED', 'AWAITING_CONFIRMATION') AND g.expires_at > NOW()
              ) THEN NOW() + INTERVAL '10 minutes'
              WHEN l.status = 'ENDED' AND EXISTS (
                SELECT 1 FROM studyzhouse_qualification_snapshots s
                 WHERE s.link_id = l.link_id AND s.qualification_status <> 'REVOKED'
              ) AND l.ended_at > NOW() - INTERVAL '30 days' THEN NOW() + INTERVAL '1 hour'
              ELSE NULL END
      WHERE l.link_id = $1`,
    [linkId, errorCode, Math.max(retryAfterSec || 0, 600)],
  );
  return { status, errorCode };
}

/** The freelancer came back from StudyzHouse, or asked to check again. */
async function refreshLink({ freelancerUserId, client = studyzhouse }) {
  assertStudyzhouseOutboundReady();
  const link = await openLinkOf(pool, freelancerUserId);
  if (!link) return { status: null, errorCode: null };
  if (link.status === "ENDING") {
    await deliverRevocations({ linkId: link.link_id, client });
    return { status: "ENDING", errorCode: null };
  }
  return syncLink(link.link_id, { client });
}

/* ------------------------------------------------------------------ */
/* Step C: second confirmation                                         */
/* ------------------------------------------------------------------ */

function confirmationDigest(fields, secret) {
  return crypto.createHmac("sha256", secret).update(JSON.stringify(fields)).digest("hex");
}

async function prepareConfirmation({ link, candidateId, code, secret }) {
  return inTransaction(async (client) => {
    const locked = await one(client, `SELECT * FROM studyzhouse_account_links WHERE link_id = $1 FOR UPDATE`, [link.link_id]);
    const grant = await one(
      client,
      `SELECT * FROM studyzhouse_activation_grants WHERE link_id = $1 AND status = 'AWAITING_CONFIRMATION' AND expires_at > NOW()`,
      [link.link_id],
    );
    const live =
      locked.status === "AWAITING_OH_CONFIRMATION" && locked.candidate_id === candidateId && locked.candidate_expires_at > new Date() && grant;
    if (!live) throw ERRORS.noCandidate();
    const owner = await one(client, `SELECT orderz_subject_id FROM studyzhouse_student_owners WHERE student_id = $1`, [locked.candidate_student_id]);
    if (owner && owner.orderz_subject_id !== locked.orderz_subject_id) throw ERRORS.refused();

    const fields = {
      schemaVersion: 1,
      linkId: locked.link_id,
      orderzSubjectId: locked.orderz_subject_id,
      grantId: grant.grant_id,
      candidateId,
      studentId: locked.candidate_student_id,
      confirmationCode: code,
      courseId: locked.course_id,
      policyVersion: Number(locked.policy_version),
    };
    const digest = confirmationDigest(fields, secret);
    // Same code again after a lost answer: the same operation, so StudyzHouse finishes it once.
    let operation = await one(
      client,
      `SELECT operation_id FROM studyzhouse_link_operations
        WHERE link_id = $1 AND kind = 'CONFIRM' AND body_digest = $2 AND status = 'PENDING'`,
      [locked.link_id, digest],
    );
    if (!operation) {
      operation = await one(
        client,
        `INSERT INTO studyzhouse_link_operations (operation_id, link_id, kind, grant_id, candidate_id, student_id, body_digest)
         VALUES ($1, $2, 'CONFIRM', $3, $4, $5, $6) RETURNING operation_id`,
        [crypto.randomUUID(), locked.link_id, grant.grant_id, candidateId, locked.candidate_student_id, digest],
      );
    }
    return { ...fields, operationId: operation.operation_id };
  });
}

/** The code is sent once and never stored or logged. */
async function confirmLink({ freelancerUserId, candidateId, code, consent, authenticatedAt, currentPassword, client = studyzhouse }) {
  const config = assertStudyzhouseOutboundReady();
  if (consent !== true) throw ERRORS.consent();
  const normalized = String(code || "").replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(normalized)) throw ERRORS.badCode();
  await assertRecentAuthentication({ userId: freelancerUserId, authenticatedAt, currentPassword });
  const entitlement = await resolveTrainingEntitlement(freelancerUserId, { config });
  if (!entitlement.entitled) throw ERRORS.notEntitled();

  let link = await openLinkOf(pool, freelancerUserId);
  if (!link) throw ERRORS.noCandidate();
  if (link.status !== "ACTIVE") {
    const unanswered = await one(
      pool,
      `SELECT 1 FROM studyzhouse_link_operations WHERE link_id = $1 AND kind = 'CONFIRM' AND status = 'PENDING' LIMIT 1`,
      [link.link_id],
    );
    if (unanswered) {
      await syncLink(link.link_id, { client });
      link = await openLinkOf(pool, freelancerUserId);
    }
  }
  if (link?.status === "ACTIVE") return { status: "ACTIVE" };
  if (!link) throw ERRORS.noCandidate();

  const request = await prepareConfirmation({ link, candidateId, code: normalized, secret: config.outbound.secret });
  let state;
  for (let attempt = 1; !state; attempt += 1) {
    try {
      state = await client.sendConfirm(request);
    } catch (err) {
      if (!err.peer) throw err;
      // One quick retry of the identical request; after that the next read of the link settles it.
      if (err.retryable && attempt === 1) continue;
      await pool.query(
        `UPDATE studyzhouse_link_operations
            SET attempts = attempts + $2, last_error_code = $3, status = CASE WHEN $4 THEN status ELSE 'FAILED' END, updated_at = NOW()
          WHERE operation_id = $1`,
        [request.operationId, attempt, err.code, err.retryable],
      );
      await pool.query(`UPDATE studyzhouse_account_links SET next_sync_at = NOW() + INTERVAL '1 minute' WHERE link_id = $1`, [link.link_id]);
      if (err.retryable) throw ERRORS.unavailable();
      if (err.code === "CONFIRMATION_INVALID") throw ERRORS.badCode();
      if (["CANDIDATE_EXPIRED", "LINK_NOT_FOUND", "LINK_ENDED"].includes(err.code)) {
        await syncLink(link.link_id, { client });
        throw ERRORS.noCandidate();
      }
      throw ERRORS.refused();
    }
  }
  try {
    await applyLinkState(state);
  } catch (err) {
    if (!err.peer) throw err;
    throw ERRORS.refused();
  }
  // The first state usually arrives as an event; reading it now only makes the page current sooner.
  await syncLink(link.link_id, { client });
  return { status: "ACTIVE" };
}

/* ------------------------------------------------------------------ */
/* Ending a link                                                       */
/* ------------------------------------------------------------------ */

/**
 * Support operation. New work is blocked here at once; StudyzHouse is told until it acknowledges.
 * Current orders, deliveries, earnings and membership dates are not touched. The note stays on this platform.
 */
async function endLink({ freelancerUserId, actorUserId, reasonCode, note, authenticatedAt, currentPassword, client = studyzhouse }) {
  const cleanNote = String(note || "").trim();
  if (!REVOKE_REASONS.includes(reasonCode) || cleanNote.length < 5) {
    throw publicError("اختر سبباً واكتب ملاحظة واضحة.", 400, "STUDYZHOUSE_END_REASON_REQUIRED");
  }
  await assertRecentAuthentication({ userId: actorUserId, authenticatedAt, currentPassword });
  const linkId = await inTransaction(async (db) => {
    const link = await openLinkOf(db, freelancerUserId, "FOR UPDATE");
    if (!link) throw publicError("لا يوجد ربط لهذا الحساب.", 404, "STUDYZHOUSE_LINK_NOT_FOUND");
    if (link.status === "ENDING") return link.link_id;
    await db.query(
      `UPDATE studyzhouse_account_links
          SET status = 'ENDING', candidate_id = NULL, candidate_student_id = NULL, candidate_expires_at = NULL,
              continue_url = NULL, work_accepted_at = NULL, next_sync_at = NULL, end_origin = 'ORDERZHOUSE',
              end_reason_code = $2, end_note = $3, ended_by_user_id = $4, ended_at = NOW(), updated_at = NOW()
        WHERE link_id = $1`,
      [link.link_id, reasonCode, cleanNote.slice(0, 500), Number(actorUserId)],
    );
    await db.query(
      `UPDATE studyzhouse_activation_grants SET status = 'REVOKED', updated_at = NOW()
        WHERE link_id = $1 AND status IN ('SENDING', 'ISSUED', 'AWAITING_CONFIRMATION')`,
      [link.link_id],
    );
    await db.query(
      `INSERT INTO studyzhouse_link_operations (operation_id, link_id, kind, reason_code) VALUES ($1, $2, 'REVOKE', $3)`,
      [crypto.randomUUID(), link.link_id, reasonCode],
    );
    return link.link_id;
  });
  if (getStudyzhouseConfig().integrationEnabled) await deliverRevocations({ linkId, client });
  const { status } = await one(pool, `SELECT status FROM studyzhouse_account_links WHERE link_id = $1`, [linkId]);
  return { linkId, status };
}

/** Each operation is leased in its own statement, so parallel workers never send it twice at once. */
async function deliverRevocations({ linkId = null, limit = 20, client = studyzhouse } = {}) {
  const { rows } = await pool.query(
    `UPDATE studyzhouse_link_operations o
        SET attempts = o.attempts + 1, next_attempt_at = NOW() + INTERVAL '2 minutes', updated_at = NOW()
       FROM studyzhouse_account_links l
      WHERE l.link_id = o.link_id AND o.operation_id IN (
        SELECT operation_id FROM studyzhouse_link_operations
         WHERE kind = 'REVOKE' AND status = 'PENDING' AND next_attempt_at <= NOW() AND ($1::uuid IS NULL OR link_id = $1)
         ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING o.*, l.orderz_subject_id, l.student_id`,
    [linkId, limit],
  );
  const totals = { ended: 0, waiting: 0, deadLettered: 0 };
  for (const row of rows) {
    let ended = false;
    let failure = null;
    try {
      await applyLinkState(
        await client.sendRevoke({
          schemaVersion: 1,
          operationId: row.operation_id,
          linkId: row.link_id,
          orderzSubjectId: row.orderz_subject_id,
          reasonCode: row.reason_code,
        }),
      );
      ended = true;
    } catch (err) {
      if (!err.peer) throw err;
      failure = err;
      if (err.code === "LINK_NOT_FOUND" && !row.student_id) {
        // The grant never reached StudyzHouse, so there is nothing to end there.
        await inTransaction((db) => markEnded(db, row, "ORDERZHOUSE"));
        ended = true;
      }
    }
    if (ended) {
      totals.ended += 1;
      // Read the terminal qualification once the link is acknowledged as ended.
      if (row.student_id) await pool.query(`UPDATE studyzhouse_account_links SET next_sync_at = NOW() WHERE link_id = $1`, [row.link_id]);
      continue;
    }
    const dead = row.attempts >= MAX_ATTEMPTS;
    await pool.query(
      `UPDATE studyzhouse_link_operations
          SET last_error_code = $2, next_attempt_at = NOW() + make_interval(secs => $3), updated_at = NOW(),
              dead_lettered_at = CASE WHEN $4 THEN COALESCE(dead_lettered_at, NOW()) ELSE dead_lettered_at END
        WHERE operation_id = $1`,
      [row.operation_id, failure.code, failure.retryable && !dead ? retryDelaySec(row.attempts, failure.retryAfterSec) : 3600, dead],
    );
    totals[dead ? "deadLettered" : "waiting"] += 1;
  }
  return totals;
}

/** Periodic work. Safe to run from several places and after a restart: what is due is stored in the database. */
async function runSync({ limit = 50, client = studyzhouse } = {}) {
  assertStudyzhouseOutboundReady();
  const revocations = await deliverRevocations({ limit, client });
  const { rows } = await pool.query(
    `UPDATE studyzhouse_account_links SET next_sync_at = NOW() + INTERVAL '5 minutes'
      WHERE link_id IN (
        SELECT link_id FROM studyzhouse_account_links WHERE next_sync_at <= NOW() AND status <> 'ENDING'
         ORDER BY next_sync_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING link_id`,
    [limit],
  );
  const links = { checked: rows.length, ok: 0, errors: {} };
  for (const { link_id: linkId } of rows) {
    const { errorCode } = await syncLink(linkId, { client });
    if (errorCode) links.errors[errorCode] = (links.errors[errorCode] || 0) + 1;
    else links.ok += 1;
  }
  const alerts = await one(
    pool,
    `SELECT (SELECT COUNT(*)::int FROM studyzhouse_link_operations WHERE status = 'PENDING' AND dead_lettered_at IS NOT NULL) AS stuck_revocations,
            (SELECT COUNT(*)::int FROM studyzhouse_account_links
              WHERE status = 'ACTIVE' AND COALESCE(last_verified_at, confirmed_at) < NOW() - INTERVAL '24 hours') AS links_silent_24h`,
  );
  return { revocations, links, alerts };
}

module.exports = {
  CONSENT_VERSION,
  startLink,
  refreshLink,
  confirmLink,
  endLink,
  syncLink,
  applyLinkState,
  deliverRevocations,
  runSync,
  safeActivationUrl,
  safeContinueUrl,
};
