/** StudyzHouse to OrderzHouse request authentication (contract V1-U1, sections 2 and 3). */
const crypto = require("node:crypto");
const { pool } = require("../config/db");
const { assertStudyzhouseInboundReady, credentialReady, isLoopbackTesting } = require("../config/studyzhouseIntegration");
const { PATHS, verifySignature } = require("../utils/studyzhouseContract");

const MESSAGES = {
  VALIDATION_ERROR: "The request is not valid.",
  INVALID_SIGNATURE: "The request could not be authenticated.",
  STALE_REQUEST: "The request time is outside the allowed window.",
  REPLAYED_REQUEST: "This request was already received.",
  HTTPS_REQUIRED: "HTTPS is required.",
  INTEGRATION_DISABLED: "Not found.",
  INTEGRATION_MISCONFIGURED: "The integration is not available.",
  TEMPORARILY_UNAVAILABLE: "Temporarily unavailable. Try again later.",
  RATE_LIMITED: "Too many requests.",
  LINK_NOT_CONFIRMED: "Confirmation pending.",
};

function sendError(res, status, code) {
  return res.status(status).json({ success: false, error: { code, message: MESSAGES[code] || "The state was not accepted." } });
}

const digest = (v) => crypto.createHash("sha256").update(v).digest();
const sameText = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

/** Durable across restarts and instances. Kept 20 minutes; the contract asks for at least 15. */
async function reserveNonce(keyId, nonce) {
  await pool.query(
    `DELETE FROM studyzhouse_request_nonces WHERE ctid IN (
       SELECT ctid FROM studyzhouse_request_nonces WHERE seen_at < NOW() - INTERVAL '20 minutes' LIMIT 200)`,
  );
  const { rowCount } = await pool.query(
    `INSERT INTO studyzhouse_request_nonces (key_id, nonce) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [keyId, nonce],
  );
  return rowCount === 1;
}

/** Expects `req.body` to be the raw Buffer. The nonce is reserved only after the signature is valid. */
async function requireStudyzhouseAuth(req, res, next) {
  try {
    const cfg = assertStudyzhouseInboundReady();
    if (!req.secure && !isLoopbackTesting(req.hostname)) return sendError(res, 403, "HTTPS_REQUIRED");
    const header = (name) => (typeof req.headers[name] === "string" ? req.headers[name] : "");
    const keyId = header("x-integration-key");
    const timestamp = header("x-integration-timestamp");
    const nonce = header("x-integration-nonce");
    const credential = [cfg.inbound, cfg.inboundPrevious].find((c) => credentialReady(c) && sameText(c.keyId, keyId));
    // originalUrl is the path StudyzHouse signed. A query, trailing slash or other spelling is not that path.
    const canonicalPath = req.method === "POST" && req.originalUrl === PATHS.events;
    if (!credential || !canonicalPath || !/^\d{10}$/.test(timestamp) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) {
      return sendError(res, 401, "INVALID_SIGNATURE");
    }
    const parts = { method: "POST", path: PATHS.events, timestamp, nonce, rawBody: Buffer.isBuffer(req.body) ? req.body : "" };
    if (!verifySignature(credential.secret, parts, header("x-integration-signature"))) {
      return sendError(res, 401, "INVALID_SIGNATURE");
    }
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > cfg.maxSkewSec) return sendError(res, 401, "STALE_REQUEST");
    if (!(await reserveNonce(credential.keyId, nonce))) return sendError(res, 401, "REPLAYED_REQUEST");
    req.studyzhouseKeyId = credential.keyId;
    return next();
  } catch (err) {
    if (err.statusCode) return sendError(res, err.statusCode, err.code);
    return next(err);
  }
}

module.exports = { requireStudyzhouseAuth, sendError };
