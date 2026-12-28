/**
 * StudyzHouse foundation against Postgres (isolated database with synthetic users only).
 * Run: INTEGRATION_TEST_DATABASE_URL=… JWT_SECRET=… node --test test/studyzhouseReadiness.integration.test.js
 */
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const { isIntegrationEnvConfigured } = require("./helpers/integrationEnv");
const ready = isIntegrationEnvConfigured();
const suite = ready ? describe : describe.skip;

const FIXTURES = path.join(__dirname, "..", "..", "docs", "integrations", "studyzhouse", "fixtures");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));
const COURSE = "course_demo_content_writing";
const POLICY = "policy_demo_1";
const INBOUND_SECRET = crypto.randomBytes(32).toString("hex");

const BASE_ENV = {
  STUDYZHOUSE_INTEGRATION_ENABLED: "1",
  STUDYZHOUSE_BASE_URL: "https://studyzhouse.example",
  STUDYZHOUSE_INBOUND_KEY_ID: "studyzhouse-test",
  STUDYZHOUSE_INBOUND_SECRET: INBOUND_SECRET,
  STUDYZHOUSE_OUTBOUND_KEY_ID: "orderzhouse-test",
  STUDYZHOUSE_OUTBOUND_SECRET: crypto.randomBytes(32).toString("hex"),
  STUDYZHOUSE_COURSE_POLICIES: `${COURSE}@${POLICY}`,
  STUDYZHOUSE_ENTITLEMENT_POLICY: "verified_freelancers",
  STUDYZHOUSE_ENFORCEMENT_ENABLED: "",
  STUDYZHOUSE_ENFORCEMENT_NEW_USERS_FROM: "",
};
const enforce = () => {
  process.env.STUDYZHOUSE_ENFORCEMENT_ENABLED = "1";
  process.env.STUDYZHOUSE_ENFORCEMENT_NEW_USERS_FROM = "2026-01-01T00:00:00Z";
};

