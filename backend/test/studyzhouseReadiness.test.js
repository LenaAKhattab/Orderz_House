/** StudyzHouse foundation: contract, flags, requirement decision and readiness state model (no database). */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Loading the services creates a pool object; an inert target guarantees nothing real can be reached.
process.env.DATABASE_URL = require("./helpers/integrationEnv").INTEGRATION_DISABLED_DATABASE_URL;

const contract = require("../src/utils/studyzhouseContract");
const model = require("../src/utils/freelancerReadinessModel");
const configModule = require("../src/config/studyzhouseIntegration");

const FIXTURES = path.join(__dirname, "..", "..", "docs", "integrations", "studyzhouse", "fixtures");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));
const NOW = new Date("2026-12-28T12:00:00.000Z");
const policies = [{ courseId: "c1", policyVersion: "p1" }];

const snapshot = (patch = {}) => ({
  courseId: "c1",
  policyVersion: "p1",
  enrollmentStatus: "active",
  requiredLessons: 10,
  completedRequiredLessons: 4,
  requiredTasks: 2,
  passedRequiredTasks: 0,
  finalAssessmentStatus: "locked",
  qualificationStatus: "not_qualified",
  qualifiedAt: null,
  lastSyncedAt: NOW.toISOString(),
  lastSyncErrorCode: null,
  ...patch,
});
const QUALIFIED = {
  enrollmentStatus: "completed",
  completedRequiredLessons: 10,
  passedRequiredTasks: 2,
  finalAssessmentStatus: "passed",
  qualificationStatus: "qualified",
  qualifiedAt: "2026-12-20T10:00:00.000Z",
};
const training = (snap, extra = {}) =>
  model.describeTraining({
    integrationEnabled: true,
    entitlement: { entitled: true },
    link: { status: "active" },
    snapshot: snap,
    coursePolicies: policies,
    now: NOW,
    ...extra,
  });

const NOT_ENFORCED = { applies: false, satisfied: true, reason: "enforcement_disabled" };
const facts = (patch = {}) => ({
  user: { firstName: "QA", familyName: "User", emailVerified: true, isActive: true },
  identity: { verified: true, status: "approved" },
  subscription: { paymentStatus: "not_required", activationStatus: "company_approved", status: "assigned_not_started" },
  membership: null,
  gate: { eligible: true, reason: null },
  requirement: NOT_ENFORCED,
  training: training(null, { integrationEnabled: false }),
  restrictionScopes: [],
  ...patch,
});
const stage = (p, key) => p.stages.find((s) => s.key === key).status;

describe("contract V1", () => {
  const stateful = new Set([
    "SUBJECT_MISMATCH",
    "STUDENT_MISMATCH",
    "ENROLLMENT_MISMATCH",
    "COURSE_POLICY_NOT_ACCEPTED",
    "LINK_UNKNOWN",
    "EVENT_ID_CONFLICT",
    "REVISION_CONFLICT",
  ]);

  it("accepts every valid fixture", () => {
    for (const f of fixture("qualification-events.valid")) {
      assert.equal(contract.validateQualificationState(f.body, { now: NOW }).ok, true, f.description);
    }
  });

  it("rejects mock, self-reported, inconsistent and personal-data payloads", () => {
    for (const f of fixture("qualification-events.rejected").filter((x) => !stateful.has(x.expect.code))) {
      assert.equal(contract.validateQualificationState(f.body, { now: NOW }).code, f.expect.code, f.description);
    }
  });

  it("rejects future qualification dates and impossible progress", () => {
    const valid = fixture("qualification-events.valid");
    const good = valid.find((f) => f.body.qualificationStatus === "qualified").body;
    const check = (patch) => contract.validateQualificationState({ ...good, ...patch }, { now: NOW }).ok;
    assert.equal(check({ qualifiedAt: "2027-01-05T00:00:00.000Z" }), false);
    assert.equal(check({ completedRequiredLessons: 13 }), false);
    assert.equal(check({ requiredLessons: 0, completedRequiredLessons: 0, requiredTasks: 0, passedRequiredTasks: 0 }), false);
    assert.equal(check({ revision: "9" }), false);
  });
});

