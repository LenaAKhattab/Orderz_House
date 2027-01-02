const path = require("node:path");
const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const { pool } = require("../config/db");
const subscriptionsService = require("./subscriptionsService");
const notificationService = require("./notificationService");
const orderFlowService = require("./orderFlowService");
const { sanitizeOrderForClient, sanitizeBidsForClient, sanitizeClaimsForClient } = require("../utils/orderViewerSanitize");
const notificationEventsService = require("./notificationEventsService");
const { baseUploadsDir } = require("../middleware/ordersUploadMiddleware");
const { uploadBuffer, destroyByPublicId } = require("./cloudinaryUploadService");
const fileStorage = require("./fileStorageService");
const { decodeMultipartFilename, sanitizeOriginalFilename } = require("../utils/orderUploadValidation");
const orderSubmissionHistoryService = require("./orderSubmissionHistoryService");
const { createPublicApiError } = require("../utils/publicApiError");
const { assertFreelancerAccountActive } = require("../utils/freelancerAccountActive");
const { assertSelectableForNewWork } = require("./externalTrainingRequirementService");
const { getStaffNotificationTarget } = require("../utils/staffNotificationTarget");
const {
  mapCachedEnglishFields,
  scheduleRealOrderTranslation,
} = require("./orderTranslationHelper");
async function safeNotify(run) {
  try {
    await run();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[notifications]", err?.message || err);
  }
}

/** Fire-and-forget: notify all freelancers about a new client bidding order (after COMMIT). */
function scheduleClientBiddingPoolFreelancerNotifications({ orderId, actorUserId }) {
  const oid = Number(orderId);
  const aid = Number(actorUserId);
  if (!Number.isInteger(oid) || oid < 1) return;
  setImmediate(() => {
    void (async () => {
      try {
        const freelancerIds = await notificationEventsService.getRoleUserIds(["freelancer"]);
        await notificationEventsService.notifyUsers({
          userIds: freelancerIds,
          recipientRole: "freelancer",
          actorUserId: aid,
          type: "order.created",
          title: "مشروع مزايدة جديد",
          message: "تم نشر مشروع جديد بنظام المزايدة.",
          entityType: "order",
          entityId: oid,
          link: `/dashboard/freelancer/orders/${encodeURIComponent(String(oid))}`,
          priority: "medium",
          metadata: { orderId: String(oid), projectType: "bidding" },
          dedupeKey: `order_bidding_created_${String(oid)}`,
        });
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error("[notifications] client bidding pool broadcast failed", {
          orderId: oid,
          message: err?.message || err,
        });
      }
    })();
  });
}

/**
 * Multer/busboy often stores UTF-8 filenames as latin1 bytes; fix for DB display and downloads
 * (any script: Arabic, accents, CJK). Idempotent on already-decoded names.
 */
function decodeMultipartOriginalName(name) {
  return decodeMultipartFilename(name);
}

const ORDER_STATUSES = Object.freeze({
  DRAFT: "draft",
  PUBLISHED: "published",
  PENDING_PAYMENT: "pending_payment",
  OPEN_FOR_BIDS: "open_for_bids",
  AWAITING_PAYMENT_AFTER_BID_SELECTION: "awaiting_payment_after_bid_selection",
  ASSIGNED: "assigned",
  IN_PROGRESS: "in_progress",
  READY_FOR_WORK: "ready_for_work",
  PENDING_CLIENT_REVIEW: "pending_client_review",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
});

const FREELANCER_DELIVERY_ALLOWED_STATUSES = new Set([
  ORDER_STATUSES.IN_PROGRESS,
  ORDER_STATUSES.ASSIGNED,
  ORDER_STATUSES.READY_FOR_WORK,
]);

/** Pool listing: internal admin jobs + client-published jobs */
const POOL_ORDER_SOURCE_TYPES = Object.freeze(["admin_created", "super_admin_created", "client_created"]);
const CLAIMABLE_POOL_ORDER_STATUSES = Object.freeze(["published", "open_for_freelancers"]);

function isPoolListedSourceType(sourceType) {
  return POOL_ORDER_SOURCE_TYPES.includes(sourceType);
}

function isClaimablePoolOrderStatus(status) {
  return CLAIMABLE_POOL_ORDER_STATUSES.includes(String(status || ""));
}

function hasPricedBiddingRow(row) {
  if (!row || row.project_type !== "bidding") return false;
  const min = row.bid_budget_min != null ? Number(row.bid_budget_min) : null;
  const max = row.bid_budget_max != null ? Number(row.bid_budget_max) : null;
  return Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min;
}

function computeDueAt(startedAt, durationValue, durationUnit) {
  const v = Number(durationValue);
  if (!Number.isFinite(v) || v <= 0) return null;
  const startMs = startedAt instanceof Date ? startedAt.getTime() : new Date(startedAt).getTime();
  if (!Number.isFinite(startMs)) return null;
  const mul =
    durationUnit === "days" ? 24 * 60 * 60 * 1000 : durationUnit === "hours" ? 60 * 60 * 1000 : 60 * 1000;
  if (!mul) return null;
  return new Date(startMs + v * mul);
}

// Business rule toggle: keep subscription rules consistent by default.
// If your business ever needs "forced internal assignment", flip to true.
const ALLOW_ADMIN_ASSIGN_TO_INACTIVE_FREELANCERS = false;

