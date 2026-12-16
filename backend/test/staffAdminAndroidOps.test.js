/**
 * Staff (admin + super_admin) Android operations: push notifications for identity / paid subscriptions,
 * and the narrow user-ops surface (plan change + activation). Unit-level, no database.
 *
 * Run: node --test test/staffAdminAndroidOps.test.js
 */
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/staff_admin_android_ops_placeholder";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { pool } = require("../src/config/db");
const notificationEventsService = require("../src/services/notificationEventsService");
const staff = require("../src/services/staffOperationsNotificationService");
const { buildPushPayload } = require("../src/services/fcmPushService");
const usersControl = require("../src/services/superAdminUsersControlService");
const subscriptionsService = require("../src/services/subscriptionsService");
const userOps = require("../src/services/adminUserOpsService");
const { requireAnyRole } = require("../src/middleware/rbacMiddleware");

const ROLE_IDS = { admin: [11, 12], super_admin: [1] };
let sent = [];

beforeEach(() => {
  sent = [];
  notificationEventsService.getRoleUserIds = async ([role]) => ROLE_IDS[role] || [];
  notificationEventsService.notifyUsers = async (payload) => {
    sent.push(payload);
    return payload.userIds.map((id) => ({ id, ...payload }));
  };
});

function fakeClient(row) {
  return { query: async () => ({ rows: row ? [row] : [] }) };
}

const PII = /@|\d{6,}|passport|national|هوية رقم|front|back/i;

describe("staff identity notifications", () => {
  it("notifies admins and super admins with role-correct links and one dedupe key per request", async () => {
    await staff.notifyStaffIdentitySubmitted({ requestId: 77, freelancerUserId: 501 });
    assert.strictEqual(sent.length, 2);
    const byRole = Object.fromEntries(sent.map((p) => [p.recipientRole, p]));
    assert.deepStrictEqual(byRole.admin.userIds, [11, 12]);
    assert.strictEqual(byRole.admin.link, "/dashboard/admin/identity/77");
    assert.strictEqual(byRole.super_admin.link, "/dashboard/super-admin/freelancer-activation-requests/77");
    for (const p of sent) {
      assert.strictEqual(p.type, "staff.identity.submitted");
      assert.strictEqual(p.dedupeKey, "staff_identity_submitted_77");
      assert.strictEqual(p.title, "طلب توثيق هوية جديد");
      assert.strictEqual(p.message, "يوجد طلب بانتظار المراجعة.");
      assert.ok(!PII.test(`${p.title} ${p.message}`));
    }
  });

  it("uses the resubmission type and copy", async () => {
    await staff.notifyStaffIdentitySubmitted({ requestId: 78, resubmission: true });
    assert.ok(sent.every((p) => p.type === "staff.identity.resubmitted"));
  });

  it("push payload shows the fixed copy in Arabic and English", () => {
    const n = { id: 5, type: "staff.identity.submitted", title: staff.COPY.identitySubmittedTitle, message: staff.COPY.identitySubmittedBody, link: "/dashboard/admin/identity/77", recipientRole: "admin" };
    const ar = buildPushPayload(n, "ar");
    const en = buildPushPayload(n, "en");
    assert.strictEqual(ar.title, "طلب توثيق هوية جديد");
    assert.strictEqual(en.title, "New identity verification");
    assert.strictEqual(en.body, "A request is awaiting review.");
    assert.strictEqual(en.data.actionUrl, "/dashboard/admin/identity/77");
    assert.strictEqual(en.data.recipientRole, "admin");
  });
});

