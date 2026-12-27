/**
 * Account lifecycle / identity / authorization regressions (audit 2026-12-27).
 * No database: pool.query and pool.connect are replaced by a scripted fake.
 * Run: node --test test/accountLifecycleHardening.test.js
 */
process.env.DATABASE_URL = "postgresql://127.0.0.1:5432/account_lifecycle_placeholder";
process.env.JWT_SECRET = "account-lifecycle-test-secret-0123";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const db = require("../src/config/db");

let log = [];
let rules = [];
const flat = (sql) => String(sql).replace(/\s+/g, " ").trim();

async function run(via, sql, params = []) {
  const text = flat(sql);
  log.push({ via, sql: text, params });
  // Same check PostgreSQL makes: every bound parameter must be referenced.
  params.forEach((_, i) => {
    assert.match(text, new RegExp(`\\$${i + 1}(?!\\d)`), `unreferenced $${i + 1} in: ${text}`);
  });
  for (const [re, out] of rules) {
    if (re.test(text)) {
      const res = typeof out === "function" ? out(params, text) : out;
      const rows = Array.isArray(res) ? res : [];
      return { rows, rowCount: Array.isArray(res) ? rows.length : Number(res) || 0 };
    }
  }
  return { rows: [], rowCount: 0 };
}
db.pool.query = (sql, params) => run("pool", sql, params);
db.pool.connect = async () => ({ query: (sql, params) => run("tx", sql, params), release() {} });

const rbac = require("../src/services/rbacService");
const authService = require("../src/services/authService");
const authOtp = require("../src/services/authOtpService");
const admins = require("../src/services/superAdminAdminsService");
const profile = require("../src/services/profileService");
const events = require("../src/services/notificationEventsService");
const subscriptions = require("../src/services/subscriptionsService");
const kyc = require("../src/services/freelancerAccountActivationKycService");
const usersControl = require("../src/services/superAdminUsersControlService");
const { attachAuthContext } = require("../src/middleware/rbacMiddleware");
const { requireNotificationStreamAuth } = require("../src/middleware/notificationStreamAuth");

subscriptions.maybeEnsureFreelancerDefaultFreePlan = async () => null;
let notified = [];
let notifyImpl = async () => [];
events.notifyUsers = async (payload) => {
  notified.push({ ...payload, afterCommit: log.some((c) => c.sql === "COMMIT") });
  return notifyImpl();
};

const find = (re) => log.filter((c) => re.test(c.sql));
const indexOf = (re) => log.findIndex((c) => re.test(c.sql));
const isWrite = (c) => /^(INSERT|UPDATE|DELETE)/.test(c.sql);

beforeEach(() => {
  log = [];
  rules = [[/INSERT INTO super_admin_user_control_audit_logs/, [{ id: 1, created_at: new Date() }]]];
  notified = [];
  notifyImpl = async () => [];
});

describe("role change replaces RBAC roles", () => {
  const user = (role) => ({ id: 9, role, is_active: true, email: "a@x.test", first_name: "A" });
  const setup = (from, to) => {
    rules.push(
      [/FROM users WHERE id = \$1 LIMIT 1 FOR UPDATE/, [user(from)]],
      [/^UPDATE users SET/, [user(to)]],
      [/^INSERT INTO user_roles/, 1],
    );
    return usersControl.patchAccount({ actorAdminId: 1, userId: 9, patch: { role: to }, reason: "role change" });
  };

  it("admin → client removes old roles and direct permissions before COMMIT", async () => {
    await setup("admin", "client");
    const del = indexOf(/^DELETE FROM user_roles WHERE user_id/);
    const ins = indexOf(/^INSERT INTO user_roles/);
    const perms = indexOf(/^DELETE FROM user_permissions/);
    const commit = indexOf(/^COMMIT$/);
    assert.ok(del >= 0 && del < ins && ins < perms && perms < commit);
    assert.deepEqual(log[ins].params, [9, "client"]);
    for (const i of [del, ins, perms]) assert.equal(log[i].via, "tx");
  });

  it("freelancer → admin keeps permission grants untouched", async () => {
    await setup("freelancer", "admin");
    assert.equal(find(/^DELETE FROM user_roles/).length, 1);
    assert.equal(find(/^DELETE FROM user_permissions/).length, 0);
  });

  it("other account edits do not touch roles", async () => {
    rules.push([/FOR UPDATE/, [user("admin")]], [/^UPDATE users SET/, [user("admin")]]);
    await usersControl.patchAccount({ actorAdminId: 1, userId: 9, patch: { firstName: "B" }, reason: "rename" });
    assert.equal(find(/user_roles|user_permissions/).length, 0);
  });

  it("rolls back when the role does not exist", async () => {
    rules.push([/FOR UPDATE/, [user("admin")]], [/^UPDATE users SET/, [user("client")]]);
    await assert.rejects(
      usersControl.patchAccount({ actorAdminId: 1, userId: 9, patch: { role: "client" }, reason: "role change" }),
    );
    assert.equal(find(/^COMMIT$/).length, 0);
    assert.equal(find(/^ROLLBACK$/).length, 1);
  });
});