function normalizeSkillName(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function formatYmd(date) {
  const d = new Date(date);
  const y = String(d.getUTCFullYear());
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

async function generateUniqueOrderCode(client) {
  const runner = client || pool;
  const prefix = `ORD-${formatYmd(new Date())}-`;
  for (let i = 0; i < 30; i += 1) {
    const rnd = crypto.randomBytes(3).toString("hex").toUpperCase(); // 6 chars
    const code = `${prefix}${rnd}`;
    const { rowCount } = await runner.query(`SELECT 1 FROM orders WHERE order_code = $1`, [code]);
    if (rowCount === 0) return code;
  }
  const err = new Error("Could not allocate a unique order id. Please try again.");
  err.statusCode = 503;
  throw err;
}

function mapOrderBase(row) {
  if (!row) return null;
  const revisionNote = row.client_revision_note || null;
  const revisionRequestedBy = revisionNote
    ? ["admin_created", "super_admin_created"].includes(String(row.source_type || ""))
      ? "admin"
      : "client"
    : null;
  return {
    id: String(row.id),
    orderCode: row.order_code,
    title: row.title,
    description: row.description,
    ...mapCachedEnglishFields(row),
    categoryId: String(row.category_id),
    subcategoryId: row.subcategory_id ? String(row.subcategory_id) : null,
    subSubcategoryId: row.sub_subcategory_id ? String(row.sub_subcategory_id) : null,
    extraCategoryIds: Array.isArray(row.extra_category_ids) ? row.extra_category_ids.map((x) => String(x)) : [],
    extraCategoryDetails: row.extra_category_details && typeof row.extra_category_details === "object" ? row.extra_category_details : {},
    projectType: row.project_type,
    budget: row.budget != null ? Number(row.budget) : null,
    currencyCode: row.currency_code || "JOD",
    bidBudgetMin: row.bid_budget_min != null ? Number(row.bid_budget_min) : null,
    bidBudgetMax: row.bid_budget_max != null ? Number(row.bid_budget_max) : null,
    durationValue: row.duration_value,
    durationUnit: row.duration_unit,
    createdByUserId: String(row.created_by_user_id),
    sourceType: row.source_type,
    assignedFreelancerId: row.assigned_freelancer_id ? String(row.assigned_freelancer_id) : null,
    isDirectAdminAssignment: Boolean(row.is_direct_admin_assignment),
    isArchived: Boolean(row.is_archived),
    isPublished: row.is_published,
    isOpenForPool: row.is_open_for_pool,
    visibilityScope: row.visibility_scope || "public",
    institutionId: row.institution_id != null ? String(row.institution_id) : null,
    institutionalStorageId: row.institutional_storage_id != null ? String(row.institutional_storage_id) : null,
    institutionalStoredOrderId:
      row.institutional_stored_order_id != null ? String(row.institutional_stored_order_id) : null,
    institutionalStorageName: row.institutional_storage_name || null,
    institutionalInstitutionNames: Array.isArray(row.institutional_institution_names)
      ? row.institutional_institution_names.filter(Boolean)
      : [],
    institutionalReleasedAt: row.institutional_released_at || null,
    isInstitutionalOrder: String(row.visibility_scope || "public") === "institution",
    paymentRequired: row.payment_required,
    paymentStatus: row.payment_status,
    /** Offer awaiting the client's payment (priced bidding) — used for «Continue payment». */
    selectedBidId: row.selected_bid_id != null ? String(row.selected_bid_id) : null,
    paymentAmount: row.payment_amount != null ? Number(row.payment_amount) : null,
    paymentCurrency: row.payment_currency || null,
    orderStatus: row.order_status,
    /** True when freelancers may submit price bids (priced bidding pool job). */
    acceptsPriceBids: hasPricedBiddingRow(row),
    receivedAt: row.received_at || null,
    takenAt: row.taken_at || null,
    acceptedAt: row.accepted_at || null,
    startedAt: row.started_at || null,
    submittedAt: row.submitted_at || null,
    dueAt: row.due_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    clientRevisionNote: revisionNote,
    revisionRequestedBy,
    revisionRequestedAt: revisionNote ? row.updated_at || null : null,
    revisionDeadlineAt: revisionNote ? row.due_at || null : null,
  };
}

async function isInternalPoolOrder(row) {
  return ["admin_created", "super_admin_created"].includes(row?.source_type);
}

async function getUserIdentitySnapshot(userId, clientMaybe) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid < 1) return null;
  const runner = clientMaybe || pool;
  const { rows } = await runner.query(
    `SELECT id, account_id, first_name, father_name, family_name
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [uid],
  );
  const u = rows[0];
  if (!u) return null;
  const fullName = [u.first_name, u.father_name, u.family_name].filter(Boolean).join(" ").trim();
  return {
    id: String(u.id),
    accountId: u.account_id || null,
    fullName: fullName || null,
  };
}

async function assertCategoryChain({ categoryId, subcategoryId, subSubcategoryId }, client) {
  const runner = client || pool;
  const { rowCount: catOk } = await runner.query(`SELECT 1 FROM categories WHERE id = $1 AND is_active = TRUE`, [
    Number(categoryId),
  ]);
  if (catOk === 0) {
    const err = new Error("Invalid category.");
    err.statusCode = 400;
    throw err;
  }

  // If only sub-subcategory provided, infer subcategory and validate full chain.
  if (!subcategoryId && subSubcategoryId) {
    const { rows: inferRows } = await runner.query(
      `SELECT ss.subcategory_id, s.category_id
       FROM sub_subcategories ss
       JOIN subcategories s ON s.id = ss.subcategory_id
       WHERE ss.id = $1 AND ss.is_active = TRUE
       LIMIT 1`,
      [Number(subSubcategoryId)],
    );
    const inferred = inferRows[0];
    if (!inferred) {
      const err = new Error("Invalid sub sub category.");
      err.statusCode = 400;
      throw err;
    }
    if (Number(inferred.category_id) !== Number(categoryId)) {
      const err = new Error("Sub sub category does not belong to category.");
      err.statusCode = 400;
      throw err;
    }
    return { inferredSubcategoryId: String(inferred.subcategory_id) };
  }

  if (!subcategoryId) return true;

  const { rows } = await runner.query(
    `SELECT id, category_id, is_active
     FROM subcategories
     WHERE id = $1
     LIMIT 1`,
    [Number(subcategoryId)],
  );
  const sub = rows[0];
  if (!sub || !sub.is_active) {
    const err = new Error("Invalid sub category.");
    err.statusCode = 400;
    throw err;
  }
  if (Number(sub.category_id) !== Number(categoryId)) {
    const err = new Error("Sub category does not belong to category.");
    err.statusCode = 400;
    throw err;
  }

  if (!subSubcategoryId) return true;

  const { rows: subSubRows } = await runner.query(
    `SELECT id, subcategory_id, is_active
     FROM sub_subcategories
     WHERE id = $1
     LIMIT 1`,
    [Number(subSubcategoryId)],
  );
  const subSub = subSubRows[0];
  if (!subSub || !subSub.is_active) {
    const err = new Error("Invalid sub sub category.");
    err.statusCode = 400;
    throw err;
  }
  if (Number(subSub.subcategory_id) !== Number(subcategoryId)) {
    const err = new Error("Sub sub category does not belong to sub category.");
    err.statusCode = 400;
    throw err;
  }
  return true;
}

async function assertAssignableFreelancer({ freelancerUserId }, client) {
  const runner = client || pool;
  const snap = await subscriptionsService.getFreelancerIdentitySnapshot(Number(freelancerUserId), runner);
  if (!snap) {
    const err = new Error("Freelancer not found.");
    err.statusCode = 404;
    err.assigneeReason = "not_found";
    throw err;
  }
  if (!snap.isFreelancer) {
    const err = new Error("Assigned user must be a freelancer.");
    err.statusCode = 400;
    err.assigneeReason = "not_freelancer";
    throw err;
  }
  if (!snap.isActive) {
    const err = new Error("Assigned freelancer account is disabled.");
    err.statusCode = 400;
    err.assigneeReason = "inactive";
    throw err;
  }
  if (!snap.emailVerified && !(await require("./freelancerAdminApprovalService").getActiveApprovals(snap.id, client)).email) {
    const err = new Error("Assigned freelancer email is not verified.");
    err.statusCode = 400;
    err.assigneeReason = "email_unverified";
    throw err;
  }

  const eligibility = await subscriptionsService.canFreelancerTakeOrders(String(snap.id));
  if (!eligibility.eligible && !ALLOW_ADMIN_ASSIGN_TO_INACTIVE_FREELANCERS) {
    const err = new Error("Assigned freelancer must have an active subscription.");
    err.statusCode = 400;
    err.assigneeReason = "not_eligible";
    throw err;
  }
  // Direct, WhatsApp, offer and partner assignments all pass here.
  const externalTraining = require("./externalTrainingRequirementService");
  const training = await externalTraining.getExternalTrainingRequirement(snap.id, client);
  if (training.applies && !training.satisfied) {
    const err = new Error("Assigned freelancer has not completed the required training.");
    err.statusCode = 400;
    err.assigneeReason = "training_required";
    throw err;
  }
  await externalTraining.noteWorkAccepted(snap.id, client);
  return true;
}

async function upsertSkillsAndAttach({ orderId, skills }, client) {
  const runner = client || pool;
  const unique = [...new Set((Array.isArray(skills) ? skills : []).map(normalizeSkillName).filter(Boolean))];
  if (unique.length === 0) return [];

  const skillIds = [];
  for (const name of unique) {
    const normalized = name;
    const display = name.length > 80 ? name.slice(0, 80) : name;
    const { rows } = await runner.query(
      `INSERT INTO skills (name, normalized_name)
       VALUES ($1, $2)
       ON CONFLICT (normalized_name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [display, normalized],
    );
    const id = rows[0]?.id;
    if (id) skillIds.push(Number(id));
  }

  for (const sid of skillIds) {
    await runner.query(
      `INSERT INTO order_skills (order_id, skill_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [Number(orderId), Number(sid)],
    );
  }
  return skillIds;
}

async function attachFiles({ orderId, actorUserId, files, defaultPurpose = "brief" }, client) {
  const runner = client || pool;
  const rowsOut = [];
  for (const f of Array.isArray(files) ? files : []) {
    const relativePath = f.relativePath;
    const storedPath =
      (relativePath && String(relativePath).trim()) ||
      (f.storageKey && String(f.storageKey).trim()) ||
      (f.publicId && String(f.publicId).trim()) ||
      (f.urlPath && String(f.urlPath).trim()) ||
      "cloudinary_asset";
    const urlPath = f.urlPath || f.secureUrl || null;
    const storageProvider = f.storageProvider || fileStorage.resolveProvider({ secure_url: urlPath });
    const purpose = f.purpose || defaultPurpose;
    const originalName = sanitizeOriginalFilename(f.originalname);
    const submissionIdIns =
      f.submissionId != null ? Number(f.submissionId) : f.submission_id != null ? Number(f.submission_id) : null;
    const { rows } = await runner.query(
      `INSERT INTO order_files (
        order_id, file_path, file_url, secure_url, public_id, original_name, mime_type, size_bytes, uploaded_by_user_id, purpose, assignment_id, revision_id, submission_id,
        storage_provider, storage_bucket, storage_key, content_sha256
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      RETURNING *`,
      [
        Number(orderId),
        storedPath,
        urlPath,
        f.secureUrl || urlPath,
        f.publicId || null,
        originalName,
        f.mimetype,
        Number(f.size || 0),
        actorUserId ? Number(actorUserId) : null,
        purpose,
        f.assignmentId ? Number(f.assignmentId) : null,
        f.revisionId ? Number(f.revisionId) : null,
        submissionIdIns != null && Number.isFinite(submissionIdIns) ? submissionIdIns : null,
        storageProvider,
        f.storageBucket || null,
        f.storageKey || null,
        f.sha256 || null,
      ],
    );
    rowsOut.push(rows[0]);
  }
  return rowsOut;
}

/** Best-effort removal of objects uploaded before a failure / after an order is deleted. */
async function removeStoredObject(f) {
  try {
    if ((f.storageProvider || f.storage_provider) === fileStorage.PROVIDERS.R2) {
      await fileStorage.deletePrivateFile({
        bucket: f.storageBucket || f.storage_bucket,
        key: f.storageKey || f.storage_key,
      });
    } else if (f.publicId || f.public_id) {
      await destroyByPublicId(f.publicId || f.public_id);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[order-files] cleanup failed", { code: err?.code || null, name: err?.name || null });
  }
}

/**
 * Store private order attachments. New uploads → Cloudflare R2 (private bucket, PII-free keys);
 * legacy Cloudinary only when R2 is not configured (local/dev without storage credentials).
 */
async function uploadOrderFiles({ orderId, files, purpose, scope = "orders" }) {
  const input = Array.isArray(files) ? files : [];
  const uploaded = [];
  const useR2 = fileStorage.isPrivateR2WriteEnabled();
  try {
    for (const file of input) {
      if (useR2) {
        const key = fileStorage.buildPrivateObjectKey({
          scope,
          scopeId: orderId,
          purpose,
          originalname: file.originalname,
        });
        // eslint-disable-next-line no-await-in-loop
        const out = await fileStorage.uploadPrivateFile({ buffer: file.buffer, mimetype: file.mimetype, key });
        uploaded.push({
          ...file,
          purpose,
          relativePath: null,
          urlPath: null,
          secureUrl: null,
          publicId: null,
          storageProvider: out.provider,
          storageBucket: out.bucket,
          storageKey: out.key,
          sha256: out.sha256,
          size: out.size,
        });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const out = await uploadBuffer({
        buffer: file.buffer,
        mimetype: file.mimetype,
        originalname: file.originalname,
        orderId,
        purpose,
      });
      uploaded.push({
        ...file,
        purpose,
        relativePath: null,
        urlPath: out.secureUrl,
        secureUrl: out.secureUrl,
        publicId: out.publicId,
        storageProvider: fileStorage.PROVIDERS.CLOUDINARY,
        size: out.bytes || file.size,
      });
    }
    return uploaded;
  } catch (e) {
    for (const f of uploaded) {
      // eslint-disable-next-line no-await-in-loop
      await removeStoredObject(f);
    }
    // eslint-disable-next-line no-console
    console.warn("[order-files] upload failed", { provider: useR2 ? "r2" : "cloudinary", code: e?.code || null, name: e?.name || null });
    const err = new Error("فشل رفع الملفات، يرجى المحاولة مرة أخرى.");
    err.statusCode = 500;
    err.cause = e;
    throw err;
  }
}

/** Objects uploaded inside a transaction that rolled back have no DB row: delete them (best effort). */
async function discardUploadedObjects(files) {
  for (const f of Array.isArray(files) ? files : []) {
    // eslint-disable-next-line no-await-in-loop
    await removeStoredObject(f);
  }
}

/** @deprecated name kept for existing callers; storage is provider-neutral. */
const uploadFilesToCloudinary = uploadOrderFiles;

const POSITIVE_ID = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Loads full orders for a page of ids with a constant number of statements (never N per order).
 * Returned in the order of `orderIds`; unknown ids are skipped.
 */
async function getOrdersByIds(orderIds, client) {
  const runner = client || pool;
  const ids = [...new Set((orderIds || []).map(POSITIVE_ID).filter(Boolean))];
  if (!ids.length) return [];

  const { rows } = await runner.query(
    `SELECT o.*,
       (SELECT row_to_json(fs) FROM (
          SELECT service_code, service_version, definition, field_values, quantity::text AS quantity, quantity_unit,
                 quantity_unspecified, created_at
            FROM order_form_snapshots WHERE order_id = o.id LIMIT 1) fs) AS form_snapshot,
       (SELECT COALESCE(json_agg(si ORDER BY si.item_no), '[]'::json) FROM (
          SELECT item_no, service_code, service_version, definition, field_values, quantity::text AS quantity, quantity_unit,
                 quantity_unspecified, created_at
            FROM order_service_items WHERE order_id = o.id AND removed_at IS NULL) si) AS service_items,
       ios.name AS institutional_storage_name,
       iso.released_at AS institutional_released_at,
       (
         SELECT COALESCE(array_agg(i.name ORDER BY i.name), ARRAY[]::text[])
         FROM institutional_storage_institutions si
         INNER JOIN institutions i ON i.id = si.institution_id
         WHERE si.storage_id = o.institutional_storage_id
       ) AS institutional_institution_names
     FROM orders o
     LEFT JOIN institutional_order_storages ios ON ios.id = o.institutional_storage_id
     LEFT JOIN institutional_stored_orders iso ON iso.id = o.institutional_stored_order_id
     WHERE o.id = ANY($1::bigint[])`,
    [ids],
  );
  const loaded = rows.map((row) => ({ row, base: mapOrderBase(row) })).filter((x) => x.base);
  if (!loaded.length) return [];

  const { rows: skillRows } = await runner.query(
    `SELECT os.order_id, s.id, s.name
     FROM order_skills os
     JOIN skills s ON s.id = os.skill_id
     WHERE os.order_id = ANY($1::bigint[])
     ORDER BY s.name ASC`,
    [ids],
  );

  const { rows: fileRows } = await runner.query(
    `SELECT id, order_id, file_path, file_url, secure_url, public_id, original_name, mime_type, size_bytes, uploaded_at, purpose, submission_id, revision_id, source_missing_at
     FROM order_files
     WHERE order_id = ANY($1::bigint[])
     ORDER BY id ASC`,
    [ids],
  );

  const bidsSql = (moderation) => `SELECT b.id, b.amount, b.status, b.created_at, b.order_id,
              u.id AS user_id, u.first_name, u.father_name, u.family_name, u.email
       FROM order_freelancer_bids b
       JOIN users u ON u.id = b.freelancer_user_id
       WHERE b.order_id = ANY($1::bigint[])${moderation}
       ORDER BY b.created_at DESC, b.id DESC`;
  let bidRows;
  try {
    ({ rows: bidRows } = await runner.query(
      bidsSql(` AND (b.moderation_status IS NULL OR b.moderation_status IN ('published', 'released'))`),
      [ids],
    ));
  } catch (bidModErr) {
    if (bidModErr?.code !== "42703") throw bidModErr;
    ({ rows: bidRows } = await runner.query(bidsSql(""), [ids]));
  }

  // Taxonomy referenced anywhere on the page (primary + extra selections).
  const catIds = new Set();
  const subIds = new Set();
  const ssIds = new Set();
  const add = (set, v) => {
    const n = POSITIVE_ID(v);
    if (n) set.add(n);
  };
  for (const { base } of loaded) {
    add(catIds, base.categoryId);
    add(subIds, base.subcategoryId);
    add(ssIds, base.subSubcategoryId);
    const details = base.extraCategoryDetails && typeof base.extraCategoryDetails === "object" ? base.extraCategoryDetails : {};
    for (const cid of Array.isArray(base.extraCategoryIds) ? base.extraCategoryIds : []) {
      add(catIds, cid);
      add(ssIds, details[String(Number(cid))]);
    }
  }
  const lookup = async (set, sql) => {
    if (!set.size) return new Map();
    const { rows: found } = await runner.query(sql, [[...set]]);
    return new Map(found.map((r) => [Number(r.id), r]));
  };
  const catById = await lookup(catIds, `SELECT id, slug, name, name_en FROM categories WHERE id = ANY($1::bigint[])`);
  const subById = await lookup(
    subIds,
    `SELECT id, slug, name, name_en, category_id FROM subcategories WHERE id = ANY($1::bigint[])`,
  );
  const ssById = await lookup(
    ssIds,
    `SELECT id, slug, name, name_en, subcategory_id FROM sub_subcategories WHERE id = ANY($1::bigint[])`,
  );

  const groupByOrder = (list) => {
    const map = new Map();
    for (const r of list) {
      const key = String(r.order_id);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    return map;
  };
  const skillsByOrder = groupByOrder(skillRows);
  const filesByOrder = groupByOrder(fileRows);
  const bidsByOrder = groupByOrder(bidRows);

  const byId = new Map(
    loaded.map(({ row, base }) => {
      const key = String(base.id);
      return [
        key,
        assembleOrder({
          row,
          base,
          skillRows: skillsByOrder.get(key) || [],
          fileRows: filesByOrder.get(key) || [],
          orderBidRows: bidsByOrder.get(key) || [],
          catById,
          subById,
          ssById,
        }),
      ];
    }),
  );
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
}

async function getOrderById(orderId, client) {
  const [order] = await getOrdersByIds([orderId], client);
  return order || null;
}

function assembleOrder({ row, base, skillRows, fileRows, orderBidRows, catById, subById, ssById }) {
  const taxon = (r) => (r ? { id: String(r.id), slug: r.slug, name: r.name, name_en: r.name_en || null } : null);

  const category = taxon(catById.get(Number(base.categoryId)));
  const subRow = base.subcategoryId ? subById.get(Number(base.subcategoryId)) : null;
  const subcategory = subRow ? { ...taxon(subRow), categoryId: String(subRow.category_id) } : null;
  const ssRow = base.subSubcategoryId ? ssById.get(Number(base.subSubcategoryId)) : null;
  const subSubcategory = ssRow ? { ...taxon(ssRow), subcategoryId: String(ssRow.subcategory_id) } : null;

  // Extra categories + their optional detailed selections (if provided)
  const extraDetails = base.extraCategoryDetails && typeof base.extraCategoryDetails === "object" ? base.extraCategoryDetails : {};
  const extraCategories = (Array.isArray(base.extraCategoryIds) ? base.extraCategoryIds : [])
    .map(POSITIVE_ID)
    .filter(Boolean)
    .map((cid) => {
      const picked = ssById.get(POSITIVE_ID(extraDetails[String(cid)]));
      return {
        category: taxon(catById.get(cid)) || { id: String(cid), slug: null, name: String(cid) },
        subSubcategory: picked ? { ...taxon(picked), subcategoryId: String(picked.subcategory_id) } : null,
      };
    });

  // Smart Orders S2: immutable service form snapshot (null for legacy orders — never fabricated).
  // Loaded in the main order query (no extra round trip).
  const serviceForm = require("./serviceCatalogService").mapSnapshotRow(row.form_snapshot || null);
  // S5: additional service items (multi-service order), same snapshot shape as the primary service.
  // Never carries item prices: this object reaches freelancers too (prices live in the quote / Admin API).
  const serviceItems = (row.service_items || []).map((it) => ({
    ...require("./serviceCatalogService").mapSnapshotRow(it),
    itemNo: it.item_no,
  }));

  return {
    ...base,
    category,
    subcategory,
    subSubcategory,
    extraCategories,
    serviceForm,
    serviceItems,
    preferredSkills: skillRows.map((r) => ({ id: String(r.id), name: r.name })),
    files: fileRows.map((r) => ({
      id: String(r.id),
      orderId: String(base.id),
      fileUrl: r.secure_url || r.file_url,
      secureUrl: r.secure_url || null,
      publicId: r.public_id || null,
      originalName: decodeMultipartOriginalName(r.original_name) || r.original_name,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes),
      uploadedAt: r.uploaded_at,
      purpose: r.purpose || "brief",
      submissionId: r.submission_id != null ? String(r.submission_id) : null,
      revisionRequestId: r.revision_id != null ? String(r.revision_id) : null,
      unavailable: r.source_missing_at != null,
    })),
    bidsCount: orderBidRows.length,
    bidUsers: orderBidRows.map((r) => ({
      bidId: String(r.id),
      amount: Number(r.amount),
      status: r.status,
      createdAt: r.created_at,
      user: {
        id: String(r.user_id),
        firstName: r.first_name || "",
        fatherName: r.father_name || "",
        familyName: r.family_name || "",
        email: r.email || "",
      },
    })),
  };
}

/**
 * Canonical internal-order creation body. Runs inside the CALLER's open transaction on `client`
 * (no BEGIN/COMMIT/ROLLBACK here) so other domains (e.g. external order intake approval) can
 * create the canonical order atomically with their own rows.
 *
 * Returns `{ existingOrderId }` for an institutional replay, otherwise `{ orderRow }`.
 * Objects uploaded here are pushed into `uploadedForRollback`; the caller discards them on rollback.
 * Notifications created here are savepoint-isolated and dispatched only after the caller's COMMIT.
 * The caller is responsible for post-commit work (e.g. scheduleRealOrderTranslation).
 */
async function createInternalOrderInTransaction(
  client,
  { actorUserId, actorRole, payload, uploadedFiles = [], options = {}, uploadedForRollback = [] },
) {
  const createdByRole = actorRole === "super_admin" ? "super_admin" : "admin";
  const sourceType = createdByRole === "super_admin" ? "super_admin_created" : "admin_created";
  const requestedFreelancerId = payload.assignedFreelancerId ? Number(payload.assignedFreelancerId) : null;
  // Smart Orders S3: customer orders never auto-assign — the chosen freelancer receives an OFFER
  // (accept / reject / deadline) and work starts only after payment or an audited authorization.
  const isCustomerOrder = Boolean(payload.customer);
  const assignedFreelancerId = isCustomerOrder ? null : requestedFreelancerId;
  const wantsArchive = Boolean(payload.archive);
  const visibilityScope = options.visibilityScope === "institution" ? "institution" : "public";
  const skipFreelancerBroadcast = Boolean(options.skipFreelancerBroadcast) || visibilityScope === "institution";
  const institutionalStorageId =
    options.institutionalStorageId != null ? Number(options.institutionalStorageId) : null;
  const institutionalStoredOrderId =
    options.institutionalStoredOrderId != null ? Number(options.institutionalStoredOrderId) : null;
  const institutionIdOpt =
    options.institutionId != null && options.institutionId !== ""
      ? Number(options.institutionId)
      : null;
  const institutionId =
    Number.isInteger(institutionIdOpt) && institutionIdOpt > 0 ? institutionIdOpt : null;

  if (Number.isInteger(institutionalStoredOrderId) && institutionalStoredOrderId > 0) {
    const { rows: existingInst } = await client.query(
      `SELECT id FROM orders WHERE institutional_stored_order_id = $1 ORDER BY id ASC LIMIT 1`,
      [institutionalStoredOrderId],
    );
    if (existingInst[0]) {
      return { existingOrderId: existingInst[0].id };
    }
  }

  const chainResult = await assertCategoryChain(
    {
      categoryId: payload.categoryId,
      subcategoryId: payload.subcategoryId || null,
      subSubcategoryId: payload.subSubcategoryId || null,
    },
    client,
  );

  const effectiveSubcategoryId =
    payload.subcategoryId || (chainResult && typeof chainResult === "object" ? chainResult.inferredSubcategoryId : null);

  if (assignedFreelancerId) {
    await assertAssignableFreelancer({ freelancerUserId: assignedFreelancerId }, client);
  }

  // Smart Orders S2: catalog service + dynamic form (validated before the order row exists).
  const serviceCatalogService = require("./serviceCatalogService");
  const uploadedFileNames = (Array.isArray(uploadedFiles) ? uploadedFiles : []).map(
    (f) => decodeMultipartOriginalName(f?.originalname) || f?.originalname || "",
  );
  let catalogSvc = null;
  if (payload.serviceForm) {
    catalogSvc = await serviceCatalogService.resolveServiceForOrder(client, {
      serviceForm: payload.serviceForm,
      audience: "admin",
      categoryId: payload.categoryId,
    });
    serviceCatalogService.prevalidate(catalogSvc, payload.serviceForm, uploadedFileNames);
  }

  // Smart Orders S1: explicit order channel (never inferred from the title). Customer-linked orders
  // set it through orderCustomerService below; other callers (e.g. WhatsApp intake) pass options.orderChannel.
  const orderCustomerService = require("./orderCustomerService");
  const orderChannelOpt = orderCustomerService.ORDER_CHANNELS.includes(String(options.orderChannel || ""))
    ? String(options.orderChannel)
    : null;

  let orderCode = String(payload.orderCode || "").trim();
  if (!orderCode) {
    orderCode = await generateUniqueOrderCode(client);
  }
  const { rowCount: codeExists } = await client.query(`SELECT 1 FROM orders WHERE order_code = $1`, [orderCode]);
  if (codeExists > 0) {
    const err = new Error("Order code already exists.");
    err.statusCode = 409;
    throw err;
  }
  const isAssigned = Boolean(assignedFreelancerId);
  // Official assignment moment (تاريخ الاستلام) for direct admin assignment.
  const receivedAt = isAssigned ? new Date() : null;
  const startedAt = receivedAt;
  const dueAt = receivedAt ? computeDueAt(receivedAt, payload.durationValue, payload.durationUnit) : null;
  const shouldArchive = !isAssigned && wantsArchive && !isCustomerOrder;
  // Customer orders are managed privately (no public pool / broadcast) until an offer is accepted.
  const isPublished = shouldArchive || isCustomerOrder ? false : true;
  const isOpenForPool = isAssigned || isCustomerOrder ? false : !shouldArchive;
  const isBidding = payload.projectType === "bidding";
  /** Internal pool: fixed → published (claim); bidding → open_for_bids (priced bids only; min/max validated). */
  let orderStatus;
  if (isAssigned) {
    orderStatus = ORDER_STATUSES.IN_PROGRESS;
  } else if (isCustomerOrder) {
    orderStatus = ORDER_STATUSES.DRAFT;
  } else if (shouldArchive) {
    orderStatus = ORDER_STATUSES.DRAFT;
  } else if (isBidding) {
    orderStatus = ORDER_STATUSES.OPEN_FOR_BIDS;
  } else {
    orderStatus = ORDER_STATUSES.PUBLISHED;
  }

  const extraCategoryIds = Array.isArray(payload.extraCategoryIds)
    ? payload.extraCategoryIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  // Don't duplicate the primary category and cap to 10.
  const extraCategoryIdsSafe = extraCategoryIds.filter((n) => n !== Number(payload.categoryId)).slice(0, 10);

  const extraDetailsRaw =
    payload.extraCategoryDetails && typeof payload.extraCategoryDetails === "object" ? payload.extraCategoryDetails : {};
  const extraCategoryDetailsSafe = {};
  for (const catId of extraCategoryIdsSafe) {
    const raw = extraDetailsRaw[String(catId)];
    if (raw === undefined || raw === null || raw === "") continue; // optional
    const ssId = Number(raw);
    if (!Number.isInteger(ssId) || ssId < 1) continue;
    // Validate the detailed sub-subcategory belongs to the category chain.
    await assertCategoryChain({ categoryId: catId, subcategoryId: null, subSubcategoryId: ssId }, client);
    extraCategoryDetailsSafe[String(catId)] = String(ssId);
  }

  let bidMinIns = null;
  let bidMaxIns = null;
  let budgetIns = null;
  let currencyIns = "JOD";
  if (!isBidding) {
    budgetIns = Number(payload.budget);
    currencyIns = "JOD";
  } else {
    const bm = payload.bidBudgetMin != null ? Number(payload.bidBudgetMin) : NaN;
    const bx = payload.bidBudgetMax != null ? Number(payload.bidBudgetMax) : NaN;
    if (!Number.isFinite(bm) || !Number.isFinite(bx) || bm <= 0 || bx < bm) {
      const err = new Error("Bidding projects require valid bidBudgetMin and bidBudgetMax (max >= min > 0).");
      err.statusCode = 400;
      throw err;
    }
    bidMinIns = bm;
    bidMaxIns = bx;
    currencyIns = "JOD";
  }

  const { rows } = await client.query(
    `INSERT INTO orders (
      order_code, title, description,
      category_id, subcategory_id,
      sub_subcategory_id,
      extra_category_ids,
      extra_category_details,
      project_type, budget, currency_code, duration_value, duration_unit,
      created_by_user_id, created_by_role, source_type,
      assigned_freelancer_id,
      is_direct_admin_assignment,
      received_at, started_at, due_at,
      is_published, is_open_for_pool,
      is_archived,
      payment_required, payment_status,
      order_status,
      bid_budget_min, bid_budget_max,
      visibility_scope,
      institutional_storage_id,
      institutional_stored_order_id,
      institution_id
    ) VALUES (
      $1,$2,$3,
      $4,$5,
      $6,
      $7,
      $8,
      $9,$10,$11,$12,$13,
      $14,$15,$16,
      $17,
      $18,
      $19,$20,$21,
      $22,$23,
      $24,
      FALSE,'not_required',
      $25,
      $26, $27,
      $28, $29, $30, $31
    )
    RETURNING *`,
    [
      orderCode,
      payload.title,
      payload.description,
      Number(payload.categoryId),
      effectiveSubcategoryId ? Number(effectiveSubcategoryId) : null,
      payload.subSubcategoryId ? Number(payload.subSubcategoryId) : null,
      extraCategoryIdsSafe,
      extraCategoryDetailsSafe,
      payload.projectType,
      budgetIns,
      currencyIns,
      Number(payload.durationValue),
      payload.durationUnit,
      Number(actorUserId),
      createdByRole,
      sourceType,
      assignedFreelancerId,
      isAssigned,
      receivedAt,
      startedAt,
      dueAt,
      isPublished,
      isOpenForPool,
      shouldArchive,
      orderStatus,
      bidMinIns,
      bidMaxIns,
      visibilityScope,
      Number.isInteger(institutionalStorageId) && institutionalStorageId > 0
        ? institutionalStorageId
        : null,
      Number.isInteger(institutionalStoredOrderId) && institutionalStoredOrderId > 0
        ? institutionalStoredOrderId
        : null,
      institutionId,
    ],
  );

  let orderRow = rows[0];

  if (catalogSvc) {
    await serviceCatalogService.createSnapshotInTransaction(client, {
      orderId: orderRow.id,
      svc: catalogSvc,
      serviceForm: payload.serviceForm,
      uploadedFileNames,
      actorUserId,
    });
  }

  let customerLink = null;
  if (payload.customer) {
    const linked = await orderCustomerService.attachCustomerInTransaction(client, {
      orderRow,
      actorUserId,
      actorRole: createdByRole,
      customer: payload.customer,
    });
    customerLink = linked.invitation || null;
    if (requestedFreelancerId) {
      const { rows: fresh } = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderRow.id]);
      await require("./orderCommercialService").createOfferInTransaction(client, {
        order: fresh[0],
        input: {
          freelancerUserId: requestedFreelancerId,
          compensationAmount: payload.offerCompensation ?? null,
          deadlineHours: payload.offerDeadlineHours ?? null,
        },
        actorUserId,
        actorRole: createdByRole,
      });
    }
  } else if (orderChannelOpt) {
    await client.query(`UPDATE orders SET order_channel = $2 WHERE id = $1`, [orderRow.id, orderChannelOpt]);
  }

  // Phase E3: snapshot Admin-constrained Normal Order rules onto published bidding Orders.
  {
    const e3 = require("./marketplaceNormalOrderRulesService");
    if (
      isBidding &&
      !isAssigned &&
      isPublished &&
      (await e3.normalOrderRulesSchemaReady(client))
    ) {
      const rules = await e3.getNormalOrderRules(client);
      const snap = e3.buildOrderRulesSnapshotForCreate({
        payload,
        rules,
        projectType: payload.projectType,
        isBidding: true,
      });
      const { rows: e3Rows } = await client.query(
        `UPDATE orders
            SET application_bid_cost = $2,
                target_applicant_count = $3,
                application_deadline_at = $4::timestamptz,
                deadline_incomplete_target_policy = $5,
                e3_rules_version = $6,
                e3_rules_snapshot = $7::jsonb,
                updated_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [
          orderRow.id,
          snap.applicationBidCost,
          snap.targetApplicantCount,
          snap.applicationDeadlineAt,
          snap.deadlineIncompleteTargetPolicy,
          snap.e3RulesVersion,
          JSON.stringify(snap.e3RulesSnapshot || {}),
        ],
      );
      if (e3Rows[0]) orderRow = e3Rows[0];
    }
  }

  await upsertSkillsAndAttach({ orderId: orderRow.id, skills: payload.preferredSkills }, client);

  const preparedFiles = await uploadFilesToCloudinary({
    orderId: orderRow.id,
    files: uploadedFiles,
    purpose: "brief",
  });
  uploadedForRollback.push(...preparedFiles);
  await attachFiles({ orderId: orderRow.id, actorUserId, files: preparedFiles }, client);

  if (assignedFreelancerId) {
    // Phase 7.1: direct admin/partner assignment counts as effective work history
    {
      const fairDist = require("./marketplaceFairDistributionService");
      await fairDist.recordAwarded({
        client,
        order: orderRow,
        freelancerUserId: assignedFreelancerId,
        reason: "direct_admin_assignment",
        actorRole: actorRole || "admin",
        actorUserId,
      });
      await fairDist.recordEffectiveAssignment({
        client,
        order: orderRow,
        freelancerUserId: assignedFreelancerId,
        reason: "direct_admin_assignment",
        actorRole: actorRole || "admin",
        actorUserId,
      });
    }
    await subscriptionsService.activateCurrentSubscriptionOnFirstAcceptedOrder(
      { freelancerUserId: String(assignedFreelancerId), orderId: Number(orderRow.id), activatedAt: receivedAt },
      client,
    );
    await safeNotify(() =>
      notificationService.createIfNotExists(
        {
          recipientUserId: Number(assignedFreelancerId),
          recipientRole: "freelancer",
          actorUserId: Number(actorUserId),
          type: "order.freelancer.assigned",
          title: "تم إسناد مشروع لك",
          message: "تم إسناد مشروع جديد لك مباشرة من الإدارة.",
          entityType: "order",
          entityId: Number(orderRow.id),
          link: `/dashboard/freelancer/my-orders/${encodeURIComponent(String(orderRow.id))}`,
          priority: "high",
          metadata: { orderId: String(orderRow.id), source: "admin_direct_assignment" },
        },
        `freelancer_assigned_${String(orderRow.id)}`,
        client,
      ),
    );
  }
  if (!assignedFreelancerId && !shouldArchive && !skipFreelancerBroadcast && !isCustomerOrder) {
    await safeNotify(async () => {
      const freelancerIds = await notificationEventsService.getRoleUserIds(["freelancer"], client);
      await notificationEventsService.notifyUsers(
        {
          userIds: freelancerIds,
          recipientRole: "freelancer",
          actorUserId: Number(actorUserId),
          type: "order.created",
          title: "مشروع جديد متاح في الطلبات",
          message: "تم نشر مشروع جديد ويمكنك التقديم عليه.",
          entityType: "order",
          entityId: Number(orderRow.id),
          link: `/dashboard/freelancer/orders/${encodeURIComponent(String(orderRow.id))}`,
          priority: "medium",
          metadata: { orderId: String(orderRow.id), sourceType: sourceType },
          dedupeKey: `order_created_pool_${String(orderRow.id)}`,
        },
        client,
      );
    });
  }

  // Phase 6: automatic Priority Auction when REAL priced-bidding Order becomes Freelancer-visible.
  // Engines OFF → safe no-op. Idempotent; one auction lifetime per order.
  if (
    isBidding &&
    isPublished &&
    isOpenForPool &&
    !assignedFreelancerId &&
    orderStatus === ORDER_STATUSES.OPEN_FOR_BIDS
  ) {
    const priorityAuctionService = require("./marketplacePriorityAuctionService");
    await priorityAuctionService.maybeCreatePriorityAuctionOnPricedBiddingOpen({
      orderId: orderRow.id,
      actorUserId,
      client,
      orderRow,
    });
  }

  return { orderRow, customerLink };
}