describe("controls are off by default", () => {
  it("everything is disabled with an empty environment", () => {
    const cfg = configModule.getStudyzhouseConfig({});
    for (const flag of [
      "integrationEnabled",
      "shadowEnabled",
      "guidedOverviewEnabled",
      "enforcementEnabled",
      "legacyCoursesRetired",
    ]) {
      assert.equal(cfg[flag], false, flag);
    }
    assert.equal(cfg.entitlementPolicy, "none");
  });

  it("enforcement without a cutoff date applies to nobody", () => {
    const d = model.decideTrainingRequirement({
      enforcementEnabled: true,
      newUsersFrom: null,
      userCreatedAt: NOW,
      training: training(null),
    });
    assert.equal(d.applies, false);
  });

  it("needs separate credentials per direction, and https", () => {
    const secret = "s".repeat(40);
    const env = {
      STUDYZHOUSE_INTEGRATION_ENABLED: "1",
      STUDYZHOUSE_BASE_URL: "https://studyzhouse.example",
      STUDYZHOUSE_INBOUND_KEY_ID: "inbound-key",
      STUDYZHOUSE_INBOUND_SECRET: secret,
      STUDYZHOUSE_OUTBOUND_KEY_ID: "outbound-key",
      STUDYZHOUSE_OUTBOUND_SECRET: secret,
    };
    assert.throws(() => configModule.assertStudyzhouseInboundReady(env), { code: "STUDYZHOUSE_SHARED_SECRET_REUSED" });
    env.STUDYZHOUSE_OUTBOUND_SECRET = "t".repeat(40);
    assert.ok(configModule.assertStudyzhouseOutboundReady(env));
    env.STUDYZHOUSE_BASE_URL = "http://studyzhouse.example";
    assert.throws(() => configModule.assertStudyzhouseOutboundReady(env), { code: "STUDYZHOUSE_MISCONFIGURED" });
  });

  it("the requirement service does not touch the database while enforcement is off", async () => {
    const { assertExternalTraining } = require("../src/services/externalTrainingRequirementService");
    const client = { query: () => assert.fail("database must not be used") };
    assert.deepEqual(await assertExternalTraining(1, client), NOT_ENFORCED);
  });
});

describe("training requirement", () => {
  const decide = (patch) =>
    model.decideTrainingRequirement({
      enforcementEnabled: true,
      newUsersFrom: new Date("2027-01-01T00:00:00Z"),
      userCreatedAt: "2027-02-01T00:00:00Z",
      cohort: null,
      training: training(null),
      ...patch,
    });

  it("blocks a new freelancer until qualified, and unknown is not qualified", () => {
    assert.equal(decide({}).satisfied, false);
    assert.equal(decide({ training: undefined }).satisfied, false);
    assert.equal(decide({ training: training(snapshot(QUALIFIED)) }).satisfied, true);
  });

  it("never applies to accounts from before the cutoff", () => {
    assert.equal(decide({ userCreatedAt: "2026-06-01T00:00:00Z" }).applies, false);
  });

  it("protects approved cohorts only", () => {
    for (const code of model.PROTECTIVE_COHORTS) {
      assert.equal(decide({ cohort: { code, status: "approved" } }).applies, false, code);
      assert.equal(decide({ cohort: { code, status: "proposed" } }).applies, true, code);
    }
  });

  it("an outage keeps a qualification; revocation, another policy or an unlinked account do not count", () => {
    const old = { lastSyncedAt: "2026-11-01T00:00:00Z", lastSyncErrorCode: "TIMEOUT" };
    const stale = training(snapshot({ ...QUALIFIED, ...old }));
    assert.equal(stale.qualified, true);
    assert.equal(stale.syncDelayed, true);
    assert.equal(training(snapshot({ ...QUALIFIED, qualificationStatus: "revoked" })).qualified, false);
    assert.equal(training(snapshot({ ...QUALIFIED, policyVersion: "p0" })).qualified, false);
    assert.equal(training(snapshot(QUALIFIED), { link: null }).qualified, false);
  });
});