suite("StudyzHouse foundation (Postgres)", () => {
  let pool;
  let svc;
  let adminId;
  let silverPlanId;
  let starterPlanId;
  let categoryId;

  async function addUser(role = "freelancer", { createdAt = new Date() } = {}) {
    const tag = crypto.randomBytes(6).toString("hex");
    const { rows } = await pool.query(
      `INSERT INTO users (account_id, first_name, father_name, family_name, email, password_hash, role, country,
                          phone, whatsapp, gender, terms_accepted, email_verified, created_at)
       VALUES ($1, 'QA', 'Test', 'User', $2, 'x', $3, 'JO', '+10000000000', '+10000000000', 'ذكر', TRUE, TRUE, $4)
       RETURNING id`,
      [tag.slice(0, 10).toUpperCase(), `qa_${tag}@example.test`, role, createdAt],
    );
    return Number(rows[0].id);
  }

  /** Company-approved, identity-verified freelancer: eligible under today's rules. */
  async function addEligibleFreelancer({ planId = 1, ...options } = {}) {
    const id = await addUser("freelancer", options);
    await pool.query(
      `INSERT INTO freelancer_subscriptions (freelancer_user_id, plan_id, status, is_current, payment_status, activation_status)
       VALUES ($1, $2, 'assigned_not_started', TRUE, 'not_required', 'company_approved')`,
      [id, planId],
    );
    await pool.query(
      `INSERT INTO freelancer_identity_manual_verifications
         (freelancer_user_id, status, verification_method, verified_by_user_id, verified_at)
       VALUES ($1, 'approved', 'in_person', $2, NOW())`,
      [id, adminId],
    );
    return id;
  }

  const givePaidPending = (id) =>
    svc.memberships.createPurchasedPendingStartMembership({
      freelancerUserId: id,
      marketplacePlanId: silverPlanId,
      source: "stripe",
      purchasePaymentReference: `test_${crypto.randomUUID()}`,
    });
  const membershipRow = async (id) =>
    (await pool.query(`SELECT * FROM freelancer_marketplace_memberships WHERE freelancer_user_id = $1 AND is_current`, [id])).rows[0];
  const applyGate = async (id) =>
    svc.eligibility.assertMarketplaceApplyGates(null, id, {
      membership: await svc.memberships.resolveCurrentMarketplaceMembershipForFreelancer(id),
    });

  /** Link through the real grant flow, then return a state builder for that link. */
  async function linkFreelancer(id, studentId = `stu_${crypto.randomBytes(6).toString("hex")}`) {
    const grant = await svc.links.createActivationGrant({ freelancerUserId: id, courseId: COURSE, consent: true });
    await svc.links.deliverDueGrants({ grantId: grant.grantId, send: async (g) => ({ grantId: g.grantId }) });
    const { rows } = await pool.query(`SELECT * FROM studyzhouse_account_links WHERE link_id = $1`, [grant.linkId]);
    const template = fixture("qualification-events.valid")[0].body;
    return (patch = {}) => ({
      ...template,
      eventId: `evt_${crypto.randomUUID()}`,
      linkId: rows[0].link_id,
      orderzSubjectId: rows[0].orderz_subject_id,
      studentId,
      enrollmentId: `enr_${studentId}`,
      ...patch,
    });
  }
  const QUALIFIED = {
    enrollmentStatus: "completed",
    completedRequiredLessons: 12,
    passedRequiredTasks: 3,
    finalAssessmentStatus: "passed",
    qualificationStatus: "qualified",
    evidenceType: "human_reviewed",
    qualifiedAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
  };
  const ingest = (body) => svc.qualifications.ingestQualificationState(body);

  before(async () => {
    ({ pool } = require("../src/config/db"));
    svc = {
      links: require("../src/services/studyzhouseAccountLinkService"),
      qualifications: require("../src/services/studyzhouseQualificationService"),
      cohorts: require("../src/services/trainingCohortService"),
      readiness: require("../src/services/freelancerReadinessService"),
      memberships: require("../src/services/marketplaceMembershipsService"),
      eligibility: require("../src/services/marketplaceMembershipEligibilityService"),
      activation: require("../src/services/marketplaceMembershipActivationRequestService"),
      orders: require("../src/services/ordersService"),
      subscriptions: require("../src/services/subscriptionsService"),
    };
    await pool.query(
      `INSERT INTO plans (id, name, title, duration_days, order_value_min_jod, order_value_max_jod)
       VALUES (1, 'free', 'Free', 365, 1, 500), (3, 'platinum', 'Platinum', 365, 1, 500) ON CONFLICT DO NOTHING`,
    );
    await pool.query(`INSERT INTO marketplace_economy_settings (id) VALUES (1) ON CONFLICT DO NOTHING`);
    const plan = async (tier) => {
      await pool.query(
        `INSERT INTO marketplace_membership_plans (tier_code, name_ar, max_real_order_value_jod, monthly_bid_allowance, cycle_duration_days, project_min_value_jod)
         SELECT $1::varchar, $1::varchar, 500, 40, 30, 1
          WHERE NOT EXISTS (SELECT 1 FROM marketplace_membership_plans WHERE tier_code = $1::varchar)`,
        [tier],
      );
      return Number((await pool.query(`SELECT id FROM marketplace_membership_plans WHERE tier_code = $1`, [tier])).rows[0].id);
    };
    silverPlanId = await plan("silver");
    starterPlanId = await plan("starter");
    await pool.query(
      `INSERT INTO categories (slug, name, description) SELECT 'programming', 'QA', 'QA'
        WHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug = 'programming')`,
    );
    categoryId = Number((await pool.query(`SELECT id FROM categories WHERE slug = 'programming' LIMIT 1`)).rows[0].id);
    adminId = await addUser("super_admin");
    // Same as Production: the account activation fee is off.
    await pool.query(
      `INSERT INTO system_settings (key, value, updated_by_user_id, updated_at)
       VALUES ('subscription_activation_fee_enabled', 'false', $1, NOW()) ON CONFLICT (key) DO NOTHING`,
      [adminId],
    );
  });
  beforeEach(() => Object.assign(process.env, BASE_ENV));
  after(async () => {
    await pool.end();
  });

  it("with enforcement off, every current decision is unchanged, qualified or not", async () => {
    const id = await addEligibleFreelancer();
    await givePaidPending(id);
    assert.equal((await svc.subscriptions.canFreelancerTakeOrders(String(id))).eligible, true);
    assert.equal((await applyGate(id)).trainingSkippedUnconfigured, true);
    const starter = await addEligibleFreelancer();
    await svc.memberships.ensureStarterPendingEntitlement({ freelancerUserId: starter });
    await assert.rejects(svc.memberships.startStarterTrial({ freelancerUserId: starter }), {
      publicCode: "MEMBERSHIP_TRAINING_NOT_CONFIGURED",
    });
  });

  it("applies the fixture sequence: duplicate, late and lost events, then revocation", async () => {
    const f = fixture("qualification-events.valid");
    const id = await addEligibleFreelancer();
    const state = await linkFreelancer(id);
    const { linkId, orderzSubjectId, studentId, enrollmentId } = state();
    const prefix = crypto.randomBytes(4).toString("hex");
    const rebind = (body, original) => ({
      ...body,
      eventId: `${prefix}_${body.eventId}`,
      linkId: body.linkId === original.linkId ? linkId : body.linkId,
      orderzSubjectId: body.orderzSubjectId === original.orderzSubjectId ? orderzSubjectId : body.orderzSubjectId,
      studentId: body.studentId === original.studentId ? studentId : body.studentId,
      enrollmentId: body.enrollmentId === original.enrollmentId ? enrollmentId : body.enrollmentId,
    });
    for (const step of f) {
      const out = await ingest(rebind(step.body, f[0].body));
      assert.equal(out.outcome, step.expect.outcome, step.description);
      assert.equal(out.httpStatus, step.expect.httpStatus, step.description);
    }
    for (const step of fixture("qualification-events.rejected")) {
      const out = await ingest(rebind(step.body, f[0].body));
      assert.equal(out.code, step.expect.code, step.description);
      assert.equal(out.httpStatus, step.expect.httpStatus, step.description);
    }
    const { rows } = await pool.query(`SELECT revision, qualification_status FROM studyzhouse_qualification_snapshots WHERE link_id = $1`, [linkId]);
    assert.deepEqual(rows, [{ revision: "10", qualification_status: "revoked" }]);
  });

  it("20 parallel copies of one event apply once; parallel revisions end at the newest", async () => {
    const state = await linkFreelancer(await addEligibleFreelancer());
    const event = state();
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => ingest(event)));
    assert.equal(outcomes.filter((o) => o.outcome === "applied").length, 1);
    assert.equal(outcomes.filter((o) => o.outcome === "duplicate").length, 19);
    await Promise.all([5, 3, 8, 2, 7, 4, 6].map((revision) => ingest(state({ revision, completedRequiredLessons: revision }))));
    const { rows } = await pool.query(
      `SELECT revision, completed_required_lessons FROM studyzhouse_qualification_snapshots WHERE link_id = $1`,
      [event.linkId],
    );
    assert.deepEqual(rows, [{ revision: "8", completed_required_lessons: 8 }]);
  });

  it("one student cannot qualify two OrderzHouse accounts", async () => {
    const student = `stu_shared_${crypto.randomUUID()}`;
    const first = await linkFreelancer(await addEligibleFreelancer(), student);
    const second = await linkFreelancer(await addEligibleFreelancer(), student);
    assert.equal((await ingest(first())).outcome, "applied");
    assert.equal((await ingest(second())).code, "STUDENT_ALREADY_LINKED");
  });

  it("a rejected event is judged again after its cause is fixed", async () => {
    const event = (await linkFreelancer(await addEligibleFreelancer()))();
    process.env.STUDYZHOUSE_COURSE_POLICIES = "";
    assert.equal((await ingest(event)).code, "COURSE_POLICY_NOT_ACCEPTED");
    process.env.STUDYZHOUSE_COURSE_POLICIES = BASE_ENV.STUDYZHOUSE_COURSE_POLICIES;
    assert.equal((await ingest(event)).outcome, "applied");
  });

  it("an outage changes nothing, and reconciliation repairs a lost event", async () => {
    enforce();
    const id = await addEligibleFreelancer();
    await givePaidPending(id);
    const state = await linkFreelancer(id);
    await ingest(state({ ...QUALIFIED, revision: 4 }));
    assert.equal((await applyGate(id)).trainingOk, true);

    const age = () =>
      pool.query(`UPDATE studyzhouse_qualification_snapshots SET last_sync_attempt_at = NOW() - INTERVAL '3 days' WHERE link_id = $1`, [state().linkId]);
    await pool.query(`UPDATE studyzhouse_qualification_snapshots SET last_sync_attempt_at = NOW()`);
    await age();
    const down = await svc.qualifications.reconcileQualifications({
      fetchState: async () => {
        throw Object.assign(new Error("down"), { code: "TIMEOUT" });
      },
    });
    assert.equal(down.unavailable, 1);
    assert.equal((await applyGate(id)).trainingOk, true);
    const during = await svc.readiness.getFreelancerReadiness(id);
    assert.equal(during.training.qualified, true);
    assert.equal(during.training.syncDelayed, true);

    await age();
    const healed = await svc.qualifications.reconcileQualifications({
      fetchState: async () => state({ ...QUALIFIED, revision: 6, qualificationStatus: "revoked" }),
    });
    assert.equal(healed.applied, 1);
    await assert.rejects(applyGate(id), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
  });

  it("new freelancer: blocked until qualified, on bids, claims and Starter alike", async () => {
    enforce();
    const id = await addEligibleFreelancer();
    await svc.memberships.ensureStarterPendingEntitlement({ freelancerUserId: id });
    const blocked = await svc.readiness.getFreelancerReadiness(id);
    assert.equal(blocked.orderEligibility.eligible, false);
    assert.deepEqual(blocked.blockers.map((b) => [b.code, b.action]), [["training_required", "start_training"]]);
    const noMembership = await addEligibleFreelancer();
    const authz = require("../src/services/orderAuthorizationService");
    for (const check of [authz.assertFreelancerCanBidOrder, authz.assertFreelancerCanClaimOrder]) {
      await assert.rejects(check(id, 1), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
      await assert.rejects(check(noMembership, 1), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
    }
    await assert.rejects(svc.memberships.startStarterTrial({ freelancerUserId: id }), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });

    const state = await linkFreelancer(id);
    await ingest(state({ ...QUALIFIED, revision: 2 }));
    const open = await svc.readiness.getFreelancerReadiness(id);
    assert.equal(open.orderEligibility.eligible, true);
    assert.equal(open.phase, "operational");
    // Qualification alone starts no clock; the freelancer still starts the trial.
    assert.equal((await membershipRow(id)).status, "starter_pending_start");
    assert.equal((await svc.memberships.startStarterTrial({ freelancerUserId: id })).membership.status, "active");
  });

  it("cohorts: a proposal has no effect, approval protects, revocation reverses it", async () => {
    enforce();
    const eligible = await addEligibleFreelancer();
    const paid = await addEligibleFreelancer();
    await givePaidPending(eligible);
    await givePaidPending(paid);
    const { batchId, proposed } = await svc.cohorts.proposeCohortBatch([
      { freelancerUserId: eligible, cohortCode: "grandfathered_eligible" },
      { freelancerUserId: paid, cohortCode: "paid_pending_start" },
    ]);
    assert.equal(proposed, 2);
    await assert.rejects(applyGate(eligible), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });

    const approval = { batchId, actorUserId: adminId, approvalReference: "test approval" };
    await assert.rejects(svc.cohorts.approveCohortBatch({ ...approval, expectedCount: 3 }), /expected 3/);
    await svc.cohorts.approveCohortBatch({ ...approval, expectedCount: 2 });
    for (const id of [eligible, paid]) {
      assert.equal((await applyGate(id)).trainingOk, true);
      const view = await svc.readiness.getFreelancerReadiness(id);
      assert.equal(view.orderEligibility.eligible, true);
      assert.equal(view.training.qualified, false, "protection is not a qualification");
    }
    assert.equal((await svc.cohorts.revokeCohortBatch({ batchId, actorUserId: adminId, reason: "test" })).revoked, 2);
    await assert.rejects(applyGate(paid), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
  });

  it("an account from before the cutoff is never enforced", async () => {
    enforce();
    const id = await addEligibleFreelancer({ createdAt: new Date("2025-05-01T00:00:00Z") });
    await givePaidPending(id);
    assert.equal((await applyGate(id)).trainingOk, true);
  });

  it("identity recapture blocks orders without touching qualification or membership dates", async () => {
    const id = await addEligibleFreelancer();
    await givePaidPending(id);
    const state = await linkFreelancer(id);
    await ingest(state({ ...QUALIFIED, revision: 2 }));
    const before = await membershipRow(id);
    await pool.query(
      `UPDATE freelancer_identity_manual_verifications SET status = 'revoked', revoked_at = NOW() WHERE freelancer_user_id = $1`,
      [id],
    );
    await pool.query(
      `INSERT INTO freelancer_identity_recapture_requests (freelancer_user_id, requested_sides, reason_code, requested_by_user_id)
       VALUES ($1, 'both', 'blurry', $2)`,
      [id, adminId],
    );
    const view = await svc.readiness.getFreelancerReadiness(id);
    assert.equal(view.orderEligibility.eligible, false);
    assert.deepEqual(view.blockers.map((b) => b.code), ["identity_recapture_required"]);
    assert.equal(view.training.qualified, true);
    assert.deepEqual(await membershipRow(id), before);
  });

  it("an expired membership and plan stay expired after qualification", async () => {
    const id = await addEligibleFreelancer();
    await pool.query(
      `UPDATE freelancer_subscriptions
          SET status = 'expired', has_first_order = TRUE, first_order_date = NOW() - INTERVAL '400 days',
              actual_start_date = NOW() - INTERVAL '400 days', expiry_date = NOW() - INTERVAL '35 days'
        WHERE freelancer_user_id = $1`,
      [id],
    );
    const state = await linkFreelancer(id);
    await ingest(state({ ...QUALIFIED, revision: 2 }));
    const view = await svc.readiness.getFreelancerReadiness(id);
    assert.equal(view.training.qualified, true);
    assert.equal(view.orderEligibility.eligible, false);
    assert.deepEqual(view.blockers.map((b) => b.code), ["package_expired"]);
  });

  it("a bid never starts the countdown; the first real order does, once", async () => {
    const id = await addEligibleFreelancer({ planId: 3 });
    await givePaidPending(id);
    const payload = (patch) => ({
      title: "QA order for membership start",
      description: "Synthetic order used only to verify when a paid membership starts counting.",
      categoryId,
      durationValue: 7,
      durationUnit: "days",
      preferredSkills: [],
      orderCode: `QA-${crypto.randomBytes(5).toString("hex")}`,
      ...patch,
    });
    const create = (patch) =>
      svc.orders.createInternalOrder({ actorUserId: adminId, actorRole: "super_admin", payload: payload(patch), uploadedFiles: [] });

    const open = await create({ projectType: "bidding", bidBudgetMin: 10, bidBudgetMax: 100 });
    await svc.orders.submitPoolOrderBid({ freelancerUserId: id, orderId: Number(open.id), amount: 20 });
    let row = await membershipRow(id);
    assert.equal(row.status, "purchased_pending_start");
    assert.equal(row.paid_term_starts_at, null);
    assert.equal((await svc.readiness.getFreelancerReadiness(id)).membership.countdown, "waiting_first_order");

    const first = await create({ projectType: "fixed", budget: 50, assignedFreelancerId: id });
    row = await membershipRow(id);
    assert.equal(row.status, "active");
    assert.equal(Number(row.start_trigger_order_id), Number(first.id));
    await create({ projectType: "fixed", budget: 50, assignedFreelancerId: id });
    const again = await membershipRow(id);
    assert.deepEqual([again.start_trigger_order_id, again.paid_term_ends_at], [row.start_trigger_order_id, row.paid_term_ends_at]);
  });

  it("approving an activation request no longer starts the paid term", async () => {
    enforce();
    const id = await addEligibleFreelancer();
    const state = await linkFreelancer(id);
    await ingest(state({ ...QUALIFIED, revision: 2 }));
    const request = await svc.activation.createActivationRequest({ freelancerUserId: id, marketplacePlanId: silverPlanId });
    const out = await svc.activation.approveActivationRequest({ requestId: request.id, actorUserId: adminId });
    assert.equal(out.request.status, "approved");
    const row = await membershipRow(id);
    assert.equal(row.status, "purchased_pending_start");
    assert.equal(row.paid_term_starts_at, null);
    assert.equal(Number(out.request.activatedMembershipId), Number(row.id));
  });

  it("grants: consent, one open grant, retry after an outage, foreign links refused, no personal data sent", async () => {
    const id = await addEligibleFreelancer();
    const ask = (consent) => svc.links.createActivationGrant({ freelancerUserId: id, courseId: COURSE, consent });
    await assert.rejects(ask(undefined), { publicCode: "STUDYZHOUSE_CONSENT_REQUIRED" });
    const [a, b] = await Promise.all([ask(true), ask(true)]);
    assert.equal(a.grantId, b.grantId);

    const failing = async () => {
      throw Object.assign(new Error("down"), { code: "TIMEOUT", retryable: true });
    };
    assert.equal((await svc.links.deliverDueGrants({ grantId: a.grantId, send: failing }))[0].status, "pending");
    assert.deepEqual(await svc.links.deliverDueGrants({ grantId: a.grantId, send: failing }), [], "waits before retrying");
    await pool.query(`UPDATE studyzhouse_activation_grants SET next_attempt_at = NOW() WHERE grant_id = $1`, [a.grantId]);
    let sent;
    const [done] = await svc.links.deliverDueGrants({
      grantId: a.grantId,
      send: async (g) => {
        sent = g;
        return { grantId: g.grantId, activationUrl: "https://attacker.example/x" };
      },
    });
    assert.equal(done.status, "accepted");
    assert.equal(done.activationUrl, null);
    assert.deepEqual(Object.keys(sent).sort(), Object.keys(fixture("activation-grant.request")).sort());

    process.env.STUDYZHOUSE_ENTITLEMENT_POLICY = "";
    await assert.rejects(ask(true), { publicCode: "STUDYZHOUSE_NOT_ENTITLED" });
  });

  it("receiver over HTTP: off by default, then signature, replay and clock checks", async () => {
    const { buildSigningPayload, signHmacSha256Hex } = require("../src/utils/fazatCrypto");
    const server = http.createServer(require("../src/app"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const route = "/api/integrations/studyzhouse/v1/qualification-events";
    const event = (await linkFreelancer(await addEligibleFreelancer()))();
    const post = async ({ secret = INBOUND_SECRET, nonce = crypto.randomUUID(), skew = 0, tamper = false } = {}) => {
      const rawBody = JSON.stringify(event);
      const timestamp = String(Math.floor(Date.now() / 1000) + skew);
      const signature = signHmacSha256Hex(secret, buildSigningPayload({ timestamp, nonce, method: "POST", pathWithQuery: route, rawBody }));
      const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Integration-Key": BASE_ENV.STUDYZHOUSE_INBOUND_KEY_ID,
          "X-Integration-Timestamp": timestamp,
          "X-Integration-Nonce": nonce,
          "X-Integration-Signature": signature,
        },
        body: tamper ? rawBody.replace('"revision":1', '"revision":2') : rawBody,
      });
      return [res.status, await res.json()];
    };
    try {
      process.env.STUDYZHOUSE_INTEGRATION_ENABLED = "";
      assert.equal((await post())[0], 404);
      process.env.STUDYZHOUSE_INTEGRATION_ENABLED = "1";
      assert.equal((await post({ secret: "wrong" }))[1].code, "INVALID_SIGNATURE");
      assert.equal((await post({ tamper: true }))[1].code, "INVALID_SIGNATURE");
      assert.equal((await post({ skew: -600 }))[1].code, "TIMESTAMP_REJECTED");
      const nonce = crypto.randomUUID();
      assert.deepEqual(await post({ nonce }), [200, { success: true, outcome: "applied" }]);
      assert.equal((await post({ nonce }))[1].code, "REPLAY_REJECTED");
      assert.deepEqual(await post(), [200, { success: true, outcome: "duplicate" }]);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("the shadow report prints totals only", async () => {
    const report = await require("../scripts/studyzhouseReadinessReport").buildReport();
    assert.ok(report.cohorts.grandfathered_eligible > 0);
    assert.ok(report.shadow.would_be_blocked > 0);
    assert.doesNotMatch(JSON.stringify(report), /@|qa_/);
  });
});