describe("admin management: no takeover of a more privileged admin", () => {
  const target = { id: 20, role: "admin", is_active: true, email: "finance@x.test", first_name: "Fin" };
  const setup = ({ actorPerms, targetPerms, targetRoles = ["admin"] }) => {
    const permsOf = (id) => (Number(id) === 20 ? targetPerms : actorPerms).map((key) => ({ key }));
    rules.push(
      [/FROM users WHERE id = \$1::bigint LIMIT 1/, [target]],
      [/FROM user_roles ur JOIN roles r/, ([id]) => (Number(id) === 20 ? targetRoles : ["admin"]).map((name) => ({ name }))],
      [/SELECT DISTINCT p\.key/, ([id]) => permsOf(id)],
      [/SELECT p\.key FROM user_permissions/, ([id]) => permsOf(id)],
      [/^UPDATE users SET/, [{ ...target, email: "new@x.test" }]],
    );
  };
  const MANAGE = "dashboard.super_admin.admins_manage";
  const FINANCE = "dashboard.admin.finance_manage";

  for (const change of [{ email: "attacker@x.test" }, { isActive: false }]) {
    it(`refuses ${Object.keys(change)[0]} change without the target's permissions, writing nothing`, async () => {
      setup({ actorPerms: [MANAGE], targetPerms: [FINANCE] });
      await assert.rejects(admins.updateAdmin({ id: 20, grantedBy: 5, ...change }), (e) => e.statusCode === 403);
      assert.equal(log.filter(isWrite).length, 0);
    });
  }

  it("refuses a target that still resolves as super admin", async () => {
    setup({ actorPerms: [MANAGE], targetPerms: [], targetRoles: ["super_admin"] });
    await assert.rejects(admins.updateAdmin({ id: 20, grantedBy: 5, email: "n@x.test" }), (e) => e.statusCode === 403);
  });

  it("a refused permission grant leaves the name/email unchanged", async () => {
    setup({ actorPerms: [MANAGE], targetPerms: [] });
    await assert.rejects(
      admins.updateAdmin({ id: 20, grantedBy: 5, name: "New name", permissionKeys: [FINANCE] }),
      (e) => e.statusCode === 403,
    );
    assert.equal(log.filter(isWrite).length, 0);
  });

  it("allows a superset actor, a super admin, and unchanged values; audits in the transaction", async () => {
    setup({ actorPerms: [MANAGE, FINANCE], targetPerms: [FINANCE] });
    await admins.updateAdmin({ id: 20, grantedBy: 5, email: "new@x.test" });
    const audit = find(/INSERT INTO super_admin_user_control_audit_logs/)[0];
    assert.equal(audit.via, "tx");
    assert.equal(audit.params[2], "admin_updated");
    assert.ok(indexOf(/INSERT INTO super_admin_user_control_audit_logs/) < indexOf(/^COMMIT$/));

    rules = rules.slice(0, 1);
    setup({ actorPerms: [], targetPerms: [FINANCE] });
    await admins.updateAdmin({ id: 20, grantedBy: 1, isSuperAdmin: true, isActive: false });
    await admins.updateAdmin({ id: 20, grantedBy: 5, email: "Finance@x.test", isActive: true, name: "Renamed" });
  });

  it("createAdmin is one transaction with an audit row and no password in it", async () => {
    rules.push([/^INSERT INTO users/, [{ ...target, id: 21 }]]);
    await admins.createAdmin({
      name: "New Admin", email: "n@x.test", password: "Secret-123", permissionKeys: [], grantedBy: 1, isSuperAdmin: true,
    });
    const audit = find(/INSERT INTO super_admin_user_control_audit_logs/)[0];
    assert.equal(audit.params[2], "admin_created");
    assert.doesNotMatch(JSON.stringify(audit.params), /Secret-123|\$2b\$/);
    assert.ok(log.filter(isWrite).every((c) => c.via === "tx"));
  });
});

