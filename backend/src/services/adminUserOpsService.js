/**
 * Staff user operations for Android (admin + super_admin): search freelancers, read a compact
 * operations view, change plan, activate the account.
 *
 * Narrow by design — this is NOT the Super Admin Users Control Center:
 *   - targets are freelancers only (never admin / super_admin / financial accounts);
 *   - plan change = canonical `assign_plan` / `change_plan` (assigned_not_started: the membership
 *     countdown still starts on the first qualifying real order); `activate_plan` / `cancel_plan`
 *     overrides stay Super Admin-only on the web;
 *   - activation = canonical company approval, which enforces the identity (KYC) gate; no override
 *     reason is accepted here, so nobody can bypass identity from the app;
 *   - no role, account-status, password, payment or wallet fields are writable;
 *   - every mutation requires a reason and writes the existing audit log (actor, target, action,
 *     reason, before, after, timestamp).
 */

const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const usersControl = require("./superAdminUsersControlService");
const subscriptionsService = require("./subscriptionsService");

const FREELANCER = "freelancer";

function toUserId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) {
    throw createAppError("معرّف المستخدم غير صالح.", 400, { exposeToClient: true, publicCode: "INVALID_USER_ID" });
  }
  return id;
}

async function loadTargetFreelancer(userId, client = pool) {
  const uid = toUserId(userId);
  const { rows } = await client.query(`SELECT id, role FROM users WHERE id = $1 LIMIT 1`, [uid]);
  if (!rows[0]) {
    throw createAppError("المستخدم غير موجود.", 404, { exposeToClient: true, publicCode: "USER_NOT_FOUND" });
  }
  if (String(rows[0].role) !== FREELANCER) {
    // Privileged and non-freelancer accounts are out of scope for this surface (both staff roles).
    throw createAppError("هذا الإجراء متاح لحسابات المستقلين فقط.", 403, {
      exposeToClient: true,
      publicCode: "TARGET_NOT_ALLOWED",
    });
  }
  return uid;
}

/** User ids with an active manual identity approval (the detail view counts these as verified). */
async function loadManualApprovedIds(ids) {
  if (!ids.length) return new Set();
  try {
    const { rows } = await pool.query(
      `SELECT freelancer_user_id FROM freelancer_identity_manual_verifications
        WHERE freelancer_user_id = ANY($1::bigint[]) AND status = 'approved' AND revoked_at IS NULL`,
      [ids],
    );
    return new Set(rows.map((r) => String(r.freelancer_user_id)));
  } catch (err) {
    if (err?.code === "42P01") return new Set();
    throw err;
  }
}

async function searchFreelancers({ q = "", page = 1, limit = 20 } = {}) {
  const result = await usersControl.listUsers({ q, page, limit, role: FREELANCER });
  const manual = await loadManualApprovedIds((result.items || []).map((u) => Number(u.id)));
  return {
    items: (result.items || []).map((u) => ({
      id: u.id,
      accountId: u.accountId || null,
      fullName: u.fullName || null,
      email: u.email || null,
      phone: u.phone || null,
      accountStatus: u.accountStatus || null,
      identityStatus: manual.has(String(u.id)) ? "approved" : u.identityStatus || "none",
      activationStatus: u.activationStatus || null,
      planTitle: u.membershipTier || null,
    })),
    pagination: result.pagination || null,
  };
}

async function loadAssignablePlans() {
  const plansService = require("./plansService");
  const plans = await plansService.listPlans({ includeDeleted: false });
  return plans
    .filter((p) => p && p.isActive)
    .map((p) => ({
      id: String(p.id),
      name: p.name || null,
      title: p.title || p.name || null,
      priceJod: p.priceJod != null ? Number(p.priceJod) : null,
      durationDays: p.durationDays != null ? Number(p.durationDays) : null,
      marketplaceTier: p.marketplaceTier || null,
      isLegacy: p.isLegacy === true,
    }));
}

