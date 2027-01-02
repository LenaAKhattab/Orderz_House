/**
 * The freelancer's own readiness steps, for the Super Admin, with the action that resolves each one.
 * Every action runs an existing business operation or records an explicit approval, and is audited with its reason.
 * None of them starts, resets or extends a membership term, or creates a payment.
 */
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const { ROLES } = require("../constants/roles");
const approvals = require("./freelancerAdminApprovalService");
const { getFreelancerReadiness } = require("./freelancerReadinessService");
const usersControl = require("./superAdminUsersControlService");
const subscriptionsService = require("./subscriptionsService");

const AUDIT_PREFIX = "readiness_";
const HISTORY_LIMIT = 50;

const refuse = (message, publicCode, status = 409) => createAppError(message, status, { exposeToClient: true, publicCode });

const loadSubscription = async (uid, client, lock = false) =>
  (
    await client.query(
      `SELECT id, activation_status, payment_status, status, actual_start_date, expiry_date
         FROM freelancer_subscriptions WHERE freelancer_user_id = $1 AND is_current = TRUE
        ORDER BY id DESC LIMIT 1 ${lock ? "FOR UPDATE" : ""}`,
      [uid],
    )
  ).rows[0] || null;

/**
 * Each returns false when there was nothing to change. Inside the transaction that also writes the audit row,
 * except for the two that own their transaction (`standalone`).
 */
const ACTIONS = {
  approve_training: {
    notify: "readiness.training.approved",
    run: ({ uid, actor, reason }, client) =>
      approvals.approveRequirement({ freelancerUserId: uid, requirement: "training", actorUserId: actor, reason }, client),
  },
  revoke_training: {
    notify: "readiness.training.revoked",
    run: ({ uid, actor, reason }, client) =>
      approvals.revokeRequirement({ freelancerUserId: uid, requirement: "training", actorUserId: actor, reason }, client),
  },
  approve_email: {
    notify: "readiness.updated",
    run: ({ uid, actor, reason, user }, client) => {
      if (user.email_verified === true) throw refuse("البريد الإلكتروني مؤكد بالفعل.", "EMAIL_ALREADY_VERIFIED");
      return approvals.approveRequirement({ freelancerUserId: uid, requirement: "email", actorUserId: actor, reason }, client);
    },
  },
  revoke_email: {
    notify: "readiness.updated",
    run: ({ uid, actor, reason }, client) =>
      approvals.revokeRequirement({ freelancerUserId: uid, requirement: "email", actorUserId: actor, reason }, client),
  },
  resend_email_code: {
    standalone: true,
    run: async ({ user }) => {
      if (user.email_verified === true) throw refuse("البريد الإلكتروني مؤكد بالفعل.", "EMAIL_ALREADY_VERIFIED");
      await require("./authOtpService").resendRegistrationOtp(user.email, null);
      return true;
    },
  },
  approve_company: {
    // The approval itself sends "subscription.company.activated".
    notify: null,
    run: async ({ uid, actor, reason }, client) => {
      const sub = await loadSubscription(uid, client, true);
      if (!sub) throw refuse("لا توجد باقة حالية. عيّن باقة أولاً.", "NO_CURRENT_SUBSCRIPTION");
      if (sub.activation_status === "company_approved") return false;
      if (["failed", "cancelled"].includes(String(sub.payment_status))) {
        throw refuse("دفع الباقة الحالية غير مكتمل. فعّل باقة إدارياً أولاً.", "SUBSCRIPTION_PAYMENT_NOT_COMPLETED");
      }
      await subscriptionsService.activateCompanyApprovalForSubscription(
        { actorUserId: actor, subscriptionId: sub.id, actorRole: ROLES.SUPER_ADMIN, overrideReason: reason },
        client,
      );
      return true;
    },
    // As after an identity approval: a Starter entitlement that waits, when there is no membership at all.
    after: ({ uid, actor }) =>
      require("./marketplaceMembershipActivationRequestService").ensureMarketplaceMembershipAfterAccountActivation({
        freelancerUserId: uid,
        actorUserId: actor,
      }),
  },
  revoke_company: {
    notify: "readiness.updated",
    run: async ({ uid }, client) => {
      // Dates, payment and status stay as they are, so approving again continues the same term.
      const { rowCount } = await client.query(
        `UPDATE freelancer_subscriptions SET activation_status = 'company_pending', updated_at = NOW()
          WHERE freelancer_user_id = $1 AND is_current = TRUE AND activation_status = 'company_approved'`,
        [uid],
      );
      return rowCount > 0;
    },
  },
  clear_payment_hold: {
    standalone: true,
    notify: "readiness.updated",
    run: async ({ uid, actor, reason }) => {
      await subscriptionsService.adminClearPaymentFailureHold({ actorUserId: actor, freelancerUserId: uid, reason });
      return true;
    },
  },
};

const COPY = {
  "readiness.training.approved": {
    title: "تم اعتماد تدريبك",
    message: "اعتمدت الإدارة تدريبك المهني. التدريب لم يعد شرطاً متبقياً عليك.",
  },
  "readiness.training.revoked": {
    title: "أُلغي اعتماد تدريبك",
    message: "ألغت الإدارة اعتماد تدريبك. راجع خطوات حسابك لمعرفة المطلوب.",
  },
  "readiness.updated": {
    title: "تم تحديث خطوات حسابك",
    message: "حدّثت الإدارة حالة حسابك. راجع خطواتك لمعرفة المتبقي.",
  },
};

