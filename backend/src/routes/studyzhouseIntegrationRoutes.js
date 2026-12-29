const express = require("express");
const rateLimit = require("express-rate-limit");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { requireStudyzhouseAuth, sendError } = require("../middleware/studyzhouseIntegrationAuth");
const { ingestSnapshot } = require("../services/studyzhouseQualificationService");

const router = express.Router();
const limiter = (options) =>
  rateLimit({
    windowMs: 60_000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMITED"),
    ...options,
  });

// Off: the integration does not exist as far as any caller can tell.
router.use((_req, res, next) =>
  getStudyzhouseConfig().integrationEnabled ? next() : sendError(res, 404, "INTEGRATION_DISABLED"),
);
router.use(limiter({ max: 1200 }));
// Raw bytes first: the signature covers exactly what was sent, and nothing is parsed before it is checked.
router.use(express.raw({ type: () => true, limit: "16kb", inflate: false }));

router.post(
  "/v1/qualification-events",
  requireStudyzhouseAuth,
  limiter({ keyGenerator: (req) => `studyzhouse:${req.studyzhouseKeyId}` }),
  async (req, res, next) => {
    try {
      let body;
      try {
        body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(req.body));
      } catch {
        return sendError(res, 422, "INVALID_PAYLOAD");
      }
      const result = await ingestSnapshot(body);
      if (result.outcome === "REJECTED") return sendError(res, result.httpStatus, result.code);
      const { outcome, eventId, revision } = result;
      return res.json({ success: true, data: { outcome, eventId, revision } });
    } catch (err) {
      return next(err);
    }
  },
);

router.use((_req, res) => sendError(res, 404, "INTEGRATION_DISABLED"));

// eslint-disable-next-line no-unused-vars
router.use((err, _req, res, _next) => {
  if (err.type === "entity.too.large") return sendError(res, 413, "VALIDATION_ERROR");
  if (err.status >= 400 && err.status < 500) return sendError(res, 400, "VALIDATION_ERROR");
  console.error("[studyzhouse] receiver error", err.code || err.name);
  return sendError(res, 503, "TEMPORARILY_UNAVAILABLE");
});

module.exports = router;
