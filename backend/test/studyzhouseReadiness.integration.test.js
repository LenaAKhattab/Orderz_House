/**
 * StudyzHouse integration against Postgres and a simulated peer (isolated database, synthetic users only).
 * Run: INTEGRATION_TEST_DATABASE_URL=… JWT_SECRET=… node --test test/studyzhouseReadiness.integration.test.js
 */
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");

const { isIntegrationEnvConfigured } = require("./helpers/integrationEnv");
const { startPeer } = require("./helpers/studyzhousePeerSimulator");
const ready = isIntegrationEnvConfigured();
const suite = ready ? describe : describe.skip;

const COURSE = "course_demo_content_writing";
const PASSWORD = "qa-only-password";
const INBOUND_SECRET = crypto.randomBytes(32).toString("hex");
const OUTBOUND_SECRET = crypto.randomBytes(32).toString("hex");

const BASE_ENV = {
  STUDYZHOUSE_INTEGRATION_ENABLED: "1",
  FREELANCER_GUIDED_OVERVIEW_ENABLED: "1",
  STUDYZHOUSE_INBOUND_KEY_ID: "studyzhouse-test",
  STUDYZHOUSE_INBOUND_SECRET: INBOUND_SECRET,
  STUDYZHOUSE_OUTBOUND_KEY_ID: "orderzhouse-test",
  STUDYZHOUSE_OUTBOUND_SECRET: OUTBOUND_SECRET,
  STUDYZHOUSE_COURSE_POLICIES: `${COURSE}@1`,
  STUDYZHOUSE_ENTITLEMENT_SOURCES: "valid_package,training_purchase",
  STUDYZHOUSE_ENFORCEMENT_ENABLED: "",
  STUDYZHOUSE_ENFORCEMENT_STARTS_AT: "",
};
const enforce = (startsAt = "2026-01-01T00:00:00Z") => {
  process.env.STUDYZHOUSE_ENFORCEMENT_ENABLED = "1";
  process.env.STUDYZHOUSE_ENFORCEMENT_STARTS_AT = startsAt;
};

