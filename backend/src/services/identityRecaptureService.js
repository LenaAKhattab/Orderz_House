/**
 * Identity recapture / reverification (admin + super_admin).
 *
 * Canonical state change, not a UI bypass:
 *  - the historical approval row keeps status='approved' (history preserved) and gets invalidated_at;
 *  - an audited freelancer_identity_recapture_requests row (status 'open') records actor, sides,
 *    reason, timestamp and the previous effective status/source;
 *  - an approved manual verification is explicitly revoked (no stale manual bypass);
 *  - one open recapture per freelancer (unique partial index + row lock + advisory lock);
 *  - never touches subscriptions, membership dates, wallet, orders or Stripe.
 * The freelancer push is sent only after COMMIT and contains no admin notes or identity data.
 */
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const {
  loadManualIdentityVerification,
  isManualIdentityApproved,
  isPlatformApprovalCurrent,
  loadOpenRecaptureRequest,
} = require("./freelancerIdentityGate");

const RECAPTURE_SIDES = Object.freeze(["front", "back", "both"]);
const RECAPTURE_REASONS = Object.freeze([
  "blurry",
  "cropped",
  "glare",
  "incorrect_document",
  "approved_by_mistake",
  "expired",
  "other",
]);

function fail(status, code, messageAr) {
  return createAppError(messageAr, status, { exposeToClient: true, publicCode: code });
}

function staffRole(roleNames = []) {
  const set = new Set((roleNames || []).map((r) => String(r || "").toLowerCase()));
  if (set.has("super_admin")) return "super_admin";
  if (set.has("admin")) return "admin";
  return null;
}

function validateRecaptureInput({ sides, reasonCode, notes, confirm }) {
  const s = String(sides || "").toLowerCase();
  if (!RECAPTURE_SIDES.includes(s)) {
    throw fail(400, "IDENTITY_RECAPTURE_SIDES_INVALID", "يرجى اختيار الوجه المطلوب: الأمامي أو الخلفي أو كلاهما.");
  }
  const r = String(reasonCode || "").toLowerCase();
  if (!RECAPTURE_REASONS.includes(r)) {
    throw fail(400, "IDENTITY_RECAPTURE_REASON_REQUIRED", "سبب طلب إعادة التصوير مطلوب.");
  }
  const n = notes != null ? String(notes).trim().slice(0, 1000) : "";
  if (r === "other" && !n) {
    throw fail(400, "IDENTITY_RECAPTURE_NOTES_REQUIRED", "يرجى توضيح السبب في الملاحظات عند اختيار «سبب آخر».");
  }
  if (confirm !== true) {
    throw fail(400, "IDENTITY_RECAPTURE_CONFIRM_REQUIRED", "يجب تأكيد إلغاء صلاحية التوثيق الحالي قبل المتابعة.");
  }
  return { sides: s, reasonCode: r, notes: n || null };
}

