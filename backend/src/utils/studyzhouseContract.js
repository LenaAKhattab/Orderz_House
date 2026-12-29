/**
 * Shared contract V1-U1: message validation and signing.
 * The frozen schemas in backend/contracts are the single source for shapes; this file adds the rules a schema
 * cannot express. Do not redefine fields, enums or paths here.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SCHEMA_DIR = path.join(__dirname, "..", "..", "contracts", "studyzhouse-v1-u1", "schemas");
const schema = (name) => JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${name}.schema.json`), "utf8"));
const SCHEMAS = Object.freeze({
  grantRequest: schema("grant-request"),
  grantResponse: schema("grant-response"),
  linkState: schema("link-state"),
  confirmRequest: schema("confirm-request"),
  revokeRequest: schema("revoke-request"),
  snapshot: schema("qualification-snapshot"),
  eventAck: schema("event-ack"),
  error: schema("error"),
  successEnvelope: schema("success-envelope"),
});

const SH_PREFIX = "/api/v1/integrations/orderzhouse/v1";
const PATHS = Object.freeze({
  grants: `${SH_PREFIX}/activation-grants`,
  link: (linkId) => `${SH_PREFIX}/links/${linkId}`,
  confirm: (linkId) => `${SH_PREFIX}/links/${linkId}/confirm`,
  revoke: (linkId) => `${SH_PREFIX}/links/${linkId}/revoke`,
  qualification: (linkId, courseId) => `${SH_PREFIX}/qualifications/${linkId}/${courseId}`,
  events: "/api/integrations/studyzhouse/v1/qualification-events",
});
const SNAPSHOT_FIELDS = Object.freeze([...SCHEMAS.snapshot.required].sort());
const REVOKE_REASONS = Object.freeze(SCHEMAS.revokeRequest.properties.reasonCode.enum);
const CLOCK_TOLERANCE_MS = 300 * 1000;

const TYPE_CHECKS = {
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
  string: (v) => typeof v === "string",
  integer: (v) => Number.isInteger(v),
  null: (v) => v === null,
};
const KEYWORDS = new Set([
  "$schema", "title", "format", "type", "const", "enum", "pattern", "maxLength", "minimum", "maximum",
  "required", "properties", "additionalProperties", "anyOf", "allOf", "if", "then", "else",
]);

/** The JSON Schema keywords these frozen schemas use. An unknown keyword is an error, never ignored. */
function matches(s, value) {
  for (const key of Object.keys(s)) if (!KEYWORDS.has(key)) throw new Error(`Unsupported schema keyword: ${key}`);
  if (s.type && !TYPE_CHECKS[s.type](value)) return false;
  if ("const" in s && value !== s.const) return false;
  if (s.enum && !s.enum.includes(value)) return false;
  if (typeof value === "string") {
    if (s.pattern && !new RegExp(s.pattern, "u").test(value)) return false;
    if (s.maxLength !== undefined && value.length > s.maxLength) return false;
    if (s.format === "date-time" && !isRealInstant(value)) return false;
  }
  if (typeof value === "number") {
    if (s.minimum !== undefined && value < s.minimum) return false;
    if (s.maximum !== undefined && value > s.maximum) return false;
  }
  if (TYPE_CHECKS.object(value)) {
    if (s.required?.some((key) => !Object.hasOwn(value, key))) return false;
    if (s.additionalProperties === false && Object.keys(value).some((key) => !Object.hasOwn(s.properties, key))) return false;
    for (const [key, child] of Object.entries(s.properties || {})) {
      if (Object.hasOwn(value, key) && !matches(child, value[key])) return false;
    }
  }
  if (s.anyOf && !s.anyOf.some((child) => matches(child, value))) return false;
  if (s.allOf && !s.allOf.every((child) => matches(child, value))) return false;
  if (s.if) {
    const branch = matches(s.if, value) ? s.then : s.else;
    if (branch && !matches(branch, value)) return false;
  }
  return true;
}

/** Refuses dates such as 30 February, which Date would silently move. */
function isRealInstant(value) {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

const canonicalInstant = (value) => (value === null ? null : new Date(value).toISOString());
const fail = (code) => ({ ok: false, code });

/** @returns {{ ok: true, value: object } | { ok: false, code: string }} */
function validateSnapshot(body, { now = new Date() } = {}) {
  if (!TYPE_CHECKS.object(body)) return fail("INVALID_PAYLOAD");
  if (body.schemaVersion !== 1) return fail("schemaVersion" in body ? "UNSUPPORTED_SCHEMA_VERSION" : "INVALID_PAYLOAD");
  const shape = { ...SCHEMAS.snapshot, allOf: undefined };
  delete shape.allOf;
  if ("evidenceType" in body && !SCHEMAS.snapshot.properties.evidenceType.enum.includes(body.evidenceType)) {
    return fail("EVIDENCE_NOT_ACCEPTED");
  }
  if (!matches(shape, body)) return fail("INVALID_PAYLOAD");
  if (body.completedRequiredLessons > body.requiredLessons || body.passedRequiredTasks > body.requiredTasks) {
    return fail("INVALID_PAYLOAD");
  }
  const updatedAt = Date.parse(body.updatedAt);
  if (updatedAt > now.getTime() + CLOCK_TOLERANCE_MS) return fail("INVALID_PAYLOAD");
  if (body.qualificationStatus === "QUALIFIED" && body.evidenceType !== "REAL_AUTOMATIC") return fail("EVIDENCE_NOT_ACCEPTED");
  if (!matches(SCHEMAS.snapshot, body)) return fail("QUALIFICATION_INCONSISTENT");
  if (body.qualificationStatus === "QUALIFIED") {
    const complete =
      body.completedRequiredLessons === body.requiredLessons &&
      body.passedRequiredTasks === body.requiredTasks &&
      Date.parse(body.qualifiedAt) <= updatedAt;
    if (!complete) return fail("QUALIFICATION_INCONSISTENT");
  }
  return {
    ok: true,
    value: { ...body, updatedAt: canonicalInstant(body.updatedAt), qualifiedAt: canonicalInstant(body.qualifiedAt) },
  };
}

/** Compares parsed values in a fixed field order, never the JSON text. */
function snapshotHash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(SNAPSHOT_FIELDS.map((f) => value[f]))).digest("hex");
}

function canonicalString({ method, path: externalPath, timestamp, nonce, rawBody }) {
  const bodyHash = crypto.createHash("sha256").update(rawBody || "").digest("hex");
  return ["v1", method, externalPath, timestamp, nonce, bodyHash].join("\n");
}

/** `rawBody` is the exact Buffer or UTF-8 string on the wire. */
function signRequest(secret, parts) {
  return `v1=${crypto.createHmac("sha256", Buffer.from(secret, "utf8")).update(canonicalString(parts), "utf8").digest("hex")}`;
}

function verifySignature(secret, parts, signature) {
  if (!/^v1=[0-9a-f]{64}$/.test(signature)) return false;
  return crypto.timingSafeEqual(Buffer.from(signRequest(secret, parts)), Buffer.from(signature));
}

module.exports = {
  SCHEMAS,
  PATHS,
  REVOKE_REASONS,
  matches,
  validateSnapshot,
  snapshotHash,
  canonicalString,
  signRequest,
  verifySignature,
};