async function getUserOpsView(userId) {
  const uid = await loadTargetFreelancer(userId);
  const detail = await usersControl.getUserDetail(uid);
  const identity = detail.identity || {};
  const sub = detail.subscription || null;
  const plans = await loadAssignablePlans();
  return {
    profile: {
      id: detail.profile.id,
      accountId: detail.profile.accountId,
      fullName: detail.profile.fullName,
      email: detail.profile.email,
      phone: detail.profile.phone,
      accountStatus: detail.profile.accountStatus,
      createdAt: detail.profile.createdAt,
    },
    // Status only — documents stay behind the protected KYC review screen.
    identity: {
      status: identity.status || "none",
      requestId: identity.requestId || null,
      submittedAt: identity.submittedAt || null,
      reviewedAt: identity.reviewedAt || null,
      rejectionReason: identity.rejectionReason || null,
      resubmissionCount: identity.resubmissionCount || 0,
    },
    subscription: sub
      ? {
          id: sub.id,
          planId: sub.planId,
          planTitle: sub.plan?.title || sub.plan?.name || null,
          status: sub.status,
          activationStatus: sub.activationStatus,
          paymentStatus: sub.paymentStatus,
          source: sub.source,
          assignedAt: sub.assignedAt,
          actualStartDate: sub.actualStartDate,
          expiryDate: sub.expiryDate,
          hasFirstOrder: sub.hasFirstOrder,
        }
      : null,
    eligibility: detail.eligibility || null,
    canActivate: Boolean(sub && sub.activationStatus === "company_pending" && identity.status === "approved"),
    assignablePlans: plans,
    auditEvents: (detail.auditEvents || []).slice(0, 15).map((e) => ({
      id: e.id,
      action: e.action,
      reason: e.reason,
      actorAdminId: e.actorAdminId || null,
      actorName: e.actorName || null,
      createdAt: e.createdAt || null,
    })),
  };
}

async function changePlan({ actorUserId, userId, planId, reason, requestId = null } = {}) {
  const uid = await loadTargetFreelancer(userId);
  usersControl.requireReason(reason);
  const pid = Number(planId);
  if (!Number.isInteger(pid) || pid < 1) {
    throw createAppError("معرّف الباقة مطلوب.", 400, { exposeToClient: true, publicCode: "PLAN_ID_REQUIRED" });
  }
  const { rows } = await pool.query(
    `SELECT id FROM freelancer_subscriptions WHERE freelancer_user_id = $1 AND is_current = TRUE LIMIT 1`,
    [uid],
  );
  const current = rows[0] || null;
  return usersControl.patchMembership({
    actorAdminId: actorUserId,
    userId: uid,
    action: current ? "change_plan" : "assign_plan",
    planId: pid,
    reason,
    requestId,
  });
}

/**
 * Account activation = canonical company approval of the current subscription. The KYC gate inside
 * activateCompanyApprovalForSubscription rejects unverified identities for every role; no override.
 */
async function activateAccount({ actorUserId, actorRole, userId, reason, requestId = null } = {}) {
  const uid = await loadTargetFreelancer(userId);
  const safeReason = usersControl.requireReason(reason);
  const { rows } = await pool.query(
    `SELECT id, activation_status, status, payment_status
       FROM freelancer_subscriptions
      WHERE freelancer_user_id = $1 AND is_current = TRUE
      ORDER BY id DESC LIMIT 1`,
    [uid],
  );
  const sub = rows[0];
  if (!sub) {
    throw createAppError("لا يوجد اشتراك حالي لتفعيله. عيّن باقة أولاً.", 409, {
      exposeToClient: true,
      publicCode: "NO_CURRENT_SUBSCRIPTION",
    });
  }
  if (String(sub.activation_status) !== "company_pending") {
    throw createAppError("الحساب ليس بانتظار التفعيل.", 409, {
      exposeToClient: true,
      publicCode: "ACTIVATION_NOT_PENDING",
    });
  }
  const before = {
    subscriptionId: String(sub.id),
    activationStatus: sub.activation_status,
    status: sub.status,
    paymentStatus: sub.payment_status,
  };
  const client = await pool.connect();
  let updated;
  try {
    await client.query("BEGIN");
    updated = await subscriptionsService.activateCompanyApprovalForSubscription(
      { actorUserId, subscriptionId: sub.id, actorRole, overrideReason: null },
      client,
    );
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
  const after = {
    subscriptionId: String(sub.id),
    activationStatus: updated?.activationStatus || updated?.activation_status || null,
    status: updated?.status || null,
    paymentStatus: updated?.paymentStatus || updated?.payment_status || null,
  };
  await usersControl.writeAudit({
    actorAdminId: actorUserId,
    targetUserId: uid,
    action: "company_activate",
    reason: safeReason,
    beforeSnapshot: before,
    afterSnapshot: after,
    requestId,
    metadata: { surface: "android_user_ops", actorRole: actorRole || null },
  });
  return { subscription: after };
}

module.exports = {
  searchFreelancers,
  getUserOpsView,
  changePlan,
  activateAccount,
};
