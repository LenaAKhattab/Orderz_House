/**
 * Integration contract V1 — pure validation of a StudyzHouse qualification state.
 * Specification: docs/integrations/studyzhouse/CONTRACT_V1.md
 * Enum values are OrderzHouse's proposal until StudyzHouse confirms them.
 */
const crypto = require("node:crypto");

const SCHEMA_VERSION = "1";

const ENROLLMENT_STATUSES = Object.freeze(["active", "completed", "suspended", "cancelled"]);
const ASSESSMENT_STATUSES = Object.freeze(["locked", "ready", "submitted", "under_review", "passed", "failed"]);
const QUALIFICATION_STATUSES = Object.freeze(["not_qualified", "qualified", "revoked", "expired"]);
/** Evidence that may support "qualified". */
const QUALIFYING_EVIDENCE_TYPES = Object.freeze(["human_reviewed", "verified_assessment"]);
const EVIDENCE_TYPES = Object.freeze(["none", ...QUALIFYING_EVIDENCE_TYPES]);

const FIELDS = Object.freeze([
  "eventId",
  "schemaVersion",
  "revision",
  "linkId",
  "orderzSubjectId",
  "studentId",
  "courseId",
  "enrollmentId",
  "enrollmentStatus",
  "policyVersion",
  "requiredLessons",
  "completedRequiredLessons",
  "requiredTasks",
  "passedRequiredTasks",
  "finalAssessmentStatus",
  "qualificationStatus",
  "evidenceType",
  "qualifiedAt",
  "updatedAt",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPAQUE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

const isUuid = (v) => typeof v === "string" && UUID_RE.test(v);
const isOpaqueId = (v) => typeof v === "string" && OPAQUE_ID_RE.test(v);
const isCount = (v) => Number.isInteger(v) && v >= 0 && v <= 10000;

function parseInstant(v) {
  if (typeof v !== "string" || !INSTANT_RE.test(v)) return null;
  const date = new Date(v);
  return Number.isNaN(date.getTime()) ? null : date;
}

function fail(code, field = null) {
  return { ok: false, code, field };
}

/** @returns {{ ok: true, value: object } | { ok: false, code: string, field: string|null }} */
function validateQualificationState(body, { now = new Date() } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("INVALID_PAYLOAD");
  if (body.schemaVersion !== SCHEMA_VERSION) return fail("UNSUPPORTED_SCHEMA_VERSION", "schemaVersion");
  // Unknown fields are refused so names, emails, submissions or files can never slip in unnoticed.
  if (Object.keys(body).some((key) => !FIELDS.includes(key))) return fail("UNEXPECTED_FIELD");
  for (const field of FIELDS) {
    if (!(field in body)) return fail("MISSING_FIELD", field);
  }

  if (!isUuid(body.linkId)) return fail("INVALID_FIELD", "linkId");
  if (!isUuid(body.orderzSubjectId)) return fail("INVALID_FIELD", "orderzSubjectId");
  for (const field of ["eventId", "studentId", "courseId", "enrollmentId"]) {
    if (!isOpaqueId(body[field])) return fail("INVALID_FIELD", field);
  }
  if (!isOpaqueId(body.policyVersion) || body.policyVersion.length > 64) return fail("INVALID_FIELD", "policyVersion");
  if (!Number.isSafeInteger(body.revision) || body.revision < 1) return fail("INVALID_FIELD", "revision");
  for (const field of ["requiredLessons", "completedRequiredLessons", "requiredTasks", "passedRequiredTasks"]) {
    if (!isCount(body[field])) return fail("INVALID_FIELD", field);
  }
  if (body.completedRequiredLessons > body.requiredLessons) return fail("INVALID_FIELD", "completedRequiredLessons");
  if (body.passedRequiredTasks > body.requiredTasks) return fail("INVALID_FIELD", "passedRequiredTasks");
  if (!ENROLLMENT_STATUSES.includes(body.enrollmentStatus)) return fail("INVALID_FIELD", "enrollmentStatus");
  if (!ASSESSMENT_STATUSES.includes(body.finalAssessmentStatus)) return fail("INVALID_FIELD", "finalAssessmentStatus");
  if (!QUALIFICATION_STATUSES.includes(body.qualificationStatus)) return fail("INVALID_FIELD", "qualificationStatus");
  // Mock, demo, self-reported and any unknown evidence is refused in every environment.
  if (!EVIDENCE_TYPES.includes(body.evidenceType)) return fail("EVIDENCE_NOT_ACCEPTED", "evidenceType");

  const updatedAt = parseInstant(body.updatedAt);
  if (!updatedAt || updatedAt.getTime() > now.getTime() + CLOCK_TOLERANCE_MS) return fail("INVALID_FIELD", "updatedAt");
  const qualifiedAt = body.qualifiedAt === null ? null : parseInstant(body.qualifiedAt);
  if (body.qualifiedAt !== null && !qualifiedAt) return fail("INVALID_FIELD", "qualifiedAt");

  if (body.qualificationStatus === "qualified") {
    if (!QUALIFYING_EVIDENCE_TYPES.includes(body.evidenceType)) return fail("EVIDENCE_NOT_ACCEPTED", "evidenceType");
    const consistent =
      qualifiedAt &&
      qualifiedAt.getTime() <= now.getTime() + CLOCK_TOLERANCE_MS &&
      ["active", "completed"].includes(body.enrollmentStatus) &&
      body.finalAssessmentStatus === "passed" &&
      body.requiredLessons + body.requiredTasks > 0 &&
      body.completedRequiredLessons === body.requiredLessons &&
      body.passedRequiredTasks === body.requiredTasks;
    if (!consistent) return fail("QUALIFICATION_INCONSISTENT", "qualificationStatus");
  }

  return {
    ok: true,
    value: {
      ...body,
      linkId: body.linkId.toLowerCase(),
      orderzSubjectId: body.orderzSubjectId.toLowerCase(),
      updatedAt: updatedAt.toISOString(),
      qualifiedAt: qualifiedAt ? qualifiedAt.toISOString() : null,
    },
  };
}

function hashFields(value, fields) {
  return crypto.createHash("sha256").update(JSON.stringify(fields.map((f) => value[f]))).digest("hex");
}

/** Whole message, for "same eventId, different content". */
const payloadHash = (value) => hashFields(value, FIELDS);
/** State without the envelope, for "same revision, different content". */
const contentHash = (value) => hashFields(value, FIELDS.filter((f) => f !== "eventId"));

module.exports = {
  SCHEMA_VERSION,
  FIELDS,
  ENROLLMENT_STATUSES,
  ASSESSMENT_STATUSES,
  QUALIFICATION_STATUSES,
  EVIDENCE_TYPES,
  QUALIFYING_EVIDENCE_TYPES,
  isUuid,
  validateQualificationState,
  payloadHash,
  contentHash,
};