describe("sessions end after a forgot-password reset", () => {
  const resetAt = new Date("2026-12-27T10:00:05.700Z");
  const sec = Math.floor(resetAt.getTime() / 1000);
  const row = (extra) => ({ id: 7, role: "client", is_active: true, email: "c@x.test", ...extra });

  it("isTokenRevokedForUser honours whole-second iat", () => {
    const u = row({ sessions_valid_after: resetAt.toISOString() });
    assert.equal(authService.isTokenRevokedForUser({ iat: sec - 1 }, u), true);
    assert.equal(authService.isTokenRevokedForUser({ iat: sec }, u), false);
    assert.equal(authService.isTokenRevokedForUser({ iat: sec + 1 }, u), false);
    assert.equal(authService.isTokenRevokedForUser({}, u), true);
    assert.equal(authService.isTokenRevokedForUser({ iat: 1 }, row({ sessions_valid_after: null })), false);
    assert.equal(authService.isTokenRevokedForUser({ iat: 1 }, row()), false);
  });

  const call = (mw, req) =>
    new Promise((resolve, reject) => {
      const res = {
        status(code) { this.code = code; return this; },
        json(body) { resolve({ status: this.code, code: body.code }); },
      };
      mw(req, res, (err) => (err ? reject(err) : resolve({ next: true })));
    });
  const reqFor = (iat) => ({ user: { sub: "7", iat }, headers: {}, originalUrl: "/api/orders", method: "GET" });

  it("attachAuthContext rejects older tokens and accepts same-second ones", async () => {
    rules.push([/FROM users WHERE id = \$1::bigint/, [row({ sessions_valid_after: resetAt.toISOString() })]]);
    assert.deepEqual(await call(attachAuthContext, reqFor(sec - 1)), { status: 401, code: "INVALID_TOKEN" });
    assert.deepEqual(await call(attachAuthContext, reqFor(sec)), { next: true });
    assert.deepEqual(await call(attachAuthContext, reqFor(sec + 60)), { next: true });
  });

  it("notification stream applies the same rule", async () => {
    rules.push([/FROM users WHERE id = \$1::bigint/, [row({ sessions_valid_after: resetAt.toISOString() })]]);
    const sreq = (iat) => ({
      cookies: {},
      headers: { authorization: `Bearer ${jwt.sign({ sub: "7", iat, exp: 4102444800 }, process.env.JWT_SECRET)}` },
    });
    assert.deepEqual(await call(requireNotificationStreamAuth, sreq(sec - 1)), { status: 401, code: "INVALID_TOKEN" });
    assert.deepEqual(await call(requireNotificationStreamAuth, sreq(sec)), { next: true });
  });

  it("missing column: accepted, and still a single user query per request", async () => {
    rules.push([
      /FROM users WHERE id = \$1::bigint/,
      (_p, text) => {
        // A bare column reference would raise 42703 before migration 223; to_jsonb() does not.
        if (/(?<!')\bsessions_valid_after\b(?!')/.test(text.replace("AS sessions_valid_after", ""))) {
          throw Object.assign(new Error("column does not exist"), { code: "42703" });
        }
        return [row({ sessions_valid_after: null })];
      },
    ]);
    assert.deepEqual(await call(attachAuthContext, reqFor(1)), { next: true });
    assert.equal(find(/FROM users WHERE id/).length, 1);
  });

  it("missing column raised as 42703 falls back and is accepted", async () => {
    rules.push([
      /FROM users WHERE id = \$1::bigint/,
      (_p, text) => {
        if (/sessions_valid_after/.test(text)) throw Object.assign(new Error("no column"), { code: "42703" });
        return [row()];
      },
    ]);
    assert.deepEqual(await call(attachAuthContext, reqFor(1)), { next: true });
  });

  const resetRules = () => {
    const hash = bcrypt.hashSync("reset-token-123", 4);
    rules.push(
      [/FROM auth_otps/, [{ id: 3, user_id: 7, reset_token_hash: hash, reset_token_expires_at: new Date(Date.now() + 6e4) }]],
      [/^SELECT id FROM users/, [{ id: 7 }]],
    );
  };
  it("reset stamps the cutoff from the app clock inside the transaction", async () => {
    resetRules();
    const before = Date.now();
    await authOtp.resetPasswordWithToken("c@x.test", "reset-token-123", "New-Pass-1");
    const stamp = find(/SET sessions_valid_after/)[0];
    const at = new Date(stamp.params[0]).getTime();
    assert.ok(at >= before && at <= Date.now());
    assert.equal(find(/^COMMIT$/).length, 1);
  });
  it("reset still commits when the column is missing", async () => {
    resetRules();
    rules.push([/SET sessions_valid_after/, () => { throw Object.assign(new Error("x"), { code: "42703" }); }]);
    await authOtp.resetPasswordWithToken("c@x.test", "reset-token-123", "New-Pass-1");
    assert.ok(indexOf(/^ROLLBACK TO SAVEPOINT/) < indexOf(/^COMMIT$/));
    assert.equal(find(/^COMMIT$/).length, 1);
  });

  it("self-service password change ends earlier sessions and open streams, and signs this device in again", async () => {
    const hub = require("../src/services/notificationRealtimeHub");
    const stream = Object.assign(new EventEmitter(), { end() { this.writableEnded = true; } });
    hub.subscribe(7, stream);
    let stamp = null;
    rules.push(
      [/SELECT id, password_hash/, [{ id: 7, password_hash: bcrypt.hashSync("Old-Pass-1", 4) }]],
      [/^UPDATE users SET password_hash/, ([, , at]) => { stamp = at; return 1; }],
      [/FROM users/, [{ id: 7, role: "client", is_active: true, email_verified: true, email: "c@x.test" }]],
      [/FROM user_roles ur JOIN roles r/, [{ name: "client" }]],
    );
    const before = { iat: Math.floor(Date.now() / 1000) - 5 };
    const out = {};
    const res = { cookie(...c) { out.cookie = c; return this; }, status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
    await require("../src/controllers/profileController").patchPassword(
      { auth: { userId: 7 }, headers: { "x-client-platform": "mobile" }, get: () => undefined, body: { currentPassword: "Old-Pass-1", newPassword: "New-Pass-1" } },
      res,
      (err) => { throw err; },
    );
    const row = { sessions_valid_after: stamp };
    assert.equal(out.status, 200);
    assert.equal(authService.isTokenRevokedForUser(before, row), true);
    assert.equal(stream.writableEnded, true);
    assert.equal(hub.isUserOnline(7), false);
    const token = out.body?.data?.accessToken || out.cookie?.[1];
    assert.equal(authService.isTokenRevokedForUser(jwt.verify(token, process.env.JWT_SECRET), row), false);
  });

  it("wrong current password changes nothing", async () => {
    rules.push([/SELECT id, password_hash/, [{ id: 7, password_hash: bcrypt.hashSync("Old-Pass-1", 4) }]]);
    await assert.rejects(authService.changePasswordForUser(7, "bad", "New-Pass-1"));
    assert.equal(log.filter(isWrite).length, 0);
  });

  it("an open stream ends when the account, session or role it was opened with changes", async () => {
    const { isStreamIdentityCurrent } = require("../src/middleware/notificationStreamAuth");
    const hub = require("../src/services/notificationRealtimeHub");
    let user = { id: 7, role: "client", is_active: true, sessions_valid_after: null };
    let roles = ["client"];
    rules.push([/FROM users WHERE id = \$1::bigint/, () => [user]], [/FROM user_roles ur JOIN roles r/, () => roles.map((name) => ({ name }))]);
    const opened = { claims: { sub: "7", iat: 1000, exp: 4102444800 }, roles: ["client"] };
    assert.equal(await isStreamIdentityCurrent(opened), true);
    roles = ["freelancer"];
    assert.equal(await isStreamIdentityCurrent(opened), false);
    roles = ["client"];
    user = { ...user, is_active: false };
    assert.equal(await isStreamIdentityCurrent(opened), false);
    user = { ...user, is_active: true, sessions_valid_after: new Date().toISOString() };
    assert.equal(await isStreamIdentityCurrent(opened), false);

    const run = async (isStillValid) => {
      const res = Object.assign(new EventEmitter(), { write() { return true; }, end() { this.writableEnded = true; } });
      hub.startHeartbeat(res, { isStillValid, intervalMs: 5 });
      await new Promise((r) => { setTimeout(r, 60); });
      res.emit("close");
      return Boolean(res.writableEnded);
    };
    assert.equal(await run(async () => false), true);
    assert.equal(await run(async () => true), false);
    assert.equal(await run(async () => { throw new Error("db hiccup"); }), false);
  });

  it("migration 223 is additive and idempotent", () => {
    const sql = fs.readFileSync(path.join(__dirname, "../sql/migrations/223_user_sessions_valid_after.sql"), "utf8");
    assert.match(sql, /ADD COLUMN IF NOT EXISTS sessions_valid_after TIMESTAMPTZ NULL/);
    assert.match(sql, /ON CONFLICT \(version\) DO NOTHING/);
    assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /\b(DROP|DELETE|UPDATE)\b/i);
  });
});