async function createInternalOrder({ actorUserId, actorRole, payload, uploadedFiles = [], options = {} }) {
  const client = await pool.connect();
  // Objects uploaded inside this transaction; deleted again if it rolls back (no orphaned objects).
  const uploadedForRollback = [];
  let committed = false;
  try {
    await client.query("BEGIN");
    const created = await createInternalOrderInTransaction(client, {
      actorUserId,
      actorRole,
      payload,
      uploadedFiles,
      options,
      uploadedForRollback,
    });
    if (created.existingOrderId) {
      await client.query("COMMIT");
      return await getOrderById(created.existingOrderId);
    }
    const { orderRow, customerLink } = created;

    await client.query("COMMIT");
    committed = true;
    scheduleRealOrderTranslation(orderRow.id, orderRow.title, orderRow.description);
    const order = await getOrderById(orderRow.id);
    // The one-time claim link is returned ONCE to the creating Admin (only its hash is stored).
    if (order && customerLink && options.returnCustomerLink) {
      Object.defineProperty(order, "customerLink", { value: customerLink, enumerable: false });
    }
    return order;
  } catch (err) {
    await client.query("ROLLBACK");
    if (!committed) await discardUploadedObjects(uploadedForRollback);
    const institutionalStoredOrderId =
      options.institutionalStoredOrderId != null ? Number(options.institutionalStoredOrderId) : null;
    if (
      err &&
      err.code === "23505" &&
      Number.isInteger(institutionalStoredOrderId) &&
      institutionalStoredOrderId > 0
    ) {
      const { rows: existingInst } = await pool.query(
        `SELECT id FROM orders WHERE institutional_stored_order_id = $1 ORDER BY id ASC LIMIT 1`,
        [institutionalStoredOrderId],
      );
      if (existingInst[0]) {
        return await getOrderById(existingInst[0].id);
      }
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Per-attempt key sent by the Create Order form (letters, digits, ':', '_', '-'; 8–120 chars). */
function normalizeClientCreationKey(raw) {
  const key = String(raw ?? "").trim();
  return /^[A-Za-z0-9:_-]{8,120}$/.test(key) ? key : null;
}

async function createClientOrder({ clientUserId, payload, uploadedFiles = [] }) {
  const client = await pool.connect();
  // Objects uploaded inside this transaction; deleted again if it rolls back (no orphaned objects).
  const uploadedForRollback = [];
  let committed = false;
  try {
    await client.query("BEGIN");

    const { rows: roleRows } = await client.query(`SELECT id, role FROM users WHERE id = $1 LIMIT 1`, [Number(clientUserId)]);
    const u = roleRows[0];
    if (!u || u.role !== "client") {
      const err = new Error("Only client accounts can create client orders.");
      err.statusCode = 403;
      throw err;
    }

    // One creation attempt = one order: a resubmission of the same attempt (double click, retry after a
    // slow response, browser Back + resubmit) returns the existing order — before any file is uploaded.
    const creationKey = normalizeClientCreationKey(payload.creationKey);
    if (creationKey) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('client_order_creation:' || $2::text), $1::int)`,
        [Number(clientUserId), creationKey],
      );
      const { rows: existingRows } = await client.query(
        `SELECT id FROM orders WHERE created_by_user_id = $1 AND client_creation_key = $2 LIMIT 1`,
        [Number(clientUserId), creationKey],
      );
      if (existingRows[0]) {
        await client.query("COMMIT");
        committed = true;
        const existing = await getOrderById(existingRows[0].id);
        return { ...existing, idempotentReplay: true };
      }
    }

    const chainResult = await assertCategoryChain(
      {
        categoryId: payload.categoryId,
        subcategoryId: payload.subcategoryId || null,
        subSubcategoryId: payload.subSubcategoryId || null,
      },
      client,
    );

    const effectiveSubcategoryId =
      payload.subcategoryId || (chainResult && typeof chainResult === "object" ? chainResult.inferredSubcategoryId : null);

    // Smart Orders S2: client-visible catalog service + dynamic form.
    const serviceCatalogService = require("./serviceCatalogService");
    const clientUploadedFileNames = (Array.isArray(uploadedFiles) ? uploadedFiles : []).map(
      (f) => decodeMultipartOriginalName(f?.originalname) || f?.originalname || "",
    );
    let clientCatalogSvc = null;
    if (payload.serviceForm) {
      clientCatalogSvc = await serviceCatalogService.resolveServiceForOrder(client, {
        serviceForm: payload.serviceForm,
        audience: "client",
        categoryId: payload.categoryId,
      });
      serviceCatalogService.prevalidate(clientCatalogSvc, payload.serviceForm, clientUploadedFileNames);
    }

    let orderCode = String(payload.orderCode || "").trim();
    if (!orderCode) {
      orderCode = await generateUniqueOrderCode(client);
    }
    const { rowCount: codeExists } = await client.query(`SELECT 1 FROM orders WHERE order_code = $1`, [orderCode]);
    if (codeExists > 0) {
      const err = new Error("Order code already exists.");
      err.statusCode = 409;
      throw err;
    }

    const isFixed = payload.projectType === "fixed";
    const budget = isFixed ? Number(payload.budget) : null;
    const currencyCode = "JOD";
    const bidMin = !isFixed && payload.bidBudgetMin != null ? Number(payload.bidBudgetMin) : null;
    const bidMax = !isFixed && payload.bidBudgetMax != null ? Number(payload.bidBudgetMax) : null;

    const initialIsPublished = isFixed ? false : true;
    const initialIsOpenForPool = isFixed ? false : true;
    const initialPaymentRequired = isFixed ? true : false;
    const initialPaymentStatus = isFixed ? "pending" : "unpaid";
    const initialOrderStatus = isFixed ? ORDER_STATUSES.PENDING_PAYMENT : ORDER_STATUSES.OPEN_FOR_BIDS;

    const { rows } = await client.query(
      `INSERT INTO orders (
        order_code, title, description,
        category_id, subcategory_id,
        sub_subcategory_id,
        extra_category_ids,
        extra_category_details,
        project_type, budget, currency_code,
        bid_budget_min, bid_budget_max,
        duration_value, duration_unit,
        created_by_user_id, created_by_role, source_type,
        assigned_freelancer_id,
        received_at, started_at, due_at,
        is_published, is_open_for_pool,
        is_archived,
        payment_required, payment_status,
        order_status,
        client_creation_key
      ) VALUES (
        $1,$2,$3,
        $4,$5,
        $6,
        '{}'::bigint[],
        '{}'::jsonb,
        $7,$8,$9,
        $10,$11,
        $12,$13,
        $14,'client','client_created',
        NULL,
        NULL, NULL, NULL,
        $15, $16,
        FALSE,
        $17, $18,
        $19,
        $20
      )
      RETURNING *`,
      [
        orderCode,
        payload.title,
        payload.description,
        Number(payload.categoryId),
        effectiveSubcategoryId ? Number(effectiveSubcategoryId) : null,
        payload.subSubcategoryId ? Number(payload.subSubcategoryId) : null,
        payload.projectType,
        budget,
        currencyCode,
        isFixed ? null : bidMin,
        isFixed ? null : bidMax,
        Number(payload.durationValue),
        payload.durationUnit,
        Number(clientUserId),
        initialIsPublished,
        initialIsOpenForPool,
        initialPaymentRequired,
        initialPaymentStatus,
        initialOrderStatus,
        creationKey,
      ],
    );

    let orderRow = rows[0];
    if (clientCatalogSvc) {
      await serviceCatalogService.createSnapshotInTransaction(client, {
        orderId: orderRow.id,
        svc: clientCatalogSvc,
        serviceForm: payload.serviceForm,
        uploadedFileNames: clientUploadedFileNames,
        actorUserId: clientUserId,
      });
    }

    // Phase E3: client bidding Orders snapshot Admin rules (same as internal create).
    if (!isFixed) {
      const e3 = require("./marketplaceNormalOrderRulesService");
      if (await e3.normalOrderRulesSchemaReady(client)) {
        const rules = await e3.getNormalOrderRules(client);
        const snap = e3.buildOrderRulesSnapshotForCreate({
          payload,
          rules,
          projectType: payload.projectType,
          isBidding: true,
        });
        const { rows: e3Rows } = await client.query(
          `UPDATE orders
              SET application_bid_cost = $2,
                  target_applicant_count = $3,
                  application_deadline_at = $4::timestamptz,
                  deadline_incomplete_target_policy = $5,
                  e3_rules_version = $6,
                  e3_rules_snapshot = $7::jsonb,
                  updated_at = NOW()
            WHERE id = $1
            RETURNING *`,
          [
            orderRow.id,
            snap.applicationBidCost,
            snap.targetApplicantCount,
            snap.applicationDeadlineAt,
            snap.deadlineIncompleteTargetPolicy,
            snap.e3RulesVersion,
            JSON.stringify(snap.e3RulesSnapshot || {}),
          ],
        );
        if (e3Rows[0]) orderRow = e3Rows[0];
      }
    }

    await safeNotify(() =>
      notificationEventsService.notifyOrderOwner(
        {
          order: orderRow,
          actorUserId: Number(clientUserId),
          type: "order.created",
          title: "تم إنشاء الطلب",
          message: isFixed ? "تم إنشاء طلبك وبانتظار إتمام الدفع." : "تم إنشاء طلب مزايدة جديد وفتحه للمستقلين.",
          priority: "high",
          dedupeKey: `order_created_${String(orderRow.id)}`,
          metadata: { orderId: String(orderRow.id), projectType: payload.projectType },
        },
        client,
      ),
    );
    await upsertSkillsAndAttach({ orderId: orderRow.id, skills: payload.preferredSkills }, client);

    const files = Array.isArray(uploadedFiles) ? uploadedFiles : [];
    if (files.length) {
      const preparedFiles = await uploadFilesToCloudinary({
        orderId: orderRow.id,
        files,
        purpose: "brief",
      });
      uploadedForRollback.push(...preparedFiles);
      await attachFiles({ orderId: orderRow.id, actorUserId: clientUserId, files: preparedFiles }, client);
    }

    // Phase 6: automatic Priority Auction when client priced-bidding Order opens for Freelancers.
    if (!isFixed && initialOrderStatus === ORDER_STATUSES.OPEN_FOR_BIDS) {
      const priorityAuctionService = require("./marketplacePriorityAuctionService");
      await priorityAuctionService.maybeCreatePriorityAuctionOnPricedBiddingOpen({
        orderId: orderRow.id,
        actorUserId: clientUserId,
        client,
        orderRow,
      });
    }

    await client.query("COMMIT");
    committed = true;
    scheduleRealOrderTranslation(orderRow.id, orderRow.title, orderRow.description);
    if (!isFixed) {
      scheduleClientBiddingPoolFreelancerNotifications({
        orderId: orderRow.id,
        actorUserId: clientUserId,
      });
    }
    return await getOrderById(orderRow.id);
  } catch (err) {
    await client.query("ROLLBACK");
    if (!committed) await discardUploadedObjects(uploadedForRollback);
    throw err;
  } finally {
    client.release();
  }
}

async function purgeClientUnpaidFixedOrderDraft({ clientUserId, orderId }, clientMaybe) {
  const runner = clientMaybe || (await pool.connect());
  const ownsClient = !clientMaybe;
  try {
    if (ownsClient) await runner.query("BEGIN");
    const uid = Number(clientUserId);
    const oid = Number(orderId);
    const { rows } = await runner.query(
      `SELECT id, created_by_user_id, source_type, project_type, order_status, payment_status
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [oid],
    );
    const order = rows[0];
    if (!order) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }
    if (Number(order.created_by_user_id) !== uid || order.source_type !== "client_created") {
      const err = new Error("You cannot cancel this order payment.");
      err.statusCode = 403;
      throw err;
    }
    if (order.project_type !== "fixed") {
      const err = new Error("This order does not use fixed checkout.");
      err.statusCode = 409;
      throw err;
    }
    if (String(order.payment_status || "") === "paid") {
      const err = new Error("Order payment is already completed.");
      err.statusCode = 409;
      throw err;
    }
    if (String(order.order_status || "") !== ORDER_STATUSES.PENDING_PAYMENT) {
      const err = new Error("Order is not in pending payment state.");
      err.statusCode = 409;
      throw err;
    }

    const { rows: fileRows } = await runner.query(`SELECT file_path, public_id, storage_provider, storage_bucket, storage_key FROM order_files WHERE order_id = $1`, [oid]);
    await runner.query(`DELETE FROM order_claims WHERE order_id = $1`, [oid]);
    await runner.query(`DELETE FROM order_freelancer_bids WHERE order_id = $1`, [oid]);
    await runner.query(`DELETE FROM client_order_payments WHERE order_id = $1`, [oid]);
    await runner.query(`DELETE FROM order_skills WHERE order_id = $1`, [oid]);
    await runner.query(`DELETE FROM order_files WHERE order_id = $1`, [oid]);
    await runner.query(`DELETE FROM orders WHERE id = $1`, [oid]);

    if (ownsClient) await runner.query("COMMIT");

    for (const f of fileRows || []) {
      // eslint-disable-next-line no-await-in-loop
      await removeStoredObject(f);
      if (f.storage_provider && f.storage_provider !== fileStorage.PROVIDERS.LOCAL) continue;
      const rel = String(f.file_path || "").replace(/^\/+/, "");
      if (!rel) continue;
      const abs = path.join(baseUploadsDir, "..", rel);
      try {
        // Best-effort cleanup; DB deletion is authoritative.
        // eslint-disable-next-line no-await-in-loop
        await fsp.unlink(abs);
      } catch {
        // ignore
      }
    }
    try {
      await fsp.rm(path.join(baseUploadsDir, "..", String(oid)), { recursive: true, force: true });
    } catch {
      // ignore
    }
    return { removed: true };
  } catch (err) {
    if (ownsClient) await runner.query("ROLLBACK");
    throw err;
  } finally {
    if (ownsClient) runner.release();
  }
}

async function listAdminInternalOrders({ limit = 50, offset = 0, customerMode = null, channel = null } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  const orderCustomerService = require("./orderCustomerService");
  const where = [`source_type IN ('admin_created','super_admin_created')`];
  const params = [];
  const mode = String(customerMode || "").trim();
  if (mode === "internal") where.push(`customer_mode IS NULL`);
  else if (mode === "any_customer") where.push(`customer_mode IS NOT NULL`);
  else if (orderCustomerService.CUSTOMER_MODES.includes(mode)) {
    params.push(mode);
    where.push(`customer_mode = $${params.length}`);
  }
  const ch = String(channel || "").trim();
  if (orderCustomerService.ORDER_CHANNELS.includes(ch)) {
    params.push(ch);
    where.push(`order_channel = $${params.length}`);
  }
  params.push(lim, off);
  const { rows } = await pool.query(
    `SELECT id
     FROM orders
     WHERE ${where.join(" AND ")}
     ORDER BY id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const out = await getOrdersByIds(rows.map((r) => r.id));
  // Admin-only customer badges (mode / channel / activation) - one batched query.
  const summaries = await orderCustomerService.loadAdminListCustomerSummaries(out.map((o) => o.id));
  for (const o of out) o.customerSummary = summaries.get(String(o.id)) || null;
  return out;
}

/**
 * Client "my orders" list: avoid N×getOrderById (many round-trips per row → slow / client timeout).
 * Keeps the same response shape as getOrderById for UI compatibility.
 */
async function listClientOrders({ clientUserId, limit = 50, offset = 0 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  const uid = Number(clientUserId);
  if (!Number.isInteger(uid) || uid < 1) return [];

  const { rows: orderRows } = await pool.query(
    `SELECT *
     FROM orders
     WHERE (created_by_user_id = $1 AND source_type = 'client_created')
        OR customer_user_id = $1
     ORDER BY id DESC
     LIMIT $2 OFFSET $3`,
    [uid, lim, off],
  );
  if (!orderRows.length) return [];

  const orderIds = orderRows.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);

  const [{ rows: skillRowsAll }, { rows: fileRowsAll }] = await Promise.all([
    pool.query(
      `SELECT os.order_id, s.id, s.name
       FROM order_skills os
       JOIN skills s ON s.id = os.skill_id
       WHERE os.order_id = ANY($1::bigint[])
       ORDER BY os.order_id, s.name ASC`,
      [orderIds],
    ),
    pool.query(
      `SELECT id, order_id, file_path, file_url, secure_url, public_id, original_name, mime_type, size_bytes, uploaded_at, purpose, source_missing_at
       FROM order_files
       WHERE order_id = ANY($1::bigint[])
       ORDER BY order_id, id ASC`,
      [orderIds],
    ),
  ]);

  // Bids held (or rejected) by moderation are never shown to, or counted for, the client.
  const accountRestrictions = require("./freelancerAccountRestrictionsService");
  const bidModerationFilter = (await accountRestrictions.schemaReady())
    ? ` AND ${accountRestrictions.clientVisibleBidModerationSql("b")}`
    : "";

  const { rows: bidUserRowsAll } = await pool.query(
    `SELECT b.id, b.order_id, b.amount, b.status, b.created_at,
            u.id AS user_id, u.first_name, u.father_name, u.family_name, u.email
     FROM order_freelancer_bids b
     JOIN users u ON u.id = b.freelancer_user_id
     WHERE b.order_id = ANY($1::bigint[])${bidModerationFilter}
     ORDER BY b.order_id, b.created_at DESC, b.id DESC`,
    [orderIds],
  );

  const skillsByOrder = new Map();
  for (const sr of skillRowsAll) {
    const oid = String(sr.order_id);
    if (!skillsByOrder.has(oid)) skillsByOrder.set(oid, []);
    skillsByOrder.get(oid).push({ id: String(sr.id), name: sr.name });
  }

  const filesByOrder = new Map();
  for (const fr of fileRowsAll) {
    const oid = String(fr.order_id);
    if (!filesByOrder.has(oid)) filesByOrder.set(oid, []);
    filesByOrder.get(oid).push({
      id: String(fr.id),
      orderId: oid,
      fileUrl: fr.secure_url || fr.file_url,
      secureUrl: fr.secure_url || null,
      publicId: fr.public_id || null,
      originalName: decodeMultipartOriginalName(fr.original_name) || fr.original_name,
      mimeType: fr.mime_type,
      sizeBytes: Number(fr.size_bytes),
      uploadedAt: fr.uploaded_at,
      purpose: fr.purpose || "brief",
      unavailable: fr.source_missing_at != null,
    });
  }

  const bidUsersByOrder = new Map();
  for (const br of bidUserRowsAll) {
    const oid = String(br.order_id);
    if (!bidUsersByOrder.has(oid)) bidUsersByOrder.set(oid, []);
    bidUsersByOrder.get(oid).push({
      bidId: String(br.id),
      amount: Number(br.amount),
      status: br.status,
      createdAt: br.created_at,
      user: {
        id: String(br.user_id),
        firstName: br.first_name || "",
        fatherName: br.father_name || "",
        familyName: br.family_name || "",
        email: br.email || "",
      },
    });
  }

  const bases = orderRows.map((row) => mapOrderBase(row)).filter(Boolean);
  const primaryCatIds = new Set();
  const primarySubIds = new Set();
  const primarySsIds = new Set();
  const extraCatIdsAll = new Set();
  const extraSsIdsAll = new Set();

  for (const b of bases) {
    const c = Number(b.categoryId);
    if (Number.isInteger(c) && c > 0) primaryCatIds.add(c);
    const sc = b.subcategoryId ? Number(b.subcategoryId) : null;
    if (Number.isInteger(sc) && sc > 0) primarySubIds.add(sc);
    const ss = b.subSubcategoryId ? Number(b.subSubcategoryId) : null;
    if (Number.isInteger(ss) && ss > 0) primarySsIds.add(ss);

    const extraCatIds = Array.isArray(b.extraCategoryIds) ? b.extraCategoryIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0) : [];
    const extraDetails = b.extraCategoryDetails && typeof b.extraCategoryDetails === "object" ? b.extraCategoryDetails : {};
    for (const cid of extraCatIds) {
      extraCatIdsAll.add(cid);
      const raw = extraDetails[String(cid)];
      const ssId = raw ? Number(raw) : null;
      if (Number.isInteger(ssId) && ssId > 0) extraSsIdsAll.add(ssId);
    }
  }

  const catIdList = [...new Set([...primaryCatIds, ...extraCatIdsAll])];
  const subIdList = [...primarySubIds];
  const ssIdList = [...new Set([...primarySsIds, ...extraSsIdsAll])];

  const queries = [];
  if (catIdList.length) {
    queries.push(pool.query(`SELECT id, slug, name, name_en FROM categories WHERE id = ANY($1::bigint[])`, [catIdList]));
  } else {
    queries.push(Promise.resolve({ rows: [] }));
  }
  if (subIdList.length) {
    queries.push(pool.query(`SELECT id, slug, name, name_en, category_id FROM subcategories WHERE id = ANY($1::bigint[])`, [subIdList]));
  } else {
    queries.push(Promise.resolve({ rows: [] }));
  }
  if (ssIdList.length) {
    queries.push(
      pool.query(`SELECT id, slug, name, name_en, subcategory_id FROM sub_subcategories WHERE id = ANY($1::bigint[])`, [ssIdList]),
    );
  } else {
    queries.push(Promise.resolve({ rows: [] }));
  }

  const [{ rows: catRows }, { rows: subRows }, { rows: ssRows }] = await Promise.all(queries);
  const catById = new Map(catRows.map((r) => [Number(r.id), r]));
  const subById = new Map(subRows.map((r) => [Number(r.id), r]));
  const ssById = new Map(ssRows.map((r) => [Number(r.id), r]));

  const out = [];
  for (const row of orderRows) {
    const base = mapOrderBase(row);
    if (!base) continue;

    const cRow = catById.get(Number(base.categoryId));
    const category = cRow ? { id: String(cRow.id), slug: cRow.slug, name: cRow.name, name_en: cRow.name_en || null } : null;

    let subcategory = null;
    if (base.subcategoryId) {
      const sRow = subById.get(Number(base.subcategoryId));
      if (sRow) {
        subcategory = {
          id: String(sRow.id),
          slug: sRow.slug,
          name: sRow.name,
        name_en: sRow.name_en || null,
          categoryId: String(sRow.category_id),
        };
      }
    }

    let subSubcategory = null;
    if (base.subSubcategoryId) {
      const ssRow = ssById.get(Number(base.subSubcategoryId));
      if (ssRow) {
        subSubcategory = {
          id: String(ssRow.id),
          slug: ssRow.slug,
          name: ssRow.name,
        name_en: ssRow.name_en || null,
          subcategoryId: String(ssRow.subcategory_id),
        };
      }
    }

    const extraCategories = [];
    const extraCatIds = Array.isArray(base.extraCategoryIds) ? base.extraCategoryIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0) : [];
    const extraDetails = base.extraCategoryDetails && typeof base.extraCategoryDetails === "object" ? base.extraCategoryDetails : {};
    for (const cid of extraCatIds) {
      const cR = catById.get(cid);
      const raw = extraDetails[String(cid)];
      const ssId = raw ? Number(raw) : null;
      const ssR = ssId && Number.isInteger(ssId) ? ssById.get(ssId) : null;
      extraCategories.push({
        category: cR ? { id: String(cR.id), slug: cR.slug, name: cR.name, name_en: cR.name_en || null } : { id: String(cid), slug: null, name: String(cid) },
        subSubcategory: ssR
          ? { id: String(ssR.id), slug: ssR.slug, name: ssR.name, name_en: ssR.name_en || null, subcategoryId: String(ssR.subcategory_id) }
          : null,
      });
    }

    const oid = String(base.id);
    out.push({
      ...base,
      category,
      subcategory,
      subSubcategory,
      extraCategories,
      preferredSkills: skillsByOrder.get(oid) || [],
      files: filesByOrder.get(oid) || [],
      bidUsers: bidUsersByOrder.get(oid) || [],
    });
  }

  const { rows: bidRows } = await pool.query(
    `SELECT order_id, COUNT(*)::int AS c
     FROM order_freelancer_bids b
     WHERE order_id = ANY($1::bigint[])${bidModerationFilter}
     GROUP BY order_id`,
    [orderIds],
  );
  const bidCountByOrder = new Map(bidRows.map((br) => [String(br.order_id), Number(br.c)]));
  for (const o of out) {
    o.bidsCount = bidCountByOrder.has(String(o.id)) ? bidCountByOrder.get(String(o.id)) : 0;
  }

  // Smart Orders S2: immutable service snapshots for the page (one batched query).
  const snapshots = await require("./serviceCatalogService").getOrderFormSnapshotsMap(orderIds);
  for (const o of out) o.serviceForm = snapshots.get(String(o.id)) || null;
  // Smart Orders S3: latest customer quote for managed orders (one batched query).
  const managedIds = out.filter((o) => o.sourceType !== "client_created").map((o) => o.id);
  const commercial = require("./orderCommercialService");
  const [quotes, authorized] = managedIds.length
    ? await Promise.all([commercial.loadCustomerQuotesMap(managedIds), commercial.loadWorkAuthorizedOrderIds(managedIds)])
    : [new Map(), new Set()];
  for (const o of out) {
    if (o.sourceType === "client_created") continue;
    o.customerQuote = quotes.get(String(o.id)) || null;
    o.workAuthorized = authorized.has(String(o.id));
  }

  // Smart Orders S1: Admin-managed orders linked to this customer use the read-only projection.
  const orderCustomerService = require("./orderCustomerService");
  const rowById = new Map(orderRows.map((r) => [String(r.id), r]));
  return out.map((o) =>
    o.sourceType === "client_created"
      ? sanitizeOrderForClient(o)
      : orderCustomerService.projectManagedOrderForCustomer(o, rowById.get(String(o.id))),
  );
}

/** Default page size for open pool (`GET /orders/pool`). */
const POOL_LIST_DEFAULT_LIMIT = 8;

const POOL_ORDER_APPLICANTS_COUNT_SQL = `(
  SELECT COUNT(DISTINCT z.freelancer_user_id)::int
  FROM (
    SELECT freelancer_user_id FROM order_claims WHERE order_id = o.id AND freelancer_user_id IS NOT NULL
    UNION ALL
    SELECT freelancer_user_id FROM order_freelancer_bids WHERE order_id = o.id AND freelancer_user_id IS NOT NULL
  ) z
)`;

const POOL_ORDER_FILES_COUNT_SQL = `(SELECT COUNT(*)::int FROM order_files f WHERE f.order_id = o.id AND f.purpose = 'brief')`;

function parsePageLimitOffset({ page, limit, offset, defaultLimit = 12, maxLimit = 200 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || defaultLimit, 1), maxLimit);
  const off = Number.isFinite(Number(offset)) ? Math.max(Number(offset), 0) : Math.max(((Number(page) || 1) - 1) * lim, 0);
  const currentPage = Math.floor(off / lim) + 1;
  return { limit: lim, offset: off, page: currentPage };
}

function mapListOrderRow(row) {
  const base = mapOrderBase(row);
  if (!base) return null;
  const category = row.category_id
    ? {
        id: String(row.category_id),
        slug: row.category_slug || null,
        name: row.category_name || null,
        name_en: row.category_name_en || null,
      }
    : null;
  const subSubcategory = row.sub_subcategory_id
    ? {
        id: String(row.sub_subcategory_id),
        slug: row.sub_subcategory_slug || null,
        name: row.sub_subcategory_name || null,
        name_en: row.sub_subcategory_name_en || null,
        subcategoryId: row.sub_subcategory_parent_id ? String(row.sub_subcategory_parent_id) : null,
      }
    : null;

  const out = {
    ...base,
    category,
    subSubcategory,
    filesCount: Number(row.files_count || 0),
    applicantsCount: Number(row.applicants_count || 0),
    files: [],
  };
  if (row.my_claim_id) {
    out.myClaim = { id: String(row.my_claim_id), status: row.my_claim_status };
  }
  if (row.my_bid_id) {
    out.myBid = { id: String(row.my_bid_id), amount: Number(row.my_bid_amount), status: row.my_bid_status };
  }
  return out;
}

function buildOrderByClause(sort, alias) {
  const key = String(sort || "newest").trim().toLowerCase();
  if (key === "oldest") return `${alias}.created_at ASC, ${alias}.id ASC`;
  if (key === "price_high") return `COALESCE(${alias}.budget, 0) DESC, ${alias}.created_at DESC, ${alias}.id DESC`;
  if (key === "price_low") return `COALESCE(${alias}.budget, 0) ASC, ${alias}.created_at DESC, ${alias}.id DESC`;
  return `${alias}.created_at DESC, ${alias}.id DESC`;
}

function parseIdCsv(input) {
  const s = String(input || "").trim();
  if (!s) return [];
  return [...new Set(s.split(",").map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))];
}

function mergeCategoryIds(categoryId, categoryIds) {
  const ids = parseIdCsv(categoryIds);
  const single = Number(categoryId);
  if (Number.isInteger(single) && single > 0 && !ids.includes(single)) ids.push(single);
  return ids;
}

function appendCategoryOrSubSubFilter(where, params, catIds, subSubIds, alias = "o") {
  if (!catIds.length && !subSubIds.length) return;
  const parts = [];
  if (catIds.length) {
    params.push(catIds);
    parts.push(`${alias}.category_id = ANY($${params.length}::int[])`);
  }
  if (subSubIds.length) {
    params.push(subSubIds);
    parts.push(`${alias}.sub_subcategory_id = ANY($${params.length}::int[])`);
  }
  where.push(parts.length === 1 ? parts[0] : `(${parts.join(" OR ")})`);
}

async function listPoolOrders({
  page = 1,
  limit = POOL_LIST_DEFAULT_LIMIT,
  offset = null,
  status = null,
  projectType = null,
  categoryId = null,
  categoryIds = "",
  subSubCategoryIds = "",
  sort = "newest",
  q = "",
  viewerUserId = null,
  viewerRole = null,
} = {}) {
  const pg = parsePageLimitOffset({ page, limit, offset, defaultLimit: POOL_LIST_DEFAULT_LIMIT });
  const trainingPoolList = require("./trainingPoolList");
  const { hydrateMergedPoolOrders } = require("./hydrateMergedPool");
  const merged = await trainingPoolList.tryMergedPoolMeta({
    viewerUserId,
    viewerRole,
    page,
    limit: pg.limit,
    offset: pg.offset,
    status,
    projectType,
    categoryId,
    categoryIds,
    subSubCategoryIds,
    sort,
    q,
  });
  if (merged) {
    const orders = await hydrateMergedPoolOrders(merged.idOrder, mapListOrderRow, { freelancerUserId: null });
    return {
      orders,
      pagination: {
        page: merged.page,
        limit: merged.limit,
        total: merged.total,
        totalPages: Math.max(1, Math.ceil(merged.total / merged.limit)),
      },
    };
  }
  const params = [];
  const where = [
    `o.is_published = TRUE`,
    `o.is_open_for_pool = TRUE`,
    `o.assigned_freelancer_id IS NULL`,
    `o.order_status IN ('published', 'open_for_freelancers', 'open_for_bids')`,
    `o.source_type IN ('admin_created','super_admin_created','client_created')`,
    `COALESCE(o.visibility_scope, 'public') = 'public'`,
  ];
  if (status && ["published", "open_for_freelancers", "open_for_bids"].includes(String(status))) {
    params.push(String(status));
    where.push(`o.order_status = $${params.length}`);
  }
  if (projectType) {
    const pt = String(projectType);
    if (pt === "bidding") {
      where.push(
        `(o.project_type = 'bidding' AND o.bid_budget_min IS NOT NULL AND o.bid_budget_max IS NOT NULL AND o.bid_budget_min > 0 AND o.bid_budget_max >= o.bid_budget_min)`,
      );
    } else {
      params.push(pt);
      where.push(`o.project_type = $${params.length}`);
    }
  }
  const catIds = mergeCategoryIds(categoryId, categoryIds);
  const subSubIds = parseIdCsv(subSubCategoryIds);
  appendCategoryOrSubSubFilter(where, params, catIds, subSubIds);
  if (String(q || "").trim()) {
    params.push(`%${String(q).trim()}%`);
    where.push(`(o.order_code ILIKE $${params.length} OR o.title ILIKE $${params.length})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const orderBySql = buildOrderByClause(sort, "o");

  const countSql = `SELECT COUNT(*)::int AS total FROM orders o ${whereSql}`;
  const listSql = `
    SELECT
      o.*,
      c.slug AS category_slug,
      c.name AS category_name,
      c.name_en AS category_name_en,
      ss.slug AS sub_subcategory_slug,
      ss.name AS sub_subcategory_name,
      ss.name_en AS sub_subcategory_name_en,
      ss.subcategory_id AS sub_subcategory_parent_id,
      COALESCE(${POOL_ORDER_FILES_COUNT_SQL}, 0)::int AS files_count,
      COALESCE(${POOL_ORDER_APPLICANTS_COUNT_SQL}, 0)::int AS applicants_count
    FROM orders o
    LEFT JOIN categories c ON c.id = o.category_id
    LEFT JOIN sub_subcategories ss ON ss.id = o.sub_subcategory_id
    ${whereSql}
    ORDER BY ${orderBySql}
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
  `;
  const listParams = [...params, pg.limit, pg.offset];

  const [{ rows: countRows }, { rows }] = await Promise.all([pool.query(countSql, params), pool.query(listSql, listParams)]);
  const total = Number(countRows[0]?.total || 0);
  const orders = rows.map(mapListOrderRow).filter(Boolean);
  return {
    orders,
    pagination: {
      page: pg.page,
      limit: pg.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / pg.limit)),
    },
  };
}