describe("readiness projection", () => {
  it("an eligible existing freelancer goes straight to the operational dashboard", () => {
    const p = model.buildReadinessProjection(facts());
    assert.equal(p.phase, "operational");
    assert.equal(p.nextAction.code, "browse_orders");
    assert.deepEqual(p.blockers, []);
  });

  it("qualification does not stand in for identity, payment or company approval", () => {
    const p = model.buildReadinessProjection(
      facts({
        identity: { verified: false, status: "none" },
        subscription: { paymentStatus: "failed", activationStatus: "company_pending", status: "assigned_not_started" },
        gate: { eligible: false, reason: "payment_not_completed" },
        training: training(snapshot(QUALIFIED)),
        requirement: { applies: true, satisfied: true, reason: "qualified" },
      }),
    );
    assert.equal(stage(p, "training"), "complete");
    assert.equal(p.orderEligibility.eligible, false);
    assert.equal(stage(p, "identity"), "action_required");
    assert.equal(stage(p, "company_activation"), "waiting");
    assert.deepEqual(p.blockers.map((b) => b.code), ["identity_not_verified", "payment_incomplete"]);
  });

  it("identity recapture asks for a new document and leaves training and membership alone", () => {
    const membership = {
      status: "active",
      tierCode: "silver",
      paidTermStartsAt: "2026-12-01T00:00:00Z",
      paidTermEndsAt: "2027-12-01T00:00:00Z",
    };
    const p = model.buildReadinessProjection(
      facts({
        identity: { verified: false, status: "rejected", recaptureRequired: true },
        gate: { eligible: false, reason: "identity_not_verified" },
        training: training(snapshot(QUALIFIED)),
        membership,
      }),
    );
    assert.deepEqual(p.blockers.map((b) => b.code), ["identity_recapture_required"]);
    assert.equal(p.nextAction.target, "/dashboard/freelancer/activate-account");
    assert.equal(p.training.qualified, true);
    assert.equal(p.membership.countdown, "running");
    assert.equal(p.membership.endsAt, membership.paidTermEndsAt);
  });

  it("offers training while identity is under review", () => {
    const p = model.buildReadinessProjection(
      facts({
        identity: { verified: false, status: "pending_review" },
        subscription: { paymentStatus: "not_required", activationStatus: "company_pending", status: "assigned_not_started" },
        gate: { eligible: false, reason: "company_activation_pending" },
        training: training(null, { link: null }),
      }),
    );
    assert.equal(stage(p, "identity"), "waiting");
    assert.equal(p.nextAction.code, "start_training");
  });

  it("a paid membership waits for the first qualifying order; Starter waits for its own start", () => {
    const paid = model.describeMembership({ status: "purchased_pending_start", tierCode: "silver" });
    assert.equal(paid.countdown, "waiting_first_order");
    assert.equal(paid.endsAt, null);
    assert.equal(model.describeMembership({ status: "starter_pending_start", tierCode: "starter" }).countdown, "waiting_trial_start");
  });

  it("an expired package is an exact blocker", () => {
    const p = model.buildReadinessProjection(facts({ gate: { eligible: false, reason: "expired" } }));
    assert.deepEqual(p.blockers.map((b) => b.code), ["package_expired"]);
    assert.equal(p.nextAction.target, "/dashboard/freelancer/plans");
  });

  it("names each training step", () => {
    const status = (patch) => training(snapshot(patch)).status;
    assert.equal(status({}), "lessons_in_progress");
    assert.equal(status({ completedRequiredLessons: 10 }), "tasks_in_progress");
    assert.equal(status({ completedRequiredLessons: 10, passedRequiredTasks: 2, finalAssessmentStatus: "ready" }), "assessment_ready");
    assert.equal(status({ completedRequiredLessons: 10, passedRequiredTasks: 2, finalAssessmentStatus: "failed" }), "assessment_failed");
    assert.equal(training(null, { integrationEnabled: false }).status, "unavailable");
  });
});

describe("migration planning", () => {
  it("classifies cohorts without counting old course completions as qualification", () => {
    const c = model.classifyMigrationCohort;
    assert.equal(c({ eligibleNow: true, membershipStatus: "starter_pending_start" }), "grandfathered_eligible");
    assert.equal(c({ eligibleNow: false, membershipStatus: "purchased_pending_start" }), "paid_pending_start");
    assert.equal(c({ eligibleNow: false, activationStatus: "company_approved" }), "approved_not_eligible");
    assert.equal(c({ eligibleNow: false, membershipStatus: "starter_pending_start" }), "starter_pending_not_approved");
    assert.equal(c({ eligibleNow: false }), "no_acquired_right");
  });

  it("shadow comparison shows who would lose access", () => {
    const s = model.compareShadowDecision;
    assert.equal(s({ currentlyEligible: true }), "would_be_blocked");
    assert.equal(s({ currentlyEligible: true, protectedByCohort: true }), "protected_by_cohort");
    assert.equal(s({ currentlyEligible: false, trainingQualified: true }), "qualified_but_blocked_elsewhere");
  });
});
