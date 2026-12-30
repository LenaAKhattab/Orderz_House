/** StudyzHouse foundation: contract, flags, requirement decision and readiness state model (no database). */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Loading the services creates a pool object; an inert target guarantees nothing real can be reached.
process.env.DATABASE_URL = require("./helpers/integrationEnv").INTEGRATION_DISABLED_DATABASE_URL;

const contract = require("../src/utils/studyzhouseContract");
const model = require("../src/utils/freelancerReadinessModel");
const configModule = require("../src/config/studyzhouseIntegration");

const PACKAGE = path.join(__dirname, "..", "contracts", "studyzhouse-v1-u1");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(PACKAGE, "fixtures", `${name}.json`), "utf8"));
const NOW = new Date("2026-12-29T12:10:00.000Z");

const snapshot = (patch = {}) => ({
  enrollmentStatus: "ACTIVE",
  requiredLessons: 10,
  completedRequiredLessons: 4,
  requiredTasks: 2,
  passedRequiredTasks: 0,
  finalAssessmentStatus: "LOCKED",
  qualificationStatus: "IN_PROGRESS",
  qualifiedAt: null,
  ...patch,
});
const QUALIFIED = {
  enrollmentStatus: "COMPLETED",
  completedRequiredLessons: 10,
  passedRequiredTasks: 2,
  finalAssessmentStatus: "PASSED",
  qualificationStatus: "QUALIFIED",
  qualifiedAt: "2026-12-20T10:00:00.000Z",
};
const LINK = { status: "ACTIVE", continueUrl: "https://studyzhouse.example/learn/x", lastVerifiedAt: NOW, workAcceptedAt: null };
const training = (snap, { link = LINK, ...extra } = {}) =>
  model.describeTraining({ trainingOpen: true, entitlement: { entitled: true }, link, snapshot: snap, now: NOW, ...extra });

const NOT_ENFORCED = { applies: false, satisfied: true, reason: "enforcement_disabled" };
const facts = (patch = {}) => ({
  user: { firstName: "QA", familyName: "User", emailVerified: true, isActive: true },
  identity: { verified: true, status: "approved" },
  subscription: { paymentStatus: "not_required", activationStatus: "company_approved", status: "assigned_not_started" },
  membership: null,
  gate: { eligible: true, reason: null },
  requirement: NOT_ENFORCED,
  training: training(null, { link: null, trainingOpen: false }),
  restrictionScopes: [],
  ...patch,
});
const stage = (p, key) => p.stages.find((s) => s.key === key).status;

