const express = require("express");
const rateLimit = require("express-rate-limit");
const { requireAuth, requireRole } = require("../middleware/rbacMiddleware");
const { rateLimitJsonHandler, userOrIpKey } = require("../middleware/rateLimitHelpers");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { getFreelancerReadiness, getTrainingStatus } = require("../services/freelancerReadinessService");
const accountLinks = require("../services/studyzhouseAccountLinkService");

const router = express.Router();
const auth = [requireAuth, requireRole("freelancer")];
const whenEnabled = (flag) => (req, res, next) =>
  getStudyzhouseConfig()[flag] ? next() : res.status(404).json({ success: false, code: "NOT_FOUND" });

const limiter = (scope, max, windowMs) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => userOrIpKey(scope, req),
    handler: rateLimitJsonHandler(scope, "محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.", { windowMsFallback: windowMs }),
  });
const linkLimiter = limiter("training_link", 10, 60 * 60 * 1000);
// The page asks every few seconds while a link is waiting, and possibly from two tabs.
const refreshLimiter = limiter("training_link_refresh", 40, 60 * 1000);
// Guards the password as well as the code; StudyzHouse also allows only five wrong codes.
const confirmLimiter = limiter("training_link_confirm", 10, 15 * 60 * 1000);

/** Tokens are signed only at sign-in, so their issue time is when the person last proved who they are. */
const signedInAt = (req) => (Number.isFinite(req.user?.iat) ? new Date(req.user.iat * 1000) : null);

const handle = (work) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, data: await work(req) });
  } catch (err) {
    return next(err);
  }
};

router.get(
  "/readiness",
  whenEnabled("guidedOverviewEnabled"),
  ...auth,
  handle((req) => getFreelancerReadiness(req.auth.userId)),
);

const training = [whenEnabled("integrationEnabled"), ...auth];

router.post(
  "/training/link",
  ...training,
  linkLimiter,
  handle((req) =>
    accountLinks.startLink({
      freelancerUserId: req.auth.userId,
      consent: req.body?.consent,
      restart: req.body?.restart === true,
    }),
  ),
);

router.post(
  "/training/link/refresh",
  ...training,
  refreshLimiter,
  handle(async (req) => {
    const { status, errorCode } = await accountLinks.refreshLink({ freelancerUserId: req.auth.userId });
    return { status, synced: !errorCode, trainingStatus: await getTrainingStatus(req.auth.userId) };
  }),
);

router.post(
  "/training/link/confirm",
  ...training,
  confirmLimiter,
  handle((req) =>
    accountLinks.confirmLink({
      freelancerUserId: req.auth.userId,
      candidateId: req.body?.candidateId,
      code: req.body?.confirmationCode,
      consent: req.body?.consent,
      currentPassword: req.body?.currentPassword,
      authenticatedAt: signedInAt(req),
    }),
  ),
);

module.exports = router;
