/**
 * StudyzHouse integration config. Every control is off unless its variable is explicitly set.
 * Secrets come from env only. Each direction has its own credential.
 */
const MAX_SKEW_SEC = 300;
const MIN_SECRET_BYTES = 32;
/** What gives a right to training. The default is nothing: this is a management decision. */
const ENTITLEMENT_SOURCES = Object.freeze(["valid_package", "training_purchase"]);

const truthy = (v) => ["1", "true", "yes", "on"].includes(String(v || "").trim().toLowerCase());
const text = (v) => String(v || "").trim();

/** "courseId@3,courseId@2": accepted pairs. The first one is offered to new learners. */
function parseCoursePolicies(raw) {
  return text(raw)
    .split(",")
    .map((pair) => /^([A-Za-z0-9_-]{1,128})@([1-9]\d{0,15})$/.exec(pair.trim()))
    .filter((m) => m && Number.isSafeInteger(Number(m[2])))
    .map((m) => ({ courseId: m[1], policyVersion: Number(m[2]) }));
}

function parseInstant(raw) {
  const date = new Date(text(raw) || NaN);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getStudyzhouseConfig(env = process.env) {
  const sources = text(env.STUDYZHOUSE_ENTITLEMENT_SOURCES).toLowerCase().split(",").map((s) => s.trim());
  const integrationEnabled = truthy(env.STUDYZHOUSE_INTEGRATION_ENABLED);
  const coursePolicies = parseCoursePolicies(env.STUDYZHOUSE_COURSE_POLICIES);
  const credential = (name) => ({
    keyId: text(env[`STUDYZHOUSE_${name}_KEY_ID`]),
    secret: text(env[`STUDYZHOUSE_${name}_SECRET`]),
  });
  return {
    integrationEnabled,
    /** New learners can start: an approved course is configured. */
    trainingOpen: integrationEnabled && coursePolicies.length > 0,
    shadowEnabled: truthy(env.STUDYZHOUSE_SHADOW_ENABLED),
    guidedOverviewEnabled: truthy(env.FREELANCER_GUIDED_OVERVIEW_ENABLED),
    enforcementEnabled: truthy(env.STUDYZHOUSE_ENFORCEMENT_ENABLED),
    legacyCoursesRetired: truthy(env.LEGACY_COURSES_RETIRED),
    /** When the rule starts. It is not an exemption by registration date. Missing or invalid = not started. */
    enforcementStartsAt: parseInstant(env.STUDYZHOUSE_ENFORCEMENT_STARTS_AT),
    entitlementSources: ENTITLEMENT_SOURCES.filter((s) => sources.includes(s)),
    coursePolicies,
    apiOrigin: text(env.STUDYZHOUSE_API_ORIGIN).replace(/\/$/, ""),
    browserOrigin: text(env.STUDYZHOUSE_BROWSER_ORIGIN).replace(/\/$/, ""),
    inbound: credential("INBOUND"),
    /** Only during a key rotation. */
    inboundPrevious: credential("INBOUND_PREVIOUS"),
    outbound: credential("OUTBOUND"),
    maxSkewSec: MAX_SKEW_SEC,
    timeoutMs: 8000,
  };
}

function configError(code, statusCode) {
  return Object.assign(new Error("StudyzHouse integration is not available."), { statusCode, code });
}

const credentialReady = ({ keyId, secret }) => keyId.length >= 8 && Buffer.byteLength(secret, "utf8") >= MIN_SECRET_BYTES;

/** Plain HTTP is for isolated loopback testing only. */
function isLoopbackTesting(hostname, env = process.env) {
  const shared = [env.NODE_ENV, env.APP_ENV].some((v) => ["production", "staging"].includes(text(v).toLowerCase()));
  return !shared && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/** An origin has no path, query or credentials. */
function isSafeOrigin(value, env = process.env) {
  try {
    const url = new URL(value);
    if (url.origin !== value) return false;
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackTesting(url.hostname, env));
  } catch {
    return false;
  }
}

function assertSeparateSecrets(cfg) {
  const inbound = [cfg.inbound.secret, cfg.inboundPrevious.secret].filter(Boolean);
  if (inbound.includes(cfg.outbound.secret)) throw configError("INTEGRATION_MISCONFIGURED", 503);
}

function assertStudyzhouseInboundReady(env = process.env) {
  const cfg = getStudyzhouseConfig(env);
  if (!cfg.integrationEnabled) throw configError("INTEGRATION_DISABLED", 404);
  if (!credentialReady(cfg.inbound)) throw configError("INTEGRATION_MISCONFIGURED", 503);
  assertSeparateSecrets(cfg);
  return cfg;
}

function assertStudyzhouseOutboundReady(env = process.env) {
  const cfg = getStudyzhouseConfig(env);
  if (!cfg.integrationEnabled) throw configError("INTEGRATION_DISABLED", 404);
  if (!credentialReady(cfg.outbound) || !isSafeOrigin(cfg.apiOrigin, env) || !isSafeOrigin(cfg.browserOrigin, env)) {
    throw configError("INTEGRATION_MISCONFIGURED", 503);
  }
  assertSeparateSecrets(cfg);
  return cfg;
}

module.exports = {
  ENTITLEMENT_SOURCES,
  credentialReady,
  isLoopbackTesting,
  getStudyzhouseConfig,
  assertStudyzhouseInboundReady,
  assertStudyzhouseOutboundReady,
};
