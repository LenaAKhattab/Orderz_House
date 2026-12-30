/**
 * The internal courses are retired. Installed apps still open them, so they get one clear message about where
 * training is now. No course content is served and nothing is written.
 */
const express = require("express");
const { requireAuth, requireRole } = require("../middleware/rbacMiddleware");

const MESSAGE = "انتقل التدريب إلى منصة StudyzHouse. تابعه من لوحة التحكم على orderzhouse.com أو من آخر إصدار من التطبيق.";

const router = express.Router();
const auth = [requireAuth, requireRole("freelancer")];

router.get("/course-side-text-ad", ...auth, (req, res) => res.json({ success: true, data: null }));
router.all(["/courses", "/courses/*path"], ...auth, (req, res) =>
  res.status(410).json({ success: false, code: "INTERNAL_COURSES_RETIRED", message: MESSAGE }),
);

module.exports = router;
