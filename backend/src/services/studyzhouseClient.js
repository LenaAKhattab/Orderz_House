/**
 * Outbound calls to StudyzHouse. Never call this inside a database transaction or an order path.
 * Request bodies carry opaque identifiers only; responses and secrets are never logged.
 */
const crypto = require("node:crypto");
const { assertStudyzhouseOutboundReady } = require("../config/studyzhouseIntegration");
const { buildSigningPayload, signHmacSha256Hex } = require("../utils/fazatCrypto");

const MAX_RESPONSE_BYTES = 64 * 1024;

function clientError(code, { retryable }) {
  return Object.assign(new Error("StudyzHouse request failed."), { code, retryable });
}

async function signedRequest(method, path, body, { idempotencyKey = null, fetchImpl = fetch } = {}) {
  const cfg = assertStudyzhouseOutboundReady();
  const url = new URL(`${cfg.baseUrl}${path}`);
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const signature = signHmacSha256Hex(
    cfg.outbound.secret,
    buildSigningPayload({ timestamp, nonce, method, pathWithQuery: `${url.pathname}${url.search}`, rawBody }),
  );

  let response;
  let raw;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        ...(rawBody ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        "X-Integration-Key": cfg.outbound.keyId,
        "X-Integration-Timestamp": timestamp,
        "X-Integration-Nonce": nonce,
        "X-Integration-Signature": signature,
      },
      body: rawBody || undefined,
      redirect: "error",
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    raw = await response.text();
  } catch (err) {
    throw clientError(err?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR", { retryable: true });
  }
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 429 || response.status === 408;
    throw clientError(`HTTP_${response.status}`, { retryable });
  }
  if (raw.length > MAX_RESPONSE_BYTES) throw clientError("RESPONSE_TOO_LARGE", { retryable: false });
  try {
    return JSON.parse(raw);
  } catch {
    throw clientError("INVALID_RESPONSE", { retryable: true });
  }
}

async function sendActivationGrant(grant, options = {}) {
  return signedRequest("POST", "/integrations/orderzhouse/v1/activation-grants", grant, {
    ...options,
    idempotencyKey: grant.grantId,
  });
}

async function fetchQualification({ linkId, courseId }, options = {}) {
  const path = `/integrations/orderzhouse/v1/qualifications/${encodeURIComponent(linkId)}/${encodeURIComponent(courseId)}`;
  return signedRequest("GET", path, undefined, options);
}

module.exports = { sendActivationGrant, fetchQualification };
