/**
 * Super Admin User Control Center 3.0 — workspace API: permissions, privacy allowlists,
 * pagination bounds and role-aware sections. Pure/unit level (no database).
 */
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/sa_user_workspace_test_placeholder";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ws = require("../src/services/superAdminUserWorkspaceService");

const src = (p) => fs.readFileSync(path.join(__dirname, "..", "src", p), "utf8");
const routesSrc = src("routes/superAdminUsersControlRoutes.js");
const serviceSrc = src("services/superAdminUserWorkspaceService.js");
// Code only (comments may legitimately name the columns that are never exposed).
const serviceCode = serviceSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const detailSrc = src("services/superAdminUsersControlService.js");
const validatorsSrc = src("validators/superAdminUsersControlValidators.js");

describe("UCC 3.0 — permissions", () => {
  it("the section route is Super Admin only and validated", () => {
    assert.match(
      routesSrc,
      /router\.get\(\s*"\/users\/:userId\/workspace\/:section",\s*\.\.\.guard,\s*userSectionValidators,\s*validateRequest,/,
    );
    assert.match(routesSrc, /const guard = \[requireAuth, requireSuperAdmin\]/);
    assert.match(validatorsSrc, /param\("section"\)\s*\.isIn\(/);
    assert.match(validatorsSrc, /query\("pageSize"\)\.optional\(\)\.isInt\(\{ min: 1, max: 50 \}\)/);
  });

  it("workspace sections are read-only (no write SQL)", () => {
    assert.doesNotMatch(serviceSrc, /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i);
  });
});

describe("UCC 3.0 — privacy allowlists", () => {
  it("never selects secrets or raw payment identifiers", () => {
    for (const forbidden of [
      "password_hash",
      "stripe_customer_id",
      "stripe_session_id",
      "stripe_payment_intent_id",
      "provider_checkout_session_id",
      "provider_payment_id",
      "id_front_file_key,",
      "secure_token_hash",
    ]) {
      assert.ok(!serviceCode.includes(forbidden), forbidden);
    }
    assert.doesNotMatch(serviceSrc, /SELECT\s+\*\s+FROM\s+users/i);
  });

  it("hides government identifiers and third-party phones from legacy answers", () => {
    for (const f of ["national_id", "social_security_number", "reference_1_phone", "reference_2_phone"]) {
      assert.ok(ws.LEGACY_RESTRICTED_FIELDS.includes(f), f);
      assert.ok(!ws.LEGACY_ALLOWED_FIELDS.includes(f), f);
    }
    assert.ok(ws.LEGACY_ALLOWED_FIELDS.includes("birth_date"));
    assert.ok(ws.LEGACY_ALLOWED_FIELDS.includes("nationality"));
  });

  it("masks payout references", () => {
    assert.equal(ws.maskReference("TRX-998877"), "••••8877");
    assert.equal(ws.maskReference("12"), "••••");
    assert.equal(ws.maskReference(null), null);
  });

  it("identity images stay behind the authenticated KYC route", () => {
    assert.match(serviceSrc, /reviewPath: `\/dashboard\/super-admin\/freelancer-activation-requests\/\$\{r\.id\}`/);
    assert.match(serviceSrc, /\(r\.id_front_file_key IS NOT NULL\) AS has_front/);
  });

  it("maps extended profile fields without fabricating values", () => {
    const m = ws.mapExtendedProfileFields({
      website_url: "  ",
      linkedin_url: "https://linkedin.example/specimen",
      freelancer_member_id: null,
      privacy_accepted: null,
      legacy_work_areas: ["writing", null],
      must_change_password: false,
    });
    assert.equal(m.links.website, null);
    assert.equal(m.links.linkedin, "https://linkedin.example/specimen");
    assert.equal(m.memberId, null);
    assert.equal(m.privacyAccepted, null);
    assert.deepEqual(m.legacyWorkAreas, ["writing"]);
    assert.equal(m.mustChangePassword, false);
  });

  it("normalizes legacy invite answer shapes", () => {
    assert.equal(ws.legacyValue({ value: "عمّان" }), "عمّان");
    assert.equal(ws.legacyValue(["Word", " ", "Excel"]), "Word، Excel");
    assert.equal(ws.legacyValue(true), true);
    assert.equal(ws.legacyValue("  "), null);
    assert.equal(ws.legacyValue(null), null);
  });
});

describe("UCC 3.0 — role-aware sections & pagination", () => {
  it("freelancer-only panels are not offered to clients or staff", () => {
    const client = ws.sectionsForRole("client");
    const admin = ws.sectionsForRole("admin");
    for (const s of ["identity", "subscriptions", "training", "restrictions"]) {
      assert.ok(!client.includes(s), s);
      assert.ok(!admin.includes(s), s);
    }
    assert.deepEqual(admin, ["overview", "personal", "audit"]);
    assert.ok(ws.sectionsForRole("freelancer").includes("restrictions"));
  });

  it("clamps page and pageSize server-side", () => {
    assert.deepEqual(ws.paging({}), { page: 1, pageSize: 10, offset: 0 });
    assert.deepEqual(ws.paging({ page: "3", pageSize: "500" }), { page: 3, pageSize: 50, offset: 100 });
    assert.deepEqual(ws.paging({ page: "-4", pageSize: "0" }), { page: 1, pageSize: 10, offset: 0 });
  });

  it("every list query is server-paginated", () => {
    const listQueries = serviceSrc.match(/COUNT\(\*\) OVER\(\)::int AS total/g) || [];
    assert.ok(listQueries.length >= 8, String(listQueries.length));
    assert.match(serviceSrc, /LIMIT \$2 OFFSET \$3/);
  });

  it("rejects unknown sections", async () => {
    await assert.rejects(() => ws.getUserSection(1, "passwords", {}), /قسم غير معروف/);
  });
});

describe("UCC 3.0 — detail endpoint performance & consistency", () => {
  it("runs independent canonical reads in parallel and lazy-loads history", () => {
    assert.match(detailSrc, /\] = await Promise\.all\(\[/);
    assert.match(detailSrc, /workspaceService\.getWorkspaceExtras\(row\)/);
    assert.match(detailSrc, /loadAuditEvents\(uid, 10\)/);
  });

  it("restriction state always resolves (never an unresolved loading state)", () => {
    assert.match(serviceSrc, /return \{ status: "not_applicable", summary: null \}/);
    assert.match(serviceSrc, /return \{ status: "unavailable", summary: null/);
    assert.match(serviceSrc, /return \{ status: "ready", summary \}/);
  });

  it("identity effective status reuses the recapture invalidation rule", () => {
    assert.match(serviceSrc, /Boolean\(r\.invalidated_at\) && r\.status === "approved"/);
  });

  it("does not record a fabricated last-login value", () => {
    assert.match(serviceSrc, /lastLoginRecorded: false/);
  });
});

describe("UCC 3.0 — account edit contract (regression)", () => {
  it("keeps the audit reason out of the account-field allowlist check", () => {
    const ctrl = fs.readFileSync(path.join(__dirname, "..", "src", "controllers", "superAdminUsersControlController.js"), "utf8");
    assert.match(ctrl, /const \{ reason, \.\.\.patch \} = req\.body \|\| \{\};/);
    assert.doesNotMatch(ctrl, /patch: req\.body \|\| \{\},/);
  });
});
