/**
 * StudyzHouse integration config. Every control is off unless its variable is explicitly set.
 * Secrets come from env only. Each direction has its own credential.
 */

const MAX_SKEW_SEC = 300;
const MIN_SECRET_LENGTH = 32;
const ENTITLEMENT_POLICIES = Object.freeze(["none", "verified_freelancers"]);

function truthy(v) {
  return ["1", "true", "yes", "on"].includes(String(v || "").trim().toLowerCase());
}

function text(v) {
  return String(v || "").trim();
}

/** "courseId@policyVersion,courseId@policyVersion": the only pairs accepted as qualification. */
function parseCoursePolicies(raw) {
  return text(raw)
    .split(",")
    .map((pair) => {
      const at = pair.lastIndexOf("@");
      if (at < 1) return null;
      const courseId = pair.slice(0, at).trim();
      const policyVersion = pair.slice(at + 1).trim();
      return courseId && policyVersion ? { courseId, policyVersion } : null;
    })
    .filter(Boolean);
}

function parseInstant(raw) {
  const value = text(raw);
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getStudyzhouseConfig(env = process.env) {
  const policy = text(env.STUDYZHOUSE_ENTITLEMENT_POLICY).toLowerCase();
  return {
    integrationEnabled: truthy(env.STUDYZHOUSE_INTEGRATION_ENABLED),
    shadowEnabled: truthy(env.STUDYZHOUSE_SHADOW_ENABLED),
    guidedOverviewEnabled: truthy(env.FREELANCER_GUIDED_OVERVIEW_ENABLED),
    enforcementEnabled: truthy(env.STUDYZHOUSE_ENFORCEMENT_ENABLED),
    legacyCoursesRetired: truthy(env.LEGACY_COURSES_RETIRED),
    /** Accounts created before this instant are never enforced. Missing or invalid = nobody is. */
    enforcementNewUsersFrom: parseInstant(env.STUDYZHOUSE_ENFORCEMENT_NEW_USERS_FROM),
    entitlementPolicy: ENTITLEMENT_POLICIES.includes(policy) ? policy : "none",
    coursePolicies: parseCoursePolicies(env.STUDYZHOUSE_COURSE_POLICIES),
    baseUrl: text(env.STUDYZHOUSE_BASE_URL).replace(/\/+$/, ""),
    /** Page a linked freelancer opens to continue. Not part of the server contract. */
    learnerUrl: text(env.STUDYZHOUSE_LEARNER_URL),
    inbound: { keyId: text(env.STUDYZHOUSE_INBOUND_KEY_ID), secret: text(env.STUDYZHOUSE_INBOUND_SECRET) },
    outbound: { keyId: text(env.STUDYZHOUSE_OUTBOUND_KEY_ID), secret: text(env.STUDYZHOUSE_OUTBOUND_SECRET) },
    maxSkewSec: MAX_SKEW_SEC,
    timeoutMs: 8000,
  };
}

function configError(code, statusCode = 503) {
  const err = new Error("StudyzHouse integration is not available.");
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function credentialReady({ keyId, secret }) {
  return keyId.length >= 8 && secret.length >= MIN_SECRET_LENGTH;
}

function isSafeBaseUrl(baseUrl, env = process.env) {
  try {
    const url = new URL(baseUrl);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === "https:") return true;
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    return url.protocol === "http:" && local && text(env.NODE_ENV).toLowerCase() !== "production";
  } catch {
    return false;
  }
}

function assertStudyzhouseInboundReady(env = process.env) {
  const cfg = getStudyzhouseConfig(env);
  if (!cfg.integrationEnabled) throw configError("STUDYZHOUSE_DISABLED", 404);
  if (!credentialReady(cfg.inbound)) throw configError("STUDYZHOUSE_MISCONFIGURED");
  if (cfg.inbound.secret === cfg.outbound.secret) throw configError("STUDYZHOUSE_SHARED_SECRET_REUSED");
  return cfg;
}

function assertStudyzhouseOutboundReady(env = process.env) {
  const cfg = getStudyzhouseConfig(env);
  if (!cfg.integrationEnabled) throw configError("STUDYZHOUSE_DISABLED", 404);
  if (!credentialReady(cfg.outbound) || !isSafeBaseUrl(cfg.baseUrl, env)) {
    throw configError("STUDYZHOUSE_MISCONFIGURED");
  }
  if (cfg.inbound.secret === cfg.outbound.secret) throw configError("STUDYZHOUSE_SHARED_SECRET_REUSED");
  return cfg;
}

module.exports = {
  isSafeBaseUrl,
  getStudyzhouseConfig,
  parseCoursePolicies,
  assertStudyzhouseInboundReady,
  assertStudyzhouseOutboundReady,
  MAX_SKEW_SEC,
};
