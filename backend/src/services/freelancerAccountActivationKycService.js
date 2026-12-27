/**
 * Phase A11 — Freelancer account activation KYC review service.
 * Updates freelancer_subscriptions.activation_status only; no Bid/Stripe/orders/Bildazo.
 */

const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const {
  ACCOUNT_ACTIVATION_KYC_TERMS_VERSION,
  ACCOUNT_ACTIVATION_KYC_TERMS_SNAPSHOT_AR,
  ACCOUNT_ACTIVATION_KYC_ALLOWED_MIME,
  ACCOUNT_ACTIVATION_KYC_MAX_BYTES,
  ACCOUNT_ACTIVATION_KYC_ERROR_CODES,
} = require("../constants/freelancerAccountActivationKyc");
const { uploadKycIdBuffer } = require("./cloudinaryUploadService");
const {
  loadManualIdentityVerification,
  isManualIdentityApproved,
  resolveCanonicalIdentityState,
  getCanonicalIdentityState,
  loadOpenRecaptureRequest,
  isPlatformApprovalCurrent,
} = require("./freelancerIdentityGate");
const { sanitizeIdentityImage } = require("./identityImageSanitizer");
const { getCloudinary } = require("../config/cloudinary");

function isMissingSchema(err) {
  return err?.code === "42P01" || err?.code === "42703";
}

let schemaReadyCache = null;

async function schemaReady(client = null) {
  if (schemaReadyCache === true) return true;
  const runner = client || pool;
  try {
    await runner.query(`SELECT 1 FROM freelancer_account_activation_requests LIMIT 1`);
    schemaReadyCache = true;
    return true;
  } catch (err) {
    if (isMissingSchema(err)) {
      schemaReadyCache = false;
      return false;
    }
    throw err;
  }
}

function clearSchemaCache() {
  schemaReadyCache = null;
}