async function requestIdentityRecapture({
  requestId,
  actorUserId,
  roleNames = [],
  sides,
  reasonCode,
  notes = null,
  confirm = false,
  channel = "web",
} = {}) {
  const role = staffRole(roleNames);
  if (!role) throw fail(403, "FORBIDDEN", "غير مصرح.");
  const actor = Number(actorUserId);
  const input = validateRecaptureInput({ sides, reasonCode, notes, confirm });
  const rid = Number(requestId);
  if (!Number.isInteger(rid) || rid < 1) throw fail(404, "ACCOUNT_ACTIVATION_KYC_REQUEST_NOT_FOUND", "الطلب غير موجود.");

  const client = await pool.connect();
  let recapture;
  let freelancerUserId;
  let manualRevoked = false;
  let previous;
  try {
    await client.query("BEGIN");
    const { rows: reqRows } = await client.query(
      `SELECT * FROM freelancer_account_activation_requests WHERE id = $1 FOR UPDATE`,
      [rid],
    );
    const row = reqRows[0];
    if (!row) throw fail(404, "ACCOUNT_ACTIVATION_KYC_REQUEST_NOT_FOUND", "الطلب غير موجود.");
    freelancerUserId = Number(row.freelancer_user_id);
    // Serialize with submissions / concurrent recaptures for the same freelancer.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('kyc_identity'), $1::int)`, [
      freelancerUserId % 2147483647,
    ]);

    const { rows: latestRows } = await client.query(
      `SELECT id FROM freelancer_account_activation_requests
        WHERE freelancer_user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [freelancerUserId],
    );
    if (String(latestRows[0]?.id) !== String(row.id)) {
      throw fail(409, "IDENTITY_RECAPTURE_NOT_LATEST", "يمكن طلب إعادة التصوير على أحدث طلب توثيق فقط.");
    }
    const open = await loadOpenRecaptureRequest(freelancerUserId, client);
    if (open) {
      throw fail(409, "IDENTITY_RECAPTURE_ALREADY_OPEN", "يوجد طلب إعادة تصوير مفتوح لهذا المستقل بالفعل.");
    }
    if (!isPlatformApprovalCurrent(row)) {
      throw fail(
        409,
        "IDENTITY_RECAPTURE_NOT_APPROVED",
        row.status === "pending_review"
          ? "الطلب قيد المراجعة — استخدم الرفض بدلاً من إعادة التصوير."
          : "يمكن طلب إعادة التصوير لهوية معتمدة حالياً فقط.",
      );
    }
    if ((input.sides === "front" && !row.id_back_file_key) || (input.sides === "back" && !row.id_front_file_key)) {
      // The preserved side must exist; otherwise both sides are required.
      input.sides = "both";
    }

    const { rows: manualRows } = await client.query(
      `SELECT * FROM freelancer_identity_manual_verifications
        WHERE freelancer_user_id = $1 FOR UPDATE`,
      [freelancerUserId],
    ).catch((err) => {
      if (err?.code === "42P01") return { rows: [] };
      throw err;
    });
    const manual = manualRows[0] || null;
    const manualApproved = isManualIdentityApproved(manual);
    previous = { status: "approved", source: manualApproved ? "platform+manual_admin" : "platform" };

    const { rows: inserted } = await client.query(
      `INSERT INTO freelancer_identity_recapture_requests (
         freelancer_user_id, source_request_id, requested_sides, reason_code, notes,
         requested_by_user_id, requested_by_role, previous_effective_status, previous_effective_source,
         manual_verification_revoked, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open')
       RETURNING *`,
      [
        freelancerUserId,
        row.id,
        input.sides,
        input.reasonCode,
        input.notes,
        actor,
        role,
        previous.status,
        previous.source,
        manualApproved,
      ],
    );
    recapture = inserted[0];

    await client.query(
      `UPDATE freelancer_account_activation_requests
          SET invalidated_at = NOW(),
              invalidated_by_user_id = $2,
              invalidation_recapture_id = $3,
              updated_at = NOW()
        WHERE id = $1`,
      [row.id, actor, recapture.id],
    );

    if (manualApproved) {
      await client.query(
        `UPDATE freelancer_identity_manual_verifications
            SET status = 'revoked', revoked_at = NOW(), revoked_by_user_id = $2,
                revoke_reason = $3, updated_at = NOW()
          WHERE freelancer_user_id = $1`,
        [freelancerUserId, actor, `identity_recapture:${recapture.id}:${input.reasonCode}`],
      );
      manualRevoked = true;
    }

    await require("./superAdminUsersControlService").writeAudit({
      actorAdminId: actor,
      targetUserId: freelancerUserId,
      action: "identity_recapture_requested",
      reason: input.reasonCode,
      metadata: {
        recaptureId: String(recapture.id),
        kycRequestId: String(row.id),
        sides: input.sides,
        reasonCode: input.reasonCode,
        hasNotes: Boolean(input.notes),
        actorRole: role,
        channel: channel === "android" ? "android" : "web",
        previousEffectiveStatus: previous.status,
        previousEffectiveSource: previous.source,
        manualVerificationRevoked: manualRevoked,
      },
      client,
    });

    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore */
    }
    if (err?.code === "23505") {
      throw fail(409, "IDENTITY_RECAPTURE_ALREADY_OPEN", "يوجد طلب إعادة تصوير مفتوح لهذا المستقل بالفعل.");
    }
    throw err;
  } finally {
    client.release();
  }

  // Post-COMMIT, privacy-safe push; failure never affects the state change.
  try {
    await notifyFreelancerRecaptureRequested({ recaptureId: recapture.id, freelancerUserId });
  } catch (notifyErr) {
    // eslint-disable-next-line no-console
    console.warn("[kyc] recapture notification failed:", String(notifyErr?.message || notifyErr).slice(0, 200));
  }

  const { mapRecaptureRow } = require("./freelancerAccountActivationKycService");
  return { recapture: mapRecaptureRow(recapture), manualVerificationRevoked: manualRevoked };
}

async function notifyFreelancerRecaptureRequested({ recaptureId, freelancerUserId }, client) {
  const notificationEventsService = require("./notificationEventsService");
  return notificationEventsService.notifyUsers(
    {
      userIds: [freelancerUserId],
      recipientRole: "freelancer",
      actorUserId: null,
      type: "identity.recapture.requested",
      // Fixed copy only: no admin notes, reason details or identity data on the lock screen.
      title: "مطلوب تحديث صورة الهوية",
      message: "يرجى فتح التطبيق لإعادة تصوير وثيقة الهوية.",
      entityType: "identity_recapture_request",
      entityId: Number(recaptureId),
      link: "/dashboard/freelancer/activate-account",
      priority: "high",
      metadata: { recaptureId: String(recaptureId) },
      dedupeKey: `identity_recapture_requested_${recaptureId}`,
    },
    client,
  );
}

module.exports = {
  RECAPTURE_SIDES,
  RECAPTURE_REASONS,
  validateRecaptureInput,
  requestIdentityRecapture,
  notifyFreelancerRecaptureRequested,
};
