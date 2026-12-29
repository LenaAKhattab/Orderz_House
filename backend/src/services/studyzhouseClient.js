/**
 * Signed calls to StudyzHouse (contract V1-U1, sections 2, 3 and 8).
 * Never call this inside a database transaction or an order path. Bodies, codes, tokens and secrets are never logged.
 */
const crypto = require("node:crypto");
const { assertStudyzhouseOutboundReady } = require("../config/studyzhouseIntegration");
const { SCHEMAS, PATHS, matches, signRequest } = require("../utils/studyzhouseContract");

const MAX_RESPONSE_BYTES = 64 * 1024;
const RETRYABLE_STATUS = new Set([408, 429]);

function clientError(code, { retryable = false, httpStatus = null, retryAfterSec = null } = {}) {
  return Object.assign(new Error("StudyzHouse request failed."), { code, retryable, httpStatus, retryAfterSec, peer: true });
}

function parseRetryAfter(value) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(3600, Math.ceil(seconds)) : null;
}

/** Sends one attempt with its own nonce and timestamp. Returns the validated inner `data`. */
async function signedRequest(method, path, { body, idempotencyKey, dataSchema, okStatuses = [200], fetchImpl = fetch } = {}) {
  const cfg = assertStudyzhouseOutboundReady();
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  let response;
  let raw;
  try {
    response = await fetchImpl(`${cfg.apiOrigin}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(rawBody ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        "X-Integration-Key": cfg.outbound.keyId,
        "X-Integration-Timestamp": timestamp,
        "X-Integration-Nonce": nonce,
        "X-Integration-Signature": signRequest(cfg.outbound.secret, { method, path, timestamp, nonce, rawBody }),
      },
      body: rawBody || undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    raw = await response.text();
  } catch (err) {
    throw clientError(err?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR", { retryable: true });
  }
  const httpStatus = response.status;
  if (httpStatus >= 300 && httpStatus < 400) throw clientError("REDIRECT_REFUSED", { httpStatus });
  let envelope = null;
  if (raw.length <= MAX_RESPONSE_BYTES) {
    try {
      envelope = JSON.parse(raw);
    } catch {
      envelope = null;
    }
  }
  if (!okStatuses.includes(httpStatus)) {
    const code = matches(SCHEMAS.error, envelope) ? envelope.error.code : `HTTP_${httpStatus}`;
    throw clientError(code, {
      httpStatus,
      retryable: httpStatus >= 500 || RETRYABLE_STATUS.has(httpStatus) || code === "INTEGRATION_DISABLED",
      retryAfterSec: parseRetryAfter(response.headers.get("retry-after")),
    });
  }
  // A 200 page from a proxy is not an answer from StudyzHouse.
  if (!matches(SCHEMAS.successEnvelope, envelope) || !matches(dataSchema, envelope.data)) {
    throw clientError("INVALID_RESPONSE", { httpStatus, retryable: true });
  }
  return envelope.data;
}

function assertSameIds(data, expected) {
  for (const [key, value] of Object.entries(expected)) {
    if (data[key] !== value) throw clientError("RESPONSE_MISMATCH");
  }
  return data;
}

async function sendGrant(grant, options = {}) {
  const data = await signedRequest("POST", PATHS.grants, {
    ...options,
    body: grant,
    idempotencyKey: grant.grantId,
    dataSchema: SCHEMAS.grantResponse,
    okStatuses: [200, 201],
  });
  const { linkId, orderzSubjectId, courseId, policyVersion, grantId } = grant;
  return assertSameIds(data, { linkId, orderzSubjectId, courseId, policyVersion, grantId });
}

async function fetchLinkState(linkId, options = {}) {
  const data = await signedRequest("GET", PATHS.link(linkId), { ...options, dataSchema: SCHEMAS.linkState });
  return assertSameIds(data, { linkId });
}

async function sendConfirm(request, options = {}) {
  const data = await signedRequest("POST", PATHS.confirm(request.linkId), {
    ...options,
    body: request,
    idempotencyKey: request.operationId,
    dataSchema: SCHEMAS.linkState,
  });
  const { linkId, orderzSubjectId, courseId, policyVersion, grantId, studentId, operationId } = request;
  return assertSameIds(data, {
    linkId, orderzSubjectId, courseId, policyVersion, grantId, studentId,
    linkStatus: "ACTIVE",
    confirmationOperationId: operationId,
  });
}

async function sendRevoke(request, options = {}) {
  const data = await signedRequest("POST", PATHS.revoke(request.linkId), {
    ...options,
    body: request,
    idempotencyKey: request.operationId,
    dataSchema: SCHEMAS.linkState,
  });
  const { linkId, orderzSubjectId } = request;
  return assertSameIds(data, { linkId, orderzSubjectId, linkStatus: "ENDED" });
}

async function fetchQualification({ linkId, courseId }, options = {}) {
  const data = await signedRequest("GET", PATHS.qualification(linkId, courseId), { ...options, dataSchema: SCHEMAS.snapshot });
  return assertSameIds(data, { linkId, courseId });
}

module.exports = { clientError, sendGrant, fetchLinkState, sendConfirm, sendRevoke, fetchQualification };
