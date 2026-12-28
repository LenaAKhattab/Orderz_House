const express = require("express");
const rateLimit = require("express-rate-limit");
const { getStudyzhouseConfig } = require("../config/studyzhouseIntegration");
const { requireStudyzhouseAuth } = require("../middleware/studyzhouseIntegrationAuth");
const { ingestQualificationState } = require("../services/studyzhouseQualificationService");

const router = express.Router();

// Off: the integration does not exist as far as any caller can tell.
router.use((req, res, next) =>
  getStudyzhouseConfig().integrationEnabled ? next() : res.status(404).json({ success: false, code: "NOT_FOUND" }),
);
router.use(rateLimit({ windowMs: 60_000, max: 600, standardHeaders: true, legacyHeaders: false }));
router.use(
  express.json({
    limit: "16kb",
    verify: (req, _res, buf) => {
      req.rawBody = Buffer.from(buf);
    },
  }),
);

router.post("/v1/qualification-events", requireStudyzhouseAuth, async (req, res, next) => {
  try {
    const { outcome, code, httpStatus } = await ingestQualificationState(req.body);
    return res.status(httpStatus).json({ success: httpStatus === 200, outcome, ...(code ? { code } : {}) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