async function loadFreelancer(userId, client, lock = false) {
  const { rows } = await client.query(
    `SELECT id, role, email, COALESCE(email_verified, FALSE) AS email_verified FROM users WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`,
    [userId],
  );
  if (!rows[0]) throw refuse("المستخدم غير موجود.", "USER_NOT_FOUND", 404);
  if (rows[0].role !== ROLES.FREELANCER) throw refuse("خطوات المستقل متاحة للمستقلين فقط.", "NOT_FREELANCER", 400);
  return rows[0];
}

/** What the page may offer now. The server checks again when an action arrives. */
function availableActions({ user, active, subscription, readiness }) {
  const list = [];
  if (!user.email_verified) list.push("resend_email_code", active.email ? "revoke_email" : "approve_email");
  if (subscription) list.push(subscription.activation_status === "company_approved" ? "revoke_company" : "approve_company");
  if (readiness.orderEligibility.reason === "account_hold_payment_failed") list.push("clear_payment_hold");
  const { requirementReason } = readiness.training;
  const settled = requirementReason === "qualified" || String(requirementReason).startsWith("cohort_");
  if (active.training) list.push("revoke_training");
  else if (!settled) list.push("approve_training");
  return list;
}

async function getJourney(userId) {
  const uid = Number(userId);
  const user = await loadFreelancer(uid, pool);
  const [readiness, active, subscription, history] = await Promise.all([
    // Looking at someone's steps must not count as that person being accepted for work.
    getFreelancerReadiness(uid, { recordAcceptance: false }),
    approvals.getActiveApprovals(uid),
    loadSubscription(uid, pool),
    pool.query(
      `SELECT a.id, a.action, a.reason, a.created_at, a.actor_admin_id,
              TRIM(CONCAT_WS(' ', u.first_name, u.family_name)) AS actor_name
         FROM super_admin_user_control_audit_logs a
         LEFT JOIN users u ON u.id = a.actor_admin_id
        WHERE a.target_user_id = $1 AND starts_with(a.action, $2)
        ORDER BY a.created_at DESC, a.id DESC LIMIT $3`,
      [uid, AUDIT_PREFIX, HISTORY_LIMIT],
    ),
  ]);
  return {
    readiness,
    emailVerified: user.email_verified,
    approvals: active,
    actions: availableActions({ user, active, subscription, readiness }),
    history: history.rows.map((row) => ({
      id: String(row.id),
      action: row.action.slice(AUDIT_PREFIX.length),
      reason: row.reason,
      actorName: row.actor_name || null,
      actorAdminId: String(row.actor_admin_id),
      createdAt: row.created_at,
    })),
  };
}

async function notifyFreelancer(type, { uid, actor, auditId }) {
  try {
    await require("./notificationEventsService").notifyUsers({
      userIds: [uid],
      recipientRole: ROLES.FREELANCER,
      actorUserId: actor,
      type,
      ...COPY[type],
      entityType: "user",
      entityId: uid,
      link: "/dashboard/freelancer",
      priority: "high",
      dedupeKey: `${type.replaceAll(".", "_")}_${auditId}`,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[readiness] notification failed:", String(err?.message || err).slice(0, 200));
  }
}

async function inTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function runAction({ actorAdminId, userId, action, reason, confirm, requestId = null }) {
  const spec = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!spec) throw refuse("إجراء غير مدعوم.", "INVALID_READINESS_ACTION", 400);
  if (confirm !== true) throw refuse("يلزم تأكيد الإجراء.", "CONFIRMATION_REQUIRED", 400);
  const ctx = { uid: Number(userId), actor: Number(actorAdminId), reason: usersControl.requireReason(reason) };

  const snapshot = async (client) => {
    const [active, sub] = [await approvals.getActiveApprovals(ctx.uid, client), await loadSubscription(ctx.uid, client)];
    return {
      trainingApproved: Boolean(active.training),
      emailApproved: Boolean(active.email),
      companyActivation: sub?.activation_status || null,
    };
  };
  const audit = async (client, before) =>
    (
      await usersControl.writeAudit({
        actorAdminId: ctx.actor,
        targetUserId: ctx.uid,
        action: `${AUDIT_PREFIX}${action}`,
        reason: ctx.reason,
        beforeSnapshot: before,
        afterSnapshot: await snapshot(client),
        requestId,
        client,
      })
    ).id;

  let auditId = null;
  if (spec.standalone) {
    ctx.user = await loadFreelancer(ctx.uid, pool);
    const before = await snapshot(pool);
    await spec.run(ctx);
    auditId = await audit(pool, before);
  } else {
    auditId = await inTransaction(async (client) => {
      ctx.user = await loadFreelancer(ctx.uid, client, true);
      const before = await snapshot(client);
      return (await spec.run(ctx, client)) ? audit(client, before) : null;
    });
  }
  if (auditId) {
    if (spec.after) await spec.after(ctx);
    if (spec.notify) await notifyFreelancer(spec.notify, { ...ctx, auditId });
  }
  return { changed: Boolean(auditId), journey: await getJourney(ctx.uid) };
}

module.exports = { READINESS_ACTIONS: Object.freeze(Object.keys(ACTIONS)), getJourney, runAction };