async function getMyOrderClaim({ orderId, freelancerUserId }, clientMaybe) {
  if (!freelancerUserId) return null;
  const runner = clientMaybe || pool;
  const { rows } = await runner.query(
    `SELECT id, status
     FROM order_claims
     WHERE order_id = $1
       AND freelancer_user_id = $2
     LIMIT 1`,
    [Number(orderId), Number(freelancerUserId)],
  );
  if (!rows[0]) return null;
  return { id: String(rows[0].id), status: rows[0].status };
}

async function getMyOrderBid({ orderId, freelancerUserId }, clientMaybe) {
  if (!freelancerUserId) return null;
  const runner = clientMaybe || pool;
  try {
    const { rows } = await runner.query(
      `SELECT id, amount, status, moderation_status
       FROM order_freelancer_bids
       WHERE order_id = $1
         AND freelancer_user_id = $2
       LIMIT 1`,
      [Number(orderId), Number(freelancerUserId)],
    );
    if (!rows[0]) return null;
    return {
      id: String(rows[0].id),
      amount: Number(rows[0].amount),
      status: rows[0].status,
      moderationStatus: rows[0].moderation_status || "published",
      underReview: String(rows[0].moderation_status || "") === "held",
    };
  } catch (err) {
    if (err?.code !== "42703") throw err;
    const { rows } = await runner.query(
      `SELECT id, amount, status
       FROM order_freelancer_bids
       WHERE order_id = $1
         AND freelancer_user_id = $2
       LIMIT 1`,
      [Number(orderId), Number(freelancerUserId)],
    );
    if (!rows[0]) return null;
    return { id: String(rows[0].id), amount: Number(rows[0].amount), status: rows[0].status };
  }
}

async function listPoolOrdersForFreelancer({
  freelancerUserId,
  viewerRole = "freelancer",
  page = 1,
  limit = POOL_LIST_DEFAULT_LIMIT,
  offset = null,
  status = null,
  projectType = null,
  categoryId = null,
  categoryIds = "",
  subSubCategoryIds = "",
  sort = "newest",
  q = "",
} = {}) {
  const { perfStart } = require("../utils/perfLog");
  const totalTimer = perfStart("pool_list_freelancer", "listPoolOrdersForFreelancer");
  const uid = Number(freelancerUserId);
  if (!Number.isInteger(uid) || uid < 1) {
    totalTimer.end({ skipped: true });
    return {
      orders: [],
      pagination: { page: 1, limit: Number(limit) || POOL_LIST_DEFAULT_LIMIT, total: 0, totalPages: 1 },
    };
  }
  const bootstrapTimer = perfStart("pool_list_freelancer", "bootstrap_subscription");
  await subscriptionsService.maybeEnsureFreelancerDefaultFreePlan(uid);
  bootstrapTimer.end({ userId: uid });
  const planOrderValueEligibility = require("./planOrderValueEligibility");
  const pg = parsePageLimitOffset({ page, limit, offset, defaultLimit: POOL_LIST_DEFAULT_LIMIT });
  const trainingPoolList = require("./trainingPoolList");
  const { hydrateMergedPoolOrders } = require("./hydrateMergedPool");
  const metaTimer = perfStart("pool_list_freelancer", "training_pool_meta");
  const merged = await trainingPoolList.tryMergedPoolMeta({
    viewerUserId: uid,
    viewerRole,
    page,
    limit: pg.limit,
    offset: pg.offset,
    status,
    projectType,
    categoryId,
    categoryIds,
    subSubCategoryIds,
    sort,
    q,
    includeRealOrders: true,
  });
  metaTimer.end({ userId: uid, merged: Boolean(merged) });
  if (merged) {
    const hydrateTimer = perfStart("pool_list_freelancer", "hydrate_merged_pool");
    const mapped = await hydrateMergedPoolOrders(merged.idOrder, mapListOrderRow, { freelancerUserId: uid });
    hydrateTimer.end({ userId: uid, count: mapped.length });
    const enrichTimer = perfStart("pool_list_freelancer", "plan_eligibility_enrichment");
    const orders = await planOrderValueEligibility.enrichFreelancerPoolOrdersPlanEligibility(mapped, uid);
    enrichTimer.end({ userId: uid, count: orders.length });
    totalTimer.end({ userId: uid, path: "merged", orderCount: orders.length });
    return {
      orders,
      pagination: {
        page: merged.page,
        limit: merged.limit,
        total: merged.total,
        totalPages: Math.max(1, Math.ceil(merged.total / merged.limit)),
      },
    };
  }

  const filterParams = [];
  const whereBase = [
    `o.is_published = TRUE`,
    `o.is_open_for_pool = TRUE`,
    `o.assigned_freelancer_id IS NULL`,
    `o.order_status IN ('published', 'open_for_freelancers', 'open_for_bids')`,
    `o.source_type IN ('admin_created','super_admin_created','client_created')`,
    `COALESCE(o.visibility_scope, 'public') = 'public'`,
  ];
  const whereCount = [...whereBase];
  const whereList = [...whereBase];
  const addFilter = (sqlExprCount, sqlExprList, value) => {
    filterParams.push(value);
    const idx = filterParams.length;
    whereCount.push(sqlExprCount(idx));
    whereList.push(sqlExprList(idx + 1)); // +1 because $1 is freelancer id in list query joins
  };
  if (status && ["published", "open_for_freelancers", "open_for_bids"].includes(String(status))) {
    addFilter((i) => `o.order_status = $${i}`, (i) => `o.order_status = $${i}`, String(status));
  }
  if (projectType) {
    const pt = String(projectType);
    if (pt === "bidding") {
      whereCount.push(
        `(o.project_type = 'bidding' AND o.bid_budget_min IS NOT NULL AND o.bid_budget_max IS NOT NULL AND o.bid_budget_min > 0 AND o.bid_budget_max >= o.bid_budget_min)`,
      );
      whereList.push(
        `(o.project_type = 'bidding' AND o.bid_budget_min IS NOT NULL AND o.bid_budget_max IS NOT NULL AND o.bid_budget_min > 0 AND o.bid_budget_max >= o.bid_budget_min)`,
      );
    } else {
      addFilter((i) => `o.project_type = $${i}`, (i) => `o.project_type = $${i}`, pt);
    }
  }
  const catIds = mergeCategoryIds(categoryId, categoryIds);
  const subSubIds = parseIdCsv(subSubCategoryIds);
  if (catIds.length || subSubIds.length) {
    const countParts = [];
    const listParts = [];
    if (catIds.length) {
      filterParams.push(catIds);
      const idx = filterParams.length;
      countParts.push(`o.category_id = ANY($${idx}::int[])`);
      listParts.push(`o.category_id = ANY($${idx + 1}::int[])`);
    }
    if (subSubIds.length) {
      filterParams.push(subSubIds);
      const idx = filterParams.length;
      countParts.push(`o.sub_subcategory_id = ANY($${idx}::int[])`);
      listParts.push(`o.sub_subcategory_id = ANY($${idx + 1}::int[])`);
    }
    const countExpr = countParts.length === 1 ? countParts[0] : `(${countParts.join(" OR ")})`;
    const listExpr = listParts.length === 1 ? listParts[0] : `(${listParts.join(" OR ")})`;
    whereCount.push(countExpr);
    whereList.push(listExpr);
  }
  if (String(q || "").trim()) {
    const v = `%${String(q).trim()}%`;
    addFilter((i) => `(o.order_code ILIKE $${i} OR o.title ILIKE $${i})`, (i) => `(o.order_code ILIKE $${i} OR o.title ILIKE $${i})`, v);
  }
  const whereSqlCount = whereCount.length ? `WHERE ${whereCount.join(" AND ")}` : "";
  const whereSqlList = whereList.length ? `WHERE ${whereList.join(" AND ")}` : "";
  const orderBySql = buildOrderByClause(sort, "o");

  const countSql = `SELECT COUNT(*)::int AS total FROM orders o ${whereSqlCount}`;
  const listSql = `
    SELECT
      o.*,
      c.slug AS category_slug,
      c.name AS category_name,
      c.name_en AS category_name_en,
      ss.slug AS sub_subcategory_slug,
      ss.name AS sub_subcategory_name,
      ss.name_en AS sub_subcategory_name_en,
      ss.subcategory_id AS sub_subcategory_parent_id,
      COALESCE(${POOL_ORDER_FILES_COUNT_SQL}, 0)::int AS files_count,
      COALESCE(${POOL_ORDER_APPLICANTS_COUNT_SQL}, 0)::int AS applicants_count,
      oc.id AS my_claim_id,
      oc.status AS my_claim_status,
      mb.id AS my_bid_id,
      mb.amount AS my_bid_amount,
      mb.status AS my_bid_status
    FROM orders o
    LEFT JOIN categories c ON c.id = o.category_id
    LEFT JOIN sub_subcategories ss ON ss.id = o.sub_subcategory_id
    LEFT JOIN order_claims oc
      ON oc.order_id = o.id
     AND oc.freelancer_user_id = $1
     AND o.project_type <> 'fixed'
    LEFT JOIN order_freelancer_bids mb
      ON mb.order_id = o.id
     AND mb.freelancer_user_id = $1
    ${whereSqlList}
    ORDER BY ${orderBySql}
    LIMIT $${filterParams.length + 2} OFFSET $${filterParams.length + 3}
  `;
  const listParams = [uid, ...filterParams, pg.limit, pg.offset];
  const [{ rows: countRows }, { rows }] = await Promise.all([
    pool.query(countSql, filterParams),
    pool.query(listSql, listParams),
  ]);
  const total = Number(countRows[0]?.total || 0);
  const mapped = rows.map(mapListOrderRow).filter(Boolean);
  const enrichTimer = perfStart("pool_list_freelancer", "plan_eligibility_enrichment");
  const orders = await planOrderValueEligibility.enrichFreelancerPoolOrdersPlanEligibility(mapped, uid);
  enrichTimer.end({ userId: uid, count: orders.length });
  totalTimer.end({ userId: uid, path: "real_only", orderCount: orders.length });
  return {
    orders,
    pagination: {
      page: pg.page,
      limit: pg.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / pg.limit)),
    },
  };
}

async function listFreelancerAssignedOrders({
  freelancerUserId,
  page = 1,
  limit = 12,
  offset = null,
  status = "all",
  projectType = null,
  categoryId = null,
  subSubCategoryIds = "",
  sort = "newest",
  q = "",
} = {}) {
  const { perfStart } = require("../utils/perfLog");
  const totalTimer = perfStart("freelancer_my_orders", "listFreelancerAssignedOrders");
  const uid = Number(freelancerUserId);
  if (!Number.isInteger(uid) || uid < 1) {
    totalTimer.end({ skipped: true });
    return {
      orders: [],
      pagination: { page: 1, limit: Number(limit) || 12, total: 0, totalPages: 1 },
      counts: {
        all: 0,
        waitingApproval: 0,
        revisionRequired: 0,
        assigned: 0,
        inProgress: 0,
        waitingClientApproval: 0,
        completed: 0,
        canceled: 0,
      },
    };
  }
  const pg = parsePageLimitOffset({ page, limit, offset, defaultLimit: 12 });
  const normalizedStatus = String(status || "all");

  const where = [];
  const params = [uid];
  if (projectType) {
    params.push(String(projectType));
    where.push(`b.project_type = $${params.length}`);
  }
  if (categoryId) {
    params.push(Number(categoryId));
    where.push(`b.category_id = $${params.length}`);
  }
  const subSubIds = parseIdCsv(subSubCategoryIds);
  if (subSubIds.length) {
    params.push(subSubIds);
    where.push(`b.sub_subcategory_id = ANY($${params.length}::int[])`);
  }
  if (String(q || "").trim()) {
    params.push(`%${String(q).trim()}%`);
    where.push(`(b.order_code ILIKE $${params.length} OR b.title ILIKE $${params.length})`);
  }
  if (normalizedStatus === "revision_required") where.push(`b.client_revision_note IS NOT NULL AND b.order_status IN ('in_progress','ready_for_work','pending_client_review')`);
  if (normalizedStatus === "assigned") where.push(`b.order_status = 'assigned'`);
  if (normalizedStatus === "in_progress") where.push(`b.order_status IN ('in_progress','ready_for_work')`);
  if (normalizedStatus === "pending_client_review") where.push(`b.order_status = 'pending_client_review'`);
  if (normalizedStatus === "completed") where.push(`b.order_status = 'completed'`);
  if (normalizedStatus === "cancelled") where.push(`b.order_status = 'cancelled'`);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const orderBySql = buildOrderByClause(sort, "b");

  const baseCte = `
    WITH base AS (
      SELECT o.* FROM orders o WHERE o.assigned_freelancer_id = $1
      UNION
      SELECT o.* FROM orders o
      WHERE o.accepted_freelancer_id = $1
        AND (o.assigned_freelancer_id IS NULL OR o.assigned_freelancer_id <> $1)
    )
  `;

  const countSql = `${baseCte} SELECT COUNT(*)::int AS total FROM base b ${whereSql}`;
  const rowsSql = `
    ${baseCte}
    SELECT
      b.*,
      c.slug AS category_slug,
      c.name AS category_name,
      c.name_en AS category_name_en,
      ss.slug AS sub_subcategory_slug,
      ss.name AS sub_subcategory_name,
      ss.name_en AS sub_subcategory_name_en,
      ss.subcategory_id AS sub_subcategory_parent_id,
      0::int AS applicants_count,
      COUNT(*) OVER()::int AS __filter_total
    FROM base b
    LEFT JOIN categories c ON c.id = b.category_id
    LEFT JOIN sub_subcategories ss ON ss.id = b.sub_subcategory_id
    ${whereSql}
    ORDER BY ${orderBySql}
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
  `;
  const countsSql = `
    ${baseCte}
    SELECT
      COUNT(*)::int AS all_count,
      0::int AS waiting_approval_count,
      SUM(CASE WHEN b.client_revision_note IS NOT NULL AND b.order_status IN ('in_progress','ready_for_work','pending_client_review') THEN 1 ELSE 0 END)::int AS revision_required_count,
      SUM(CASE WHEN b.order_status = 'assigned' THEN 1 ELSE 0 END)::int AS assigned_count,
      SUM(CASE WHEN b.order_status IN ('in_progress','ready_for_work') THEN 1 ELSE 0 END)::int AS in_progress_count,
      SUM(CASE WHEN b.order_status = 'pending_client_review' THEN 1 ELSE 0 END)::int AS waiting_client_approval_count,
      SUM(CASE WHEN b.order_status = 'completed' THEN 1 ELSE 0 END)::int AS completed_count,
      SUM(CASE WHEN b.order_status = 'cancelled' THEN 1 ELSE 0 END)::int AS canceled_count
    FROM base b
  `;

  const rowsTimer = perfStart("freelancer_my_orders", "rows_query");
  const countsTimer = perfStart("freelancer_my_orders", "status_summary_query");
  const [rowsRes, countsRes] = await Promise.all([
    pool.query(rowsSql, [...params, pg.limit, pg.offset]),
    pool.query(countsSql, [uid]),
  ]);
  rowsTimer.end({ userId: uid, rowCount: rowsRes.rows.length });
  countsTimer.end({ userId: uid });

  let total = Number(rowsRes.rows[0]?.__filter_total || 0);
  if (rowsRes.rows.length === 0 && pg.page > 1) {
    const countTimer = perfStart("freelancer_my_orders", "filtered_count_query");
    const countRes = await pool.query(countSql, params);
    countTimer.end({ userId: uid, page: pg.page });
    total = Number(countRes.rows[0]?.total || 0);
  }

  const orders = rowsRes.rows.map(mapListOrderRow).filter(Boolean);
  const c = countsRes.rows[0] || {};

  totalTimer.end({
    userId: uid,
    orderCount: orders.length,
    total,
    status: normalizedStatus,
    page: pg.page,
  });

  return {
    orders,
    pagination: {
      page: pg.page,
      limit: pg.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / pg.limit)),
    },
    counts: {
      all: Number(c.all_count || 0),
      waitingApproval: Number(c.waiting_approval_count || 0),
      revisionRequired: Number(c.revision_required_count || 0),
      assigned: Number(c.assigned_count || 0),
      inProgress: Number(c.in_progress_count || 0),
      waitingClientApproval: Number(c.waiting_client_approval_count || 0),
      completed: Number(c.completed_count || 0),
      canceled: Number(c.canceled_count || 0),
    },
  };
}

