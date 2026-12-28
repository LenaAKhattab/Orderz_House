/**
 * Account linking and activation grants.
 * The signed-in freelancer consents here; StudyzHouse then authenticates the learner before it sends any
 * state for the link. Email addresses are never compared or transferred.
 */
const crypto = require("node:crypto");
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const { getStudyzhouseConfig, assertStudyzhouseOutboundReady } = require("../config/studyzhouseIntegration");
const { SCHEMA_VERSION } = require("../utils/studyzhouseContract");

const CONSENT_VERSION = "2026-12-v1";
const GRANT_TTL_HOURS = 72;
const MAX_ATTEMPTS = 6;
const LEASE_MINUTES = 2;

function publicError(message, statusCode, publicCode) {
  return createAppError(message, statusCode, { exposeToClient: true, publicCode });
}

/**
 * Who may be sent to training is a management decision, so the default policy grants nobody.
 * @returns {{ entitled: boolean, basis: string|null, reason: string|null }}
 */
function resolveTrainingEntitlement({ emailVerified, isActive }, config = getStudyzhouseConfig()) {
  if (config.entitlementPolicy === "none") return { entitled: false, basis: null, reason: "policy_not_decided" };
  if (!isActive || !emailVerified) return { entitled: false, basis: null, reason: "email_not_verified" };
  return { entitled: true, basis: "verified_freelancers_policy", reason: null };
}

