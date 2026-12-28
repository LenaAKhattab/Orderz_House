const { assertStudyzhouseInboundReady } = require("../config/studyzhouseIntegration");
const { buildSigningPayload, verifyHmacSha256Hex, timingSafeEqualString } = require("../utils/fazatCrypto");
const { consumeNonce, requestPathWithQuery, rawBodyString } = require("./fazatIntegrationAuth");

const PARTNER_CODE = "STUDYZHOUSE";

/** StudyzHouse → OrderzHouse. The nonce is stored only after the signature is valid. */
async function requireStudyzhouseAuth(req, res, next) {
  const refuse = (status, code) => res.status(status).json({ success: false, code });
  try {
    const cfg = assertStudyzhouseInboundReady();
    const header = (name) => String(req.headers[name] || "").trim();
    const timestamp = header("x-integration-timestamp");
    const nonce = header("x-integration-nonce");
    const signature = header("x-integration-signature");

    if (!timingSafeEqualString(header("x-integration-key"), cfg.inbound.keyId)) return refuse(401, "UNAUTHORIZED");
    if (!/^\d{10}$/.test(timestamp) || !/^[A-Za-z0-9-]{16,128}$/.test(nonce)) return refuse(401, "UNAUTHORIZED");
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > cfg.maxSkewSec) {
      return refuse(401, "TIMESTAMP_REJECTED");
    }
    const payload = buildSigningPayload({
      timestamp,
      nonce,
      method: req.method,
      pathWithQuery: requestPathWithQuery(req),
      rawBody: rawBodyString(req),
    });
    if (!verifyHmacSha256Hex(cfg.inbound.secret, payload, signature)) return refuse(401, "INVALID_SIGNATURE");
    if (!(await consumeNonce({ partnerCode: PARTNER_CODE, nonce, maxSkewSec: cfg.maxSkewSec }))) {
      return refuse(401, "REPLAY_REJECTED");
    }
    return next();
  } catch (err) {
    if (err.statusCode) return refuse(err.statusCode, err.code);
    return next(err);
  }
}

module.exports = { requireStudyzhouseAuth };