async function getFreelancerAssignedOrderById({ freelancerUserId, orderId }) {
  const orderAuthz = require("./orderAuthorizationService");
  try {
    await orderAuthz.assertFreelancerAssignedToOrder(freelancerUserId, orderId);
  } catch (e) {
    if (e?.statusCode === 404 || e?.statusCode === 403) return null;
    throw e;
  }
  const order = await getOrderById(orderId);
  if (!order) return null;
  await enrichOrderWithSubmissionHistory(order, "freelancer");
  return order;
}

async function enrichOrderWithSubmissionHistory(order, viewerRole) {
  return orderSubmissionHistoryService.enrichOrderWithSubmissionHistory(order, { viewerRole });
}

async function getClientOrderByIdForOwner({ clientUserId, orderId }) {
  const orderAuthz = require("./orderAuthorizationService");
  const access = await orderAuthz.assertClientCanViewOrder(clientUserId, orderId);
  const order = await getOrderById(orderId);
  if (!order) return null;
  if (access.managed) {
    // Admin-managed order linked to this customer: sanitized read-only projection.
    const commercial = require("./orderCommercialService");
    const [quotes, authorized] = await Promise.all([
      commercial.loadCustomerQuotesMap([order.id]),
      commercial.loadWorkAuthorizedOrderIds([order.id]),
    ]);
    order.customerQuote = quotes.get(String(order.id)) || null;
    order.workAuthorized = authorized.has(String(order.id));
    return require("./orderCustomerService").projectManagedOrderForCustomer(order, access.order);
  }
  await enrichOrderWithSubmissionHistory(order, "client");
  return order;
}

async function submitPoolOrderBid({
  freelancerUserId,
  orderId,
  amount,
  message = null,
  poolKind = "real",
  usePriority = false,
}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orderAuthz = require("./orderAuthorizationService");
    // Phase B2: Bid Credits replace Phase 5 Work Token charge on this path.
    // LEGACY_DEPRECATED: marketplaceNormalApplicationWorkTokenService remains for rollback/tests only.
    const normalAppBids = require("./marketplaceNormalApplicationBidCreditService");
    const { rows } = await client.query(
      `SELECT * FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [Number(orderId)],
    );
    const order = rows[0];
    if (!order) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }
    if (String(order.visibility_scope || "public") === "institution") {
      const stored = require("./institutionalStoredOrdersService");
      const access = await stored.assertUserCanViewInstitutionalOrder(freelancerUserId, order.id);
      if (!access.allowed) {
        const err = new Error("Order is not available.");
        err.statusCode = 403;
        throw err;
      }
    }
    await orderAuthz.assertFreelancerCanBidOrder(freelancerUserId, order, client);
    const accountRestrictions = require("./freelancerAccountRestrictionsService");
    const holdDecision = await accountRestrictions.assertMarketplaceActionAllowedOrHeld(
      freelancerUserId,
      accountRestrictions.RESTRICTION_SCOPES.BIDS,
      client,
    );
    const bidHeldForReview = Boolean(holdDecision.held);
    const planOrderValueEligibility = require("./planOrderValueEligibility");
    const bidPlanRange = await planOrderValueEligibility.getFreelancerPlanOrderValueRange(freelancerUserId);

    // Phase E3: applicant target / deadline / closed intake (DB-safe under order FOR UPDATE).
    {
      const e3 = require("./marketplaceNormalOrderRulesService");
      if (await e3.normalOrderRulesSchemaReady(client)) {
        await e3.assertOrderAcceptsApplications(client, order, { now: new Date() });
      }
    }

    if (!order.is_published || !order.is_open_for_pool || order.assigned_freelancer_id || order.received_at) {
      const err = new Error("Order is not available.");
      err.statusCode = 409;
      throw err;
    }
    if (!isPoolListedSourceType(order.source_type)) {
      const err = new Error("Order is not available.");
      err.statusCode = 409;
      throw err;
    }
    if (order.order_status !== ORDER_STATUSES.OPEN_FOR_BIDS) {
      const err = new Error("Order is not available.");
      err.statusCode = 409;
      throw err;
    }
    if (!hasPricedBiddingRow(order)) {
      const err = new Error("This order does not accept price bids.");
      err.statusCode = 409;
      throw err;
    }
    const bidMessage = message != null ? String(message).trim() : null;

    const bid = Number(amount);
    if (!Number.isFinite(bid) || bid <= 0) {
      const err = new Error("مبلغ العرض غير صالح.");
      err.statusCode = 400;
      throw err;
    }
    const min = Number(order.bid_budget_min);
    const max = Number(order.bid_budget_max);
    if (bid < min || bid > max) {
      const err = new Error(`يجب أن يكون مبلغ العرض بين ${min} و ${max}.`);
      err.statusCode = 400;
      throw err;
    }
    if (!planOrderValueEligibility.isSingleValueInPlanRange(bidPlanRange, bid)) {
      const err = new Error("مبلغ العرض خارج نطاق باقة اشتراكك.");
      err.statusCode = 403;
      err.reason = "bid_amount_outside_plan_range";
      err.exposeToClient = true;
      throw err;
    }

    const { rows: prevBidRows } = await client.query(
      `SELECT id, amount, status
       FROM order_freelancer_bids
       WHERE order_id = $1
         AND freelancer_user_id = $2
       LIMIT 1
       FOR UPDATE`,
      [Number(orderId), Number(freelancerUserId)],
    );
    const hadBidBefore = Boolean(prevBidRows[0]);

    const moderationStatus = bidHeldForReview
      ? accountRestrictions.BID_MODERATION_STATUS.HELD
      : accountRestrictions.BID_MODERATION_STATUS.PUBLISHED;
    const holdRestrictionId = bidHeldForReview
      ? Number(holdDecision.primaryRestriction?.id) || null
      : null;
    const holdPlanRestrictionId = bidHeldForReview
      ? Number(holdDecision.primaryPlanRestriction?.id) || null
      : null;

    let bidRows;
    try {
      ({ rows: bidRows } = await client.query(
        `INSERT INTO order_freelancer_bids (
           order_id, freelancer_user_id, amount, status, is_fake_bid, fake_round_id, proposal_message,
           moderation_status, hold_restriction_id, hold_plan_restriction_id, moderation_held_at
         )
         VALUES ($1, $2, $3, 'pending', FALSE, NULL, $4, $5::varchar, $6, $7, CASE WHEN $5::varchar = 'held' THEN NOW() ELSE NULL END)
         ON CONFLICT (order_id, freelancer_user_id)
         DO UPDATE SET amount = EXCLUDED.amount,
                       status = 'pending',
                       proposal_message = EXCLUDED.proposal_message,
                       is_fake_bid = FALSE,
                       fake_round_id = NULL,
                       moderation_status = EXCLUDED.moderation_status,
                       hold_restriction_id = EXCLUDED.hold_restriction_id,
                       hold_plan_restriction_id = EXCLUDED.hold_plan_restriction_id,
                       moderation_held_at = CASE
                         WHEN EXCLUDED.moderation_status = 'held' THEN COALESCE(order_freelancer_bids.moderation_held_at, NOW())
                         ELSE order_freelancer_bids.moderation_held_at
                       END,
                       updated_at = NOW()
         RETURNING id`,
        [
          Number(orderId),
          Number(freelancerUserId),
          bid,
          bidMessage || null,
          moderationStatus,
          holdRestrictionId,
          holdPlanRestrictionId,
        ],
      ));
    } catch (modColErr) {
      if (modColErr?.code !== "42703") throw modColErr;
      ({ rows: bidRows } = await client.query(
        `INSERT INTO order_freelancer_bids (order_id, freelancer_user_id, amount, status, is_fake_bid, fake_round_id, proposal_message)
         VALUES ($1, $2, $3, 'pending', FALSE, NULL, $4)
         ON CONFLICT (order_id, freelancer_user_id)
         DO UPDATE SET amount = EXCLUDED.amount, status = 'pending', proposal_message = EXCLUDED.proposal_message, is_fake_bid = FALSE, fake_round_id = NULL, updated_at = NOW()
         RETURNING id`,
        [Number(orderId), Number(freelancerUserId), bid, bidMessage || null],
      ));
    }
    const bidId = bidRows[0].id;

    // Phase E3: after insert, refuse last-slot overflow BEFORE charging Bids.
    // Held moderation bids are excluded from valid applicant counts.
    if (!hadBidBefore && !bidHeldForReview) {
      const e3 = require("./marketplaceNormalOrderRulesService");
      if (await e3.normalOrderRulesSchemaReady(client)) {
        const count = await e3.countValidApplicants(client, orderId);
        const target =
          order.target_applicant_count != null ? Number(order.target_applicant_count) : null;
        if (target != null && Number.isInteger(target) && count > target) {
          const err = new Error("Order applicant target has been reached.");
          err.statusCode = 409;
          err.exposeToClient = true;
          err.publicCode = e3.NORMAL_ORDER_ERROR_CODES.NORMAL_ORDER_APPLICANT_TARGET_REACHED;
          throw err;
        }
      }
    }

    // Phase B2/E3: charge Order snapshotted Bid cost on first application when bid_credits_enabled.
    // Held bids RESERVE credits (not permanent consume) until released to the client.
    const resolvedBidCost = normalAppBids.resolveChargeAmount
      ? normalAppBids.resolveChargeAmount(order)
      : normalAppBids.NORMAL_APPLICATION_BID_COST;
    let bidCreditCharge = {
      charged: false,
      skipped: true,
      reason: hadBidBefore ? "existing_application" : "not_attempted",
      bidCreditCost: hadBidBefore ? 0 : resolvedBidCost,
      reserved: false,
    };
    if (!hadBidBefore && bidHeldForReview) {
      const reservationService = require("./marketplaceBidCreditReservationService");
      try {
        const reserve = await reservationService.reserveBidCreditsFefo({
          client,
          freelancerUserId,
          amount: resolvedBidCost,
          idempotencyKey: `held_bid_reserve:order:${Number(orderId)}:freelancer:${Number(freelancerUserId)}`.slice(
            0,
            180,
          ),
          referenceType: "order_freelancer_bid_held",
          referenceId: String(bidId),
          purpose: "held_bid_review",
          actorUserId: freelancerUserId,
          applyDailyLimit: true,
        });
        bidCreditCharge = {
          charged: false,
          skipped: false,
          reserved: true,
          reason: "held_for_review_reserved",
          bidCreditCost: resolvedBidCost,
          reservationId: reserve?.reservation?.id || null,
        };
        if (reserve?.reservation?.id) {
          try {
            await client.query(
              `UPDATE order_freelancer_bids SET bid_reservation_id = $2 WHERE id = $1`,
              [bidId, Number(reserve.reservation.id)],
            );
          } catch (linkErr) {
            if (linkErr?.code !== "42703") throw linkErr;
          }
        }
      } catch (reserveErr) {
        // If reservation schema missing, skip charge entirely rather than consuming permanently.
        if (reserveErr?.statusCode === 503 || reserveErr?.code === "42P01") {
          bidCreditCharge = {
            charged: false,
            skipped: true,
            reserved: false,
            reason: "held_for_review_no_reserve_schema",
            bidCreditCost: 0,
          };
        } else {
          throw reserveErr;
        }
      }
      await accountRestrictions.writeAudit(
        {
          restrictionId: holdRestrictionId,
          targetUserId: freelancerUserId,
          action: accountRestrictions.AUDIT_ACTIONS.BID_HELD_FOR_REVIEW,
          relatedEntityType: "order_freelancer_bid",
          relatedEntityId: bidId,
          reason: holdDecision.primaryRestriction?.internalReason || null,
          metadata: { orderId: String(orderId), bidId: String(bidId) },
        },
        client,
      );
    } else if (!hadBidBefore && !bidHeldForReview) {
      bidCreditCharge = await normalAppBids.chargeNormalApplicationBidCreditOnFirstBid({
        client,
        freelancerUserId,
        orderId,
        bidId,
        orderRow: order,
        poolKind: poolKind === "real" ? "real" : poolKind,
        actorUserId: freelancerUserId,
      });
    }

    // Phase E3: auto-close applications when valid applicant target reached (order FOR UPDATE).
    let applicantCap = null;
    if (!bidHeldForReview) {
      const e3 = require("./marketplaceNormalOrderRulesService");
      if (!hadBidBefore && (await e3.normalOrderRulesSchemaReady(client))) {
        const closeOut = await e3.maybeAutoCloseOnTargetReached(client, order, {
          now: new Date(),
        });
        const count = await e3.countValidApplicants(client, orderId);
        applicantCap = e3.applicantCapacityView(closeOut.order || order, count);
        if (closeOut.closed) {
          await safeNotify(() =>
            notificationEventsService.notifyOrderOwner(
              {
                order: closeOut.order || order,
                actorUserId: Number(freelancerUserId),
                type: "order.applications.target_reached",
                title: "اكتمل عدد المتقدمين",
                message: "تم إغلاق باب التقديم تلقائياً بعد الوصول للعدد المطلوب.",
                priority: "high",
                dedupeKey: `order_apps_target_${orderId}`,
                metadata: {
                  orderId: String(orderId),
                  targetApplicantCount: applicantCap.targetApplicantCount,
                  currentApplicantCount: applicantCap.currentApplicantCount,
                },
              },
              client,
            ),
          );
        }
      }
    }

    // Phase B4: optional Priority Application Boost (1 Priority Use; 0 extra Bids; 0 WT).
    // Requested Priority with unavailable entitlement fails closed (full txn rollback).
    // Held bids never receive priority boost (not client-visible).
    let priorityBoost = {
      boosted: false,
      skipped: true,
      reason: bidHeldForReview
        ? "held_for_review"
        : usePriority
          ? "not_attempted"
          : "not_requested",
      priorityUseCost: 0,
      additionalBidCreditCost: 0,
      workTokenCost: 0,
    };
    if (usePriority && !bidHeldForReview) {
      const priorityBoostSvc = require("./marketplacePriorityApplicationBoostService");
      const boostResult = await priorityBoostSvc.applyPriorityApplicationBoost({
        client,
        freelancerUserId,
        orderId,
        bidId,
        orderRow: order,
        poolKind: poolKind === "real" ? "real" : poolKind,
        boostSource: hadBidBefore ? "upgrade" : "submit",
        actorUserId: freelancerUserId,
      });
      priorityBoost = {
        boosted: Boolean(boostResult.boosted),
        skipped: false,
        idempotent: Boolean(boostResult.idempotent),
        reason: null,
        priorityUseCost: boostResult.priorityUseCost ?? 0,
        additionalBidCreditCost: boostResult.additionalBidCreditCost ?? 0,
        workTokenCost: boostResult.workTokenCost ?? 0,
        remainingPriorityUses:
          boostResult.remainingPriorityUses != null ? boostResult.remainingPriorityUses : null,
        boost: boostResult.boost || null,
      };
    }

    // Never notify the client about held moderation bids.
    if (!bidHeldForReview) {
      await safeNotify(() =>
        notificationEventsService.notifyOrderOwner(
          {
            order,
            actorUserId: Number(freelancerUserId),
            type: hadBidBefore ? "order.bid.updated" : "order.bid.submitted",
            title: hadBidBefore ? "تم تحديث عرض السعر" : "تم استلام عرض سعر جديد",
            message: hadBidBefore
              ? priorityBoost.boosted
                ? "قام مستقل بترقية عرضه إلى عرض أولوية."
                : "قام مستقل بتحديث عرضه على المشروع."
              : priorityBoost.boosted
                ? "تم إرسال عرض أولوية جديد على مشروعك."
                : "تم إرسال عرض سعر جديد على مشروعك.",
            priority: "high",
            dedupeKey: hadBidBefore
              ? `order_bid_updated_${orderId}_${freelancerUserId}_${bid}_${priorityBoost.boosted ? "priority" : "normal"}`
              : `order_bid_submitted_${orderId}_${freelancerUserId}_${priorityBoost.boosted ? "priority" : "normal"}`,
            metadata: {
              orderId: String(orderId),
              freelancerUserId: String(freelancerUserId),
              amount: bid,
              isPriority: Boolean(priorityBoost.boosted),
            },
          },
          client,
        ),
      );
    }

    await client.query("COMMIT");
    const orderOut = await getOrderById(orderId);
    return {
      order: orderOut,
      moderation: bidHeldForReview
        ? {
            held: true,
            status: "held",
            messageAr: accountRestrictions.PUBLIC_MESSAGES.BID_HELD_AR,
            messageEn: accountRestrictions.PUBLIC_MESSAGES.BID_HELD_EN,
          }
        : { held: false, status: "published" },
      bidCredit: {
        consumed: Boolean(bidCreditCharge.charged),
        reserved: Boolean(bidCreditCharge.reserved),
        cost: bidCreditCharge.charged || bidCreditCharge.reserved
          ? Number(bidCreditCharge.bidCreditCost) || resolvedBidCost
          : hadBidBefore
            ? 0
            : bidCreditCharge.bidCreditCost || 0,
        skipped: Boolean(bidCreditCharge.skipped),
        reason: bidCreditCharge.reason || null,
        availableBidsAfter:
          bidCreditCharge.availableBidsAfter != null ? bidCreditCharge.availableBidsAfter : null,
      },
      applicantCapacity: applicantCap,
      priorityBoost: {
        boosted: Boolean(priorityBoost.boosted),
        skipped: Boolean(priorityBoost.skipped),
        reason: priorityBoost.reason || null,
        priorityUseCost: Number(priorityBoost.priorityUseCost) || 0,
        additionalBidCreditCost: Number(priorityBoost.additionalBidCreditCost) || 0,
        workTokenCost: Number(priorityBoost.workTokenCost) || 0,
        remainingPriorityUses:
          priorityBoost.remainingPriorityUses != null ? priorityBoost.remainingPriorityUses : null,
      },
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function claimPoolOrder({ freelancerUserId, orderId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orderAuthz = require("./orderAuthorizationService");
    const { rows } = await client.query(
      `SELECT * FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [Number(orderId)],
    );
    const order = rows[0];
    if (!order) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }
    if (String(order.visibility_scope || "public") === "institution") {
      const stored = require("./institutionalStoredOrdersService");
      const access = await stored.assertUserCanViewInstitutionalOrder(freelancerUserId, order.id);
      if (!access.allowed) {
        const err = new Error("Order is not available in the pool.");
        err.statusCode = 403;
        throw err;
      }
    }
    await orderAuthz.assertFreelancerCanClaimOrder(freelancerUserId, order, client);
    await assertFreelancerAccountActive(freelancerUserId, client);

    if (!order.is_published || !order.is_open_for_pool) {
      const err = new Error("Order is not available in the pool.");
      err.statusCode = 409;
      throw err;
    }
    if (!isPoolListedSourceType(order.source_type)) {
      const err = new Error("Order is not available in the pool.");
      err.statusCode = 409;
      throw err;
    }
    if (order.project_type !== "fixed" || hasPricedBiddingRow(order)) {
      const err = new Error("Only fixed orders can be taken directly.");
      err.statusCode = 409;
      throw err;
    }
    if (!isClaimablePoolOrderStatus(order.order_status)) {
      const err = new Error("Order is not available in the pool.");
      err.statusCode = 409;
      throw err;
    }
    if (!orderFlowService.clientFixedOrderPaidForPool(order)) {
      const err = new Error("Order is not available in the pool.");
      err.statusCode = 409;
      throw err;
    }
    if (order.assigned_freelancer_id || order.received_at) {
      const err = new Error("This order has already been taken.");
      err.statusCode = 409;
      throw err;
    }

    // Moderation hold: accept the request into HELD storage — never assign, never start membership.
    {
      const accountRestrictions = require("./freelancerAccountRestrictionsService");
      const claimHold = await accountRestrictions.assertMarketplaceActionAllowedOrHeld(
        freelancerUserId,
        accountRestrictions.RESTRICTION_SCOPES.DIRECT_CLAIMS,
        client,
      );
      const assignHold = await accountRestrictions.assertMarketplaceActionAllowedOrHeld(
        freelancerUserId,
        accountRestrictions.RESTRICTION_SCOPES.ORDER_ASSIGNMENTS,
        client,
      );
      if (claimHold.held || assignHold.held) {
        const primary = claimHold.primaryRestriction || assignHold.primaryRestriction;
        const primaryPlan =
          claimHold.primaryPlanRestriction || assignHold.primaryPlanRestriction || null;
        try {
          await client.query(
            `INSERT INTO freelancer_moderation_held_claims (
               order_id, freelancer_user_id, restriction_id, plan_restriction_id, status, metadata
             ) VALUES ($1, $2, $3, $4, 'held', $5::jsonb)
             ON CONFLICT (order_id, freelancer_user_id)
             DO UPDATE SET status = 'held',
                           restriction_id = EXCLUDED.restriction_id,
                           plan_restriction_id = EXCLUDED.plan_restriction_id,
                           resolved_at = NULL,
                           resolve_action = NULL,
                           metadata = EXCLUDED.metadata`,
            [
              Number(orderId),
              Number(freelancerUserId),
              primary?.id != null ? Number(primary.id) : null,
              primaryPlan?.id != null ? Number(primaryPlan.id) : null,
              JSON.stringify({
                source: "claim_pool_order",
                restrictionSource: claimHold.source || assignHold.source || null,
                planTier: claimHold.planContext?.tierCode || assignHold.planContext?.tierCode || null,
              }),
            ],
          );
        } catch (holdTblErr) {
          if (holdTblErr?.code !== "42P01" && holdTblErr?.code !== "42703") throw holdTblErr;
          if (holdTblErr?.code === "42703") {
            await client.query(
              `INSERT INTO freelancer_moderation_held_claims (
                 order_id, freelancer_user_id, restriction_id, status, metadata
               ) VALUES ($1, $2, $3, 'held', $4::jsonb)
               ON CONFLICT (order_id, freelancer_user_id)
               DO UPDATE SET status = 'held',
                             restriction_id = EXCLUDED.restriction_id,
                             resolved_at = NULL,
                             resolve_action = NULL,
                             metadata = EXCLUDED.metadata`,
              [
                Number(orderId),
                Number(freelancerUserId),
                primary?.id != null ? Number(primary.id) : null,
                JSON.stringify({ source: "claim_pool_order" }),
              ],
            );
          }
        }
        await accountRestrictions.writeAudit(
          {
            restrictionId: primary?.id || null,
            targetUserId: freelancerUserId,
            action: accountRestrictions.AUDIT_ACTIONS.CLAIM_HELD_FOR_REVIEW,
            relatedEntityType: "order",
            relatedEntityId: orderId,
            reason: primary?.internalReason || primaryPlan?.internalReason || null,
            metadata: {
              orderId: String(orderId),
              planRestrictionId: primaryPlan?.id || null,
              planTier: primaryPlan?.tierCode || null,
            },
          },
          client,
        );
        await client.query("COMMIT");
        return {
          order: await getOrderById(orderId),
          moderation: {
            held: true,
            status: "held",
            assigned: false,
            messageAr: accountRestrictions.PUBLIC_MESSAGES.CLAIM_HELD_AR,
            messageEn: accountRestrictions.PUBLIC_MESSAGES.CLAIM_HELD_EN,
          },
        };
      }
    }

    const now = new Date();
    const dueAt = computeDueAt(now, order.duration_value, order.duration_unit);
    const { rows: updatedRows } = await client.query(
      `UPDATE orders
         SET assigned_freelancer_id = $2,
             accepted_freelancer_id = $2,
             taken_at = COALESCE(taken_at, $3),
             accepted_at = COALESCE(accepted_at, $3),
             started_at = COALESCE(started_at, $3),
             received_at = COALESCE(received_at, $3),
             due_at = COALESCE(due_at, $4),
             is_open_for_pool = FALSE,
             order_status = $5,
             updated_at = NOW()
       WHERE id = $1
         AND project_type = 'fixed'
         AND is_published = TRUE
         AND is_open_for_pool = TRUE
         AND assigned_freelancer_id IS NULL
         AND accepted_freelancer_id IS NULL
         AND received_at IS NULL
         AND order_status IN ('published', 'open_for_freelancers')
       RETURNING *`,
      [Number(orderId), Number(freelancerUserId), now, dueAt, ORDER_STATUSES.IN_PROGRESS],
    );
    if (!updatedRows[0]) {
      const err = new Error("This order has already been taken.");
      err.statusCode = 409;
      throw err;
    }

    // Phase 7.1: fixed-take is not Fair-ranked, but genuine effective work counts for history
    {
      const fairDist = require("./marketplaceFairDistributionService");
      await fairDist.recordAwarded({
        client,
        order: updatedRows[0],
        freelancerUserId,
        reason: "fixed_take_claim_pool",
        actorRole: "freelancer",
        actorUserId: freelancerUserId,
      });
      await fairDist.recordEffectiveAssignment({
        client,
        order: updatedRows[0],
        freelancerUserId,
        reason: "fixed_take_claim_pool",
        actorRole: "freelancer",
        actorUserId: freelancerUserId,
        occurredAt: now,
      });
    }

    await safeNotify(() =>
      notificationService.createNotification(
        {
          recipientUserId: Number(updatedRows[0].created_by_user_id),
          recipientRole: order.created_by_role || null,
          actorUserId: Number(freelancerUserId),
          type: "order.assigned",
          title: "تم استلام المشروع",
          message: "قام مستقل باستلام المشروع وبدأ التنفيذ.",
          entityType: "order",
          entityId: Number(orderId),
          link:
            updatedRows[0].source_type === "client_created"
              ? `/dashboard/client/my-orders`
              : `/dashboard/${String(updatedRows[0].created_by_role || "").trim() === "super_admin" ? "super-admin" : "admin"}/orders`,
          priority: "high",
          metadata: { orderId: String(orderId), freelancerUserId: String(freelancerUserId), source: "take_fixed_order" },
        },
        client,
      ),
    );
    await subscriptionsService.activateCurrentSubscriptionOnFirstAcceptedOrder(
      { freelancerUserId: String(freelancerUserId), orderId: Number(orderId), activatedAt: now },
      client,
    );

    await client.query("COMMIT");
    const out = await getOrderById(orderId);
    try {
      const fazatPartnerOrderService = require("./fazatPartnerOrderService");
      await fazatPartnerOrderService.markAssignedAfterPoolClaim({
        orderzOrderId: orderId,
        freelancerUserId,
      });
    } catch {
      /* partner link/webhook is best-effort after successful take */
    }
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function withdrawPoolClaim({ freelancerUserId, orderId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
      [Number(orderId)],
    );
    const order = rows[0];
    if (!order) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }
    const orderAuthz = require("./orderAuthorizationService");
    await orderAuthz.assertFreelancerCanAccessPoolOrder(freelancerUserId, order, client);
    if (order.project_type === "fixed" && (order.assigned_freelancer_id || order.accepted_freelancer_id || order.received_at)) {
      const err = new Error("Fixed direct assignments cannot be withdrawn from this endpoint.");
      err.statusCode = 409;
      throw err;
    }
    if (order.assigned_freelancer_id || order.received_at) {
      const err = new Error("Order is already assigned.");
      err.statusCode = 409;
      throw err;
    }

    const { rows: claimRows } = await client.query(
      `SELECT * FROM order_claims
       WHERE order_id = $1 AND freelancer_user_id = $2
       FOR UPDATE`,
      [Number(orderId), Number(freelancerUserId)],
    );
    const claim = claimRows[0];
    if (!claim) {
      const err = new Error("Claim not found.");
      err.statusCode = 404;
      throw err;
    }
    if (claim.status !== "pending") {
      const err = new Error("Claim cannot be withdrawn.");
      err.statusCode = 409;
      throw err;
    }

    await client.query(
      `UPDATE order_claims
         SET status = 'withdrawn',
             updated_at = NOW()
       WHERE id = $1`,
      [Number(claim.id)],
    );
    await safeNotify(() =>
      notificationEventsService.notifyOrderOwner(
        {
          order,
          actorUserId: Number(freelancerUserId),
          type: "order.claim.withdrawn",
          title: "تم سحب طلب التقديم",
          message: "قام المستقل بسحب طلب التقديم على المشروع.",
          priority: "medium",
          dedupeKey: `order_claim_withdrawn_${orderId}_${freelancerUserId}`,
          metadata: { orderId: String(orderId), freelancerUserId: String(freelancerUserId) },
        },
        client,
      ),
    );

    await client.query("COMMIT");
    return { success: true };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function listOrderClaimsAdmin({ orderId }, clientMaybe) {
  const runner = clientMaybe || pool;
  const { rows: orderRows } = await runner.query(`SELECT project_type FROM orders WHERE id = $1 LIMIT 1`, [Number(orderId)]);
  if (!orderRows[0]) {
    const err = new Error("Order not found.");
    err.statusCode = 404;
    throw err;
  }
  if (orderRows[0].project_type === "fixed") {
    const err = new Error("Fixed orders are assigned directly and do not use claim approval.");
    err.statusCode = 409;
    throw err;
  }
  const { rows } = await runner.query(
    `SELECT oc.id, oc.order_id, oc.freelancer_user_id, oc.status, oc.reviewed_at, oc.reviewed_by_user_id, oc.created_at, oc.updated_at,
            u.first_name, u.father_name, u.family_name, u.email, u.account_id
     FROM order_claims oc
     JOIN users u ON u.id = oc.freelancer_user_id
     WHERE oc.order_id = $1
     ORDER BY oc.created_at ASC`,
    [Number(orderId)],
  );
  return rows.map((r) => ({
    id: String(r.id),
    orderId: String(r.order_id),
    freelancerUserId: String(r.freelancer_user_id),
    status: r.status,
    reviewedAt: r.reviewed_at,
    reviewedByUserId: r.reviewed_by_user_id ? String(r.reviewed_by_user_id) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    freelancer: {
      id: String(r.freelancer_user_id),
      accountId: r.account_id,
      firstName: r.first_name,
      fatherName: r.father_name,
      familyName: r.family_name,
      email: r.email,
    },
  }));
}