describe("stacked client/freelancer roles", () => {
  const login = async (role, roles) => {
    let current = [...roles];
    rules.push(
      [/FROM users .*email/i, [{ id: 7, role, is_active: true, email_verified: true, email: "c@x.test", password_hash: bcrypt.hashSync("Pass-1234", 4) }]],
      [/FROM user_roles ur JOIN roles r/, () => current.map((name) => ({ name }))],
      [/^DELETE FROM user_roles/, ([, name]) => { current = current.filter((r) => r !== name); return 1; }],
    );
    return authService.loginUser("c@x.test", "Pass-1234");
  };
  it("login drops the opposite role only", async () => {
    await login("client", ["client", "freelancer"]);
    assert.deepEqual(find(/^DELETE FROM user_roles/).map((c) => c.params), [[7, "freelancer"]]);
  });
  it("login of a normal account deletes nothing", async () => {
    await login("freelancer", ["freelancer"]);
    assert.equal(find(/^DELETE/).length, 0);
  });
  it("staff accounts are never touched", async () => {
    await login("admin", ["admin", "freelancer", "client"]);
    assert.equal(find(/^DELETE/).length, 0);
    await rbac.removeOppositeMarketplaceRole({ userId: 7, roleName: "super_admin" });
    assert.equal(find(/^DELETE/).length, 0);
  });
});