async function createActivationGrant({ freelancerUserId, courseId, consent }) {
  const config = assertStudyzhouseOutboundReady();
  if (consent !== true) {
    throw publicError("Confirm account linking to continue.", 400, "STUDYZHOUSE_CONSENT_REQUIRED");
  }
  const course = config.coursePolicies.find((p) => p.courseId === String(courseId || ""));
  if (!course) throw publicError("Training course not available.", 404, "STUDYZHOUSE_COURSE_UNAVAILABLE");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Locks the user row, so two clicks cannot create two links.
    const { rows: users } = await client.query(
      `SELECT id, role, is_active, email_verified FROM users WHERE id = $1 FOR NO KEY UPDATE`,
      [Number(freelancerUserId)],
    );
    const user = users[0];
    if (!user || user.role !== "freelancer") throw publicError("Freelancer account required.", 403, "FREELANCER_REQUIRED");
    const entitlement = resolveTrainingEntitlement(
      { emailVerified: user.email_verified === true, isActive: user.is_active === true },
      config,
    );
    if (!entitlement.entitled) {
      throw publicError("Training is not available for this account yet.", 403, "STUDYZHOUSE_NOT_ENTITLED");
    }

    const { rows: links } = await client.query(
      `SELECT * FROM studyzhouse_account_links WHERE freelancer_user_id = $1 AND status <> 'revoked'`,
      [user.id],
    );
    let link = links[0];
    if (!link) {
      const inserted = await client.query(
        `INSERT INTO studyzhouse_account_links
           (link_id, freelancer_user_id, orderz_subject_id, consented_at, consent_version)
         VALUES ($1, $2, $3, NOW(), $4) RETURNING *`,
        [crypto.randomUUID(), user.id, crypto.randomUUID(), CONSENT_VERSION],
      );
      link = inserted.rows[0];
    }
    await client.query(
      `UPDATE studyzhouse_activation_grants SET status = 'expired', updated_at = NOW()
        WHERE link_id = $1 AND status = 'pending' AND expires_at <= NOW()`,
      [link.link_id],
    );
    const { rows: open } = await client.query(
      `SELECT * FROM studyzhouse_activation_grants
        WHERE link_id = $1 AND course_id = $2 AND status = 'pending'`,
      [link.link_id, course.courseId],
    );
    let grant = open[0];
    if (!grant) {
      const inserted = await client.query(
        `INSERT INTO studyzhouse_activation_grants
           (grant_id, link_id, course_id, policy_version, entitlement_basis, expires_at)
         VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(hours => $6)) RETURNING *`,
        [crypto.randomUUID(), link.link_id, course.courseId, course.policyVersion, entitlement.basis, GRANT_TTL_HOURS],
      );
      grant = inserted.rows[0];
    }
    await client.query("COMMIT");
    return { grantId: grant.grant_id, linkId: link.link_id, courseId: grant.course_id, status: grant.status };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Deliver due grants. Each one is leased in its own short statement before the request, so parallel
 * workers never send the same grant at once and no transaction is open during network time.
 */
async function deliverDueGrants({ send, grantId = null, limit = 20 } = {}) {
  const { rows } = await pool.query(
    `UPDATE studyzhouse_activation_grants g
        SET attempts = g.attempts + 1,
            next_attempt_at = NOW() + make_interval(mins => $3),
            updated_at = NOW()
       FROM studyzhouse_account_links l
      WHERE g.link_id = l.link_id
        AND l.status <> 'revoked'
        AND g.grant_id IN (
          SELECT grant_id FROM studyzhouse_activation_grants
           WHERE status = 'pending' AND next_attempt_at <= NOW() AND expires_at > NOW()
             AND ($1::uuid IS NULL OR grant_id = $1)
           ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING g.*, l.orderz_subject_id`,
    [grantId, limit, LEASE_MINUTES],
  );
  const results = [];
  for (const row of rows) {
    try {
      const response = await send({
        grantId: row.grant_id,
        schemaVersion: SCHEMA_VERSION,
        linkId: row.link_id,
        orderzSubjectId: row.orderz_subject_id,
        courseId: row.course_id,
        policyVersion: row.policy_version,
        issuedAt: row.created_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
      });
      if (response?.grantId !== row.grant_id) {
        throw Object.assign(new Error("Grant response mismatch."), { code: "RESPONSE_MISMATCH", retryable: false });
      }
      await pool.query(
        `UPDATE studyzhouse_activation_grants
            SET status = 'accepted', accepted_at = NOW(), last_error_code = NULL, updated_at = NOW()
          WHERE grant_id = $1 AND status = 'pending'`,
        [row.grant_id],
      );
      results.push({ grantId: row.grant_id, status: "accepted", activationUrl: safeActivationUrl(response.activationUrl) });
    } catch (err) {
      const final = err.retryable === false || row.attempts >= MAX_ATTEMPTS;
      // 1, 4, 16, 64, 256 minutes.
      const delayMinutes = 4 ** (row.attempts - 1);
      await pool.query(
        `UPDATE studyzhouse_activation_grants
            SET status = $2::varchar, last_error_code = $3,
                next_attempt_at = NOW() + make_interval(mins => $4), updated_at = NOW()
          WHERE grant_id = $1 AND status = 'pending'`,
        [row.grant_id, final ? "failed" : "pending", String(err.code || "UNKNOWN").slice(0, 64), delayMinutes],
      );
      results.push({ grantId: row.grant_id, status: final ? "failed" : "pending", activationUrl: null });
    }
  }
  return results;
}

/** Only a link on the configured StudyzHouse origin is ever shown to a freelancer. */
function safeActivationUrl(raw, config = getStudyzhouseConfig()) {
  try {
    const url = new URL(String(raw));
    return url.origin === new URL(config.baseUrl).origin && !url.username ? url.toString() : null;
  } catch {
    return null;
  }
}

async function revokeLink({ linkId, actorUserId, reason }) {
  const { rows } = await pool.query(
    `UPDATE studyzhouse_account_links
        SET status = 'revoked', revoked_at = NOW(), revoked_by_user_id = $2, revoke_reason = $3, updated_at = NOW()
      WHERE link_id = $1 AND status <> 'revoked' RETURNING link_id`,
    [linkId, Number(actorUserId), String(reason || "").slice(0, 500) || null],
  );
  return Boolean(rows[0]);
}

module.exports = {
  CONSENT_VERSION,
  resolveTrainingEntitlement,
  createActivationGrant,
  deliverDueGrants,
  safeActivationUrl,
  revokeLink,
};
