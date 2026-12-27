const { pool } = require("../config/db");
const { runInSavepoint } = require("../config/afterCommit");

/**
 * Staff notification role + dashboard base for a recipient: super admins have their own dashboard routes.
 * Best-effort: inside a transaction the lookup is savepoint-isolated and falls back to the admin dashboard.
 * @returns {Promise<{ role: "admin" | "super_admin", base: string }>}
 */
async function getStaffNotificationTarget(userId, db) {
  const runner = db || pool;
  let isSuper = false;
  try {
    const { rows } = await runInSavepoint(runner, () =>
      runner.query(
        `SELECT (u.role = 'super_admin' OR EXISTS (
            SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id AND r.name = 'super_admin')) AS is_super
           FROM users u WHERE u.id = $1`,
        [Number(userId)],
      ),
    );
    isSuper = rows[0]?.is_super === true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[notifications] staff role lookup failed:", err?.message || err);
  }
  return isSuper
    ? { role: "super_admin", base: "/dashboard/super-admin" }
    : { role: "admin", base: "/dashboard/admin" };
}

module.exports = { getStaffNotificationTarget };