describe("self-service deactivation", () => {
  it("blanks phone/whatsapp instead of writing NULL into NOT NULL columns", async () => {
    rules.push([/SELECT id, password_hash, is_active/, [{ id: 7, is_active: true, password_hash: bcrypt.hashSync("Pass-1234", 4) }]]);
    await profile.deactivateOwnAccount(7, "client", { currentPassword: "Pass-1234", confirmation: "حذف" });
    const upd = find(/^UPDATE users/)[0].sql;
    assert.match(upd, /is_active = FALSE/);
    assert.match(upd, /phone = '', whatsapp = ''/);
  });
});

describe("KYC review outcomes", () => {
  const request = (extra = {}) => ({ id: 50, freelancer_user_id: 7, status: "pending_review", recapture_request_id: null, ...extra });
  const setup = (row, { manual = null } = {}) => {
    rules.push(
      [/FROM freelancer_account_activation_requests WHERE id = \$1 FOR UPDATE/, [row]],
      [/FROM freelancer_identity_manual_verifications/, manual ? [manual] : []],
      [/^UPDATE freelancer_account_activation_requests SET status = '(\w+)'/, (_p, t) => [{ ...row, status: t.match(/status = '(\w+)'/)[1] }]],
      [/FROM freelancer_account_activation_requests WHERE freelancer_user_id/, [row]],
      [/FROM users WHERE id = \$1 LIMIT 1/, [{ id: 7, role: "freelancer", is_active: true }]],
    );
  };
  const reject = () => kyc.rejectActivationRequest({ requestId: 50, actorUserId: 1, rejectionReason: "سبب سري" });
  const subUpdates = () => find(/^UPDATE freelancer_subscriptions/);

  it("ordinary rejection downgrades and notifies after COMMIT without the reason", async () => {
    setup(request());
    await reject();
    assert.equal(subUpdates().length, 1);
    assert.equal(notified.length, 1);
    const n = notified[0];
    assert.equal(n.afterCommit, true);
    assert.equal(n.type, "identity.rejected");
    assert.equal(n.link, "/dashboard/freelancer/activate-account");
    assert.equal(n.priority, "high");
    assert.equal(n.dedupeKey, "identity_rejected_50");
    assert.ok(n.metadata.titleEn && n.metadata.messageEn);
    assert.doesNotMatch(JSON.stringify(n), /سبب سري/);
  });
  it("recapture rejection keeps the subscription", async () => {
    setup(request({ recapture_request_id: 4 }));
    await reject();
    assert.equal(subUpdates().length, 0);
    assert.equal(notified.length, 1);
  });
  it("current manual approval keeps the subscription; a revoked one does not", async () => {
    setup(request(), { manual: { status: "approved", revoked_at: null } });
    await reject();
    assert.equal(subUpdates().length, 0);
    rules = rules.slice(0, 1);
    setup(request(), { manual: { status: "revoked", revoked_at: new Date() } });
    await reject();
    assert.equal(subUpdates().length, 1);
  });
  it("a notification failure does not fail the rejection", async () => {
    setup(request());
    notifyImpl = async () => { throw new Error("push down"); };
    assert.equal((await reject()).request.status, "rejected");
  });

  it("approval notifies only when the subscription was already approved", async () => {
    const original = subscriptions.activateAccountAfterKycApproval;
    try {
      for (const alreadyActive of [true, false]) {
        notified = [];
        rules = rules.slice(0, 1);
        setup(request({ recapture_request_id: 4 }));
        subscriptions.activateAccountAfterKycApproval = async () => ({ alreadyActive });
        await kyc.approveActivationRequest({ requestId: 50, actorUserId: 1 });
        assert.deepEqual(notified.map((n) => n.type), alreadyActive ? ["identity.approved"] : []);
      }
    } finally {
      subscriptions.activateAccountAfterKycApproval = original;
    }
  });

  const patch = (action) =>
    usersControl.patchIdentity({ actorAdminId: 1, userId: 7, action, reason: "سبب سري", adminNote: "note" });
  it("mark_pending_review binds only referenced parameters, in one transaction", async () => {
    setup(request({ status: "rejected" }));
    await patch("mark_pending_review");
    const upd = find(/SET status = 'pending_review'/)[0];
    assert.deepEqual(upd.params, [50, "note"]);
    for (const c of [upd, find(/SET status = 'cancelled'/)[0], subUpdates()[0]]) assert.equal(c.via, "tx");
    assert.equal(notified.length, 0);
  });
  it("mark_pending_review rolls back the cancelled siblings on failure", async () => {
    rules.push([/SET status = 'pending_review'/, () => { throw new Error("boom"); }]);
    setup(request({ status: "rejected" }));
    await assert.rejects(patch("mark_pending_review"));
    assert.equal(find(/^ROLLBACK$/).length, 1);
    assert.equal(find(/^COMMIT$/).length, 0);
  });
  it("forced reject is transactional and notifies; pending reject notifies once", async () => {
    setup(request({ status: "approved" }));
    await patch("reject_identity");
    assert.equal(find(/SET status = 'rejected'/)[0].via, "tx");
    assert.deepEqual(notified.map((n) => [n.type, n.afterCommit]), [["identity.rejected", true]]);
    notified = [];
    rules = rules.slice(0, 1);
    setup(request());
    await patch("reject_identity");
    assert.equal(notified.length, 1);
  });
});

