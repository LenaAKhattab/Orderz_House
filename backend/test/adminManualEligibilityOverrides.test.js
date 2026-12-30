/**
 * Super Admin manual identity + course completion overrides.
 * Pure gate math plus source contracts (no fake files, no fake lesson progress).
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  isIdentityGateApproved,
  composeOrderReadiness,
} = require("../src/utils/adminEligibilityGates");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const serviceSrc = read("src/services/superAdminUsersControlService.js");
const routesSrc = read("src/routes/superAdminUsersControlRoutes.js");
const validatorsSrc = read("src/validators/superAdminUsersControlValidators.js");
const kycSrc = read("src/services/freelancerAccountActivationKycService.js");
const migrationSrc = read("sql/migrations/198_admin_manual_eligibility_overrides.sql");

function sliceBetween(src, start, end) {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `missing ${start}`);
  const j = src.indexOf(end, i + start.length);
  assert.ok(j > i, `missing ${end}`);
  return src.slice(i, j);
}

describe("identity gate", () => {
  it("manual approval passes identity without a platform upload", () => {
    assert.equal(isIdentityGateApproved({ platformStatus: "none", manualStatus: "approved" }), true);
    assert.equal(isIdentityGateApproved({ platformStatus: "approved", manualStatus: null }), true);
  });

  it("does not accept pending, rejected, or revoked identity", () => {
    assert.equal(isIdentityGateApproved({ platformStatus: "pending_review", manualStatus: null }), false);
    assert.equal(isIdentityGateApproved({ platformStatus: "rejected", manualStatus: "revoked" }), false);
    assert.equal(isIdentityGateApproved({ platformStatus: "none", manualStatus: "revoked" }), false);
  });
});

describe("order readiness", () => {
  it("stays ineligible when the package gate fails", () => {
    const training = { configured: true, allComplete: true };
    const readiness = composeOrderReadiness({
      accountActive: true,
      identityApproved: true,
      packageEligible: false,
      packageReason: "no_subscription",
      training,
    });
    assert.equal(readiness.eligible, false);
    assert.equal(readiness.badge, "غير مؤهل لاستقبال الطلبات");
    assert.equal(readiness.gates.find((g) => g.code === "package").passed, false);
    assert.equal(readiness.gates.find((g) => g.code === "identity").passed, true);
    assert.equal(readiness.gates.find((g) => g.code === "training").passed, true);
  });

  it("is eligible when account, identity, package, and required training pass", () => {
    const training = { configured: true, allComplete: true };
    const readiness = composeOrderReadiness({
      accountActive: true,
      identityApproved: true,
      packageEligible: true,
      training,
    });
    assert.equal(readiness.eligible, true);
    assert.equal(readiness.badge, "مؤهل لاستقبال الطلبات");
  });

  it("stays ineligible while the required training is not complete", () => {
    const training = { configured: true, allComplete: false };
    const readiness = composeOrderReadiness({
      accountActive: true,
      identityApproved: true,
      packageEligible: true,
      training,
    });
    assert.equal(readiness.eligible, false);
    assert.equal(readiness.gates.find((g) => g.code === "training").state, "failed");
  });
});

describe("manual override source contracts", () => {
  it("stores manual identity without creating KYC files", () => {
    const block = sliceBetween(serviceSrc, "async function applyManualIdentityAction", "async function cancelCurrentPlan");
    assert.match(block, /freelancer_identity_manual_verifications/);
    assert.match(block, /manual_identity_approved/);
    assert.doesNotMatch(block, /id_front_file_key|id_back_file_key|placeholder/);
    assert.doesNotMatch(block, /INSERT INTO freelancer_account_activation_requests/);
    assert.match(block, /alreadyApproved/);
    assert.match(block, /status = 'revoked'/);
  });

  it("records method and does not auto-activate the subscription", () => {
    const block = sliceBetween(serviceSrc, "async function applyManualIdentityAction", "async function cancelCurrentPlan");
    assert.match(block, /verification_method/);
    assert.doesNotMatch(block, /activation_status/);
    assert.match(serviceSrc, /manual_identity_approved/);
    assert.match(serviceSrc, /manual_identity_revoked/);
  });

  it("keeps the normal uploaded-identity approval", () => {
    assert.match(serviceSrc, /approveActivationRequest/);
    assert.match(validatorsSrc, /manual_identity_approved/);
  });

  it("keeps these actions behind super admin routes", () => {
    assert.match(routesSrc, /requireSuperAdmin/);
    assert.match(routesSrc, /\/users\/:userId\/identity/);
    assert.doesNotMatch(routesSrc, /\/users\/:userId\/training/, "staff cannot mark training as done");
    assert.doesNotMatch(routesSrc, /requireAnyRole\(\["admin"/);
  });

  it("accepts manual identity in the company-approval identity gate", () => {
    assert.match(kycSrc, /isManualIdentityApproved/);
    assert.match(kycSrc, /manual_admin/);
  });

  it("migration 198 is additive and does not backfill", () => {
    assert.match(migrationSrc, /CREATE TABLE IF NOT EXISTS freelancer_identity_manual_verifications/);
    assert.match(migrationSrc, /ADD COLUMN IF NOT EXISTS completion_source/);
    assert.match(migrationSrc, /198_admin_manual_eligibility_overrides/);
    assert.doesNotMatch(migrationSrc, /DROP TABLE|DELETE FROM users|UPDATE users SET/);
    assert.match(serviceSrc, /orderReadiness/);
    assert.match(serviceSrc, /composeOrderReadiness/);
  });
});