describe("staff subscription payment notifications", () => {
  const paidRow = {
    id: 900,
    freelancer_user_id: 501,
    plan_id: 3,
    source: "stripe",
    payment_status: "paid",
    activation_status: "company_pending",
    stripe_session_id: "cs_test_1",
  };

  it("announces a genuine Stripe payment once per subscription with the Stripe amount", async () => {
    await staff.notifyStaffSubscriptionPaid({ subscriptionId: 900, amountMinor: 15000, currency: "jod" }, fakeClient(paidRow));
    assert.strictEqual(sent.length, 2);
    for (const p of sent) {
      assert.strictEqual(p.type, "staff.subscription.paid");
      assert.strictEqual(p.dedupeKey, "staff_subscription_paid_900");
      assert.strictEqual(p.message, "تم تأكيد دفعة اشتراك بقيمة 15.000 JOD — الحساب بانتظار التفعيل.");
    }
    const sa = sent.find((p) => p.recipientRole === "super_admin");
    assert.match(sa.link, /freelancerUserId=501$/);
    const en = buildPushPayload({ type: sa.type, title: sa.title, message: sa.message }, "en");
    assert.strictEqual(en.body, "A subscription payment of 15.000 JOD was confirmed — the account is awaiting activation.");
  });

  it("never announces admin-assigned (offline) memberships or unpaid rows as payments", async () => {
    await staff.notifyStaffSubscriptionPaid({ subscriptionId: 900, amountMinor: 15000, currency: "jod" }, fakeClient({ ...paidRow, source: "admin" }));
    await staff.notifyStaffSubscriptionPaid({ subscriptionId: 900 }, fakeClient({ ...paidRow, payment_status: "pending" }));
    await staff.notifyStaffSubscriptionPaid({ subscriptionId: 900 }, fakeClient({ ...paidRow, stripe_session_id: null }));
    assert.strictEqual(sent.length, 0);
  });

  it("renewals: only subscription_cycle invoices, deduped by invoice id, amount from the invoice", async () => {
    await staff.notifyStaffSubscriptionRenewed({ subscriptionId: 900, freelancerUserId: 501, invoice: { id: "in_1", billing_reason: "subscription_create", amount_paid: 9990, currency: "jod" } });
    assert.strictEqual(sent.length, 0);
    await staff.notifyStaffSubscriptionRenewed({ subscriptionId: 900, freelancerUserId: 501, invoice: { id: "in_2", billing_reason: "subscription_cycle", amount_paid: 9990, currency: "jod" } });
    assert.strictEqual(sent.length, 2);
    assert.ok(sent.every((p) => p.dedupeKey === "staff_subscription_renewed_in_2"));
    assert.strictEqual(sent[0].message, "تم تأكيد دفعة تجديد اشتراك بقيمة 9.990 JOD.");
  });

  it("formats Stripe minor units per currency", () => {
    assert.deepStrictEqual(staff.formatMinor(1250, "usd"), { amount: "12.50", currency: "USD" });
    assert.deepStrictEqual(staff.formatMinor(15000, "JOD"), { amount: "15.000", currency: "JOD" });
    assert.strictEqual(staff.formatMinor(0, "jod"), null);
  });

  it("all payment entry points call the staff notifier only after COMMIT", () => {
    const webhook = fs.readFileSync(path.join(__dirname, "..", "src", "controllers", "stripeWebhookController.js"), "utf8");
    const confirm = fs.readFileSync(path.join(__dirname, "..", "src", "services", "stripeCheckoutService.js"), "utf8");
    const calls = [...webhook.matchAll(/notifyStaffSubscription(Paid|Renewed)\(/g)].length;
    assert.strictEqual(calls, 4);
    assert.ok(confirm.includes("notifyStaffSubscriptionPaid("));
    assert.ok(!webhook.includes("subscription.company.activation.pending"), "single staff push per payment");
    for (const src of [webhook, confirm]) {
      for (const m of src.matchAll(/notifyStaffSubscription(Paid|Renewed)\(/g)) {
        const before = src.slice(Math.max(0, m.index - 1600), m.index);
        assert.ok(before.lastIndexOf('COMMIT")') > before.lastIndexOf('BEGIN")'), "notifier must follow COMMIT");
      }
    }
  });
});

describe("staff user operations (admin + super_admin)", () => {
  it("route is limited to admin and super_admin; Users Control Center stays super_admin-only", () => {
    const routes = fs.readFileSync(path.join(__dirname, "..", "src", "routes", "adminUserOpsRoutes.js"), "utf8");
    assert.ok(routes.includes('requireAnyRole(["admin", "super_admin"])'));
    const uc = fs.readFileSync(path.join(__dirname, "..", "src", "routes", "superAdminUsersControlRoutes.js"), "utf8");
    assert.ok(uc.includes("const guard = [requireAuth, requireSuperAdmin];"));
    const mw = requireAnyRole(["admin", "super_admin"]);
    let code = 200;
    const res = { status(c) { code = c; return this; }, json() {} };
    mw({ auth: { userId: 5, roles: ["freelancer"], primaryRole: "freelancer" }, user: { role: "freelancer" } }, res, () => {});
    assert.strictEqual(code, 403);
  });

  it("rejects privileged / non-freelancer targets for every mutation", async () => {
    const original = pool.query;
    pool.query = async () => ({ rows: [{ id: 2, role: "super_admin" }] });
    try {
      await assert.rejects(() => userOps.changePlan({ actorUserId: 11, userId: 2, planId: 3, reason: "ترقية" }), { statusCode: 403 });
      await assert.rejects(() => userOps.activateAccount({ actorUserId: 11, actorRole: "admin", userId: 2, reason: "تفعيل" }), { statusCode: 403 });
      await assert.rejects(() => userOps.getUserOpsView(2), { statusCode: 403 });
    } finally {
      pool.query = original;
    }
  });

  it("plan change requires a reason and uses only assign/change (never activate_plan/cancel_plan)", async () => {
    const original = pool.query;
    const origPatch = usersControl.patchMembership;
    const calls = [];
    pool.query = async (sql) => (/FROM users/.test(sql) ? { rows: [{ id: 501, role: "freelancer" }] } : { rows: [{ id: 900 }] });
    usersControl.patchMembership = async (args) => {
      calls.push(args);
      return { subscription: { planId: String(args.planId) } };
    };
    try {
      await assert.rejects(() => userOps.changePlan({ actorUserId: 11, userId: 501, planId: 3, reason: " " }), { statusCode: 400 });
      await userOps.changePlan({ actorUserId: 11, userId: 501, planId: 3, reason: "طلب العميل" });
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].action, "change_plan");
    } finally {
      pool.query = original;
      usersControl.patchMembership = origPatch;
    }
  });

  it("activation goes through the identity-gated company approval with no override, and is audited", async () => {
    const original = pool.query;
    const originalConnect = pool.connect;
    const origActivate = subscriptionsService.activateCompanyApprovalForSubscription;
    const origAudit = usersControl.writeAudit;
    const activated = [];
    const audits = [];
    pool.query = async (sql) =>
      /FROM users/.test(sql)
        ? { rows: [{ id: 501, role: "freelancer" }] }
        : { rows: [{ id: 900, activation_status: "company_pending", status: "assigned_not_started", payment_status: "paid" }] };
    pool.connect = async () => ({ query: async () => ({ rows: [] }), release() {} });
    subscriptionsService.activateCompanyApprovalForSubscription = async (args) => {
      activated.push(args);
      return { activationStatus: "company_approved", status: "assigned_not_started", paymentStatus: "paid" };
    };
    usersControl.writeAudit = async (a) => {
      audits.push(a);
      return { id: "1" };
    };
    try {
      const out = await userOps.activateAccount({ actorUserId: 11, actorRole: "admin", userId: 501, reason: "تم التحقق" });
      assert.strictEqual(out.subscription.activationStatus, "company_approved");
      assert.strictEqual(activated[0].overrideReason, null);
      assert.strictEqual(activated[0].actorRole, "admin");
      assert.strictEqual(audits[0].action, "company_activate");
      assert.strictEqual(audits[0].beforeSnapshot.activationStatus, "company_pending");
      assert.strictEqual(audits[0].afterSnapshot.activationStatus, "company_approved");
      assert.strictEqual(audits[0].actorAdminId, 11);
      assert.strictEqual(audits[0].targetUserId, 501);
    } finally {
      pool.query = original;
      pool.connect = originalConnect;
      subscriptionsService.activateCompanyApprovalForSubscription = origActivate;
      usersControl.writeAudit = origAudit;
    }
  });
});
