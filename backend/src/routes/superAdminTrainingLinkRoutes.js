/** Support only: read a training link, or end it. There is no reset and no way to mark it as passed here; a Super Admin
 * approval is a separate record (superAdminReadinessService) and leaves the link untouched.
 */
const express = require("express");
const { param } = require("express-validator");
const { pool } = require("../config/db");
const { requireAuth, requireSuperAdmin } = require("../middleware/rbacMiddleware");
const validateRequest = require("../middleware/validateRequest");
const { adminWriteLimiter } = require("../middleware/orderWriteRateLimiters");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const accountLinks = require("../services/studyzhouseAccountLinkService");

const router = express.Router();
// Links can still be ended after the integration is switched off, as long as it has been configured.
const configured = (req, res, next) => {
  const config = getStudyzhouseConfig();
  return config.integrationEnabled || config.shadowEnabled ? next() : res.status(404).json({ success: false, code: "NOT_FOUND" });
};
const guard = [configured, requireAuth, requireSuperAdmin, param("userId").isInt({ min: 1 }), validateRequest];

router.get("/users/:userId/training-link", ...guard, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT l.link_id AS "linkId", l.status, l.course_id AS "courseId", l.confirmed_at AS "confirmedAt",
              l.last_verified_at AS "lastVerifiedAt", l.last_sync_error_code AS "lastSyncErrorCode",
              l.end_origin AS "endOrigin", l.end_reason_code AS "endReasonCode", l.ended_at AS "endedAt",
              s.qualification_status AS "qualificationStatus"
         FROM studyzhouse_account_links l
         LEFT JOIN studyzhouse_qualification_snapshots s ON s.link_id = l.link_id
        WHERE l.freelancer_user_id = $1 ORDER BY l.created_at DESC LIMIT 20`,
      [Number(req.params.userId)],
    );
    return res.json({ success: true, data: { links: rows } });
  } catch (err) {
    return next(err);
  }
});

router.post("/users/:userId/training-link/end", ...guard, adminWriteLimiter, async (req, res, next) => {
  try {
    const data = await accountLinks.endLink({
      freelancerUserId: Number(req.params.userId),
      actorUserId: req.auth.userId,
      reasonCode: req.body?.reasonCode,
      note: req.body?.note,
      currentPassword: req.body?.currentPassword,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
