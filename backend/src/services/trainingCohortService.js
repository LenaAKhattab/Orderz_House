/**
 * Reversible, training-only protection for existing freelancers.
 * propose → (owner approval) → approve → optionally revoke. Proposals have no effect. Nothing here
 * changes identity, company approval, payment, subscription or membership rows.
 */
const crypto = require("node:crypto");
const { pool } = require("../config/db");
const { PROTECTIVE_COHORTS } = require("../utils/freelancerReadinessModel");

/** @param {{ freelancerUserId: number, cohortCode: string, basis?: object }[]} members */
async function proposeCohortBatch(members) {
  if (members.some((m) => !PROTECTIVE_COHORTS.includes(m.cohortCode))) throw new Error("Unknown protective cohort.");
  const batchId = crypto.randomUUID();
  const { rowCount } = await pool.query(
    `INSERT INTO freelancer_training_cohorts (batch_id, freelancer_user_id, cohort_code, basis)
     SELECT $1, m."freelancerUserId", m."cohortCode", COALESCE(m.basis, '{}'::jsonb)
       FROM jsonb_to_recordset($2::jsonb) AS m("freelancerUserId" bigint, "cohortCode" text, basis jsonb)
     ON CONFLICT (freelancer_user_id) WHERE status <> 'revoked' DO NOTHING`,
    [batchId, JSON.stringify(members)],
  );
  return { batchId, proposed: rowCount, alreadyCovered: members.length - rowCount };
}

/** expectedCount must match, so a batch that changed after review cannot be approved by accident. */
async function approveCohortBatch({ batchId, actorUserId, approvalReference, expectedCount }) {
  if (!String(approvalReference || "").trim()) throw new Error("approvalReference is required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(
      `UPDATE freelancer_training_cohorts
          SET status = 'approved', approved_at = NOW(), approved_by_user_id = $2, approval_reference = $3
        WHERE batch_id = $1 AND status = 'proposed'`,
      [batchId, Number(actorUserId), approvalReference],
    );
    if (rowCount !== expectedCount) throw new Error(`Batch has ${rowCount} proposals, expected ${expectedCount}.`);
    await client.query("COMMIT");
    return { approved: rowCount };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function revokeCohortBatch({ batchId, actorUserId, reason }) {
  const { rowCount } = await pool.query(
    `UPDATE freelancer_training_cohorts
        SET status = 'revoked', revoked_at = NOW(), revoked_by_user_id = $2, revoke_reason = $3
      WHERE batch_id = $1 AND status <> 'revoked'`,
    [batchId, Number(actorUserId), String(reason || "") || null],
  );
  return { revoked: rowCount };
}

module.exports = { proposeCohortBatch, approveCohortBatch, revokeCohortBatch };