describe("raw KYC image view audit", () => {
  const rel = "accounts-hardening-test/front.jpg";
  const abs = path.join(__dirname, "../uploads", rel);
  const view = async () => {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, "synthetic");
    try {
      return await kyc.fetchAdminKycFileBytes({ requestId: 50, side: "front", viewerUserId: 1 });
    } finally {
      fs.rmSync(path.dirname(abs), { recursive: true, force: true });
    }
  };
  const row = { id: 50, freelancer_user_id: 7, status: "approved", id_front_file_key: `local:${rel}` };

  it("writes one audit row per view", async () => {
    rules.push([/SELECT \* FROM freelancer_account_activation_requests/, [row]]);
    assert.equal(String((await view()).buffer), "synthetic");
    const audit = find(/INSERT INTO super_admin_user_control_audit_logs/);
    assert.equal(audit.length, 1);
    assert.deepEqual(audit[0].params.slice(0, 3), [1, 7, "kyc_identity_file_viewed"]);
    assert.doesNotMatch(JSON.stringify(audit[0].params), /local:/);
  });
  it("audit failure still returns the image", async () => {
    rules = [
      [/INSERT INTO super_admin_user_control_audit_logs/, () => { throw new Error("audit down"); }],
      [/SELECT \* FROM freelancer_account_activation_requests/, [row]],
    ];
    assert.equal(String((await view()).buffer), "synthetic");
  });
});