suite("StudyzHouse integration (Postgres)", () => {
  let pool;
  let peer;
  let passwordHash;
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
       VALUES ($1, 'QA', 'Test', 'User', $2, $5, $3, 'JO', '+10000000000', '+10000000000', 'ذكر', TRUE, TRUE, $4)
       RETURNING id`,
      [tag.slice(0, 10).toUpperCase(), `qa_${tag}@example.test`, role, createdAt, passwordHash],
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

  const justNow = () => new Date();
  const linkRow = async (id) =>
    (await pool.query(`SELECT * FROM studyzhouse_account_links WHERE freelancer_user_id = $1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0];
  const view = (id) => svc.readiness.getFreelancerReadiness(id);
  const start = (id, extra = {}) => svc.links.startLink({ freelancerUserId: id, consent: true, ...extra });
  const confirm = async (id, code, extra = {}) =>
    svc.links.confirmLink({
      freelancerUserId: id,
      candidateId: (await linkRow(id)).candidate_id,
      code,
      consent: true,
      authenticatedAt: justNow(),
      ...extra,
    });

  /** Both sides agree, over HTTP. Returns the link id. */
  async function linkFreelancer(id, studentId) {
    await start(id);
    const { link_id: linkId } = await linkRow(id);
    const code = peer.agree(linkId, studentId);
    await svc.links.refreshLink({ freelancerUserId: id });
    await confirm(id, code);
    return linkId;
  }
  const ingest = (body) => svc.qualifications.ingestSnapshot(body);
  const qualify = (linkId) => ingest(peer.setState(linkId, peer.QUALIFIED));

  const createOrder = (patch) =>
    svc.orders.createInternalOrder({
      actorUserId: adminId,
      actorRole: "super_admin",
      payload: {
        title: "QA order for membership start",
        description: "Synthetic order used only to verify when a paid membership starts counting.",
        categoryId,
        durationValue: 7,
        durationUnit: "days",
        preferredSkills: [],
        orderCode: `QA-${crypto.randomBytes(5).toString("hex")}`,
        ...patch,
      },
      uploadedFiles: [],
    });

  before(async () => {
    ({ pool } = require("../src/config/db"));
    passwordHash = await require("bcrypt").hash(PASSWORD, 4);
    peer = await startPeer({
      requestSecret: OUTBOUND_SECRET,
      eventSecret: INBOUND_SECRET,
      eventKeyId: BASE_ENV.STUDYZHOUSE_INBOUND_KEY_ID,
      courseId: COURSE,
    });
    BASE_ENV.STUDYZHOUSE_API_ORIGIN = peer.origin;
    BASE_ENV.STUDYZHOUSE_BROWSER_ORIGIN = peer.browserOrigin;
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
  beforeEach(() => {
    Object.assign(process.env, BASE_ENV);
    Object.assign(peer, { received: [], failNext: [], dropNext: 0, activationUrl: null });
  });
  after(async () => {
    await peer.close();
    await pool.end();
  });

  it("with enforcement off, every current decision is unchanged, qualified or not", async () => {
    const id = await addEligibleFreelancer();
    await givePaidPending(id);
    assert.equal((await svc.subscriptions.canFreelancerTakeOrders(String(id))).eligible, true);
    assert.equal((await applyGate(id)).trainingRequired, false);
    const starter = await addEligibleFreelancer();
    await svc.memberships.ensureStarterPendingEntitlement({ freelancerUserId: starter });
    await assert.rejects(svc.memberships.startStarterTrial({ freelancerUserId: starter }), {
      publicCode: "MEMBERSHIP_TRAINING_NOT_CONFIGURED",
    });
  });

  it("linking needs both sides: grant, agreement there, code here", async () => {
    const id = await addEligibleFreelancer();
    assert.equal((await view(id)).training.status, "not_linked");
    await assert.rejects(start(id, { consent: undefined }), { publicCode: "STUDYZHOUSE_CONSENT_REQUIRED" });

    const { activationUrl } = await start(id);
    assert.ok(activationUrl.startsWith(`${peer.browserOrigin}/integrations/orderzhouse#token=`));
    const sent = peer.received[0];
    assert.deepEqual(Object.keys(sent.body).sort(), [
      "courseId", "expiresAt", "grantId", "issuedAt", "linkId", "orderzSubjectId", "policyVersion", "schemaVersion",
    ]);
    assert.equal(sent.idempotencyKey, sent.body.grantId);
    assert.equal((await view(id)).training.status, "link_pending");

    const { link_id: linkId } = await linkRow(id);
    const code = peer.agree(linkId);
    await svc.links.refreshLink({ freelancerUserId: id });
    const waiting = await view(id);
    assert.deepEqual([waiting.training.status, waiting.training.qualified], ["link_confirm", false]);
    // An event before the second confirmation proves nothing about who owns the account.
    const early = peer.setState(linkId, { enrollmentId: "enr_x" });
    assert.deepEqual([(await ingest(early)).code, (await ingest(early)).httpStatus], ["LINK_NOT_CONFIRMED", 409]);

    await assert.rejects(confirm(id, "short"), { publicCode: "STUDYZHOUSE_CODE_INVALID" });
    await assert.rejects(confirm(id, "AAAAAAAAAA"), { publicCode: "STUDYZHOUSE_CODE_INVALID" });
    await assert.rejects(confirm(id, code, { candidateId: crypto.randomUUID() }), { publicCode: "STUDYZHOUSE_CONFIRMATION_EXPIRED" });
    assert.deepEqual(await confirm(id, ` ${code.slice(0, 5).toLowerCase()}-${code.slice(5)}`), { status: "ACTIVE" });
    const linked = await view(id);
    assert.equal(linked.training.status, "lessons_in_progress");
    assert.equal(linked.training.continueUrl, `${peer.browserOrigin}/learn/${COURSE}`);
    await assert.rejects(start(id), { publicCode: "STUDYZHOUSE_ALREADY_LINKED" });

    const { rows } = await pool.query(`SELECT to_jsonb(o)::text AS t FROM studyzhouse_link_operations o WHERE link_id = $1`, [linkId]);
    assert.ok(rows.every((row) => !row.t.includes(code)), "the code is never stored");
  });

  it("confirming asks for the password unless the sign-in is recent", async () => {
    const id = await addEligibleFreelancer();
    await start(id);
    const code = peer.agree((await linkRow(id)).link_id);
    await svc.links.refreshLink({ freelancerUserId: id });
    const old = { authenticatedAt: new Date(Date.now() - 16 * 60_000) };
    await assert.rejects(confirm(id, code, old), { publicCode: "STUDYZHOUSE_REAUTH_REQUIRED" });
    await assert.rejects(confirm(id, code, { ...old, currentPassword: "wrong" }), { publicCode: "STUDYZHOUSE_REAUTH_REQUIRED" });
    assert.equal((await confirm(id, code, { ...old, currentPassword: PASSWORD })).status, "ACTIVE");
  });

  it("parallel clicks share one grant; a restart replaces it; an expired candidate starts again", async () => {
    const id = await addEligibleFreelancer();
    await Promise.all([start(id), start(id), start(id)]);
    const grants = async () =>
      (await pool.query(`SELECT g.status FROM studyzhouse_activation_grants g JOIN studyzhouse_account_links l USING (link_id)
                          WHERE l.freelancer_user_id = $1 ORDER BY g.created_at`, [id])).rows.map((g) => g.status);
    assert.deepEqual(await grants(), ["ISSUED"]);
    const { link_id: linkId } = await linkRow(id);
    peer.agree(linkId, "stu_wrong_account");
    await svc.links.refreshLink({ freelancerUserId: id });
    await start(id, { restart: true });
    assert.deepEqual(await grants(), ["SUPERSEDED", "ISSUED"]);
    assert.equal((await linkRow(id)).candidate_id, null);

    const code = peer.agree(linkId);
    await svc.links.refreshLink({ freelancerUserId: id });
    await pool.query(`UPDATE studyzhouse_account_links SET candidate_expires_at = NOW() - INTERVAL '1 second' WHERE link_id = $1`, [linkId]);
    assert.equal((await view(id)).training.status, "link_expired");
    await assert.rejects(confirm(id, code), { publicCode: "STUDYZHOUSE_CONFIRMATION_EXPIRED" });
  });

  it("an outage while linking loses nothing: lost answers are repaired without a second link", async () => {
    const id = await addEligibleFreelancer();
    peer.failNext.push([503, "TEMPORARILY_UNAVAILABLE"]);
    await assert.rejects(start(id), { publicCode: "STUDYZHOUSE_UNAVAILABLE" });
    await start(id);
    const [first, second] = peer.received;
    assert.deepEqual(first.body, second.body, "the same grant is sent again");

    const { link_id: linkId } = await linkRow(id);
    const code = peer.agree(linkId);
    await svc.links.refreshLink({ freelancerUserId: id });
    // StudyzHouse confirms twice but neither answer arrives.
    peer.dropNext = 2;
    await assert.rejects(confirm(id, code), { publicCode: "STUDYZHOUSE_UNAVAILABLE" });
    assert.equal((await linkRow(id)).status, "AWAITING_OH_CONFIRMATION");
    await svc.links.refreshLink({ freelancerUserId: id });
    assert.equal((await linkRow(id)).status, "ACTIVE");
  });

  it("refuses an address outside the agreed page, and an activation nobody confirmed here", async () => {
    const id = await addEligibleFreelancer();
    peer.activationUrl = "https://attacker.example/integrations/orderzhouse#token=OZG-0000000000000000";
    await assert.rejects(start(id));
    peer.activationUrl = null;
    await start(id);
    const { link_id: linkId } = await linkRow(id);
    peer.agree(linkId);
    Object.assign(peer.links.get(linkId), {
      linkStatus: "ACTIVE", operationId: crypto.randomUUID(), enrollmentId: "enr_x", candidateId: null, confirmationExpiresAt: null,
    });
    await svc.links.refreshLink({ freelancerUserId: id });
    const row = await linkRow(id);
    assert.deepEqual([row.status, row.last_sync_error_code], ["PENDING", "LINK_NOT_CONFIRMED_LOCALLY"]);
  });

  it("the entitlement is separate: nothing by default, a paid purchase or a valid package when chosen", async () => {
    const buyer = await addUser();
    await pool.query(
      `INSERT INTO training_package_purchases (user_id, package_code, amount_jod, status, paid_at) VALUES ($1, 'qa', 35, 'paid', NOW())`,
      [buyer],
    );
    const nobody = await addUser();
    const packaged = await addEligibleFreelancer();
    const ask = (id) => require("../src/services/trainingEntitlementService").resolveTrainingEntitlement(id);
    assert.equal((await ask(buyer)).basis, "training_purchase");
    assert.equal((await ask(packaged)).basis, "valid_package");
    assert.equal((await ask(nobody)).reason, "identity_not_verified");
    await pool.query(`UPDATE freelancer_subscriptions SET activation_status = 'company_pending' WHERE freelancer_user_id = $1`, [packaged]);
    assert.equal((await ask(packaged)).entitled, true, "company approval is a separate step");
    await pool.query(`UPDATE freelancer_subscriptions SET payment_status = 'failed' WHERE freelancer_user_id = $1`, [packaged]);
    assert.equal((await ask(packaged)).reason, "package_required");
    await assert.rejects(start(nobody), { publicCode: "STUDYZHOUSE_NOT_ENTITLED" });
    const paidWaiting = await addUser();
    await givePaidPending(paidWaiting);
    assert.equal((await ask(paidWaiting)).basis, "paid_membership", "a paid term waiting for its first order counts");
    assert.equal((await view(paidWaiting)).orderEligibility.eligible, false, "training rights do not open work");
    const course = process.env.STUDYZHOUSE_COURSE_POLICIES;
    process.env.STUDYZHOUSE_COURSE_POLICIES = "";
    assert.equal((await view(packaged)).training.status, "unavailable", "no approved course yet");
    process.env.STUDYZHOUSE_COURSE_POLICIES = course;
    process.env.STUDYZHOUSE_ENTITLEMENT_SOURCES = "";
    assert.equal((await ask(buyer)).reason, "policy_not_decided");
  });

  it("orders states by revision: duplicate, late, conflicting, wrong account, silent downgrade, revocation", async () => {
    const id = await addEligibleFreelancer();
    const linkId = await linkFreelancer(id);
    const progress = peer.setState(linkId, { completedRequiredLessons: 5, qualificationStatus: "IN_PROGRESS", evidenceType: "REAL_AUTOMATIC" });
    const qualified = peer.setState(linkId, peer.QUALIFIED);
    assert.equal((await ingest(qualified)).outcome, "APPLIED");
    assert.equal((await ingest(qualified)).outcome, "DUPLICATE");
    assert.equal((await ingest(progress)).outcome, "STALE");
    const next = (patch) => ({ ...qualified, eventId: crypto.randomUUID(), revision: qualified.revision + 1, ...patch });
    const code = async (body) => (await ingest(body)).code;
    assert.equal(await code({ ...qualified, revision: 99 }), "EVENT_ID_CONFLICT");
    assert.equal(await code(next({ revision: qualified.revision })), "REVISION_CONFLICT");
    assert.equal(await code(next({ studentId: "stu_other" })), "STUDENT_MISMATCH");
    assert.equal(await code(next({ enrollmentId: "enr_other" })), "ENROLLMENT_MISMATCH");
    assert.equal(await code(next({ policyVersion: 2 })), "COURSE_POLICY_NOT_ACCEPTED");
    assert.equal(await code(next({ orderzSubjectId: crypto.randomUUID() })), "LINK_SUBJECT_MISMATCH");
    assert.equal(await code(next({ linkId: crypto.randomUUID() })), "LINK_NOT_FOUND");
    assert.equal(await code(next({ evidenceType: "MOCK" })), "EVIDENCE_NOT_ACCEPTED");
    const lower = { ...progress, eventId: crypto.randomUUID(), revision: qualified.revision + 1 };
    assert.equal(await code(lower), "EXPLICIT_REVOCATION_REQUIRED");
    assert.equal((await view(id)).training.qualified, true);
    peer.links.get(linkId).revision += 1;
    assert.equal((await ingest(peer.setState(linkId, peer.REVOKED))).outcome, "APPLIED");
    assert.equal((await view(id)).training.status, "revoked");
  });

  it("20 parallel copies of one event apply once; parallel revisions end at the newest", async () => {
    const linkId = await linkFreelancer(await addEligibleFreelancer());
    const working = (n) => ({ completedRequiredLessons: n, qualificationStatus: "IN_PROGRESS", evidenceType: "REAL_AUTOMATIC" });
    const event = peer.setState(linkId, working(1));
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => ingest(event)));
    assert.equal(outcomes.filter((o) => o.outcome === "APPLIED").length, 1);
    assert.equal(outcomes.filter((o) => o.outcome === "DUPLICATE").length, 19);
    const later = [2, 3, 4, 5, 6, 7, 8].map((n) => peer.setState(linkId, working(n)));
    await Promise.all([3, 1, 6, 0, 5, 2, 4].map((i) => ingest(later[i])));
    const { rows } = await pool.query(`SELECT completed_required_lessons AS n FROM studyzhouse_qualification_snapshots WHERE link_id = $1`, [linkId]);
    assert.equal(rows[0].n, 8);
  });

  it("one student cannot serve two OrderzHouse accounts, not even after an unlink", async () => {
    const first = await addEligibleFreelancer();
    const student = `stu_${crypto.randomUUID()}`;
    await linkFreelancer(first, student);
    const reject = async () => {
      const other = await addEligibleFreelancer();
      await assert.rejects(linkFreelancer(other, student), { publicCode: "STUDYZHOUSE_LINK_REFUSED" });
      assert.equal((await linkRow(other)).student_id, null);
    };
    await reject();
    const end = { freelancerUserId: first, actorUserId: adminId, reasonCode: "WRONG_ACCOUNT", note: "QA unlink", authenticatedAt: justNow() };
    await assert.rejects(svc.links.endLink({ ...end, note: "" }), { publicCode: "STUDYZHOUSE_END_REASON_REQUIRED" });
    await assert.rejects(svc.links.endLink({ ...end, authenticatedAt: null }), { publicCode: "STUDYZHOUSE_REAUTH_REQUIRED" });
    assert.equal((await svc.links.endLink(end)).status, "ENDED");
    await reject();
    await linkFreelancer(first, student);
    assert.equal((await linkRow(first)).status, "ACTIVE", "the same person can link again");
  });

  it("ending a link blocks new work at once, even while StudyzHouse is down, and is delivered later", async () => {
    enforce();
    const id = await addEligibleFreelancer();
    await givePaidPending(id);
    const linkId = await linkFreelancer(id);
    await qualify(linkId);
    assert.equal((await applyGate(id)).trainingOk, true);
    const before = await membershipRow(id);
    peer.failNext.push([503, "TEMPORARILY_UNAVAILABLE"]);
    const ended = await svc.links.endLink({
      freelancerUserId: id, actorUserId: adminId, reasonCode: "SECURITY", note: "QA security", authenticatedAt: justNow(),
    });
    assert.equal(ended.status, "ENDING");
    await assert.rejects(applyGate(id), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
    await assert.rejects(start(id), { publicCode: "STUDYZHOUSE_LINK_ENDING" });
    await pool.query(`UPDATE studyzhouse_link_operations SET next_attempt_at = NOW() WHERE link_id = $1`, [linkId]);
    await svc.links.runSync();
    assert.equal((await linkRow(id)).status, "ENDED");
    const { rows } = await pool.query(`SELECT qualification_status AS q FROM studyzhouse_qualification_snapshots WHERE link_id = $1`, [linkId]);
    assert.equal(rows[0].q, "REVOKED");
    assert.deepEqual(await membershipRow(id), before);
  });

  it("an outage keeps an accepted right, gives no first one, and reconciliation repairs a lost event", async () => {
    enforce();
    const ids = [await addEligibleFreelancer(), await addEligibleFreelancer()];
    const linkIds = [];
    for (const id of ids) {
      await givePaidPending(id);
      linkIds.push(await linkFreelancer(id));
      await qualify(linkIds.at(-1));
    }
    const [accepted, unseen] = ids;
    assert.equal((await view(accepted)).orderEligibility.eligible, true);
    await pool.query(`UPDATE studyzhouse_account_links SET last_verified_at = NOW() - INTERVAL '3 days', next_sync_at = NOW() - INTERVAL '1 hour' WHERE link_id = ANY($1)`, [linkIds]);
    peer.failNext.push(...Array(20).fill([503, "TEMPORARILY_UNAVAILABLE"]));
    const down = await svc.links.runSync();
    assert.ok(down.links.errors.TEMPORARILY_UNAVAILABLE >= 2);
    assert.ok(down.alerts.links_silent_24h >= 2);
    const during = await view(accepted);
    assert.deepEqual([during.orderEligibility.eligible, during.training.syncDelayed], [true, true]);
    const stale = await view(unseen);
    assert.deepEqual(stale.blockers.map((b) => [b.code, b.action]), [["training_verification_stale", "refresh_training"]]);

    peer.failNext = [];
    peer.setState(linkIds[0], peer.REVOKED); // This event never arrives.
    await pool.query(`UPDATE studyzhouse_account_links SET next_sync_at = NOW() - INTERVAL '1 hour' WHERE link_id = ANY($1)`, [linkIds]);
    await svc.links.runSync();
    await assert.rejects(applyGate(accepted), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
    assert.equal((await view(unseen)).orderEligibility.eligible, true);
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

    await qualify(await linkFreelancer(id));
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

  const act = (id, action, extra = {}) =>
    require("../src/services/superAdminReadinessService").runAction({
      actorAdminId: adminId, userId: id, action, reason: "QA: external training certificate seen", confirm: true, ...extra,
    });

  it("a Super Admin training approval opens every new-work path without a StudyzHouse link, and revoking closes them", async () => {
    enforce();
    const id = await addEligibleFreelancer({ planId: 3 });
    await givePaidPending(id);
    const authz = require("../src/services/orderAuthorizationService");
    const training = require("../src/services/externalTrainingRequirementService");
    const membershipBefore = await membershipRow(id);
    const required = { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" };
    await assert.rejects(applyGate(id), required);

    const { changed, journey } = await act(id, "approve_training");
    assert.equal(changed, true);
    assert.equal(journey.readiness.orderEligibility.eligible, true, "eligibility is recalculated in the same answer");
    assert.equal(journey.approvals.training.approvedByAdminId, String(adminId));
    assert.deepEqual(journey.history.map((h) => [h.action, h.actorAdminId]), [["approve_training", String(adminId)]]);
    assert.ok(journey.actions.includes("revoke_training"));

    const own = await view(id);
    const stage = own.stages.find((s) => s.key === "training");
    assert.deepEqual([stage.status, stage.source, stage.steps], ["complete", "admin", []]);
    assert.deepEqual([own.phase, own.training.qualified, own.training.required, own.training.progress], ["operational", false, false, null]);
    assert.equal((await applyGate(id)).trainingOk, true);
    await svc.eligibility.assertPaidTrainingComplete(null, id);
    await training.assertSelectableForNewWork(id);
    await svc.orders.assertAssignableFreelancer({ freelancerUserId: id });
    for (const check of [authz.assertFreelancerCanBidOrder, authz.assertFreelancerCanClaimOrder]) {
      await assert.rejects(check(id, 1), (err) => err.publicCode !== required.publicCode);
    }
    const { rows } = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM studyzhouse_subjects WHERE freelancer_user_id = $1) AS subjects,
              (SELECT COUNT(*)::int FROM studyzhouse_account_links WHERE freelancer_user_id = $1) AS links,
              (SELECT COUNT(*)::int FROM notifications WHERE recipient_user_id = $1 AND type = 'readiness.training.approved') AS notices`,
      [id],
    );
    assert.deepEqual(rows[0], { subjects: 0, links: 0, notices: 1 });
    assert.deepEqual(await membershipRow(id), membershipBefore, "no countdown starts or moves");

    assert.equal((await act(id, "approve_training")).changed, false, "a repeated click changes nothing");
    const after = await act(id, "revoke_training");
    assert.equal(after.journey.readiness.orderEligibility.eligible, false);
    assert.deepEqual(after.journey.history.map((h) => h.action), ["revoke_training", "approve_training"]);
    await assert.rejects(applyGate(id), required);
    assert.deepEqual(await membershipRow(id), membershipBefore);
    assert.equal((await act(id, "approve_training")).journey.readiness.orderEligibility.eligible, true);
  });

  it("StudyzHouse states and an unlink leave a Super Admin approval alone", async () => {
    enforce();
    const id = await addEligibleFreelancer();
    await givePaidPending(id);
    const linkId = await linkFreelancer(id);
    await act(id, "approve_training");
    await qualify(linkId);
    assert.equal((await view(id)).training.requirementReason, "qualified", "a real qualification is reported as such");
    assert.equal((await ingest(peer.setState(linkId, peer.REVOKED))).outcome, "APPLIED");
    const revoked = await view(id);
    assert.deepEqual([revoked.training.status, revoked.training.requirementReason], ["revoked", "admin_approved"]);
    assert.equal((await applyGate(id)).trainingOk, true);
    await pool.query(
      `UPDATE studyzhouse_account_links SET status = 'ENDED', end_origin = 'STUDYZHOUSE', ended_at = NOW() WHERE link_id = $1`,
      [linkId],
    );
    assert.equal((await applyGate(id)).trainingOk, true);
    await act(id, "revoke_training");
    await assert.rejects(applyGate(id), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
  });

  it("steps can be resolved from an empty account; none creates a payment or a verified email", async () => {
    enforce();
    const id = await addUser();
    await pool.query(`UPDATE users SET email_verified = FALSE WHERE id = $1`, [id]);
    await assert.rejects(act(id, "approve_company"), { publicCode: "NO_CURRENT_SUBSCRIPTION" });
    await pool.query(
      `INSERT INTO freelancer_subscriptions (freelancer_user_id, plan_id, status, is_current, payment_status, activation_status)
       VALUES ($1, 1, 'assigned_not_started', TRUE, 'not_required', 'company_pending')`,
      [id],
    );
    const control = require("../src/services/superAdminUsersControlService");
    await act(id, "approve_email");
    await act(id, "approve_company");
    await act(id, "approve_training");
    await control.patchIdentity({
      actorAdminId: adminId, userId: id, action: "manual_identity_approved", reason: "QA seen in person", verificationMethod: "in_person",
    });
    const own = await view(id);
    assert.deepEqual(own.stages.map((s) => s.status), Array(6).fill("complete"));
    assert.equal((await applyGate(id)).verificationOk, true);
    const { rows } = await pool.query(
      `SELECT u.email_verified, s.activation_status, s.actual_start_date,
              (SELECT COUNT(*)::int FROM subscription_activation_fee_payments WHERE user_id = u.id) AS payments
         FROM users u JOIN freelancer_subscriptions s ON s.freelancer_user_id = u.id AND s.is_current WHERE u.id = $1`,
      [id],
    );
    assert.deepEqual(rows[0], { email_verified: false, activation_status: "company_approved", actual_start_date: null, payments: 0 });
    assert.equal((await membershipRow(id)).status, "starter_pending_start");

    assert.equal((await act(id, "revoke_company")).journey.readiness.orderEligibility.reason, "company_activation_pending");
    await act(id, "approve_company");
    assert.equal((await act(id, "revoke_email")).journey.readiness.orderEligibility.reason, "MEMBERSHIP_VERIFICATION_REQUIRED");
  });

  it("only a Super Admin reaches the readiness endpoints, with a reason and a confirmation", async () => {
    enforce();
    const express = require("express");
    const jwt = require("jsonwebtoken");
    const app = express().use(express.json()).use("/api/super-admin", require("../src/routes/superAdminUsersControlRoutes"));
    app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ code: err.publicCode }));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const id = await addEligibleFreelancer();
      const base = `http://127.0.0.1:${server.address().port}/api/super-admin/users/${id}/readiness`;
      const good = { action: "approve_training", reason: "QA certificate", confirm: true };
      const call = async (userId, role, body) =>
        (
          await fetch(body ? `${base}/actions` : base, {
            method: body ? "POST" : "GET",
            headers: {
              "content-type": "application/json",
              ...(userId ? { authorization: `Bearer ${jwt.sign({ sub: String(userId), role }, process.env.JWT_SECRET, { expiresIn: "5m" })}` } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
          })
        ).status;
      const staff = await addUser("admin");
      assert.equal(await call(null, null, good), 401);
      for (const [who, role] of [[staff, "admin"], [id, "freelancer"], [await addUser("client"), "client"]]) {
        assert.equal(await call(who, role, good), 403, role);
        assert.equal(await call(who, role), 403, role);
      }
      const isApproved = async () =>
        (await pool.query(`SELECT 1 FROM freelancer_admin_approvals WHERE freelancer_user_id = $1`, [id])).rowCount > 0;
      assert.equal(await call(adminId, "super_admin", { ...good, reason: "" }), 400);
      assert.equal(await call(adminId, "super_admin", { ...good, confirm: undefined }), 400);
      assert.equal(await call(adminId, "super_admin", { ...good, action: "constructor" }), 400);
      assert.equal(await isApproved(), false);
      assert.equal(await call(adminId, "super_admin"), 200);
      assert.equal(await call(adminId, "super_admin", good), 200);
      assert.equal(await isApproved(), true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("an old registration date is not an exemption; nothing applies before the start date", async () => {
    const id = await addEligibleFreelancer({ createdAt: new Date("2025-05-01T00:00:00Z") });
    await givePaidPending(id);
    enforce("2999-01-01T00:00:00Z");
    assert.equal((await applyGate(id)).trainingOk, true);
    enforce();
    await assert.rejects(applyGate(id), { publicCode: "MEMBERSHIP_TRAINING_REQUIRED" });
  });

  it("no way around it: assignment and selection are refused; earlier applications and existing work are not", async () => {
    const id = await addEligibleFreelancer({ planId: 3 });
    const existing = await createOrder({ projectType: "fixed", budget: 50, assignedFreelancerId: id });
    const training = require("../src/services/externalTrainingRequirementService");
    const applied = new Date();
    enforce(new Date(Date.now() - 1000).toISOString());
    await assert.rejects(createOrder({ projectType: "fixed", budget: 50, assignedFreelancerId: id }), { assigneeReason: "training_required" });
    await assert.rejects(svc.orders.assertAssignableFreelancer({ freelancerUserId: id }), { assigneeReason: "training_required" });
    const refused = { publicCode: "FREELANCER_NOT_AVAILABLE_FOR_NEW_WORK" };
    await assert.rejects(training.assertSelectableForNewWork(id, null, { appliedAt: applied }), refused);
    await training.assertSelectableForNewWork(id, null, { appliedAt: new Date(applied - 60_000) });
    const { rows } = await pool.query(`SELECT assigned_freelancer_id AS f FROM orders WHERE id = $1`, [Number(existing.id)]);
    assert.equal(Number(rows[0].f), id);
    await qualify(await linkFreelancer(id));
    assert.ok(await createOrder({ projectType: "fixed", budget: 50, assignedFreelancerId: id }));
  });

  it("an auction does not award work to a bidder whose training right was lost after bidding", async () => {
    const { isBidderEligibleAtResolution } = require("../src/services/marketplacePriorityAuctionService");
    const id = await addEligibleFreelancer({ planId: 3 });
    await givePaidPending(id);
    await createOrder({ projectType: "fixed", budget: 50, assignedFreelancerId: id });
    const bid = { id: 1, freelancer_user_id: id, status: "active", submitted_at: new Date() };
    assert.deepEqual(await isBidderEligibleAtResolution(pool, bid), { eligible: true, reason: null });
    enforce(new Date(Date.now() - 60_000).toISOString());
    assert.deepEqual(await isBidderEligibleAtResolution(pool, bid), { eligible: false, reason: "TRAINING_REQUIRED" });
    const earlier = { ...bid, submitted_at: new Date(Date.now() - 3_600_000) };
    assert.equal((await isBidderEligibleAtResolution(pool, earlier)).eligible, true);
    await qualify(await linkFreelancer(id));
    assert.equal((await isBidderEligibleAtResolution(pool, bid)).eligible, true);
  });

  it("fails closed when the training tables are missing", async () => {
    enforce();
    const { getExternalTrainingRequirement } = require("../src/services/externalTrainingRequirementService");
    const client = { query: async () => Promise.reject(Object.assign(new Error("missing"), { code: "42P01" })) };
    await assert.rejects(getExternalTrainingRequirement(1, client), { statusCode: 503, publicCode: "TRAINING_STATUS_UNAVAILABLE" });
  });

  it("identity recapture blocks orders without touching qualification or membership dates", async () => {
    const id = await addEligibleFreelancer();
    await givePaidPending(id);
    await qualify(await linkFreelancer(id));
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
    await qualify(await linkFreelancer(id));
    await pool.query(
      `UPDATE freelancer_subscriptions
          SET status = 'expired', has_first_order = TRUE, first_order_date = NOW() - INTERVAL '400 days',
              actual_start_date = NOW() - INTERVAL '400 days', expiry_date = NOW() - INTERVAL '35 days'
        WHERE freelancer_user_id = $1`,
      [id],
    );
    const view = await svc.readiness.getFreelancerReadiness(id);
    assert.equal(view.training.qualified, true);
    assert.equal(view.orderEligibility.eligible, false);
    assert.deepEqual(view.blockers.map((b) => b.code), ["package_expired"]);
  });

  it("a bid never starts the countdown; the first real order does, once", async () => {
    const id = await addEligibleFreelancer({ planId: 3 });
    await givePaidPending(id);
    const create = createOrder;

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
    await qualify(await linkFreelancer(id));
    const request = await svc.activation.createActivationRequest({ freelancerUserId: id, marketplacePlanId: silverPlanId });
    const out = await svc.activation.approveActivationRequest({ requestId: request.id, actorUserId: adminId });
    assert.equal(out.request.status, "approved");
    const row = await membershipRow(id);
    assert.equal(row.status, "purchased_pending_start");
    assert.equal(row.paid_term_starts_at, null);
    assert.equal(Number(out.request.activatedMembershipId), Number(row.id));
  });

  it("receiver over HTTP: off by default, then signature, replay, clock and path checks", async () => {
    const server = http.createServer(require("../src/app"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const target = `http://127.0.0.1:${server.address().port}`;
    const linkId = await linkFreelancer(await addEligibleFreelancer());
    const event = peer.setState(linkId, peer.QUALIFIED);
    const post = async (options) => {
      const [status, body] = await peer.post(target, event, options);
      return [status, body.success ? body.data.outcome : body.error.code];
    };
    try {
      process.env.STUDYZHOUSE_INTEGRATION_ENABLED = "";
      assert.deepEqual(await post(), [404, "INTEGRATION_DISABLED"]);
      process.env.STUDYZHOUSE_INTEGRATION_ENABLED = "1";
      assert.deepEqual(await post({ secret: "w".repeat(40) }), [401, "INVALID_SIGNATURE"]);
      assert.deepEqual(await post({ sentBody: JSON.stringify({ ...event, revision: 50 }) }), [401, "INVALID_SIGNATURE"]);
      assert.deepEqual(await post({ suffix: "?x=1" }), [401, "INVALID_SIGNATURE"]);
      assert.deepEqual(await post({ skew: -600 }), [401, "STALE_REQUEST"]);
      const nonce = crypto.randomUUID();
      assert.deepEqual(await post({ nonce }), [200, "APPLIED"]);
      assert.deepEqual(await post({ nonce }), [401, "REPLAYED_REQUEST"]);
      assert.deepEqual(await post(), [200, "DUPLICATE"]);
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
