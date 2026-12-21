/**
 * Identity recapture / reverification — focused unit tests (no database, synthetic images).
 * Run: node --test test/identityRecapture.test.js
 */
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/identity_recapture_placeholder";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");

const gate = require("../src/services/freelancerIdentityGate");
const kyc = require("../src/services/freelancerAccountActivationKycService");
const rec = require("../src/services/identityRecaptureService");
const { sanitizeIdentityImage } = require("../src/services/identityImageSanitizer");

const approved = { id: 5, status: "approved", id_front_file_key: "local:a", id_back_file_key: "local:b" };

describe("canonical identity state with recapture", () => {
  it("current approval is verified", () => {
    const s = gate.resolveCanonicalIdentityState({ platformRow: approved });
    assert.equal(s.verified, true);
    assert.equal(s.recaptureRequired, false);
  });
  it("invalidated approval + open recapture => not verified, legacy 'rejected', resubmittable", () => {
    const s = gate.resolveCanonicalIdentityState({
      platformRow: { ...approved, invalidated_at: new Date() },
      recaptureRow: { id: 9, status: "open", requested_sides: "back", reason_code: "glare", source_request_id: 5 },
    });
    assert.equal(s.verified, false);
    assert.equal(s.status, "rejected");
    assert.equal(s.canResubmit, true);
    assert.equal(s.recaptureRequired, true);
    assert.equal(s.recapture.sides, "back");
    assert.equal(s.historicallyApproved, true);
  });
  it("pending resubmission during recapture shows pending, not recapture", () => {
    const s = gate.resolveCanonicalIdentityState({
      platformRow: { id: 6, status: "pending_review" },
      recaptureRow: { id: 9, status: "open", requested_sides: "front" },
    });
    assert.equal(s.status, "pending_review");
    assert.equal(s.recaptureRequired, false);
  });
  it("revoked manual verification never bypasses", () => {
    const s = gate.resolveCanonicalIdentityState({
      platformRow: { ...approved, invalidated_at: new Date() },
      manualRow: { status: "revoked", revoked_at: new Date() },
      recaptureRow: { id: 9, status: "open", requested_sides: "both" },
    });
    assert.equal(s.verified, false);
  });
  it("isPlatformApprovalCurrent", () => {
    assert.equal(gate.isPlatformApprovalCurrent(approved), true);
    assert.equal(gate.isPlatformApprovalCurrent({ ...approved, invalidated_at: new Date() }), false);
    assert.equal(gate.isPlatformApprovalCurrent({ status: "rejected" }), false);
  });
});

describe("selective side submission plan (server-enforced)", () => {
  it("no recapture requires both sides", () => {
    assert.throws(() => kyc.planSubmissionSides({ hasFront: true }), (e) => e.publicCode.endsWith("BACK_REQUIRED"));
    assert.deepEqual(kyc.planSubmissionSides({ hasFront: true, hasBack: true }), { sides: "both", reuseFront: false, reuseBack: false });
  });
  it("front recapture requires front and reuses back", () => {
    const r = { requested_sides: "front" };
    assert.throws(() => kyc.planSubmissionSides({ recapture: r, hasBack: true }), (e) => e.publicCode.endsWith("FRONT_REQUIRED"));
    assert.deepEqual(kyc.planSubmissionSides({ recapture: r, hasFront: true }), { sides: "front", reuseFront: false, reuseBack: true });
  });
  it("old clients sending both sides are accepted without reuse", () => {
    assert.deepEqual(kyc.planSubmissionSides({ recapture: { requested_sides: "back" }, hasFront: true, hasBack: true }), {
      sides: "back", reuseFront: false, reuseBack: false,
    });
  });
  it("both-sides recapture requires both", () => {
    assert.throws(() => kyc.planSubmissionSides({ recapture: { requested_sides: "both" }, hasFront: true }));
  });
});

describe("recapture input validation", () => {
  it("validates sides, reason, notes for other, and explicit confirmation", () => {
    assert.throws(() => rec.validateRecaptureInput({ sides: "left", reasonCode: "blurry", confirm: true }), (e) => e.publicCode === "IDENTITY_RECAPTURE_SIDES_INVALID");
    assert.throws(() => rec.validateRecaptureInput({ sides: "front", reasonCode: "", confirm: true }), (e) => e.publicCode === "IDENTITY_RECAPTURE_REASON_REQUIRED");
    assert.throws(() => rec.validateRecaptureInput({ sides: "front", reasonCode: "other", confirm: true }), (e) => e.publicCode === "IDENTITY_RECAPTURE_NOTES_REQUIRED");
    assert.throws(() => rec.validateRecaptureInput({ sides: "front", reasonCode: "blurry", confirm: "yes" }), (e) => e.publicCode === "IDENTITY_RECAPTURE_CONFIRM_REQUIRED");
    assert.deepEqual(rec.validateRecaptureInput({ sides: "BOTH", reasonCode: "expired", confirm: true }), { sides: "both", reasonCode: "expired", notes: null });
  });
  it("all seven reasons are supported", () => {
    assert.deepEqual([...rec.RECAPTURE_REASONS], ["blurry", "cropped", "glare", "incorrect_document", "approved_by_mistake", "expired", "other"]);
  });
  it("non-staff cannot request a recapture", async () => {
    await assert.rejects(
      rec.requestIdentityRecapture({ requestId: 1, actorUserId: 2, roleNames: ["freelancer"], sides: "front", reasonCode: "blurry", confirm: true }),
      (e) => e.statusCode === 403,
    );
  });
});

describe("identity image sanitizer", () => {
  it("strips EXIF/GPS and re-encodes JPEG", async () => {
    const src = await sharp({ create: { width: 900, height: 560, channels: 3, background: "#cde" } })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Make: "SPECIMEN-CAM" }, IFD3: { GPSLatitudeRef: "N" } } })
      .toBuffer();
    assert.ok((await sharp(src).metadata()).exif);
    const out = await sanitizeIdentityImage({ buffer: src, mimetype: "image/jpeg" }, "front");
    const md = await sharp(out.buffer).metadata();
    assert.equal(md.format, "jpeg");
    assert.equal(md.exif, undefined);
    assert.equal(out.mimetype, "image/jpeg");
  });
  it("rejects non-images regardless of declared MIME", async () => {
    await assert.rejects(sanitizeIdentityImage({ buffer: Buffer.from("not an image"), mimetype: "image/jpeg" }), (e) => e.statusCode === 400);
  });
  it("rejects tiny images", async () => {
    const tiny = await sharp({ create: { width: 100, height: 60, channels: 3, background: "#fff" } }).png().toBuffer();
    await assert.rejects(sanitizeIdentityImage({ buffer: tiny, mimetype: "image/png" }), (e) => e.statusCode === 400);
  });
});