describe("frozen contract V1-U1", () => {
  it("the package files are exactly the ones received", () => {
    const lines = fs.readFileSync(path.join(PACKAGE, "SHA256SUMS.txt"), "utf8").trim().split(/\r?\n/);
    let checked = 0;
    for (const line of lines) {
      const [, sum, name] = /^([0-9a-f]{64})\s+\*?(?:\.\/)?(.+)$/.exec(line);
      if (!/^(schemas|fixtures)\//.test(name)) continue;
      assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(PACKAGE, name))).digest("hex"), sum, name);
      checked += 1;
    }
    assert.equal(checked, 9 + 20);
  });

  it("every fixture matches its schema", () => {
    const schemas = {
      "grant-request": "grantRequest", "grant-response": "grantResponse", "link-state": "linkState",
      "confirm-request": "confirmRequest", "revoke-request": "revokeRequest", "qualification-snapshot": "snapshot",
      "event-ack": "eventAck", error: "error",
    };
    for (const [name, { schema, wrapped }] of Object.entries(fixture("fixture-index"))) {
      const body = fixture(name);
      if (wrapped) assert.equal(contract.matches(contract.SCHEMAS.successEnvelope, body), true, name);
      assert.equal(contract.matches(contract.SCHEMAS[schemas[schema]], wrapped ? body.data : body), true, name);
    }
  });

  it("every signature vector matches byte for byte, and any change breaks it", () => {
    const { vectors } = fixture("signature-vectors");
    assert.equal(vectors.length, 7);
    for (const v of vectors) {
      const parts = { method: v.method, path: v.externalPath, timestamp: v.timestamp, nonce: v.nonce, rawBody: v.rawBody };
      assert.equal(contract.canonicalString(parts), v.canonicalString, v.name);
      assert.equal(contract.signRequest(v.testOnlySecretUtf8, parts), v.signature, v.name);
      assert.equal(contract.verifySignature(v.testOnlySecretUtf8, { ...parts, rawBody: Buffer.from(v.rawBody) }, v.signature), true);
      for (const change of [{ rawBody: `${v.rawBody} ` }, { path: `${v.externalPath}/` }, { nonce: `${v.nonce}x` }, { method: "PUT" }]) {
        assert.equal(contract.verifySignature(v.testOnlySecretUtf8, { ...parts, ...change }, v.signature), false, v.name);
      }
    }
  });

  it("accepts the five events and refuses every bad snapshot with the agreed code", () => {
    for (const name of Object.keys(fixture("fixture-index")).filter((n) => /^event\.0/.test(n))) {
      assert.equal(contract.validateSnapshot(fixture(name), { now: NOW }).ok, true, name);
    }
    const rejected = fixture("rejected-snapshots");
    assert.equal(rejected.length, 13);
    for (const f of rejected) {
      const result = contract.validateSnapshot(f.body, { now: NOW });
      // "state" cases are well formed; they are refused against the stored link (integration test).
      if (f.validationLayer === "state") assert.equal(result.ok, true, f.name);
      else assert.equal(result.code, f.expectedError, f.name);
    }
  });
});

describe("controls are off by default", () => {
  it("everything is disabled with an empty environment", () => {
    const cfg = configModule.getStudyzhouseConfig({});
    for (const flag of ["integrationEnabled", "shadowEnabled", "guidedOverviewEnabled", "enforcementEnabled"]) {
      assert.equal(cfg[flag], false, flag);
    }
    assert.deepEqual([cfg.entitlementSources, cfg.coursePolicies, cfg.enforcementStartsAt], [[], [], null]);
  });

  it("needs separate credentials per direction, and https outside loopback tests", () => {
    const env = {
      STUDYZHOUSE_INTEGRATION_ENABLED: "1",
      STUDYZHOUSE_API_ORIGIN: "https://api.studyzhouse.example",
      STUDYZHOUSE_BROWSER_ORIGIN: "https://studyzhouse.example",
      STUDYZHOUSE_INBOUND_KEY_ID: "inbound-key",
      STUDYZHOUSE_INBOUND_SECRET: "s".repeat(40),
      STUDYZHOUSE_OUTBOUND_KEY_ID: "outbound-key",
      STUDYZHOUSE_OUTBOUND_SECRET: "s".repeat(40),
    };
    const refused = { code: "INTEGRATION_MISCONFIGURED" };
    assert.throws(() => configModule.assertStudyzhouseInboundReady(env), refused);
    env.STUDYZHOUSE_OUTBOUND_SECRET = "t".repeat(40);
    assert.ok(configModule.assertStudyzhouseOutboundReady(env));
    for (const origin of ["http://studyzhouse.example", "https://studyzhouse.example/path", "https://u:p@studyzhouse.example"]) {
      assert.throws(() => configModule.assertStudyzhouseOutboundReady({ ...env, STUDYZHOUSE_API_ORIGIN: origin }), refused, origin);
    }
    const loopback = { ...env, STUDYZHOUSE_API_ORIGIN: "http://127.0.0.1:4000" };
    assert.ok(configModule.assertStudyzhouseOutboundReady(loopback));
    assert.throws(() => configModule.assertStudyzhouseOutboundReady({ ...loopback, NODE_ENV: "production" }), refused);
  });

  it("the requirement service does not touch the database while enforcement is off or not started", async () => {
    const service = require("../src/services/externalTrainingRequirementService");
    const client = { query: () => assert.fail("database must not be used") };
    const check = async () => {
      assert.deepEqual(await service.assertExternalTraining(1, client), NOT_ENFORCED);
      await service.assertSelectableForNewWork(1, client);
      await service.noteWorkAccepted(1, client);
    };
    await check();
    Object.assign(process.env, { STUDYZHOUSE_ENFORCEMENT_ENABLED: "1" });
    await check();
    process.env.STUDYZHOUSE_ENFORCEMENT_STARTS_AT = "2999-01-01T00:00:00Z";
    await check();
    delete process.env.STUDYZHOUSE_ENFORCEMENT_ENABLED;
    delete process.env.STUDYZHOUSE_ENFORCEMENT_STARTS_AT;
  });
});

