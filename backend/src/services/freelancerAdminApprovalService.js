/**
 * A Super Admin's decision that one requirement is met for one freelancer (migration 225).
 * It is never evidence: it does not change users.email_verified, StudyzHouse rows, payments or membership dates.
 */
const { pool } = require("../config/db");

/**
 * Whether the email step is met for WORK. Signing in and password recovery must keep using email_verified alone:
 * they depend on who owns the address, which nobody else can decide.
 */
const emailAcceptedForWorkSql = (alias) => `(COALESCE(${alias}.email_verified, FALSE) OR EXISTS (
  SELECT 1 FROM freelancer_admin_approvals faa
   WHERE faa.freelancer_user_id = ${alias}.id AND faa.requirement = 'email' AND faa.status = 'approved'))`;

/** @returns {Promise<{ training: object|null, email: object|null }>} */
async function getActiveApprovals(freelancerUserId, client = null) {
  const { rows } = await (client || pool).query(
    `SELECT a.requirement, a.reason, a.approved_at, a.approved_by_user_id,
            TRIM(CONCAT_WS(' ', u.first_name, u.family_name)) AS approved_by_name
       FROM freelancer_admin_approvals a
       LEFT JOIN users u ON u.id = a.approved_by_user_id
      WHERE a.freelancer_user_id = $1 AND a.status = 'approved'`,
    [Number(freelancerUserId)],
  );
  const active = { training: null, email: null };
  for (const row of rows) {
    active[row.requirement] = {
      reason: row.reason,
      approvedAt: row.approved_at,
      approvedByAdminId: String(row.approved_by_user_id),
      approvedByName: row.approved_by_name || null,
    };
  }
  return active;
}

/** False when it was already approved. */
async function approveRequirement({ freelancerUserId, requirement, actorUserId, reason }, client) {
  const { rowCount } = await client.query(
    `INSERT INTO freelancer_admin_approvals (freelancer_user_id, requirement, reason, approved_by_user_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (freelancer_user_id, requirement) WHERE status = 'approved' DO NOTHING`,
    [Number(freelancerUserId), requirement, reason, Number(actorUserId)],
  );
  return rowCount > 0;
}

/** False when there was nothing to revoke. */
async function revokeRequirement({ freelancerUserId, requirement, actorUserId, reason }, client) {
  const { rowCount } = await client.query(
    `UPDATE freelancer_admin_approvals
        SET status = 'revoked', revoked_at = NOW(), revoked_by_user_id = $3, revoke_reason = $4
      WHERE freelancer_user_id = $1 AND requirement = $2 AND status = 'approved'`,
    [Number(freelancerUserId), requirement, Number(actorUserId), reason],
  );
  return rowCount > 0;
}

module.exports = { emailAcceptedForWorkSql, getActiveApprovals, approveRequirement, revokeRequirement };