async function approvePoolClaimAdmin({ actorUserId, orderId, claimId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      `SELECT *
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [Number(orderId)],
    );
    const order = rows[0];
    if (!order) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }
    if (!(await isInternalPoolOrder(order))) {
      const err = new Error("Order is not eligible for approval.");
      err.statusCode = 400;
      throw err;
    }
    if (!order.is_published || !order.is_open_for_pool || order.assigned_freelancer_id || order.received_at) {
      const err = new Error("Order is not pending approval.");
      err.statusCode = 409;
      throw err;
    }
    if (order.project_type === "fixed") {
      const err = new Error("Fixed orders are assigned directly and do not use claim approval.");
      err.statusCode = 409;
      throw err;
    }
    if (!isClaimablePoolOrderStatus(order.order_status)) {
      const err = new Error("Order is not pending approval.");
      err.statusCode = 409;
      throw err;
    }

    const { rows: claimRows } = await client.query(
      `SELECT * FROM order_claims
       WHERE id = $1 AND order_id = $2
       FOR UPDATE`,
      [Number(claimId), Number(orderId)],
    );
    const claim = claimRows[0];
    if (!claim) {
      const err = new Error("Claim not found.");
      err.statusCode = 404;
      throw err;
    }
    if (claim.status !== "pending") {
      const err = new Error("Claim is not pending.");
      err.statusCode = 409;
      throw err;
    }

    {
      const accountRestrictions = require("./freelancerAccountRestrictionsService");
      await accountRestrictions.assertOrderAssignmentAllowed(claim.freelancer_user_id, client);
    }
    await assertFreelancerAccountActive(claim.freelancer_user_id, client);
    await assertSelectableForNewWork(claim.freelancer_user_id, client, { appliedAt: claim.created_at });

    const receivedAt = new Date();
    const startedAt = receivedAt;
    const dueAt = computeDueAt(startedAt, order.duration_value, order.duration_unit);

    const { rows: updated } = await client.query(
      `UPDATE orders
         SET assigned_freelancer_id = $2,
             received_at = $3,
             started_at = $3,
             due_at = $4,
             is_open_for_pool = FALSE,
             order_status = $5,
             updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [Number(orderId), Number(claim.freelancer_user_id), receivedAt, dueAt, ORDER_STATUSES.IN_PROGRESS],
    );

    // Phase 7.1: claim approval creates genuine effective assignment (not Fair-selected)
    {
      const fairDist = require("./marketplaceFairDistributionService");
      await fairDist.recordAwarded({
        client,
        order: updated[0],
        freelancerUserId: claim.freelancer_user_id,
        reason: "admin_pool_claim_approved",
        actorRole: "admin",
        actorUserId,
        occurredAt: receivedAt,
      });
      await fairDist.recordEffectiveAssignment({
        client,
        order: updated[0],
        freelancerUserId: claim.freelancer_user_id,
        reason: "admin_pool_claim_approved",
        actorRole: "admin",
        actorUserId,
        occurredAt: receivedAt,
      });
    }

    // Mark approved claim + reject the rest.
    await client.query(
      `UPDATE order_claims
         SET status = 'approved',
             reviewed_at = $2,
             reviewed_by_user_id = $3,
             updated_at = NOW()
       WHERE id = $1`,
      [Number(claim.id), receivedAt, Number(actorUserId)],
    );
    await client.query(
      `UPDATE order_claims
         SET status = 'rejected',
             reviewed_at = $2,
             reviewed_by_user_id = $3,
             updated_at = NOW()
       WHERE order_id = $1
         AND id <> $4
         AND status = 'pending'`,
      [Number(orderId), receivedAt, Number(actorUserId), Number(claim.id)],
    );
    const { rows: rejectedRows } = await client.query(
      `SELECT freelancer_user_id
       FROM order_claims
       WHERE order_id = $1
         AND id <> $2
         AND status = 'rejected'`,
      [Number(orderId), Number(claim.id)],
    );
    await safeNotify(() =>
      notificationEventsService.notifyUsers(
        {
          userIds: rejectedRows.map((r) => Number(r.freelancer_user_id)),
          recipientRole: "freelancer",
          actorUserId: Number(actorUserId),
          type: "order.freelancer.rejected",
          title: "تم رفض طلبك على المشروع",
          message: "تم اختيار مستقل آخر لهذا المشروع.",
          entityType: "order",
          entityId: Number(orderId),
          link: `/dashboard/freelancer/orders/${encodeURIComponent(String(orderId))}`,
          priority: "medium",
          metadata: { orderId: String(orderId) },
          dedupeKey: `order_claim_rejected_batch_${orderId}`,
        },
        client,
      ),
    );

    // The first accepted pool order starts the subscription countdown (only once).
    await subscriptionsService.activateCurrentSubscriptionOnFirstAcceptedOrder(
      { freelancerUserId: String(updated[0].assigned_freelancer_id), orderId, activatedAt: receivedAt },
      client,
    );
    await safeNotify(() =>
      notificationService.createIfNotExists(
      {
        recipientUserId: Number(updated[0].assigned_freelancer_id),
        recipientRole: "freelancer",
        actorUserId: Number(actorUserId),
        type: "order.freelancer.assigned",
        title: "تم إسناد مشروع لك",
        message: "وافقت الإدارة على طلبك وتم إسناد المشروع لك.",
        entityType: "order",
        entityId: Number(orderId),
        link: `/dashboard/freelancer/my-orders/${encodeURIComponent(String(orderId))}`,
        priority: "high",
        metadata: { orderId: String(orderId), source: "admin_accept" },
      },
      `freelancer_assigned_${String(orderId)}`,
      client,
      ),
    );

    await client.query("COMMIT");
    return await getOrderById(orderId);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * List all bids for an internal (admin-created) priced-bidding order — admin console only.
 */
async function listInternalOrderBidsForAdmin({ orderId }) {
  const { rows } = await pool.query(`SELECT * FROM orders WHERE id = $1 LIMIT 1`, [Number(orderId)]);
  const order = rows[0];
  if (!order) {
    const err = new Error("Order not found.");
    err.statusCode = 404;
    throw err;
  }
  if (!(await isInternalPoolOrder(order))) {
    const err = new Error("Only internal admin orders support this bid list.");
    err.statusCode = 403;
    throw err;
  }
  if (order.project_type !== "bidding" || !hasPricedBiddingRow(order)) {
    const err = new Error("This order is not a priced bidding internal job.");
    err.statusCode = 400;
    throw err;
  }
  const bids = await listOrderBidsWithFreelancers({ orderId });
  return {
    bids,
    orderSummary: {
      orderStatus: order.order_status,
      currencyCode: order.currency_code || "JOD",
      isOpenForPool: Boolean(order.is_open_for_pool),
      assignedFreelancerId: order.assigned_freelancer_id ? String(order.assigned_freelancer_id) : null,
    },
  };
}

/**
 * Award a winning bid on an internal priced-bidding pool job without Stripe (no client payment flow).
 */
async function approveInternalPricedBidAdmin({ actorUserId, orderId, bidId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      `SELECT * FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [Number(orderId)],
    );
    const order = rows[0];
    if (!order) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }

    if (order.assigned_freelancer_id && Number(order.selected_bid_id) === Number(bidId)) {
      await client.query("COMMIT");
      return { order: await getOrderById(orderId), alreadyApplied: true };
    }
    if (order.assigned_freelancer_id) {
      const err = new Error("Order already has an assigned freelancer.");
      err.statusCode = 409;
      throw err;
    }

    if (!(await isInternalPoolOrder(order))) {
      const err = new Error("Only internal admin orders can be awarded through this endpoint.");
      err.statusCode = 403;
      throw err;
    }
    if (order.source_type === "client_created") {
      const err = new Error("Client-owned orders cannot use the internal bid award endpoint.");
      err.statusCode = 403;
      throw err;
    }
    if (order.project_type !== "bidding" || !hasPricedBiddingRow(order)) {
      const err = new Error("This endpoint is only for priced bidding orders.");
      err.statusCode = 400;
      throw err;
    }
    if (order.payment_required === true) {
      const err = new Error("Order requires payment; use the client Stripe flow.");
      err.statusCode = 409;
      throw err;
    }
    if (String(order.payment_status || "") !== "not_required") {
      const err = new Error("Only unpaid-by-design internal orders can be awarded here.");
      err.statusCode = 409;
      throw err;
    }
    if (order.order_status !== ORDER_STATUSES.OPEN_FOR_BIDS) {
      const err = new Error("Order is not open for bids.");
      err.statusCode = 409;
      throw err;
    }

    const priorityAuctionService = require("./marketplacePriorityAuctionService");
    await priorityAuctionService.assertNoActivePriorityAuctionBlockingAssignment(client, orderId);

    const { rows: bidRows } = await client.query(
      `SELECT * FROM order_freelancer_bids
       WHERE id = $1 AND order_id = $2
       FOR UPDATE`,
      [Number(bidId), Number(orderId)],
    );
    const selectedBid = bidRows[0];
    if (!selectedBid) {
      const err = new Error("Bid not found for this order.");
      err.statusCode = 404;
      throw err;
    }
    if (String(selectedBid.status) !== "pending") {
      const err = new Error("Bid is not pending and cannot be awarded.");
      err.statusCode = 409;
      throw err;
    }
    if (String(selectedBid.moderation_status || "published") === "held") {
      const err = new Error("This bid is held for moderation review and cannot be awarded.");
      err.statusCode = 409;
      err.exposeToClient = true;
      err.publicCode = "BID_HELD_FOR_REVIEW";
      throw err;
    }
    {
      const accountRestrictions = require("./freelancerAccountRestrictionsService");
      await accountRestrictions.assertOrderAssignmentAllowed(selectedBid.freelancer_user_id, client);
    }
    await assertFreelancerAccountActive(selectedBid.freelancer_user_id, client);
    await assertSelectableForNewWork(selectedBid.freelancer_user_id, client, { appliedAt: selectedBid.created_at });

    const receivedAt = new Date();
    const dueAt = computeDueAt(receivedAt, order.duration_value, order.duration_unit);
    const orderCur = String(order.currency_code || "").trim().toUpperCase() || "JOD";
    const bidAmount = Number(selectedBid.amount);

    const { rows: updated } = await client.query(
      `UPDATE orders
         SET assigned_freelancer_id = $2,
             selected_bid_id = $3,
             received_at = $4,
             started_at = $4,
             due_at = $5,
             is_open_for_pool = FALSE,
             order_status = $6,
             payment_amount = $7,
             payment_currency = $8,
             updated_at = NOW()
       WHERE id = $1
         AND source_type IN ('admin_created', 'super_admin_created')
         AND payment_required = FALSE
         AND payment_status = 'not_required'
         AND project_type = 'bidding'
         AND order_status = $9
         AND assigned_freelancer_id IS NULL
       RETURNING *`,
      [
        Number(orderId),
        Number(selectedBid.freelancer_user_id),
        Number(bidId),
        receivedAt,
        dueAt,
        ORDER_STATUSES.IN_PROGRESS,
        Number.isFinite(bidAmount) ? bidAmount : null,
        orderCur,
        ORDER_STATUSES.OPEN_FOR_BIDS,
      ],
    );

    if (!updated[0]) {
      const err = new Error("Could not award bid (order state changed). Refresh and try again.");
      err.statusCode = 409;
      throw err;
    }

    await subscriptionsService.activateCurrentSubscriptionOnFirstAcceptedOrder(
      { freelancerUserId: String(selectedBid.freelancer_user_id), orderId: Number(orderId), activatedAt: receivedAt },
      client,
    );

    await client.query(`UPDATE order_freelancer_bids SET status = 'accepted', updated_at = NOW() WHERE id = $1`, [
      Number(bidId),
    ]);
    await client.query(
      `UPDATE order_freelancer_bids
         SET status = 'rejected', updated_at = NOW()
       WHERE order_id = $1
         AND id <> $2
         AND status IN ('pending','selected_pending_payment')`,
      [Number(orderId), Number(bidId)],
    );

    const { rows: rejectedBidders } = await client.query(
      `SELECT freelancer_user_id
       FROM order_freelancer_bids
       WHERE order_id = $1
         AND id <> $2
         AND status = 'rejected'`,
      [Number(orderId), Number(bidId)],
    );

    // Phase 7.1: factual Fair history (engine may be OFF)
    {
      const fairDist = require("./marketplaceFairDistributionService");
      await fairDist.recordFinalEffectiveSelectionOutcome({
        client,
        order: updated[0],
        winnerFreelancerUserId: selectedBid.freelancer_user_id,
        loserFreelancerUserIds: rejectedBidders.map((r) => r.freelancer_user_id),
        selectionSource: "admin_internal_bid_award",
        actorRole: "admin",
        actorUserId: Number(actorUserId),
        occurredAt: receivedAt,
      });
    }

    await safeNotify(() =>
      notificationEventsService.notifyUsers(
        {
          userIds: rejectedBidders.map((r) => Number(r.freelancer_user_id)),
          recipientRole: "freelancer",
          actorUserId: Number(actorUserId),
          type: "order.bid.rejected",
          title: "تم رفض عرضك على المشروع",
          message: "تم قبول عرض مستقل آخر لهذا المشروع.",
          entityType: "order",
          entityId: Number(orderId),
          link: `/dashboard/freelancer/orders/${encodeURIComponent(String(orderId))}`,
          priority: "medium",
          metadata: { orderId: String(orderId), selectedBidId: String(bidId) },
          dedupeKey: `order_bid_rejected_batch_${orderId}_${bidId}`,
        },
        client,
      ),
    );

    await safeNotify(() =>
      notificationService.createIfNotExists(
        {
          recipientUserId: Number(selectedBid.freelancer_user_id),
          recipientRole: "freelancer",
          actorUserId: Number(actorUserId),
          type: "order.freelancer.assigned",
          title: "تم إسناد مشروع لك",
          message: "تم اعتماد عرضك من الإدارة وبدء العمل على المشروع.",
          entityType: "order",
          entityId: Number(orderId),
          link: `/dashboard/freelancer/my-orders/${encodeURIComponent(String(orderId))}`,
          priority: "high",
          metadata: { orderId: String(orderId), source: "admin_internal_bid_award" },
        },
        `freelancer_assigned_${String(orderId)}`,
        client,
      ),
    );

    await client.query("COMMIT");
    return { order: await getOrderById(orderId), alreadyApplied: false };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function assertClientOwnsOrder({ clientUserId, orderId }, clientMaybe) {
  const orderAuthz = require("./orderAuthorizationService");
  return orderAuthz.assertClientOwnsOrder(clientUserId, orderId, clientMaybe);
}

async function listOrderClaimsForClient({ clientUserId, orderId }) {
  await assertClientOwnsOrder({ clientUserId, orderId });
  const { rows } = await pool.query(
    `SELECT o.id, o.project_type, o.order_status, o.assigned_freelancer_id, o.is_open_for_pool, o.is_published
     FROM orders o
     WHERE o.id = $1
     LIMIT 1`,
    [Number(orderId)],
  );
  const o = rows[0];
  if (!o) return { claims: [], orderSummary: null };
  if (o.project_type === "fixed") {
    const err = new Error("Fixed orders are assigned directly and do not use claim approval.");
    err.statusCode = 409;
    throw err;
  }
  if (!isClaimablePoolOrderStatus(o.order_status) || !o.is_published || !o.is_open_for_pool || o.assigned_freelancer_id) {
    return { claims: [], orderSummary: { hasOpenPool: false } };
  }
  const claims = await listOrderClaimsAdmin({ orderId });
  const pending = claims.filter((c) => c.status === "pending");
  return { claims: sanitizeClaimsForClient(pending), orderSummary: { hasOpenPool: true } };
}

async function listOrderBidsWithFreelancers({ orderId, clientVisibleOnly = false }, clientMaybe) {
  const runner = clientMaybe || pool;
  const priorityBoostSchema = require("../utils/marketplacePriorityApplicationBoostSchema");
  const schemaReady = await priorityBoostSchema.priorityApplicationBoostSchemaReady(runner);
  const accountRestrictions = require("./freelancerAccountRestrictionsService");
  const visibilitySql = clientVisibleOnly
    ? ` AND ${accountRestrictions.clientVisibleBidModerationSql("b")}`
    : "";
  let rows;
  try {
    ({ rows } = schemaReady
      ? await runner.query(
          `SELECT b.id, b.order_id, b.freelancer_user_id, b.amount, b.status, b.created_at, b.updated_at, b.proposal_message,
                  b.moderation_status,
                  u.first_name, u.father_name, u.family_name, u.email, u.account_id,
                  CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN TRUE ELSE FALSE END AS is_priority,
                  pab.boosted_at AS priority_boosted_at
           FROM order_freelancer_bids b
           JOIN users u ON u.id = b.freelancer_user_id
           LEFT JOIN order_freelancer_priority_application_boosts pab
             ON pab.bid_id = b.id AND pab.order_id = b.order_id AND pab.freelancer_user_id = b.freelancer_user_id
           WHERE b.order_id = $1${visibilitySql}
           ORDER BY
             CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN 0 ELSE 1 END ASC,
             CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN b.created_at END ASC NULLS LAST,
             CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN b.id END ASC NULLS LAST,
             b.amount ASC,
             b.created_at ASC,
             b.id ASC`,
          [Number(orderId)],
        )
      : await runner.query(
          `SELECT b.id, b.order_id, b.freelancer_user_id, b.amount, b.status, b.created_at, b.updated_at, b.proposal_message,
                  b.moderation_status,
                  u.first_name, u.father_name, u.family_name, u.email, u.account_id,
                  FALSE AS is_priority,
                  NULL::timestamptz AS priority_boosted_at
           FROM order_freelancer_bids b
           JOIN users u ON u.id = b.freelancer_user_id
           WHERE b.order_id = $1${visibilitySql}
           ORDER BY b.amount ASC, b.created_at ASC, b.id ASC`,
          [Number(orderId)],
        ));
  } catch (err) {
    if (err?.code !== "42703") throw err;
    ({ rows } = schemaReady
      ? await runner.query(
          `SELECT b.id, b.order_id, b.freelancer_user_id, b.amount, b.status, b.created_at, b.updated_at, b.proposal_message,
                  u.first_name, u.father_name, u.family_name, u.email, u.account_id,
                  CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN TRUE ELSE FALSE END AS is_priority,
                  pab.boosted_at AS priority_boosted_at
           FROM order_freelancer_bids b
           JOIN users u ON u.id = b.freelancer_user_id
           LEFT JOIN order_freelancer_priority_application_boosts pab
             ON pab.bid_id = b.id AND pab.order_id = b.order_id AND pab.freelancer_user_id = b.freelancer_user_id
           WHERE b.order_id = $1
           ORDER BY
             CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN 0 ELSE 1 END ASC,
             CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN b.created_at END ASC NULLS LAST,
             CASE WHEN pab.id IS NOT NULL AND pab.status IN ('active', 'returned') THEN b.id END ASC NULLS LAST,
             b.amount ASC,
             b.created_at ASC,
             b.id ASC`,
          [Number(orderId)],
        )
      : await runner.query(
          `SELECT b.id, b.order_id, b.freelancer_user_id, b.amount, b.status, b.created_at, b.updated_at, b.proposal_message,
                  u.first_name, u.father_name, u.family_name, u.email, u.account_id,
                  FALSE AS is_priority,
                  NULL::timestamptz AS priority_boosted_at
           FROM order_freelancer_bids b
           JOIN users u ON u.id = b.freelancer_user_id
           WHERE b.order_id = $1
           ORDER BY b.amount ASC, b.created_at ASC, b.id ASC`,
          [Number(orderId)],
        ));
  }
  return rows.map((r) => ({
    id: String(r.id),
    orderId: String(r.order_id),
    freelancerUserId: String(r.freelancer_user_id),
    amount: Number(r.amount),
    status: r.status,
    message: r.proposal_message || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    isPriority: Boolean(r.is_priority),
    priorityBoostedAt: r.priority_boosted_at || null,
    moderationStatus: r.moderation_status || "published",
    freelancer: {
      id: String(r.freelancer_user_id),
      accountId: r.account_id,
      firstName: r.first_name,
      fatherName: r.father_name,
      familyName: r.family_name,
      email: r.email,
    },
  }));
}

async function listOrderBidsForClient({ clientUserId, orderId }) {
  await assertClientOwnsOrder({ clientUserId, orderId });
  const { rows } = await pool.query(`SELECT * FROM orders WHERE id = $1 LIMIT 1`, [Number(orderId)]);
  const o = rows[0];
  if (!o) return { bids: [], orderSummary: null };
  if (o.project_type !== "bidding" || !hasPricedBiddingRow(o)) {
    return { bids: [], orderSummary: { hasOpenPool: false } };
  }
  // Awaiting payment for a selected offer: still listed, so the client can continue paying or pick another offer.
  const selectable =
    o.order_status === ORDER_STATUSES.OPEN_FOR_BIDS || o.order_status === ORDER_STATUSES.AWAITING_PAYMENT_AFTER_BID_SELECTION;
  // is_open_for_pool only gates NEW bids: once applications close, the received offers stay selectable.
  if (!selectable || !o.is_published || o.assigned_freelancer_id) {
    return { bids: [], orderSummary: { hasOpenPool: false } };
  }
  const all = await listOrderBidsWithFreelancers({ orderId, clientVisibleOnly: true });
  const pending = all.filter((b) => b.status === "pending" || b.status === "selected_pending_payment");
  return {
    bids: sanitizeBidsForClient(pending),
    orderSummary: { hasOpenPool: true, currencyCode: o.currency_code || "JOD" },
  };
}

async function rejectFreelancerBidClient({ clientUserId, orderId, bidId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertClientOwnsOrder({ clientUserId, orderId }, client);
    const { rows } = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [Number(orderId)]);
    const order = rows[0];
    if (
      !order.is_published ||
      order.assigned_freelancer_id ||
      order.received_at ||
      order.order_status !== ORDER_STATUSES.OPEN_FOR_BIDS
    ) {
      const err = new Error("لا يمكن رفض العروض في هذه الحالة.");
      err.statusCode = 409;
      throw err;
    }
    if (order.project_type !== "bidding" || !hasPricedBiddingRow(order)) {
      const err = new Error("هذا الطلب لا يقبل عروض الأسعار بهذه الطريقة.");
      err.statusCode = 409;
      throw err;
    }
    const { rows: bidRows } = await client.query(
      `SELECT * FROM order_freelancer_bids WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [Number(bidId), Number(orderId)],
    );
    const bid = bidRows[0];
    if (!bid) {
      const err = new Error("العرض غير موجود.");
      err.statusCode = 404;
      throw err;
    }
    if (bid.status !== "pending") {
      const err = new Error("تمت معالجة هذا العرض مسبقاً.");
      err.statusCode = 409;
      throw err;
    }
    await client.query(`UPDATE order_freelancer_bids SET status = 'rejected', updated_at = NOW() WHERE id = $1`, [
      Number(bid.id),
    ]);
    await safeNotify(() =>
      notificationService.createIfNotExists(
        {
          recipientUserId: Number(bid.freelancer_user_id),
          recipientRole: "freelancer",
          actorUserId: Number(clientUserId),
          type: "order.bid.rejected",
          title: "تم رفض عرض السعر",
          message: "قام العميل برفض عرضك على المشروع.",
          entityType: "order",
          entityId: Number(orderId),
          link: `/dashboard/freelancer/orders/${encodeURIComponent(String(orderId))}`,
          priority: "medium",
          metadata: { orderId: String(orderId), bidId: String(bid.id) },
        },
        `order_bid_rejected_${orderId}_${bid.id}`,
        client,
      ),
    );
    await client.query("COMMIT");
    return { success: true };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Client bid acceptance with payment is only via stripeCheckoutService + Stripe webhook — never assign here. */

async function rejectPoolClaimClient({ clientUserId, orderId, claimId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertClientOwnsOrder({ clientUserId, orderId }, client);
    const { rows } = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [Number(orderId)]);
    const order = rows[0];
    if (
      !order.is_published ||
      !order.is_open_for_pool ||
      order.assigned_freelancer_id ||
      order.received_at ||
      !isClaimablePoolOrderStatus(order.order_status)
    ) {
      const err = new Error("لا يمكن رفض الطلبات في هذه الحالة.");
      err.statusCode = 409;
      throw err;
    }
    if (order.project_type === "fixed") {
      const err = new Error("Fixed orders are assigned directly and do not use claim approval.");
      err.statusCode = 409;
      throw err;
    }
    const { rows: claimRows } = await client.query(
      `SELECT * FROM order_claims WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [Number(claimId), Number(orderId)],
    );
    const claim = claimRows[0];
    if (!claim) {
      const err = new Error("طلب المستقل غير موجود.");
      err.statusCode = 404;
      throw err;
    }
    if (claim.status !== "pending") {
      const err = new Error("تمت معالجة هذا الطلب مسبقاً.");
      err.statusCode = 409;
      throw err;
    }
    const reviewedAt = new Date();
    await client.query(
      `UPDATE order_claims
         SET status = 'rejected',
             reviewed_at = $2,
             reviewed_by_user_id = $3,
             updated_at = NOW()
       WHERE id = $1`,
      [Number(claim.id), reviewedAt, Number(clientUserId)],
    );
    await safeNotify(() =>
      notificationService.createIfNotExists(
        {
          recipientUserId: Number(claim.freelancer_user_id),
          recipientRole: "freelancer",
          actorUserId: Number(clientUserId),
          type: "order.freelancer.rejected",
          title: "تم رفض طلبك على المشروع",
          message: "قام العميل برفض طلب التقديم الخاص بك.",
          entityType: "order",
          entityId: Number(orderId),
          link: `/dashboard/freelancer/orders/${encodeURIComponent(String(orderId))}`,
          priority: "medium",
          metadata: { orderId: String(orderId), claimId: String(claim.id) },
        },
        `order_claim_rejected_${orderId}_${claim.id}`,
        client,
      ),
    );
    await client.query("COMMIT");
    return { success: true };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function approvePoolClaimClient({ clientUserId, orderId, claimId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      `SELECT *
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [Number(orderId)],
    );
    const order = rows[0];
    if (!order) {
      const err = new Error("الطلب غير موجود.");
      err.statusCode = 404;
      throw err;
    }
    if (order.source_type !== "client_created" || Number(order.created_by_user_id) !== Number(clientUserId)) {
      const err = new Error("لا يمكنك اعتماد هذا الإسناد.");
      err.statusCode = 403;
      throw err;
    }
    if (!order.is_published || !order.is_open_for_pool || order.assigned_freelancer_id || order.received_at) {
      const err = new Error("الطلب غير متاح لاعتماد مستقل حالياً.");
      err.statusCode = 409;
      throw err;
    }
    if (order.project_type === "fixed") {
      const err = new Error("Fixed orders are assigned directly and do not use claim approval.");
      err.statusCode = 409;
      throw err;
    }
    if (!isClaimablePoolOrderStatus(order.order_status)) {
      const err = new Error("الطلب غير متاح لاعتماد مستقل حالياً.");
      err.statusCode = 409;
      throw err;
    }

    const { rows: claimRows } = await client.query(
      `SELECT * FROM order_claims
       WHERE id = $1 AND order_id = $2
       FOR UPDATE`,
      [Number(claimId), Number(orderId)],
    );
    const claim = claimRows[0];
    if (!claim) {
      const err = new Error("طلب المستقل غير موجود.");
      err.statusCode = 404;
      throw err;
    }
    if (claim.status !== "pending") {
      const err = new Error("تمت معالجة هذا الطلب مسبقاً.");
      err.statusCode = 409;
      throw err;
    }

    {
      const accountRestrictions = require("./freelancerAccountRestrictionsService");
      await accountRestrictions.assertOrderAssignmentAllowed(claim.freelancer_user_id, client);
    }
    await assertFreelancerAccountActive(claim.freelancer_user_id, client);
    await assertSelectableForNewWork(claim.freelancer_user_id, client, { appliedAt: claim.created_at });

    const receivedAt = new Date();
    const startedAt = receivedAt;
    const dueAt = computeDueAt(startedAt, order.duration_value, order.duration_unit);

    await client.query(
      `UPDATE orders
         SET assigned_freelancer_id = $2,
             received_at = $3,
             started_at = $3,
             due_at = $4,
             is_open_for_pool = FALSE,
             order_status = $5,
             updated_at = NOW()
       WHERE id = $1`,
      [Number(orderId), Number(claim.freelancer_user_id), receivedAt, dueAt, ORDER_STATUSES.IN_PROGRESS],
    );

    // Phase 7.1: client claim approval → effective assignment history
    {
      const fairDist = require("./marketplaceFairDistributionService");
      const orderForFair = {
        ...order,
        assigned_freelancer_id: claim.freelancer_user_id,
        received_at: receivedAt,
      };
      await fairDist.recordAwarded({
        client,
        order: orderForFair,
        freelancerUserId: claim.freelancer_user_id,
        reason: "client_pool_claim_approved",
        actorRole: "client",
        actorUserId: clientUserId,
        occurredAt: receivedAt,
      });
      await fairDist.recordEffectiveAssignment({
        client,
        order: orderForFair,
        freelancerUserId: claim.freelancer_user_id,
        reason: "client_pool_claim_approved",
        actorRole: "client",
        actorUserId: clientUserId,
        occurredAt: receivedAt,
      });
    }

    await client.query(
      `UPDATE order_claims
         SET status = 'approved',
             reviewed_at = $2,
             reviewed_by_user_id = $3,
             updated_at = NOW()
       WHERE id = $1`,
      [Number(claim.id), receivedAt, Number(clientUserId)],
    );
    await client.query(
      `UPDATE order_claims
         SET status = 'rejected',
             reviewed_at = $2,
             reviewed_by_user_id = $3,
             updated_at = NOW()
       WHERE order_id = $1
         AND id <> $4
         AND status = 'pending'`,
      [Number(orderId), receivedAt, Number(clientUserId), Number(claim.id)],
    );
    const { rows: rejectedRows } = await client.query(
      `SELECT freelancer_user_id
       FROM order_claims
       WHERE order_id = $1
         AND id <> $2
         AND status = 'rejected'`,
      [Number(orderId), Number(claim.id)],
    );
    await safeNotify(() =>
      notificationEventsService.notifyUsers(
        {
          userIds: rejectedRows.map((r) => Number(r.freelancer_user_id)),
          recipientRole: "freelancer",
          actorUserId: Number(clientUserId),
          type: "order.freelancer.rejected",
          title: "تم رفض طلبك على المشروع",
          message: "تم اختيار مستقل آخر لهذا المشروع.",
          entityType: "order",
          entityId: Number(orderId),
          link: `/dashboard/freelancer/orders/${encodeURIComponent(String(orderId))}`,
          priority: "medium",
          metadata: { orderId: String(orderId) },
          dedupeKey: `order_claim_rejected_batch_${orderId}`,
        },
        client,
      ),
    );

    await subscriptionsService.activateCurrentSubscriptionOnFirstAcceptedOrder(
      { freelancerUserId: String(claim.freelancer_user_id), orderId, activatedAt: receivedAt },
      client,
    );
    await safeNotify(() =>
      notificationService.createIfNotExists(
      {
        recipientUserId: Number(claim.freelancer_user_id),
        recipientRole: "freelancer",
        actorUserId: Number(clientUserId),
        type: "order.freelancer.assigned",
        title: "تم قبولك في المشروع",
        message: "وافق العميل على طلبك وتم إسناد المشروع لك.",
        entityType: "order",
        entityId: Number(orderId),
        link: `/dashboard/freelancer/my-orders/${encodeURIComponent(String(orderId))}`,
        priority: "high",
        metadata: { orderId: String(orderId), source: "client_accept" },
      },
      `freelancer_assigned_${String(orderId)}`,
      client,
      ),
    );

    await client.query("COMMIT");
    return await getOrderById(orderId);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Order row lock for flows that upload files while holding it. The wait is short but not zero: a brief unrelated
 * lock must not fail a legitimate submit, while a second click during an upload gets a clean 409 instead of
 * waiting for statement_timeout.
 */
async function lockOrderForUpload(client, orderId) {
  await client.query(`SET LOCAL lock_timeout = '4s'`);
  let rows;
  try {
    ({ rows } = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [Number(orderId)]));
  } catch (err) {
    if (err?.code !== "55P03") throw err;
    throw createPublicApiError(
      "يجري الآن رفع ملفات أخرى لهذا الطلب. انتظر حتى يكتمل الرفع ثم حدّث الصفحة.",
      409,
      "DELIVERY_IN_PROGRESS",
    );
  }
  await client.query(`SET LOCAL lock_timeout TO DEFAULT`);
  return rows[0];
}

async function submitFreelancerOrderDelivery({ freelancerUserId, orderId, uploadedFiles = [], note = null }) {
  const client = await pool.connect();
  // Objects uploaded inside this transaction; deleted again if it rolls back (no orphaned objects).
  const uploadedForRollback = [];
  let committed = false;
  try {
    await client.query("BEGIN");
    const order = await lockOrderForUpload(client, orderId);
    if (!order) {
      const err = new Error("الطلب غير موجود.");
      err.statusCode = 404;
      throw err;
    }
    if (!order.assigned_freelancer_id || Number(order.assigned_freelancer_id) !== Number(freelancerUserId)) {
      const err = new Error("هذا الطلب غير مسند إليك.");
      err.statusCode = 403;
      throw err;
    }
    // Smart Orders S3: customer orders start only after payment / audited authorization + accepted offer.
    await require("./orderCommercialService").assertWorkAllowed(client, order);
    if (!FREELANCER_DELIVERY_ALLOWED_STATUSES.has(order.order_status)) {
      const err = new Error("لا يمكن التسليم في الحالة الحالية للطلب.");
      err.statusCode = 409;
      throw err;
    }
    const files = Array.isArray(uploadedFiles) ? uploadedFiles : [];
    if (!files.length) {
      const err = new Error("يرجى إرفاق ملف واحد على الأقل.");
      err.statusCode = 400;
      throw err;
    }

    await orderSubmissionHistoryService.supersedeCurrentSubmissions(client, order.id);
    const noteText = note != null ? String(note).trim().slice(0, 4000) : "";
    const submissionRow = await orderSubmissionHistoryService.insertSubmissionRow(client, {
      orderId: order.id,
      freelancerUserId,
      message: noteText || null,
    });

    const preparedFiles = await uploadFilesToCloudinary({
      orderId: order.id,
      files,
      purpose: "delivery",
    });
    uploadedForRollback.push(...preparedFiles);
    for (const pf of preparedFiles) {
      pf.submissionId = submissionRow.id;
    }

    await attachFiles({ orderId: order.id, actorUserId: freelancerUserId, files: preparedFiles, defaultPurpose: "delivery" }, client);

    await client.query(
      `UPDATE orders
         SET order_status = $2,
             client_revision_note = NULL,
             updated_at = NOW()
       WHERE id = $1`,
      [Number(orderId), ORDER_STATUSES.PENDING_CLIENT_REVIEW],
    );

    const actorIdentity = await getUserIdentitySnapshot(freelancerUserId, client);
    // Persist delivery + order status first. Notification (and realtime push) must run AFTER
    // COMMIT so reviewers never open a deep link before the submission is readable.
    const deliveryNotifyPayload = {
      recipientUserId: Number(order.created_by_user_id),
      recipientRole: order.created_by_role || null,
      actorUserId: Number(freelancerUserId),
      type: "order.delivery.submitted",
      title: "تم إرسال تسليم جديد",
      message: "أُرسل تسليم جديد لهذا الطلب — يرجى المراجعة.",
      entityType: "order",
      entityId: Number(orderId),
      link:
        order.source_type === "client_created"
          ? `/dashboard/client/my-orders?orderId=${encodeURIComponent(String(orderId))}&openReview=1`
          : `/dashboard/${String(order.created_by_role || "").trim() === "super_admin" ? "super-admin" : "admin"}/orders?orderId=${encodeURIComponent(String(orderId))}&openReview=1`,
      priority: "high",
      metadata: {
        orderId: String(orderId),
        submissionId: String(submissionRow.id),
        projectName: order.title || null,
        actorName: actorIdentity?.fullName || null,
        source: "delivery_submitted",
        openReview: true,
      },
    };

    await client.query("COMMIT");
    committed = true;
    await safeNotify(() => notificationService.createNotification(deliveryNotifyPayload));
    if (order.account_manager_admin_id && Number(order.account_manager_admin_id) !== Number(order.created_by_user_id)) {
      await safeNotify(async () => {
        const target = await getStaffNotificationTarget(order.account_manager_admin_id);
        await notificationService.createNotification({
          ...deliveryNotifyPayload,
          recipientUserId: Number(order.account_manager_admin_id),
          recipientRole: target.role,
          link: `${target.base}/orders?orderId=${encodeURIComponent(String(orderId))}&openReview=1`,
        });
      });
    }
    const out = await getOrderById(orderId);
    try {
      const fazatWebhookOutboundService = require("./fazatWebhookOutboundService");
      const { writePartnerAudit } = require("./fazatAuditService");
      const isPartnerOrder = await fazatWebhookOutboundService.notifyIfPartnerOrderByOrderzId(
        orderId,
        "orderz.partner_delivery.submitted",
        { status: "delivery_submitted", submissionId: String(submissionRow.id) },
      );
      if (isPartnerOrder) {
        await writePartnerAudit({
          action: "fazat.partner_delivery.submitted",
          entityType: "order",
          entityId: String(orderId),
          detail: { submissionId: String(submissionRow.id) },
        });
      }
    } catch {
      /* partner webhook is best-effort */
    }
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    if (!committed) await discardUploadedObjects(uploadedForRollback);
    throw err;
  } finally {
    client.release();
  }
}

async function assertInternalOrderForAdmin({ orderId }, clientMaybe) {
  const runner = clientMaybe || pool;
  const { rows } = await runner.query(`SELECT id, source_type FROM orders WHERE id = $1 LIMIT 1`, [Number(orderId)]);
  const order = rows[0];
  if (!order) {
    const err = new Error("الطلب غير موجود.");
    err.statusCode = 404;
    throw err;
  }
  if (!["admin_created", "super_admin_created"].includes(order.source_type)) {
    const err = new Error("لا يمكن إدارة هذا الطلب من الطلبات الداخلية.");
    err.statusCode = 403;
    throw err;
  }
  return order;
}

async function adminApproveInternalDelivery({ orderId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertInternalOrderForAdmin({ orderId }, client);
    const order = await lockOrderForUpload(client, orderId);
    if (order.order_status !== ORDER_STATUSES.PENDING_CLIENT_REVIEW) {
      const err = new Error("لا يوجد تسليم بانتظار اعتمادك حالياً.");
      err.statusCode = 409;
      throw err;
    }
    const now = new Date();
    await client.query(
      `UPDATE orders
         SET order_status = $2,
             accepted_at = $3,
             updated_at = NOW()
       WHERE id = $1`,
      [Number(orderId), ORDER_STATUSES.COMPLETED, now],
    );
    await orderSubmissionHistoryService.acceptCurrentSubmission(client, orderId);
    await safeNotify(() =>
      notificationEventsService.notifyAssignedFreelancer(
        {
          order,
          actorUserId: null,
          type: "order.delivery.approved",
          title: "تم قبول التسليم",
          message: "تم قبول التسليم وإغلاق المشروع بنجاح.",
          priority: "high",
          dedupeKey: `order_delivery_approved_${orderId}`,
          metadata: { orderId: String(orderId), source: "admin_approve_delivery" },
        },
        client,
      ),
    );
    if (order.customer_user_id) {
      await safeNotify(() =>
        notificationService.createIfNotExists(
          {
            recipientUserId: Number(order.customer_user_id),
            recipientRole: "client",
            actorUserId: null,
            type: "order.completed.customer",
            title: "اكتمل طلبك",
            message: `اكتمل تنفيذ طلبك ${order.order_code}، ويمكنك الآن تنزيل ملفات التسليم.`,
            entityType: "order",
            entityId: Number(orderId),
            link: `/dashboard/client/my-orders?orderId=${encodeURIComponent(String(orderId))}`,
            priority: "high",
            metadata: {
              orderId: String(orderId),
              titleEn: "Your order is complete",
              messageEn: `Your order ${order.order_code} is complete. You can now download the delivered files.`,
            },
          },
          `order_completed_customer_${orderId}`,
          client,
        ),
      );
    }
    await client.query("COMMIT");
    return await getOrderById(orderId);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function adminRequestInternalDeliveryRevision({ orderId, note, uploadedFiles = [], staffUserId, revisionRequestedByRole }) {
  const client = await pool.connect();
  // Objects uploaded inside this transaction; deleted again if it rolls back (no orphaned objects).
  const uploadedForRollback = [];
  let committed = false;
  try {
    await client.query("BEGIN");
    await assertInternalOrderForAdmin({ orderId }, client);
    const order = await lockOrderForUpload(client, orderId);
    const noteText = note != null ? String(note).trim() : "";
    if (!noteText) {
      const err = new Error("ملاحظة التعديل مطلوبة.");
      err.statusCode = 400;
      throw err;
    }

    let submissionId = await orderSubmissionHistoryService.getCurrentSubmissionId(client, orderId);
    if (!submissionId) {
      const err = new Error("لا يوجد تسليم مسجّل لربط طلب التعديل به.");
      err.statusCode = 409;
      throw err;
    }

    const requestedRole =
      revisionRequestedByRole === "super_admin" ? "super_admin" : revisionRequestedByRole === "admin" ? "admin" : "admin";

    if (
      order.order_status !== ORDER_STATUSES.PENDING_CLIENT_REVIEW &&
      order.order_status !== ORDER_STATUSES.IN_PROGRESS &&
      order.order_status !== ORDER_STATUSES.READY_FOR_WORK
    ) {
      const err = new Error("لا يمكن طلب تعديل في هذه الحالة.");
      err.statusCode = 409;
      throw err;
    }

    const revIns = await orderSubmissionHistoryService.insertRevisionRequestRow(client, {
      orderId: Number(orderId),
      submissionId,
      requestedByUserId: staffUserId != null ? Number(staffUserId) : null,
      requestedByRole: requestedRole,
      note: noteText,
    });
    if (!revIns) {
      const err = new Error("تعذّر حفظ طلب التعديل.");
      err.statusCode = 500;
      throw err;
    }

    await orderSubmissionHistoryService.markSubmissionRevisionRequested(client, submissionId);

    if (order.order_status === ORDER_STATUSES.PENDING_CLIENT_REVIEW) {
      await client.query(
        `UPDATE orders
           SET order_status = $2,
               client_revision_note = $3,
               updated_at = NOW()
         WHERE id = $1`,
        [Number(orderId), ORDER_STATUSES.IN_PROGRESS, noteText],
      );
    } else {
      await client.query(
        `UPDATE orders
           SET client_revision_note = $2,
               updated_at = NOW()
         WHERE id = $1`,
        [Number(orderId), noteText],
      );
    }

    const revisionFiles = Array.isArray(uploadedFiles) ? uploadedFiles : [];
    if (revisionFiles.length) {
      const prepared = await uploadFilesToCloudinary({
        orderId: Number(orderId),
        files: revisionFiles,
        purpose: "revision_request",
      });
      uploadedForRollback.push(...prepared);
      for (const pf of prepared) {
        pf.revisionId = revIns.id;
      }
      await attachFiles({ orderId: Number(orderId), actorUserId: staffUserId || null, files: prepared, defaultPurpose: "revision_request" }, client);
    }
    if (order.assigned_freelancer_id) {
      const preview = noteText.length > 200 ? `${noteText.slice(0, 200)}…` : noteText;
      await safeNotify(() =>
        notificationService.createNotification(
          {
            recipientUserId: Number(order.assigned_freelancer_id),
            recipientRole: "freelancer",
            actorUserId: staffUserId != null ? Number(staffUserId) : null,
            type: "order.revision.requested",
            title: "تم طلب تعديلات",
            message: preview,
            entityType: "order",
            entityId: Number(orderId),
            link: `/dashboard/freelancer/my-orders/${encodeURIComponent(String(orderId))}`,
            priority: "high",
            metadata: {
              orderId: String(orderId),
              submissionId: String(submissionId),
              revisionRequestId: String(revIns.id),
              source: "admin_revision",
            },
          },
          client,
        ),
      );
    }
    await client.query("COMMIT");
    committed = true;
    const out = await getOrderById(orderId);
    try {
      const fazatWebhookOutboundService = require("./fazatWebhookOutboundService");
      await fazatWebhookOutboundService.notifyIfPartnerOrderByOrderzId(
        orderId,
        "orderz.partner_order.status_changed",
        { status: "revision_requested" },
      );
    } catch {
      /* best-effort */
    }
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    if (!committed) await discardUploadedObjects(uploadedForRollback);
    throw err;
  } finally {
    client.release();
  }
}

/** Staff (admin / super_admin): any order type, file must belong to order. */
/**
 * Staff download. Operational admins reach only internal orders (admin_created / super_admin_created —
 * the same scope as GET /api/admin/orders/:id); super admin keeps oversight on every order.
 * @param {{ orderId: any, fileId: any, internalOnly?: boolean }} input internalOnly — set for non-super-admin staff
 */
async function prepareStaffOrderFileDownload({ orderId, fileId, internalOnly = false }) {
  const oid = Number(orderId);
  const fid = Number(fileId);
  if (!Number.isInteger(oid) || oid < 1 || !Number.isInteger(fid) || fid < 1) {
    const err = new Error("معرّف غير صالح.");
    err.statusCode = 400;
    throw err;
  }
  const { rows: oRows } = await pool.query(`SELECT id, source_type FROM orders WHERE id = $1 LIMIT 1`, [oid]);
  const internal = ["admin_created", "super_admin_created"].includes(String(oRows[0]?.source_type || ""));
  if (!oRows[0] || (internalOnly && !internal)) {
    const err = new Error("الطلب غير موجود.");
    err.statusCode = 404;
    throw err;
  }
  const { rows } = await pool.query(
    `SELECT id, order_id, file_path, file_url, secure_url, original_name, mime_type, storage_provider, storage_bucket, storage_key, public_id, source_missing_at
     FROM order_files
     WHERE id = $1 AND order_id = $2
     LIMIT 1`,
    [fid, oid],
  );
  const f = rows[0];
  if (!f) {
    const err = new Error("الملف غير موجود.");
    err.statusCode = 404;
    throw err;
  }
  const downloadName = decodeMultipartOriginalName(f.original_name) || f.original_name || "file";
  const mimeType = f.mime_type || "application/octet-stream";
  return { file: f, downloadName, mimeType };
}

/**
 * Freelancer: assigned order → all purposes; pool-only → brief attachments only while order is pool-listed.
 */
async function prepareFreelancerOrderFileDownload({ freelancerUserId, orderId, fileId }) {
  const uid = Number(freelancerUserId);
  const oid = Number(orderId);
  const fid = Number(fileId);
  if (!Number.isInteger(uid) || uid < 1 || !Number.isInteger(oid) || oid < 1 || !Number.isInteger(fid) || fid < 1) {
    const err = new Error("معرّف غير صالح.");
    err.statusCode = 400;
    throw err;
  }
  const { rows: fr } = await pool.query(
    `SELECT id, order_id, file_path, file_url, secure_url, original_name, mime_type, purpose, storage_provider, storage_bucket, storage_key, public_id, source_missing_at
     FROM order_files
     WHERE id = $1 AND order_id = $2
     LIMIT 1`,
    [fid, oid],
  );
  const fileRow = fr[0];
  if (!fileRow) {
    const err = new Error("الملف غير موجود.");
    err.statusCode = 404;
    throw err;
  }
  const orderAuthz = require("./orderAuthorizationService");
  await orderAuthz.assertCanAccessOrderFile(
    { auth: { userId: String(uid), primaryRole: "freelancer", roles: [{ name: "freelancer" }] }, orderId: oid, fileId: fid },
    pool,
  );
  const downloadName = decodeMultipartOriginalName(fileRow.original_name) || fileRow.original_name || "file";
  const mimeType = fileRow.mime_type || "application/octet-stream";
  return { file: fileRow, downloadName, mimeType };
}

async function clientApproveDelivery({ clientUserId, orderId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertClientOwnsOrder({ clientUserId, orderId }, client);
    const order = await lockOrderForUpload(client, orderId);
    if (order.order_status !== ORDER_STATUSES.PENDING_CLIENT_REVIEW) {
      const err = new Error("لا يوجد تسليم بانتظار اعتمادك حالياً.");
      err.statusCode = 409;
      throw err;
    }
    const now = new Date();
    await client.query(
      `UPDATE orders
         SET order_status = $2,
             accepted_at = $3,
             updated_at = NOW()
       WHERE id = $1`,
      [Number(orderId), ORDER_STATUSES.COMPLETED, now],
    );
    await orderSubmissionHistoryService.acceptCurrentSubmission(client, orderId);
    await safeNotify(() =>
      notificationEventsService.notifyAssignedFreelancer(
        {
          order,
          actorUserId: Number(clientUserId),
          type: "order.delivery.approved",
          title: "تم قبول التسليم",
          message: "قام العميل باعتماد التسليم وإغلاق المشروع.",
          priority: "high",
          dedupeKey: `order_delivery_approved_${orderId}`,
          metadata: { orderId: String(orderId), source: "client_approve_delivery" },
        },
        client,
      ),
    );
    await client.query("COMMIT");
    return await getOrderById(orderId);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function clientRequestDeliveryRevision({ clientUserId, orderId, note, uploadedFiles = [] }) {
  const client = await pool.connect();
  // Objects uploaded inside this transaction; deleted again if it rolls back (no orphaned objects).
  const uploadedForRollback = [];
  let committed = false;
  try {
    await client.query("BEGIN");
    await assertClientOwnsOrder({ clientUserId, orderId }, client);
    const order = await lockOrderForUpload(client, orderId);
    const noteText = note != null ? String(note).trim() : "";
    if (!noteText) {
      const err = new Error("ملاحظة التعديل مطلوبة.");
      err.statusCode = 400;
      throw err;
    }

    let submissionId = await orderSubmissionHistoryService.getCurrentSubmissionId(client, orderId);
    if (!submissionId) {
      const err = new Error("لا يوجد تسليم مسجّل لربط طلب التعديل به.");
      err.statusCode = 409;
      throw err;
    }

    if (
      order.order_status !== ORDER_STATUSES.PENDING_CLIENT_REVIEW &&
      order.order_status !== ORDER_STATUSES.IN_PROGRESS &&
      order.order_status !== ORDER_STATUSES.READY_FOR_WORK
    ) {
      const err = new Error("لا يمكن طلب تعديل في هذه الحالة.");
      err.statusCode = 409;
      throw err;
    }

    const revIns = await orderSubmissionHistoryService.insertRevisionRequestRow(client, {
      orderId: Number(orderId),
      submissionId,
      requestedByUserId: Number(clientUserId),
      requestedByRole: "client",
      note: noteText,
    });
    if (!revIns) {
      const err = new Error("تعذّر حفظ طلب التعديل.");
      err.statusCode = 500;
      throw err;
    }

    await orderSubmissionHistoryService.markSubmissionRevisionRequested(client, submissionId);

    if (order.order_status === ORDER_STATUSES.PENDING_CLIENT_REVIEW) {
      await client.query(
        `UPDATE orders
           SET order_status = $2,
               client_revision_note = $3,
               updated_at = NOW()
         WHERE id = $1`,
        [Number(orderId), ORDER_STATUSES.IN_PROGRESS, noteText],
      );
    } else {
      await client.query(
        `UPDATE orders
           SET client_revision_note = $2,
               updated_at = NOW()
         WHERE id = $1`,
        [Number(orderId), noteText],
      );
    }

    const revisionFiles = Array.isArray(uploadedFiles) ? uploadedFiles : [];
    if (revisionFiles.length) {
      const prepared = await uploadFilesToCloudinary({
        orderId: Number(orderId),
        files: revisionFiles,
        purpose: "revision_request",
      });
      uploadedForRollback.push(...prepared);
      for (const pf of prepared) {
        pf.revisionId = revIns.id;
      }
      await attachFiles({ orderId: Number(orderId), actorUserId: Number(clientUserId), files: prepared, defaultPurpose: "revision_request" }, client);
    }
    if (order.assigned_freelancer_id) {
      const preview = noteText.length > 200 ? `${noteText.slice(0, 200)}…` : noteText;
      await safeNotify(() =>
        notificationService.createNotification(
          {
            recipientUserId: Number(order.assigned_freelancer_id),
            recipientRole: "freelancer",
            actorUserId: Number(clientUserId),
            type: "order.revision.requested",
            title: "تم طلب تعديلات",
            message: preview,
            entityType: "order",
            entityId: Number(orderId),
            link: `/dashboard/freelancer/my-orders/${encodeURIComponent(String(orderId))}`,
            priority: "high",
            metadata: {
              orderId: String(orderId),
              submissionId: String(submissionId),
              revisionRequestId: String(revIns.id),
              source: "client_revision",
            },
          },
          client,
        ),
      );
    }
    await client.query("COMMIT");
    committed = true;
    return await getOrderById(orderId);
  } catch (err) {
    await client.query("ROLLBACK");
    if (!committed) await discardUploadedObjects(uploadedForRollback);
    throw err;
  } finally {
    client.release();
  }
}

async function prepareClientOrderFileDownload({ clientUserId, orderId, fileId }) {
  const orderAuthz = require("./orderAuthorizationService");
  const access = await orderAuthz.assertClientCanViewOrder(clientUserId, orderId);
  const { rows } = await pool.query(
    `SELECT id, order_id, file_path, file_url, secure_url, original_name, mime_type, storage_provider, storage_bucket, storage_key, public_id, source_missing_at, purpose
     FROM order_files
     WHERE id = $1 AND order_id = $2
     LIMIT 1`,
    [Number(fileId), Number(orderId)],
  );
  const f = rows[0];
  if (!f) {
    const err = new Error("الملف غير موجود.");
    err.statusCode = 404;
    throw err;
  }
  if (access.managed && !orderAuthz.isManagedCustomerFileAllowed(f.purpose, access.order.order_status)) {
    const err = new Error("لا يمكنك الوصول إلى هذا الملف.");
    err.statusCode = 403;
    throw err;
  }
  const downloadName = decodeMultipartOriginalName(f.original_name) || f.original_name || "file";
  const mimeType = f.mime_type || "application/octet-stream";
  return { file: f, downloadName, mimeType };
}

async function activateArchivedInternalOrder({ orderId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
      [Number(orderId)],
    );
    const row = rows[0];
    if (!row) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }
    if (!row.is_archived) {
      const err = new Error("Order is not archived.");
      err.statusCode = 400;
      throw err;
    }
    if (row.assigned_freelancer_id) {
      const err = new Error("Cannot activate an assigned order.");
      err.statusCode = 400;
      throw err;
    }

    const reactivatedStatus =
      row.project_type === "bidding" && hasPricedBiddingRow(row)
        ? ORDER_STATUSES.OPEN_FOR_BIDS
        : ORDER_STATUSES.PUBLISHED;

    const { rows: updated } = await client.query(
      `UPDATE orders
         SET is_archived = FALSE,
             is_published = TRUE,
             is_open_for_pool = TRUE,
             order_status = $2,
             updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [Number(orderId), reactivatedStatus],
    );

    if (reactivatedStatus === ORDER_STATUSES.OPEN_FOR_BIDS) {
      const priorityAuctionService = require("./marketplacePriorityAuctionService");
      await priorityAuctionService.maybeCreatePriorityAuctionOnPricedBiddingOpen({
        orderId: updated[0].id,
        actorUserId: null,
        client,
        orderRow: updated[0],
      });
    }

    await client.query("COMMIT");
    return await getOrderById(updated[0].id);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Dashboard snapshot: order counts, overdue active orders, recent active orders (single round-trip).
 */
async function getFreelancerDashboardOrderSnapshot(freelancerUserId) {
  const uid = Number(freelancerUserId);
  if (!Number.isInteger(uid) || uid < 1) {
    return {
      counts: {
        all: 0,
        waitingApproval: 0,
        revisionRequired: 0,
        assigned: 0,
        inProgress: 0,
        waitingClientApproval: 0,
        completed: 0,
        canceled: 0,
      },
      overdueCount: 0,
      recentActiveOrders: [],
    };
  }

  const baseCte = `
    WITH base AS (
      SELECT o.*
      FROM orders o
      WHERE o.assigned_freelancer_id = $1
         OR o.accepted_freelancer_id = $1
    )
  `;

  const recentSql = `
    ${baseCte}
    SELECT
      b.*,
      c.slug AS category_slug,
      c.name AS category_name,
      c.name_en AS category_name_en,
      ss.slug AS sub_subcategory_slug,
      ss.name AS sub_subcategory_name,
      ss.name_en AS sub_subcategory_name_en,
      ss.subcategory_id AS sub_subcategory_parent_id,
      0::int AS applicants_count
    FROM base b
    LEFT JOIN categories c ON c.id = b.category_id
    LEFT JOIN sub_subcategories ss ON ss.id = b.sub_subcategory_id
    WHERE b.order_status IN ('assigned','in_progress','ready_for_work','pending_client_review')
       OR (
         b.client_revision_note IS NOT NULL
         AND b.order_status IN ('in_progress','ready_for_work','pending_client_review')
       )
    ORDER BY b.updated_at DESC, b.id DESC
    LIMIT $2
  `;

  const countsSql = `
    ${baseCte}
    SELECT
      COUNT(*)::int AS all_count,
      0::int AS waiting_approval_count,
      SUM(CASE WHEN b.client_revision_note IS NOT NULL AND b.order_status IN ('in_progress','ready_for_work','pending_client_review') THEN 1 ELSE 0 END)::int AS revision_required_count,
      SUM(CASE WHEN b.order_status = 'assigned' THEN 1 ELSE 0 END)::int AS assigned_count,
      SUM(CASE WHEN b.order_status IN ('in_progress','ready_for_work') THEN 1 ELSE 0 END)::int AS in_progress_count,
      SUM(CASE WHEN b.order_status = 'pending_client_review' THEN 1 ELSE 0 END)::int AS waiting_client_approval_count,
      SUM(CASE WHEN b.order_status = 'completed' THEN 1 ELSE 0 END)::int AS completed_count,
      SUM(CASE WHEN b.order_status = 'cancelled' THEN 1 ELSE 0 END)::int AS canceled_count,
      COUNT(*) FILTER (
        WHERE b.due_at IS NOT NULL
          AND b.due_at < NOW()
          AND b.order_status IN ('assigned','in_progress','ready_for_work','pending_client_review')
      )::int AS overdue_count
    FROM base b
  `;

  const [countsRes, recentRes] = await Promise.all([
    pool.query(countsSql, [uid]),
    pool.query(recentSql, [uid, 8]),
  ]);

  const c = countsRes.rows[0] || {};
  const counts = {
    all: Number(c.all_count || 0),
    waitingApproval: Number(c.waiting_approval_count || 0),
    revisionRequired: Number(c.revision_required_count || 0),
    assigned: Number(c.assigned_count || 0),
    inProgress: Number(c.in_progress_count || 0),
    waitingClientApproval: Number(c.waiting_client_approval_count || 0),
    completed: Number(c.completed_count || 0),
    canceled: Number(c.canceled_count || 0),
  };

  const recentActiveOrders = recentRes.rows.map(mapListOrderRow).filter(Boolean).slice(0, 5);

  return {
    counts,
    overdueCount: Number(c.overdue_count || 0),
    recentActiveOrders,
  };
}

/**
 * Lightweight pool visibility count for dashboard (no hydrate/enrich).
 */
async function getPoolMarketplaceCountSummary() {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS total
     FROM orders o
     WHERE o.is_published = TRUE
       AND o.is_open_for_pool = TRUE
       AND o.assigned_freelancer_id IS NULL
       AND o.order_status IN ('published', 'open_for_freelancers', 'open_for_bids')
       AND o.source_type IN ('admin_created', 'super_admin_created', 'client_created')
       AND COALESCE(o.visibility_scope, 'public') = 'public'`,
  );
  return {
    totalVisible: Number(rows[0]?.total || 0),
    eligibleCount: null,
    eligibleCountSampled: false,
  };
}

module.exports = {
  ORDER_STATUSES,
  mapListOrderRow,
  createInternalOrder,
  createInternalOrderInTransaction,
  assertAssignableFreelancer,
  createClientOrder,
  listClientOrders,
  getOrderById,
  getOrdersByIds,
  enrichOrderWithSubmissionHistory,
  getClientOrderByIdForOwner,
  listAdminInternalOrders,
  listPoolOrders,
  listPoolOrdersForFreelancer,
  getMyOrderClaim,
  getMyOrderBid,
  listFreelancerAssignedOrders,
  getFreelancerDashboardOrderSnapshot,
  getPoolMarketplaceCountSummary,
  getFreelancerAssignedOrderById,
  submitPoolOrderBid,
  claimPoolOrder,
  patchPublishedOrderEconomicFields: async (args) => {
    const e3 = require("./marketplaceNormalOrderRulesService");
    return e3.patchPublishedOrderEconomicFields(args);
  },
  assertOrderEconomicFieldsMutable: async (args) => {
    const e3 = require("./marketplaceNormalOrderRulesService");
    return e3.assertOrderEconomicFieldsMutable(
      args.client,
      args.orderId,
      args.patch || {},
    );
  },
  endOpenBiddingOrderWithoutSelection: async (args) => {
    const svc = require("./marketplaceNormalApplicationWorkTokenService");
    return svc.endOpenBiddingOrderWithoutSelection(args);
  },
  withdrawPoolClaim,
  listOrderClaimsAdmin,
  approvePoolClaimAdmin,
  listInternalOrderBidsForAdmin,
  approveInternalPricedBidAdmin,
  listOrderClaimsForClient,
  listOrderBidsForClient,
  rejectFreelancerBidClient,
  rejectPoolClaimClient,
  approvePoolClaimClient,
  hasPricedBiddingRow,
  submitFreelancerOrderDelivery,
  clientApproveDelivery,
  clientRequestDeliveryRevision,
  prepareClientOrderFileDownload,
  prepareFreelancerOrderFileDownload,
  prepareStaffOrderFileDownload,
  adminApproveInternalDelivery,
  adminRequestInternalDeliveryRevision,
  activateArchivedInternalOrder,
  uploadFilesToCloudinary,
  uploadOrderFiles,
  attachFiles,
  purgeClientUnpaidFixedOrderDraft,
  scheduleClientBiddingPoolFreelancerNotifications,
};