describe("training requirement", () => {
  const decide = (patch) =>
    model.decideTrainingRequirement({ enforcementActive: true, cohort: null, training: training(null), ...patch });

  it("applies to everyone without an approved cohort; unknown is not qualified", () => {
    assert.equal(decide({}).satisfied, false);
    assert.equal(decide({ training: undefined }).satisfied, false);
    assert.equal(decide({ training: training(snapshot(QUALIFIED)) }).satisfied, true);
    for (const code of model.PROTECTIVE_COHORTS) {
      assert.equal(decide({ cohort: { code, status: "approved" } }).applies, false, code);
      assert.equal(decide({ cohort: { code, status: "proposed" } }).applies, true, code);
    }
    assert.equal(decide({ cohort: { code: "registered_before", status: "approved" } }).applies, true);
  });

  it("an outage keeps an accepted right, but does not grant a first one", () => {
    const lastVerifiedAt = new Date(NOW - 25 * 60 * 60 * 1000);
    const first = training(snapshot(QUALIFIED), { link: { ...LINK, lastVerifiedAt } });
    assert.deepEqual([first.qualified, first.syncDelayed], [true, true]);
    assert.equal(decide({ training: first }).reason, "verification_stale");
    const accepted = training(snapshot(QUALIFIED), { link: { ...LINK, lastVerifiedAt, workAcceptedAt: lastVerifiedAt } });
    assert.equal(decide({ training: accepted }).satisfied, true);
  });

  it("revoked, unlinked and ending accounts do not count", () => {
    const revoked = { ...QUALIFIED, enrollmentStatus: "REVOKED", qualificationStatus: "REVOKED" };
    assert.equal(training(snapshot(revoked)).qualified, false);
    assert.equal(training(snapshot(QUALIFIED), { link: null }).qualified, false);
    assert.equal(training(snapshot(QUALIFIED), { link: { ...LINK, status: "ENDING" } }).qualified, false);
  });
});

