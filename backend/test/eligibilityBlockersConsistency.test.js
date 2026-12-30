/**
 * Drawer blockers must match canonical order-readiness gates.
 * A disabled exam or unconfigured training course is not a blocker.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  composeOrderReadiness,
} = require("../src/utils/adminEligibilityGates");

const serviceSrc = fs.readFileSync(
  path.join(__dirname, "..", "src", "services", "superAdminUsersControlService.js"),
  "utf8",
);

function readiness(overrides = {}) {
  return composeOrderReadiness({
    accountActive: overrides.accountActive !== false,
    identityApproved: overrides.identityApproved !== false,
    packageEligible: overrides.packageEligible !== false,
    packageReason: overrides.packageReason || null,
    training: overrides.training || { configured: false, allComplete: true },
  });
}

describe("eligibility blockers consistency", () => {
  it("does not block when training does not apply", () => {
    const result = readiness({ training: { configured: false, allComplete: false } });
    assert.equal(result.gates.find((g) => g.code === "training").state, "not_applicable");
    assert.equal(result.eligible, true);
    assert.deepEqual(result.blockers, []);
  });

  it("blocks on training that applies and is not complete", () => {
    const result = readiness({ training: { configured: true, allComplete: false } });
    assert.equal(result.eligible, false);
    assert.deepEqual(result.blockers.map((b) => b.code), ["training"]);
  });

  it("blocks company_pending as a package blocker", () => {
    const result = readiness({
      packageEligible: false,
      packageReason: "company_activation_pending",
    });
    const packageBlocker = result.blockers.find((b) => b.code === "package");
    assert.ok(packageBlocker);
    assert.equal(packageBlocker.message, "بانتظار تفعيل الشركة");
  });

  it("blocks missing identity", () => {
    const result = readiness({ identityApproved: false });
    assert.equal(result.blockers.some((b) => b.code === "identity"), true);
    assert.equal(result.eligible, false);
  });

  it("blocks an inactive account", () => {
    const result = readiness({ accountActive: false });
    assert.equal(result.blockers.some((b) => b.code === "account_active"), true);
  });

  it("never returns blockers when eligible is true", () => {
    const cases = [
      readiness(),
      readiness({ training: { configured: true, allComplete: true } }),
    ];
    for (const result of cases) {
      if (result.eligible) assert.equal(result.blockers.length, 0);
    }
    assert.equal(cases.every((result) => result.eligible), true);
  });

  it("stops deriving drawer blockers from the global pending-exam counter", () => {
    const start = serviceSrc.indexOf("function buildBlockers");
    const end = serviceSrc.indexOf("async function getStats", start);
    const block = serviceSrc.slice(start, end);
    assert.match(block, /orderReadiness\?\.blockers/);
    assert.doesNotMatch(block, /pendingFinalTest/);
    assert.doesNotMatch(block, /اختبار نهائي معلّق/);
  });
});