function mapRequestRow(row, { forAdmin = false } = {}) {
  if (!row) return null;
  const base = {
    id: String(row.id),
    freelancerUserId: String(row.freelancer_user_id),
    status: row.status,
    termsAcceptedAt: row.terms_accepted_at,
    termsVersion: row.terms_version,
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at || null,
    rejectionReason: row.status === "rejected" ? row.rejection_reason || null : null,
    resubmissionCount: Number(row.resubmission_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    hasFrontImage: Boolean(row.id_front_file_key),
    hasBackImage: Boolean(row.id_back_file_key),
  };
  if (!forAdmin) return base;
  return {
    ...base,
    rejectionReason: row.rejection_reason || null,
    adminNotes: row.admin_notes || null,
    reviewedByUserId: row.reviewed_by_user_id != null ? String(row.reviewed_by_user_id) : null,
    idFrontOriginalName: row.id_front_original_name || null,
    idBackOriginalName: row.id_back_original_name || null,
    idFrontMimeType: row.id_front_mime_type || null,
    idBackMimeType: row.id_back_mime_type || null,
    idFrontSizeBytes: row.id_front_size_bytes != null ? Number(row.id_front_size_bytes) : null,
    idBackSizeBytes: row.id_back_size_bytes != null ? Number(row.id_back_size_bytes) : null,
    termsSnapshot: row.terms_snapshot || null,
  };
}

async function loadLatestRequest(runner, freelancerUserId) {
  const { rows } = await runner.query(
    `SELECT * FROM freelancer_account_activation_requests
      WHERE freelancer_user_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [Number(freelancerUserId)],
  );
  return rows[0] || null;
}

/**
 * A11.1 — Gate setting company_approved outside the KYC approve endpoint.
 * @returns {{ mode: 'kyc_approved'|'manual_admin'|'super_admin_override'|'skip', overrideReason?: string|null }}
 */
async function assertCompanyApprovalAllowed({
  freelancerUserId,
  actorRole = null,
  overrideReason = null,
  skipKycGate = false,
  client = null,
} = {}) {
  if (skipKycGate) {
    return { mode: "skip", overrideReason: null };
  }

  const ready = await schemaReady(client);
  const role = String(actorRole || "").toLowerCase();
  const reason = String(overrideReason || "").trim();

  if (ready) {
    const latest = await loadLatestRequest(client || pool, freelancerUserId);
    if (latest && isPlatformApprovalCurrent(latest)) {
      return { mode: "kyc_approved", overrideReason: null };
    }

    const manual = await loadManualIdentityVerification(freelancerUserId, client || pool);
    if (isManualIdentityApproved(manual)) {
      return { mode: "manual_admin", overrideReason: null };
    }

    if (reason) {
      if (role !== "super_admin") {
        throw createAppError(
          "تجاوز مراجعة الهوية مسموح لمدير أعلى فقط مع سبب موثّق.",
          403,
          {
            exposeToClient: true,
            publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.OVERRIDE_FORBIDDEN,
          },
        );
      }
      return { mode: "super_admin_override", overrideReason: reason.slice(0, 2000) };
    }

    const status = latest ? String(latest.status) : null;
    if (status === "pending_review") {
      throw createAppError(
        "طلب تفعيل الهوية قيد المراجعة. استخدم صفحة طلبات تفعيل المستقلين.",
        409,
        {
          exposeToClient: true,
          publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.FREELANCER_KYC_PENDING_REVIEW,
        },
      );
    }
    if (status === "rejected") {
      throw createAppError(
        "طلب تفعيل الهوية مرفوض. يجب إعادة الإرسال أو تجاوز من مدير أعلى بسبب موثّق.",
        409,
        {
          exposeToClient: true,
          publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.FREELANCER_KYC_REJECTED,
        },
      );
    }
    throw createAppError(
      "تفعيل حساب المستقل يتطلب مراجعة الهوية (KYC) من المدير الأعلى.",
      409,
      {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.FREELANCER_KYC_REQUIRED,
      },
    );
  }

  // Schema not ready: only Super Admin override is allowed (fail closed for staff).
  if (reason) {
    if (role !== "super_admin") {
      throw createAppError(
        "تجاوز مراجعة الهوية مسموح لمدير أعلى فقط مع سبب موثّق.",
        403,
        {
          exposeToClient: true,
          publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.OVERRIDE_FORBIDDEN,
        },
      );
    }
    return { mode: "super_admin_override", overrideReason: reason.slice(0, 2000) };
  }

  throw createAppError(
    "تفعيل حساب المستقل يتطلب مراجعة الهوية (KYC) من المدير الأعلى.",
    409,
    {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.FREELANCER_KYC_REQUIRED,
    },
  );
}


async function loadSubscriptionActivation(runner, freelancerUserId) {
  const { rows } = await runner.query(
    `SELECT id, activation_status, status, actual_start_date, expiry_date, has_first_order
       FROM freelancer_subscriptions
      WHERE freelancer_user_id = $1 AND is_current = TRUE
      ORDER BY id DESC
      LIMIT 1`,
    [Number(freelancerUserId)],
  );
  return rows[0] || null;
}

async function setSubscriptionActivationStatus(
  runner,
  { freelancerUserId, activationStatus, actorUserId = null },
) {
  await runner.query(
    `UPDATE freelancer_subscriptions
        SET activation_status = $2,
            updated_at = NOW()
      WHERE freelancer_user_id = $1
        AND is_current = TRUE`,
    [Number(freelancerUserId), String(activationStatus)],
  );
  if (activationStatus === "company_approved" && actorUserId) {
    await runner.query(
      `UPDATE freelancer_subscriptions
          SET company_activated_at = COALESCE(company_activated_at, NOW()),
              company_activated_by_user_id = COALESCE(company_activated_by_user_id, $2)
        WHERE freelancer_user_id = $1 AND is_current = TRUE`,
      [Number(freelancerUserId), Number(actorUserId)],
    );
  }
}

function assertImageFile(file, side) {
  const codes = ACCOUNT_ACTIVATION_KYC_ERROR_CODES;
  if (!file || !file.buffer) {
    throw createAppError(
      side === "front"
        ? "يرجى رفع صورة الهوية من الأمام."
        : "يرجى رفع صورة الهوية من الخلف.",
      400,
      {
        exposeToClient: true,
        publicCode: side === "front" ? codes.FRONT_REQUIRED : codes.BACK_REQUIRED,
      },
    );
  }
  const mime = String(file.mimetype || "");
  if (!ACCOUNT_ACTIVATION_KYC_ALLOWED_MIME.includes(mime)) {
    throw createAppError("يُسمح بصور JPEG أو PNG أو WebP فقط لوثيقة الهوية.", 400, {
      exposeToClient: true,
      publicCode: codes.INVALID_FILE_TYPE,
    });
  }
  if (Number(file.size || file.buffer.length || 0) > ACCOUNT_ACTIVATION_KYC_MAX_BYTES) {
    throw createAppError("حجم ملف الهوية يتجاوز الحد المسموح (5 ميغابايت).", 400, {
      exposeToClient: true,
      publicCode: codes.FILE_TOO_LARGE,
    });
  }
}

const RECAPTURE_MESSAGE_AR =
  "طلبت الإدارة إعادة تصوير الهوية. يرجى التقاط الصورة المطلوبة من جديد وإرسالها للمراجعة.";

async function getFreelancerAccountActivationStatus(freelancerUserId) {
  const uid = Number(freelancerUserId);
  const ready = await schemaReady();
  const sub = await loadSubscriptionActivation(pool, uid);
  const activationStatus = String(sub?.activation_status || "").toLowerCase() || null;
  const companyApproved = activationStatus === "company_approved";
  const subStatus = String(sub?.status || "").toLowerCase() || null;
  const hasFirstOrder = Boolean(sub?.has_first_order);
  // Membership countdown is live only after canonical first-order activation with real dates.
  const membershipCountdownStarted =
    Boolean(sub?.actual_start_date) && hasFirstOrder && subStatus === "active";

  const emptyIdentity = resolveCanonicalIdentityState({ platformRow: null, manualRow: null });

  if (!ready) {
    return {
      schemaReady: false,
      activationStatus,
      // Legacy field: company approval only — NOT identity verification.
      isCompanyApproved: companyApproved,
      isSubscriptionPeriodActive: membershipCountdownStarted && companyApproved,
      request: null,
      canSubmit: emptyIdentity.canSubmit,
      canResubmit: false,
      messageAr: "نظام مراجعة التفعيل غير جاهز بعد.",
      identity: {
        ...emptyIdentity,
        canSubmit: false,
        canResubmit: false,
      },
      accountApproval: {
        status: activationStatus,
        approved: companyApproved,
      },
      membership: {
        status: subStatus,
        countdownStarted: membershipCountdownStarted,
        actualStartDate: sub?.actual_start_date || null,
        expiryDate: sub?.expiry_date || null,
        hasFirstOrder,
      },
    };
  }

  const [latest, manual, recaptureRow] = await Promise.all([
    loadLatestRequest(pool, uid),
    loadManualIdentityVerification(uid, pool),
    loadOpenRecaptureRequest(uid, pool),
  ]);
  const identity = resolveCanonicalIdentityState({ platformRow: latest, manualRow: manual, recaptureRow });
  let mapped = mapRequestRow(latest, { forAdmin: false });
  if (mapped && identity.recaptureRequired && latest && latest.invalidated_at) {
    // Legacy clients read request.status: an invalidated approval is presented as needing
    // resubmission (rejected) so pre-recapture app versions still show the upload form.
    mapped = { ...mapped, status: "rejected", rejectionReason: RECAPTURE_MESSAGE_AR };
  }

  let messageAr = "لم يتم توثيق الهوية بعد. يرجى رفع صورة الهوية من الأمام والخلف.";
  if (identity.verified && identity.source === "manual_admin") {
    messageAr = "تم التحقق من الهوية إدارياً.";
  } else if (identity.verified) {
    messageAr = "تم توثيق هويتك.";
  } else if (identity.status === "pending_review") {
    messageAr = "طلب توثيق الهوية قيد المراجعة من قبل الإدارة.";
  } else if (identity.recaptureRequired) {
    messageAr = RECAPTURE_MESSAGE_AR;
  } else if (identity.status === "rejected") {
    messageAr = "تم رفض طلب توثيق الهوية. يمكنك إعادة الإرسال بعد تصحيح المطلوب.";
  }

  return {
    schemaReady: true,
    activationStatus,
    // Legacy field retained for older clients: company approval only.
    isCompanyApproved: companyApproved,
    isSubscriptionPeriodActive: membershipCountdownStarted,
    request: mapped,
    canSubmit: identity.canSubmit,
    canResubmit: identity.canResubmit,
    termsVersion: ACCOUNT_ACTIVATION_KYC_TERMS_VERSION,
    messageAr,
    identity: {
      status: identity.status,
      verified: identity.verified,
      source: identity.source,
      submittedAt: identity.submittedAt,
      reviewedAt: identity.reviewedAt,
      canSubmit: identity.canSubmit,
      canResubmit: identity.canResubmit,
      hasPlatformDocuments: identity.hasPlatformDocuments,
      verificationMethod: identity.verificationMethod,
      rejectionReason: identity.rejectionReason,
      resubmissionCount: identity.resubmissionCount,
      recaptureRequired: Boolean(identity.recaptureRequired),
      recapture: identity.recapture
        ? {
            ...identity.recapture,
            reasonCode: identity.recapture.reasonCode,
            preservedSide:
              identity.recapture.sides === "front" ? "back" : identity.recapture.sides === "back" ? "front" : null,
          }
        : null,
      historicallyApproved: Boolean(identity.historicallyApproved),
    },
    accountApproval: {
      status: activationStatus,
      approved: companyApproved,
    },
    membership: {
      status: subStatus,
      countdownStarted: membershipCountdownStarted,
      actualStartDate: sub?.actual_start_date || null,
      expiryDate: sub?.expiry_date || null,
      hasFirstOrder,
    },
  };
}

async function submitFreelancerAccountActivationRequest({
  freelancerUserId,
  idFrontFile,
  idBackFile,
  termsAccepted,
  termsVersion = ACCOUNT_ACTIVATION_KYC_TERMS_VERSION,
} = {}) {
  const uid = Number(freelancerUserId);
  if (!(await schemaReady())) {
    throw createAppError("Account activation review schema is not ready.", 503, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.SCHEMA_NOT_READY,
    });
  }

  if (idFrontFile) assertImageFile(idFrontFile, "front");
  if (idBackFile) assertImageFile(idBackFile, "back");

  if (!termsAccepted) {
    throw createAppError("يجب الموافقة على شروط تفعيل الحساب.", 400, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.TERMS_REQUIRED,
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize against a concurrent recapture request / second submit for the same freelancer.
    // Taken before the pending check: a double submit must get the 409 below, not a unique-index error.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('kyc_identity'), $1::int)`, [uid % 2147483647]);
    const identity = await getCanonicalIdentityState(uid, { client });
    if (identity.verified) {
      throw createAppError("تم توثيق هويتك مسبقاً.", 409, {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.ALREADY_APPROVED,
      });
    }

    const { rows: pendingRows } = await client.query(
      `SELECT id FROM freelancer_account_activation_requests
        WHERE freelancer_user_id = $1 AND status = 'pending_review'
        LIMIT 1
        FOR UPDATE`,
      [uid],
    );
    if (pendingRows[0]) {
      throw createAppError("لديك طلب تفعيل قيد المراجعة بالفعل.", 409, {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.PENDING_EXISTS,
      });
    }

    const recapture = await loadOpenRecaptureRequest(uid, client);
    const plan = planSubmissionSides({ recapture, hasFront: Boolean(idFrontFile), hasBack: Boolean(idBackFile) });
    let sourceRow = null;
    if (plan.reuseFront || plan.reuseBack) {
      const { rows: srcRows } = await client.query(
        `SELECT * FROM freelancer_account_activation_requests WHERE id = $1 AND freelancer_user_id = $2`,
        [recapture.source_request_id, uid],
      );
      sourceRow = srcRows[0] || null;
      const missing =
        !sourceRow ||
        (plan.reuseFront && !sourceRow.id_front_file_key) ||
        (plan.reuseBack && !sourceRow.id_back_file_key);
      if (missing) {
        // Preserved side unavailable: both sides must be uploaded.
        assertImageFile(idFrontFile, "front");
        assertImageFile(idBackFile, "back");
        plan.reuseFront = false;
        plan.reuseBack = false;
      }
    }

    const latest = await loadLatestRequest(client, uid);
    const resubmissionCount =
      latest && String(latest.status) === "rejected"
        ? Number(latest.resubmission_count || 0) + 1
        : Number(latest?.resubmission_count || 0);

    const reused = (side) => ({
      fileKey: side === "front" ? sourceRow.id_front_file_key : sourceRow.id_back_file_key,
      originalname: side === "front" ? sourceRow.id_front_original_name : sourceRow.id_back_original_name,
      mimetype: side === "front" ? sourceRow.id_front_mime_type : sourceRow.id_back_mime_type,
      bytes: side === "front" ? sourceRow.id_front_size_bytes : sourceRow.id_back_size_bytes,
      storage: "reused",
    });
    const uploadSide = async (file, side) => {
      const clean = await sanitizeIdentityImage(file, side);
      return uploadKycIdBuffer({
        buffer: clean.buffer,
        mimetype: clean.mimetype,
        originalname: clean.originalname,
        userId: uid,
        side,
      });
    };
    const front = plan.reuseFront ? reused("front") : await uploadSide(idFrontFile, "front");
    const back = plan.reuseBack ? reused("back") : await uploadSide(idBackFile, "back");

    const now = new Date();
    const version = String(termsVersion || ACCOUNT_ACTIVATION_KYC_TERMS_VERSION).slice(0, 64);
    const { rows } = await client.query(
      `INSERT INTO freelancer_account_activation_requests (
         freelancer_user_id, status,
         id_front_file_key, id_back_file_key,
         id_front_original_name, id_back_original_name,
         id_front_mime_type, id_back_mime_type,
         id_front_size_bytes, id_back_size_bytes,
         terms_accepted_at, terms_version, terms_snapshot,
         submitted_at, resubmission_count, metadata,
         recapture_request_id, front_reused_from_request_id, back_reused_from_request_id
       ) VALUES (
         $1, 'pending_review',
         $2, $3, $4, $5, $6, $7, $8, $9,
         $10::timestamptz, $11, $12,
         $10::timestamptz, $13, $14::jsonb,
         $15, $16, $17
       )
       RETURNING *`,
      [
        uid,
        front.fileKey,
        back.fileKey,
        front.originalname || null,
        back.originalname || null,
        front.mimetype || null,
        back.mimetype || null,
        front.bytes || null,
        back.bytes || null,
        now,
        version,
        ACCOUNT_ACTIVATION_KYC_TERMS_SNAPSHOT_AR,
        resubmissionCount,
        JSON.stringify({
          frontStorage: front.storage,
          backStorage: back.storage,
          ...(recapture ? { recaptureSides: String(recapture.requested_sides) } : {}),
        }),
        recapture ? recapture.id : null,
        plan.reuseFront ? sourceRow.id : null,
        plan.reuseBack ? sourceRow.id : null,
      ],
    );

    if (recapture) {
      await client.query(
        `UPDATE freelancer_identity_recapture_requests
            SET submitted_request_id = $2, updated_at = NOW()
          WHERE id = $1`,
        [recapture.id, rows[0].id],
      );
    } else {
      // Recapture resubmissions never touch account approval / membership state.
      await setSubscriptionActivationStatus(client, {
        freelancerUserId: uid,
        activationStatus: "company_pending",
      });
    }

    await client.query("COMMIT");
    // Staff push (admin + super_admin) only after the request is committed; never blocks the submit.
    try {
      await require("./staffOperationsNotificationService").notifyStaffIdentitySubmitted({
        requestId: rows[0].id,
        freelancerUserId: uid,
        resubmission: Boolean(latest),
        recapture: Boolean(recapture),
      });
    } catch (notifyErr) {
      // eslint-disable-next-line no-console
      console.warn("[kyc] staff notification failed:", String(notifyErr?.message || notifyErr).slice(0, 200));
    }
    return {
      request: mapRequestRow(rows[0], { forAdmin: false }),
      activationStatus: recapture ? null : "company_pending",
      recapture: recapture
        ? { id: String(recapture.id), sides: String(recapture.requested_sides), reusedFront: plan.reuseFront, reusedBack: plan.reuseBack }
        : null,
      messageAr: "تم استلام طلب تفعيل حسابك وسيتم مراجعته من قبل الإدارة.",
    };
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
}

const KYC_STATUSES = ["pending_review", "approved", "rejected"];
const KYC_SECTIONS = [...KYC_STATUSES, "recapture_required"];

/**
 * Which sides a submission must upload. Without an open recapture both are required. With one,
 * only the requested side(s) are required; the other is reused server-side from the source
 * request (never trusted from the client). Older clients that send both sides are accepted.
 */
function planSubmissionSides({ recapture = null, hasFront = false, hasBack = false } = {}) {
  const sides = recapture ? String(recapture.requested_sides || "both") : "both";
  const needFront = sides === "both" || sides === "front";
  const needBack = sides === "both" || sides === "back";
  if (needFront && !hasFront) assertImageFile(null, "front");
  if (needBack && !hasBack) assertImageFile(null, "back");
  if (!recapture) {
    return { sides, reuseFront: false, reuseBack: false };
  }
  return { sides, reuseFront: !needFront && !hasFront, reuseBack: !needBack && !hasBack };
}

function parseDateParam(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Identity Verification Center — server-side filtered, paginated queue for admin + super_admin.
 * Never loads documents; only metadata. Counters are real COUNT(*) per status (unfiltered by status,
 * so the section tabs always show the true inventory).
 */
async function listActivationRequestsForAdmin({
  status = null,
  search = null,
  dateFrom = null,
  dateTo = null,
  reviewedFrom = null,
  reviewedTo = null,
  reviewerId = null,
  sort = "newest",
  page = 1,
  limit = 20,
} = {}) {
  if (!(await schemaReady())) {
    return {
      schemaReady: false,
      items: [],
      total: 0,
      page: 1,
      limit: 20,
      counts: { pending_review: 0, approved: 0, rejected: 0, recapture_required: 0, all: 0 },
    };
  }
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const pg = Math.max(Number(page) || 1, 1);
  const offset = (pg - 1) * lim;
  const where = [];
  const params = [];

  const st = status && KYC_SECTIONS.includes(String(status)) ? String(status) : null;
  if (st === "recapture_required") {
    where.push(`r.invalidated_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM freelancer_identity_recapture_requests rr
                   WHERE rr.id = r.invalidation_recapture_id AND rr.status = 'open')`);
  } else if (st === "approved") {
    where.push(`r.status = 'approved' AND r.invalidated_at IS NULL`);
  } else if (st) {
    params.push(st);
    where.push(`r.status = $${params.length}`);
  }
  const from = parseDateParam(dateFrom);
  if (from) {
    params.push(from);
    where.push(`r.submitted_at >= $${params.length}::timestamptz`);
  }
  const to = parseDateParam(dateTo);
  if (to) {
    params.push(to);
    where.push(`r.submitted_at <= $${params.length}::timestamptz`);
  }
  const rFrom = parseDateParam(reviewedFrom);
  if (rFrom) {
    params.push(rFrom);
    where.push(`r.reviewed_at >= $${params.length}::timestamptz`);
  }
  const rTo = parseDateParam(reviewedTo);
  if (rTo) {
    params.push(rTo);
    where.push(`r.reviewed_at <= $${params.length}::timestamptz`);
  }
  const reviewer = Number(reviewerId);
  if (Number.isInteger(reviewer) && reviewer > 0) {
    params.push(reviewer);
    where.push(`r.reviewed_by_user_id = $${params.length}`);
  }
  const q = search != null ? String(search).trim().slice(0, 120) : "";
  if (q) {
    params.push(`%${q}%`);
    const like = params.length;
    const idClause = /^#?\d{1,12}$/.test(q) ? (() => {
      params.push(Number(q.replace(/^#/, "")));
      return ` OR r.id = $${params.length}`;
    })() : "";
    where.push(
      `(u.email ILIKE $${like}
        OR CONCAT_WS(' ', u.first_name, u.father_name, u.family_name) ILIKE $${like}
        OR COALESCE(u.account_id::text, '') ILIKE $${like}${idClause})`,
    );
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const order = String(sort) === "oldest" ? "ASC" : "DESC";

  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS c
       FROM freelancer_account_activation_requests r
       JOIN users u ON u.id = r.freelancer_user_id
      ${whereSql}`,
    params,
  );
  const statusCounts = await pool.query(
    `SELECT CASE WHEN status = 'approved' AND invalidated_at IS NOT NULL THEN 'invalidated' ELSE status END AS status,
            COUNT(*)::int AS c
       FROM freelancer_account_activation_requests
      GROUP BY 1`,
  );
  const counts = { pending_review: 0, approved: 0, rejected: 0, recapture_required: 0, all: 0 };
  for (const row of statusCounts.rows) {
    if (row.status in counts) counts[row.status] = Number(row.c || 0);
    counts.all += Number(row.c || 0);
  }
  counts.recapture_required = await countOpenRecaptureRows();
  // Staff who have reviewed at least one request (reviewer filter options; names only).
  const reviewerRes = await pool.query(
    `SELECT DISTINCT r.reviewed_by_user_id AS id,
            NULLIF(TRIM(CONCAT_WS(' ', rv.first_name, rv.family_name)), '') AS name
       FROM freelancer_account_activation_requests r
       JOIN users rv ON rv.id = r.reviewed_by_user_id
      WHERE r.reviewed_by_user_id IS NOT NULL
      ORDER BY name NULLS LAST
      LIMIT 50`,
  );
  const reviewers = reviewerRes.rows.map((x) => ({ id: String(x.id), name: x.name || `#${x.id}` }));

  params.push(lim, offset);
  const { rows } = await pool.query(
    `SELECT r.*,
            u.email AS freelancer_email,
            u.account_id AS freelancer_account_id,
            NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.father_name, u.family_name)), '') AS freelancer_name,
            NULLIF(TRIM(CONCAT_WS(' ', rv.first_name, rv.family_name)), '') AS reviewer_name,
            EXISTS (SELECT 1 FROM freelancer_identity_recapture_requests rro WHERE rro.id = r.invalidation_recapture_id AND rro.status = 'open') AS recapture_open
       FROM freelancer_account_activation_requests r
       JOIN users u ON u.id = r.freelancer_user_id
       LEFT JOIN users rv ON rv.id = r.reviewed_by_user_id
      ${whereSql}
      ORDER BY r.submitted_at ${order}, r.id ${order}
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    schemaReady: true,
    items: rows.map((row) => ({
      ...mapRequestRow(row, { forAdmin: true }),
      invalidatedAt: row.invalidated_at || null,
      recaptureOpen: Boolean(row.recapture_open),
      recaptureRequestId: row.recapture_request_id != null ? String(row.recapture_request_id) : null,
      freelancerEmail: row.freelancer_email || null,
      freelancerName: row.freelancer_name || null,
      freelancerAccountId: row.freelancer_account_id != null ? String(row.freelancer_account_id) : null,
      reviewerName: row.reviewer_name || null,
    })),
    total: Number(countRes.rows[0]?.c || 0),
    page: pg,
    limit: lim,
    sort: order === "ASC" ? "oldest" : "newest",
    counts,
    reviewers,
  };
}

async function countOpenRecaptureRows() {
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS c
         FROM freelancer_account_activation_requests r
         JOIN freelancer_identity_recapture_requests rr ON rr.id = r.invalidation_recapture_id
        WHERE r.invalidated_at IS NOT NULL AND rr.status = 'open'`,
    );
    return Number(rows[0]?.c || 0);
  } catch (err) {
    if (isMissingSchema(err)) return 0;
    throw err;
  }
}

/**
 * Lightweight COUNT for Admin Action Center — pending_review only, no row fetch / user join.
 */
async function countPendingReviewRequestsForAdmin({ client = pool } = {}) {
  if (!(await schemaReady(client))) return 0;
  try {
    const { rows } = await client.query(
      `SELECT COUNT(*)::int AS c
         FROM freelancer_account_activation_requests
        WHERE status = $1`,
      ["pending_review"],
    );
    return Math.max(0, Math.trunc(Number(rows[0]?.c || 0)));
  } catch (err) {
    if (isMissingSchema(err)) return 0;
    throw err;
  }
}

async function getActivationRequestForAdmin(requestId) {
  if (!(await schemaReady())) {
    throw createAppError("Account activation review schema is not ready.", 503, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.SCHEMA_NOT_READY,
    });
  }
  const id = Number(requestId);
  const { rows } = await pool.query(
    `SELECT r.*,
            u.email AS freelancer_email,
            u.account_id AS freelancer_account_id,
            u.is_active AS freelancer_is_active,
            NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.father_name, u.family_name)), '') AS freelancer_name,
            u.phone AS freelancer_phone,
            NULLIF(TRIM(CONCAT_WS(' ', rv.first_name, rv.family_name)), '') AS reviewer_name
       FROM freelancer_account_activation_requests r
       JOIN users u ON u.id = r.freelancer_user_id
       LEFT JOIN users rv ON rv.id = r.reviewed_by_user_id
      WHERE r.id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) {
    throw createAppError("Activation request not found.", 404, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
    });
  }

  // Current plan (read-only context; identity approval never starts the membership countdown).
  let plan = null;
  try {
    const { rows: subRows } = await pool.query(
      `SELECT fs.activation_status, fs.status, p.name AS plan_name, p.title AS plan_title
         FROM freelancer_subscriptions fs
         LEFT JOIN plans p ON p.id = fs.plan_id
        WHERE fs.freelancer_user_id = $1 AND fs.is_current = TRUE
        ORDER BY fs.id DESC LIMIT 1`,
      [row.freelancer_user_id],
    );
    if (subRows[0]) {
      plan = {
        title: subRows[0].plan_title || subRows[0].plan_name || null,
        status: subRows[0].status || null,
        activationStatus: subRows[0].activation_status || null,
      };
    }
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
  }

  // Earlier submissions of the same freelancer (metadata only, as retained).
  const { rows: history } = await pool.query(
    `SELECT r.id, r.status, r.submitted_at, r.reviewed_at, r.rejection_reason, r.invalidated_at,
            EXISTS (SELECT 1 FROM freelancer_identity_recapture_requests rro WHERE rro.id = r.invalidation_recapture_id AND rro.status = 'open') AS recapture_open,
            NULLIF(TRIM(CONCAT_WS(' ', rv.first_name, rv.family_name)), '') AS reviewer_name
       FROM freelancer_account_activation_requests r
       LEFT JOIN users rv ON rv.id = r.reviewed_by_user_id
      WHERE r.freelancer_user_id = $1 AND r.id <> $2
      ORDER BY r.submitted_at DESC, r.id DESC
      LIMIT 10`,
    [row.freelancer_user_id, id],
  );

  // Oldest other pending request → "Next pending" action.
  const { rows: next } = await pool.query(
    `SELECT id FROM freelancer_account_activation_requests
      WHERE status = 'pending_review' AND id <> $1
      ORDER BY submitted_at ASC, id ASC
      LIMIT 1`,
    [id],
  );

  let recaptures = [];
  try {
    const { rows: rc } = await pool.query(
      `SELECT rr.*, NULLIF(TRIM(CONCAT_WS(' ', a.first_name, a.family_name)), '') AS actor_name
         FROM freelancer_identity_recapture_requests rr
         LEFT JOIN users a ON a.id = rr.requested_by_user_id
        WHERE rr.freelancer_user_id = $1
        ORDER BY rr.created_at DESC, rr.id DESC
        LIMIT 10`,
      [row.freelancer_user_id],
    );
    recaptures = rc.map(mapRecaptureRow);
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
  }
  const openRecapture = recaptures.find((x) => x.status === "open") || null;

  return {
    request: {
      ...mapRequestRow(row, { forAdmin: true }),
      reviewerName: row.reviewer_name || null,
      invalidatedAt: row.invalidated_at || null,
      recaptureOpen: Boolean(
        openRecapture && row.invalidated_at && String(openRecapture.id) === String(row.invalidation_recapture_id),
      ),
      recaptureRequestId: row.recapture_request_id != null ? String(row.recapture_request_id) : null,
      frontReusedFromRequestId:
        row.front_reused_from_request_id != null ? String(row.front_reused_from_request_id) : null,
      backReusedFromRequestId:
        row.back_reused_from_request_id != null ? String(row.back_reused_from_request_id) : null,
      currentlyApproved: isPlatformApprovalCurrent(row),
      canRequestRecapture: isPlatformApprovalCurrent(row) && !openRecapture,
    },
    recaptures,
    openRecapture,
    freelancer: {
      id: String(row.freelancer_user_id),
      email: row.freelancer_email || null,
      name: row.freelancer_name || null,
      phone: row.freelancer_phone || null,
      accountId: row.freelancer_account_id != null ? String(row.freelancer_account_id) : null,
      isActive: row.freelancer_is_active !== false,
      plan,
    },
    history: history.map((h) => ({
      id: String(h.id),
      status: h.status,
      submittedAt: h.submitted_at,
      reviewedAt: h.reviewed_at || null,
      rejectionReason: h.rejection_reason || null,
      reviewerName: h.reviewer_name || null,
      invalidatedAt: h.invalidated_at || null,
      recaptureOpen: Boolean(h.recapture_open),
    })),
    nextPendingId: next[0] ? String(next[0].id) : null,
    files: {
      front: `/api/super-admin/freelancer-activation-requests/${id}/files/front`,
      back: `/api/super-admin/freelancer-activation-requests/${id}/files/back`,
    },
  };
}

/**
 * Audit-only record that an authorized staff member opened the print dialog for a request's
 * identity documents. Stores no document content; does not claim a physical print happened.
 */
async function recordIdentityPrintInitiated({ requestId, actorUserId, channel = "web" } = {}) {
  const id = Number(requestId);
  const { rows } = await pool.query(
    `SELECT id, freelancer_user_id, status, id_front_file_key, id_back_file_key
       FROM freelancer_account_activation_requests WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) {
    throw createAppError("Activation request not found.", 404, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
    });
  }
  if (!row.id_front_file_key || !row.id_back_file_key) {
    throw createAppError("Both identity sides are required to print.", 409, {
      exposeToClient: true,
      publicCode: "KYC_PRINT_SIDES_MISSING",
    });
  }
  const usersControl = require("./superAdminUsersControlService");
  const audit = await usersControl.writeAudit({
    actorAdminId: actorUserId,
    targetUserId: row.freelancer_user_id,
    action: "kyc_identity_print_initiated",
    reason: "identity print dialog opened",
    metadata: {
      kycRequestId: String(row.id),
      requestStatus: row.status,
      channel: channel === "android" ? "android" : "web",
    },
  });
  return { recorded: true, auditId: audit.id, at: audit.createdAt };
}

async function loadRequestForUpdate(client, requestId) {
  const { rows } = await client.query(
    `SELECT * FROM freelancer_account_activation_requests WHERE id = $1 FOR UPDATE`,
    [Number(requestId)],
  );
  return rows[0] || null;
}

/**
 * Recapture resubmissions never touch account approval / membership state, and a freelancer with a
 * current manual approval stays verified: neither loses the subscription activation on review changes.
 */
async function keepsSubscriptionActivation(client, requestRow) {
  if (requestRow.recapture_request_id != null) return true;
  return isManualIdentityApproved(await loadManualIdentityVerification(requestRow.freelancer_user_id, client));
}

const IDENTITY_REVIEW_COPY = Object.freeze({
  "identity.rejected": {
    title: "لم يتم قبول توثيق الهوية",
    message: "يرجى فتح صفحة تفعيل الحساب لمعرفة المطلوب وإعادة إرسال وثيقة الهوية.",
    titleEn: "Identity verification not accepted",
    messageEn: "Open the account activation page to see what is needed and resubmit your ID document.",
  },
  "identity.approved": {
    title: "تم توثيق هويتك",
    message: "تمت مراجعة وثيقة الهوية واعتمادها. حسابك موثّق.",
    titleEn: "Identity verified",
    messageEn: "Your ID document was reviewed and approved. Your account is verified.",
  },
});

/**
 * Post-COMMIT notification for an identity review outcome. Fixed copy only: the rejection reason and
 * identity data never reach the lock screen. Failure never affects the review action.
 */
async function notifyIdentityReviewOutcome({ type, requestId, freelancerUserId }) {
  try {
    const { title, message, titleEn, messageEn } = IDENTITY_REVIEW_COPY[type];
    await require("./notificationEventsService").notifyUsers({
      userIds: [Number(freelancerUserId)],
      recipientRole: "freelancer",
      actorUserId: null,
      type,
      title,
      message,
      entityType: "identity_verification_request",
      entityId: Number(requestId),
      link: "/dashboard/freelancer/activate-account",
      priority: "high",
      metadata: { kycRequestId: String(requestId), titleEn, messageEn },
      dedupeKey: `${type.replace(".", "_")}_${requestId}`,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[kyc] identity review notification failed:", String(err?.message || err).slice(0, 200));
  }
}

async function approveActivationRequest({ requestId, actorUserId, adminNotes = null } = {}) {
  const actor = Number(actorUserId);
  const client = await pool.connect();
  let result;
  let notifyFreelancerId = null;
  try {
    await client.query("BEGIN");
    const row = await loadRequestForUpdate(client, requestId);
    if (!row) {
      throw createAppError("Activation request not found.", 404, {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
      });
    }
    if (row.status === "approved") {
      await client.query("COMMIT");
      return { request: mapRequestRow(row, { forAdmin: true }), alreadyApproved: true };
    }
    if (row.status !== "pending_review") {
      throw createAppError("Only pending requests can be approved.", 409, {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.NOT_PENDING,
      });
    }

    const { rows: updated } = await client.query(
      `UPDATE freelancer_account_activation_requests
          SET status = 'approved',
              reviewed_by_user_id = $2,
              reviewed_at = NOW(),
              rejection_reason = NULL,
              admin_notes = COALESCE($3, admin_notes),
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [row.id, actor, adminNotes ? String(adminNotes).trim().slice(0, 2000) || null : null],
    );

    if (row.recapture_request_id != null) {
      await client.query(
        `UPDATE freelancer_identity_recapture_requests
            SET status = 'completed', completed_request_id = $2, completed_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status = 'open'`,
        [row.recapture_request_id, row.id],
      );
    }

    const subscriptionsService = require("./subscriptionsService");
    const activation = await subscriptionsService.activateAccountAfterKycApproval({
      freelancerUserId: row.freelancer_user_id,
      actorUserId: actor,
      client,
    });

    await client.query("COMMIT");
    // A first activation already sends "subscription.company.activated".
    if (activation.alreadyActive) notifyFreelancerId = row.freelancer_user_id;
    result = {
      request: mapRequestRow(updated[0], { forAdmin: true }),
      alreadyApproved: false,
      subscription: activation.subscription,
      marketplace: activation.marketplace,
    };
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
  if (notifyFreelancerId != null) {
    await notifyIdentityReviewOutcome({
      type: "identity.approved",
      requestId: result.request.id,
      freelancerUserId: notifyFreelancerId,
    });
  }
  return result;
}

async function rejectActivationRequest({
  requestId,
  actorUserId,
  rejectionReason,
  adminNotes = null,
} = {}) {
  const reason = String(rejectionReason || "").trim();
  if (!reason) {
    throw createAppError("سبب الرفض مطلوب.", 400, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REJECTION_REASON_REQUIRED,
    });
  }
  const actor = Number(actorUserId);
  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    const row = await loadRequestForUpdate(client, requestId);
    if (!row) {
      throw createAppError("Activation request not found.", 404, {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
      });
    }
    if (row.status === "rejected") {
      await client.query("COMMIT");
      return { request: mapRequestRow(row, { forAdmin: true }), alreadyRejected: true };
    }
    if (row.status !== "pending_review") {
      throw createAppError("Only pending requests can be rejected.", 409, {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.NOT_PENDING,
      });
    }

    const { rows: updated } = await client.query(
      `UPDATE freelancer_account_activation_requests
          SET status = 'rejected',
              reviewed_by_user_id = $2,
              reviewed_at = NOW(),
              rejection_reason = $3,
              admin_notes = $4,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [row.id, actor, reason.slice(0, 2000), adminNotes ? String(adminNotes).slice(0, 2000) : null],
    );

    if (!(await keepsSubscriptionActivation(client, row))) {
      await setSubscriptionActivationStatus(client, {
        freelancerUserId: row.freelancer_user_id,
        activationStatus: "company_rejected",
        actorUserId: actor,
      });
    }

    await client.query("COMMIT");
    result = {
      request: mapRequestRow(updated[0], { forAdmin: true }),
      alreadyRejected: false,
    };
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
  await notifyIdentityReviewOutcome({
    type: "identity.rejected",
    requestId: result.request.id,
    freelancerUserId: result.request.freelancerUserId,
  });
  return result;
}

async function resolveFileAsset(fileKey) {
  const key = String(fileKey || "");
  if (!key) {
    throw createAppError("الملف غير متاح.", 404, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
    });
  }
  if (key.startsWith("local:")) {
    const rel = key.slice("local:".length).replace(/^[/\\]+/, "");
    const abs = path.join(__dirname, "..", "..", "uploads", ...rel.split("/"));
    const uploadsRoot = path.join(__dirname, "..", "..", "uploads");
    if (!abs.startsWith(uploadsRoot)) {
      throw createAppError("Invalid file key.", 400, { exposeToClient: false });
    }
    await fsp.access(abs, fs.constants.R_OK);
    return { kind: "local", absPath: abs };
  }
  if (key.startsWith("cloudinary:")) {
    const publicId = key.slice("cloudinary:".length);
    if (!publicId) {
      throw createAppError("الملف غير متاح.", 404, {
        exposeToClient: true,
        publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
      });
    }
    const cloudinary = getCloudinary();
    const url = cloudinary.url(publicId, {
      resource_type: "image",
      type: "authenticated",
      sign_url: true,
      secure: true,
      expires_at: Math.floor(Date.now() / 1000) + 60,
    });
    // Server-side fetch only — never redirect browsers to Cloudinary (CORS + privacy).
    return { kind: "cloudinary_authenticated", url, publicId };
  }
  throw createAppError("Unsupported file storage key.", 500, { exposeToClient: false });
}

/**
 * Fetch private KYC bytes for admin inline/attachment delivery (same-origin stream).
 * Does not return Cloudinary URLs to clients.
 */
async function loadAdminKycFileBytes({ requestId, side }) {
  const prepared = await prepareAdminKycFileDownload({ requestId, side });
  if (prepared.kind === "local") {
    const buf = await fsp.readFile(prepared.absPath);
    return {
      freelancerUserId: prepared.freelancerUserId,
      requestStatus: prepared.requestStatus,
      buffer: buf,
      mimeType: prepared.mimeType || "image/jpeg",
      originalName: prepared.originalName || `${side}.jpg`,
    };
  }
  if (prepared.kind === "cloudinary_authenticated" && prepared.url) {
    let upstream;
    try {
      upstream = await fetch(prepared.url, {
        method: "GET",
        redirect: "follow",
        headers: { Accept: "image/*,*/*" },
      });
    } catch {
      throw createAppError("تعذر تحميل صورة الهوية الآن. حاول مرة أخرى.", 502, {
        exposeToClient: true,
        publicCode: "KYC_STORAGE_UNAVAILABLE",
      });
    }
    if (!upstream.ok) {
      throw createAppError("تعذر تحميل صورة الهوية الآن. حاول مرة أخرى.", 502, {
        exposeToClient: true,
        publicCode: "KYC_STORAGE_UNAVAILABLE",
      });
    }
    const arr = await upstream.arrayBuffer();
    const upstreamType = String(upstream.headers.get("content-type") || "").split(";")[0].trim();
    return {
      freelancerUserId: prepared.freelancerUserId,
      requestStatus: prepared.requestStatus,
      buffer: Buffer.from(arr),
      mimeType: prepared.mimeType || upstreamType || "image/jpeg",
      originalName: prepared.originalName || `${side}.jpg`,
    };
  }
  throw createAppError("الملف غير متاح.", 404, {
    exposeToClient: true,
    publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
  });
}

async function prepareAdminKycFileDownload({ requestId, side }) {
  if (!(await schemaReady())) {
    throw createAppError("Account activation review schema is not ready.", 503, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.SCHEMA_NOT_READY,
    });
  }
  const { rows } = await pool.query(
    `SELECT * FROM freelancer_account_activation_requests WHERE id = $1`,
    [Number(requestId)],
  );
  const row = rows[0];
  if (!row) {
    throw createAppError("Activation request not found.", 404, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
    });
  }
  const fileKey = side === "back" ? row.id_back_file_key : row.id_front_file_key;
  if (!fileKey) {
    throw createAppError("لم يتم العثور على صورة الهوية.", 404, {
      exposeToClient: true,
      publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.REQUEST_NOT_FOUND,
    });
  }
  const mime =
    side === "back" ? row.id_back_mime_type : row.id_front_mime_type;
  const originalName =
    side === "back" ? row.id_back_original_name : row.id_front_original_name;
  const asset = await resolveFileAsset(fileKey);
  return {
    ...asset,
    freelancerUserId: row.freelancer_user_id,
    requestStatus: row.status,
    mimeType: mime || "image/jpeg",
    originalName: originalName || `${side}.jpg`,
  };
}

/**
 * With `viewerUserId` (a staff member opening one raw image) an audit row is written; audit failure
 * never blocks viewing. Combined image / bulk export omit it: they write their own audit row.
 */
async function fetchAdminKycFileBytes({ requestId, side, viewerUserId = null }) {
  const out = await loadAdminKycFileBytes({ requestId, side });
  if (viewerUserId == null) return out;
  try {
    await require("./superAdminUsersControlService").writeAudit({
      actorAdminId: viewerUserId,
      targetUserId: out.freelancerUserId,
      action: "kyc_identity_file_viewed",
      reason: "identity document image viewed",
      metadata: { kycRequestId: String(requestId), side, requestStatus: out.requestStatus || null },
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[kyc] identity view audit failed:", String(err?.message || err).slice(0, 200));
  }
  return out;
}

function mapRecaptureRow(r) {
  return {
    id: String(r.id),
    freelancerUserId: String(r.freelancer_user_id),
    sourceRequestId: r.source_request_id != null ? String(r.source_request_id) : null,
    sides: r.requested_sides,
    reasonCode: r.reason_code,
    notes: r.notes || null,
    requestedByUserId: r.requested_by_user_id != null ? String(r.requested_by_user_id) : null,
    requestedByName: r.actor_name || null,
    requestedByRole: r.requested_by_role || null,
    previousEffectiveStatus: r.previous_effective_status || null,
    previousEffectiveSource: r.previous_effective_source || null,
    manualVerificationRevoked: Boolean(r.manual_verification_revoked),
    status: r.status,
    submittedRequestId: r.submitted_request_id != null ? String(r.submitted_request_id) : null,
    completedRequestId: r.completed_request_id != null ? String(r.completed_request_id) : null,
    createdAt: r.created_at,
    completedAt: r.completed_at || null,
  };
}

module.exports = {
  mapRecaptureRow,
  planSubmissionSides,
  loadLatestRequest,
  schemaReady,
  clearSchemaCache,
  mapRequestRow,
  getFreelancerAccountActivationStatus,
  submitFreelancerAccountActivationRequest,
  listActivationRequestsForAdmin,
  countPendingReviewRequestsForAdmin,
  getActivationRequestForAdmin,
  recordIdentityPrintInitiated,
  approveActivationRequest,
  rejectActivationRequest,
  prepareAdminKycFileDownload,
  fetchAdminKycFileBytes,
  keepsSubscriptionActivation,
  notifyIdentityReviewOutcome,
  assertCompanyApprovalAllowed,
};