describe("readiness projection", () => {
  it("an eligible existing freelancer goes straight to the operational dashboard", () => {
    const p = model.buildReadinessProjection(facts());
    assert.equal(p.phase, "operational");
    assert.equal(p.nextAction.code, "browse_orders");
    assert.deepEqual(p.blockers, []);
  });

  const REQUIRED = { applies: true, satisfied: false, reason: "not_linked" };
  const blockedByTraining = { eligible: false, reason: "MEMBERSHIP_TRAINING_REQUIRED" };
  const steps = (p) => p.stages.find((s) => s.key === "training").steps.map((s) => s.status);

  it("the steps stay after identity approval, until the training itself is qualified", () => {
    const at = (patch, link = LINK) => {
      const t = link ? training(patch && snapshot(patch), { link }) : training(null, { link: null });
      return model.buildReadinessProjection(facts({ gate: blockedByTraining, training: t, requirement: { ...REQUIRED, reason: t.status } }));
    };
    const start = at(null, null);
    assert.equal(stage(start, "identity"), "complete");
    assert.deepEqual([start.phase, start.nextAction.code], ["journey", "start_training"]);
    assert.deepEqual(steps(start), ["action_required", "locked", "locked"]);
    assert.deepEqual(steps(at({})), ["complete", "in_progress", "locked"]);
    const work = { completedRequiredLessons: 10, passedRequiredTasks: 2 };
    assert.deepEqual(steps(at({ ...work, finalAssessmentStatus: "AVAILABLE" })), ["complete", "complete", "action_required"]);
    assert.equal(at({ ...work, finalAssessmentStatus: "PASSED" }).phase, "journey");

    const done = model.buildReadinessProjection(
      facts({ training: training(snapshot(QUALIFIED)), requirement: { applies: true, satisfied: true, reason: "qualified" } }),
    );
    assert.deepEqual(steps(done), ["complete", "complete", "complete"]);
    assert.equal(done.phase, "operational");
  });

  it("waiting for the first order does not keep the steps on screen", () => {
    const p = model.buildReadinessProjection(facts({ membership: { status: "purchased_pending_start", tierCode: "silver" } }));
    assert.deepEqual([p.phase, p.membership.countdown], ["operational", "waiting_first_order"]);
  });

  it("an unfinished profile keeps the steps, even when orders are open", () => {
    const base = facts();
    const p = model.buildReadinessProjection({ ...base, user: { ...base.user, familyName: "" } });
    assert.deepEqual([p.phase, p.nextAction.code, p.orderEligibility.eligible], ["journey", "complete_profile", true]);
  });

  it("a protected freelancer is shown as exempt, never as trained", () => {
    const requirement = { applies: false, satisfied: true, reason: "cohort_grandfathered_eligible" };
    const p = model.buildReadinessProjection(facts({ training: training(null, { link: null }), requirement }));
    assert.deepEqual([stage(p, "training"), p.phase, p.training.qualified], ["exempt", "operational", false]);
    const started = model.buildReadinessProjection(facts({ training: training(snapshot({})), requirement }));
    assert.deepEqual([stage(started, "training"), started.phase], ["in_progress", "operational"]);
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
    const lessons = { completedRequiredLessons: 10 };
    const tasks = { ...lessons, passedRequiredTasks: 2 };
    assert.equal(training(null).status, "linked");
    assert.equal(status({ enrollmentStatus: "NONE" }), "linked");
    assert.equal(status({}), "lessons_in_progress");
    assert.equal(status(lessons), "tasks_in_progress");
    assert.equal(status({ ...lessons, qualificationStatus: "REVISION_REQUIRED" }), "tasks_revision");
    assert.equal(status({ ...tasks, finalAssessmentStatus: "AVAILABLE" }), "assessment_ready");
    assert.equal(status({ ...tasks, finalAssessmentStatus: "FAILED" }), "assessment_failed");
    assert.equal(status({ ...tasks, finalAssessmentStatus: "ATTEMPTS_EXHAUSTED" }), "assessment_cooldown");
    // Passed but not yet declared qualified is never shown as qualified.
    assert.equal(status({ ...tasks, finalAssessmentStatus: "PASSED" }), "result_processing");
    assert.equal(training(null, { link: null, trainingOpen: false }).status, "unavailable");
    assert.equal(training(null, { link: null, entitlement: { entitled: false } }).status, "not_entitled");
  });

  it("names each linking step, and shows a candidate only while it can be confirmed", () => {
    const linking = (link) => training(null, { link });
    assert.equal(linking({ status: "PENDING", grantOpen: true }).status, "link_pending");
    assert.equal(linking({ status: "PENDING", grantOpen: false }).status, "link_expired");
    const waiting = { status: "AWAITING_OH_CONFIRMATION", candidateId: "c", candidateExpiresAt: new Date(NOW.getTime() + 60_000) };
    assert.deepEqual([linking(waiting).status, linking(waiting).candidate.id], ["link_confirm", "c"]);
    const late = linking({ ...waiting, candidateExpiresAt: new Date(NOW - 1) });
    assert.deepEqual([late.status, late.candidate], ["link_expired", null]);
    assert.equal(linking({ status: "ENDING" }).status, "link_ending");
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
