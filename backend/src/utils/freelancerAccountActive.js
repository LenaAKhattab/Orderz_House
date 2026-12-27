const { pool } = require("../config/db");
const { createPublicApiError } = require("./publicApiError");

/** Award-time re-check: a freelancer deactivated after applying must not receive the work. */
async function assertFreelancerAccountActive(freelancerUserId, db) {
  const { rows } = await (db || pool).query(`SELECT is_active FROM users WHERE id = $1 LIMIT 1`, [Number(freelancerUserId)]);
  if (rows[0]?.is_active === true) return;
  throw createPublicApiError("حساب المستقل غير مفعّل حاليًا، ولا يمكن إسناد العمل إليه.", 409, "FREELANCER_ACCOUNT_INACTIVE");
}

module.exports = { assertFreelancerAccountActive };