describe("users list effective identity status", () => {
  it("filter and rows share one expression covering manual approval and invalidation", async () => {
    rules.push(
      [/COUNT\(\*\)::int AS total/, [{ total: 1 }]],
      [/SELECT u\.id, u\.account_id/, [{ id: 7, role: "client", is_active: true }]],
      [/AS identity_status/, [{ id: 7, identity_status: "rejected" }]],
    );
    const out = await usersControl.listUsers({ identityStatus: "rejected" });
    assert.equal(out.items[0].identityStatus, "rejected");
    const expr = find(/AS identity_status/)[0].sql.match(/\(CASE .* END\)(?= AS identity_status)/)[0];
    assert.ok(find(/COUNT\(\*\)::int AS total/)[0].sql.includes(`${expr} = $1`));
    assert.match(expr, /freelancer_identity_manual_verifications/);
    assert.match(expr, /k\.status = 'approved' AND k\.invalidated_at IS NULL/);
  });
});

describe("approved export releases its lock when the client disconnects", () => {
  it("back-pressure wait ends on close and on error, leaving no listeners", async () => {
    const { waitForDrainOrClose } = require("../src/services/approvedIdentityExportService");
    for (const event of ["drain", "close", "error"]) {
      const res = new EventEmitter();
      const wait = waitForDrainOrClose(res);
      res.emit(event, new Error("x"));
      await wait;
      assert.deepEqual(res.eventNames(), []);
    }
    await waitForDrainOrClose(Object.assign(new EventEmitter(), { destroyed: true }));
  });
});
