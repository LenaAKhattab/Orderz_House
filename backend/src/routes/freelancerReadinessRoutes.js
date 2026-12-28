const express = require("express");
const { requireAuth, requireRole } = require("../middleware/rbacMiddleware");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { getFreelancerReadiness } = require("../services/freelancerReadinessService");
const accountLinks = require("../services/studyzhouseAccountLinkService");
const { sendActivationGrant } = require("../services/studyzhouseClient");

const router = express.Router();
const auth = [requireAuth, requireRole("freelancer")];
const whenEnabled = (flag) => (req, res, next) =>
  getStudyzhouseConfig()[flag] ? next() : res.status(404).json({ success: false, code: "NOT_FOUND" });

router.get("/readiness", whenEnabled("guidedOverviewEnabled"), ...auth, async (req, res, next) => {
  try {
    return res.json({ success: true, data: await getFreelancerReadiness(req.auth.userId) });
  } catch (err) {
    return next(err);
  }
});

router.post("/training/activation-grants", whenEnabled("integrationEnabled"), ...auth, async (req, res, next) => {
  try {
    const grant = await accountLinks.createActivationGrant({
      freelancerUserId: req.auth.userId,
      courseId: req.body?.courseId,
      consent: req.body?.consent,
    });
    // After commit. If StudyzHouse is down the grant stays queued and is retried.
    const [delivery] = await accountLinks.deliverDueGrants({ send: sendActivationGrant, grantId: grant.grantId });
    return res.status(202).json({
      success: true,
      data: { grantId: grant.grantId, status: delivery?.status || grant.status, activationUrl: delivery?.activationUrl || null },
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
