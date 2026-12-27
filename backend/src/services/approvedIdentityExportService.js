"use strict";

/**
 * Approved identities archive export (Identity Verification Center).
 *
 * - One combined A4 portrait JPG (2480×3508, white) per APPROVED request:
 *   branding, front + back (aspect preserved, never cropped), labels,
 *   request reference, confidential footer. Composed in memory with sharp —
 *   documents never leave the server for third-party processing.
 * - Bulk ZIP is streamed (archiver) straight to the response: no ZIP or
 *   temp file is ever written to disk, so nothing needs to be cleaned up.
 * - Bulk export requires password re-authentication, which mints a
 *   single-use ticket bound to the actor and valid for a few minutes.
 * - One bulk export at a time (global lock) prevents duplicate jobs.
 * - Every export/download is audited (counts + ids only, never contents).
 */

const crypto = require("node:crypto");
const path = require("node:path");
const bcrypt = require("bcrypt");
const sharp = require("sharp");
const { ZipArchive } = require("archiver");
const { pool } = require("../config/db");
const { createAppError } = require("../utils/AppError");
const { ROLES } = require("../constants/roles");

const CANVAS_W = 2480;
const CANVAS_H = 3508;
const MARGIN = 142; // 12 mm @ 300 dpi
const JPEG_QUALITY = 92;
const PAGE_SIZE = 100;
const CONCURRENCY = 3;
const TICKET_TTL_MS = 5 * 60 * 1000;
const EXPORT_ROLES = new Set([ROLES.ADMIN, ROLES.SUPER_ADMIN]);

const ASSETS = path.join(__dirname, "..", "..", "assets");
const FONT_BOLD = path.join(ASSETS, "fonts", "Cairo_700Bold.ttf");
const FONT_REGULAR = path.join(ASSETS, "fonts", "Cairo_400Regular.ttf");
const LOGO = path.join(ASSETS, "branding", "logo.png");

const NAVY = "#1e2a4a";
const MUTED = "#5b6478";
const RED = "#b42318";

/* ------------------------------------------------------------------ */
/* Permission                                                          */
/* ------------------------------------------------------------------ */

/** Narrow, explicit export permission: admin and super_admin only. */
function canExportApprovedIdentities(roleNames = []) {
  return (Array.isArray(roleNames) ? roleNames : []).some((r) => EXPORT_ROLES.has(r));
}

function primaryExportRole(roleNames = []) {
  if (roleNames.includes(ROLES.SUPER_ADMIN)) return ROLES.SUPER_ADMIN;
  if (roleNames.includes(ROLES.ADMIN)) return ROLES.ADMIN;
  return null;
}

function assertExportPermission(roleNames) {
  if (!canExportApprovedIdentities(roleNames)) {
    throw createAppError("Not allowed to export identities.", 403, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_FORBIDDEN",
    });
  }
}

/* ------------------------------------------------------------------ */
/* Composition                                                         */
/* ------------------------------------------------------------------ */

function escapeMarkup(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function renderText(text, { bold = false, size = 40, color = NAVY, width, align = "left" } = {}) {
  const fontfile = bold ? FONT_BOLD : FONT_REGULAR;
  const font = `Cairo ${bold ? "Bold " : ""}${size}`;
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${color}">${escapeMarkup(text)}</span>`,
      font,
      fontfile,
      rgba: true,
      dpi: 72,
      width,
      align,
      wrap: "word",
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { input: data, width: info.width, height: info.height };
}

function identityFileName(requestId) {
  return `Identity_${String(Number(requestId)).padStart(6, "0")}.jpg`;
}

function formatPrintDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())} UTC`;
}

/** Fit a document image inside a box, preserving aspect ratio (no crop). */
async function fitDocument(buffer, boxW, boxH) {
  const img = sharp(buffer, { failOn: "error" }).rotate(); // honour EXIF orientation only
  const fitted = await img
    .resize({ width: boxW, height: boxH, fit: "inside", withoutEnlargement: false })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { input: fitted.data, width: fitted.info.width, height: fitted.info.height };
}

/**
 * Build the combined A4 JPG. `front`/`back` are raw image buffers.
 * Returns a Buffer (image/jpeg, 2480×3508).
 */
async function composeIdentitySheetJpg({ requestId, front, back, generatedAt = new Date() }) {
  if (!front || !back) {
    throw createAppError("Both identity sides are required.", 409, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_SIDES_MISSING",
    });
  }
  const contentW = CANVAS_W - MARGIN * 2;
  const layers = [];

  // Header: logo + wordmark (left), document title + reference + date (right).
  const headerTop = MARGIN;
  const logo = await sharp(LOGO).resize({ height: 150, fit: "inside" }).png().toBuffer({ resolveWithObject: true });
  layers.push({ input: logo.data, left: MARGIN, top: headerTop });
  const word = await renderText("OrderzHouse", { bold: true, size: 84 });
  layers.push({
    input: word.input,
    left: MARGIN + logo.info.width + 32,
    top: headerTop + Math.max(0, Math.round((150 - word.height) / 2)),
  });

  const rightW = 1100;
  const title = await renderText("وثيقة الهوية — Identity document", { bold: true, size: 48, width: rightW, align: "right" });
  const ref = await renderText(`الطلب / Request #${Number(requestId)}`, { size: 42, color: MUTED, width: rightW, align: "right" });
  const date = await renderText(`تاريخ الإنشاء / Generated: ${formatPrintDate(generatedAt)}`, {
    size: 36,
    color: MUTED,
    width: rightW,
    align: "right",
  });
  let y = headerTop;
  for (const t of [title, ref, date]) {
    layers.push({ input: t.input, left: CANVAS_W - MARGIN - t.width, top: y });
    y += t.height + 6;
  }
  const headerBottom = Math.max(headerTop + 150, y) + 36;
  const rule = await sharp({
    create: { width: contentW, height: 5, channels: 3, background: NAVY },
  })
    .png()
    .toBuffer();
  layers.push({ input: rule, left: MARGIN, top: headerBottom });

  // Footer.
  const footer = await renderText(
    "سري — للاستخدام الداخلي في أوردرز هاوس فقط. يُمنع النسخ أو المشاركة.\nConfidential — OrderzHouse internal use only. Do not copy or share.",
    { bold: true, size: 34, color: RED, width: contentW, align: "center" },
  );
  const footerTop = CANVAS_H - MARGIN - footer.height;
  const footerRule = await sharp({
    create: { width: contentW, height: 3, channels: 3, background: "#d0d5dd" },
  })
    .png()
    .toBuffer();
  layers.push({ input: footerRule, left: MARGIN, top: footerTop - 30 });
  layers.push({ input: footer.input, left: MARGIN + Math.round((contentW - footer.width) / 2), top: footerTop });

  // Two document panels.
  const panelsTop = headerBottom + 50;
  const panelsBottom = footerTop - 60;
  const gap = 50;
  const panelH = Math.floor((panelsBottom - panelsTop - gap) / 2);
  const sides = [
    { label: "الوجه الأمامي — Front side", buffer: front },
    { label: "الوجه الخلفي — Back side", buffer: back },
  ];
  for (let i = 0; i < sides.length; i += 1) {
    const top = panelsTop + i * (panelH + gap);
    const border = Buffer.from(
      `<svg width="${contentW}" height="${panelH}" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="${
        contentW - 4
      }" height="${panelH - 4}" rx="24" ry="24" fill="#ffffff" stroke="#d0d5dd" stroke-width="4"/></svg>`,
    );
    layers.push({ input: border, left: MARGIN, top });
    const label = await renderText(sides[i].label, { bold: true, size: 46, width: contentW - 80, align: "right" });
    layers.push({ input: label.input, left: MARGIN + contentW - 40 - label.width, top: top + 28 });
    const boxTop = top + 28 + label.height + 24;
    const boxW = contentW - 80;
    const boxH = top + panelH - 40 - boxTop;
    const doc = await fitDocument(sides[i].buffer, boxW, boxH);
    layers.push({
      input: doc.input,
      left: MARGIN + 40 + Math.round((boxW - doc.width) / 2),
      top: boxTop + Math.round((boxH - doc.height) / 2),
    });
  }

  return sharp({
    create: { width: CANVAS_W, height: CANVAS_H, channels: 3, background: "#ffffff" },
  })
    .composite(layers)
    .jpeg({ quality: JPEG_QUALITY, chromaSubsampling: "4:4:4", mozjpeg: true })
    .withMetadata({ density: 300 })
    .toBuffer();
}

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

function kyc() {
  return require("./freelancerAccountActivationKycService");
}

function audit(entry) {
  return require("./superAdminUsersControlService").writeAudit(entry);
}

async function summarizeApprovedExport() {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE id_front_file_key IS NULL OR id_back_file_key IS NULL)::int AS missing
       FROM freelancer_account_activation_requests
      WHERE status = 'approved' AND invalidated_at IS NULL`,
  );
  const total = rows[0]?.total || 0;
  const missing = rows[0]?.missing || 0;
  return { total, exportable: total - missing, missingSides: missing };
}

async function loadApprovedPage(afterId) {
  const { rows } = await pool.query(
    `SELECT id, freelancer_user_id, status,
            (id_front_file_key IS NOT NULL) AS has_front,
            (id_back_file_key IS NOT NULL) AS has_back
       FROM freelancer_account_activation_requests
      WHERE status = 'approved' AND invalidated_at IS NULL AND id > $1
      ORDER BY id ASC
      LIMIT $2`,
    [afterId, PAGE_SIZE],
  );
  return rows;
}

async function isStillExportable(requestId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM freelancer_account_activation_requests
      WHERE id = $1 AND status = 'approved' AND invalidated_at IS NULL`,
    [requestId],
  );
  return rows.length > 0;
}

async function buildCombinedForRequest(requestId, generatedAt) {
  const [front, back] = await Promise.all([
    kyc().fetchAdminKycFileBytes({ requestId, side: "front" }),
    kyc().fetchAdminKycFileBytes({ requestId, side: "back" }),
  ]);
  return composeIdentitySheetJpg({ requestId, front: front.buffer, back: back.buffer, generatedAt });
}

/* ------------------------------------------------------------------ */
/* Individual download                                                 */
/* ------------------------------------------------------------------ */

async function buildApprovedIdentityImage({ requestId, actorUserId, roleNames, channel = "web" }) {
  assertExportPermission(roleNames);
  const id = Number(requestId);
  const { rows } = await pool.query(
    `SELECT id, freelancer_user_id, status, invalidated_at, id_front_file_key, id_back_file_key
       FROM freelancer_account_activation_requests WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) {
    throw createAppError("Activation request not found.", 404, {
      exposeToClient: true,
      publicCode: "ACCOUNT_ACTIVATION_REQUEST_NOT_FOUND",
    });
  }
  if (row.status !== "approved" || row.invalidated_at) {
    throw createAppError("Only approved identities can be downloaded.", 409, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_NOT_APPROVED",
    });
  }
  if (!row.id_front_file_key || !row.id_back_file_key) {
    throw createAppError("Both identity sides are required.", 409, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_SIDES_MISSING",
    });
  }
  const jpg = await buildCombinedForRequest(id, new Date());
  await audit({
    actorAdminId: actorUserId,
    targetUserId: row.freelancer_user_id,
    action: "kyc_identity_image_downloaded",
    reason: "approved identity combined image downloaded",
    metadata: {
      kycRequestId: String(id),
      role: primaryExportRole(roleNames),
      channel: channel === "android" ? "android" : "web",
      outcome: "success",
    },
  });
  return { buffer: jpg, fileName: identityFileName(id) };
}

/* ------------------------------------------------------------------ */
/* Bulk export: tickets, lock, progress                                */
/* ------------------------------------------------------------------ */

const tickets = new Map(); // tokenHash -> ticket
let activeJob = null; // { id, actorUserId, role, total, processed, exported, failed, startedAt }
let lastJobByActor = new Map(); // actorUserId -> finished job snapshot

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function purgeExpiredTickets(now = Date.now()) {
  for (const [key, t] of tickets) {
    if (t.expiresAt <= now) tickets.delete(key);
  }
}

async function verifyRecentPassword(actorUserId, password) {
  const { rows } = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [actorUserId]);
  const hash = rows[0]?.password_hash;
  if (!hash) {
    throw createAppError("Password re-authentication is not available for this account.", 403, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_REAUTH_UNAVAILABLE",
    });
  }
  const ok = await bcrypt.compare(String(password || ""), hash);
  if (!ok) {
    throw createAppError("Incorrect password.", 400, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_REAUTH_FAILED",
    });
  }
}

async function createApprovedExportTicket({ actorUserId, roleNames, password, channel = "web" }) {
  assertExportPermission(roleNames);
  if (activeJob) {
    throw createAppError("An identity export is already running.", 409, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_IN_PROGRESS",
    });
  }
  try {
    await verifyRecentPassword(actorUserId, password);
  } catch (err) {
    await audit({
      actorAdminId: actorUserId,
      targetUserId: actorUserId,
      action: "kyc_approved_export_reauth_failed",
      reason: "approved identities export re-authentication failed",
      metadata: { role: primaryExportRole(roleNames), scope: "approved", channel },
    }).catch(() => {});
    throw err;
  }
  purgeExpiredTickets();
  for (const [key, t] of tickets) {
    if (t.actorUserId === actorUserId) tickets.delete(key);
  }
  const summary = await summarizeApprovedExport();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + TICKET_TTL_MS;
  tickets.set(hashToken(token), {
    actorUserId,
    role: primaryExportRole(roleNames),
    channel: channel === "android" ? "android" : "web",
    expiresAt,
  });
  return { token, expiresAt: new Date(expiresAt).toISOString(), ...summary };
}

function consumeTicket(token) {
  purgeExpiredTickets();
  const key = hashToken(token);
  const t = tickets.get(key);
  if (!t) {
    throw createAppError("Export link expired or already used.", 410, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_TICKET_INVALID",
    });
  }
  tickets.delete(key); // single use
  return t;
}

function getExportProgress(actorUserId) {
  if (activeJob && activeJob.actorUserId === actorUserId) {
    return { running: true, ...publicJob(activeJob) };
  }
  if (activeJob) return { running: true, otherActor: true };
  const last = lastJobByActor.get(actorUserId);
  return last ? { running: false, ...last } : { running: false };
}

function publicJob(job) {
  return {
    jobId: job.id,
    total: job.total,
    processed: job.processed,
    exported: job.exported,
    failed: job.failed.length,
    failedRequests: job.failed.slice(0, 200),
    outcome: job.outcome || null,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt || null,
  };
}

function buildReport(job) {
  const lines = [
    "OrderzHouse — Approved identities export report",
    `Generated (UTC): ${new Date().toISOString()}`,
    `Scope: approved identity requests only`,
    `Approved requests found: ${job.total}`,
    `Images exported: ${job.exported}`,
    `Failed records: ${job.failed.length}`,
    `Skipped (approval invalidated by recapture during export): ${job.skippedInvalidated || 0}`,
    `Outcome: ${job.failed.length ? "INCOMPLETE — see failed records below" : "COMPLETE"}`,
    "",
  ];
  if (job.failed.length) {
    lines.push("Failed records (request id — reason):");
    for (const f of job.failed) lines.push(`  #${f.requestId} — ${f.reason}`);
  }
  lines.push("", "Confidential — OrderzHouse internal use only.");
  return lines.join("\n");
}

function failureReason(err) {
  const code = err?.publicCode || err?.code;
  if (code === "KYC_EXPORT_SIDES_MISSING") return "missing_document_side";
  if (code === "KYC_STORAGE_UNAVAILABLE") return "storage_unavailable";
  if (err?.statusCode === 404) return "document_not_found";
  return "image_processing_failed";
}

async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(runners);
  return results;
}

/** Wait for the response buffer to flush; a disconnect must also end the wait (it holds the export lock). */
function waitForDrainOrClose(res) {
  if (res.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const events = ["drain", "close", "error"];
    const settle = () => {
      for (const e of events) res.removeListener(e, settle);
      resolve();
    };
    for (const e of events) res.once(e, settle);
  });
}

/**
 * Stream the approved-identities ZIP into `res`. The ticket is single-use.
 * Writes nothing to disk; pending/rejected requests are never selected.
 */
async function streamApprovedExport({ token, res, onClose }) {
  const ticket = consumeTicket(token);
  if (activeJob) {
    throw createAppError("An identity export is already running.", 409, {
      exposeToClient: true,
      publicCode: "KYC_EXPORT_IN_PROGRESS",
    });
  }
  // Take the lock synchronously (before any await) so two simultaneous
  // downloads can never both pass the check above.
  const job = {
    id: crypto.randomUUID(),
    actorUserId: ticket.actorUserId,
    role: ticket.role,
    channel: ticket.channel,
    total: 0,
    processed: 0,
    exported: 0,
    failed: [],
    startedAt: new Date().toISOString(),
  };
  activeJob = job;
  let summary;
  try {
    summary = await summarizeApprovedExport();
  } catch (err) {
    activeJob = null;
    throw err;
  }
  job.total = summary.total;

  let aborted = false;
  const archive = new ZipArchive({ store: true });
  let markClosed;
  const closed = new Promise((resolve) => {
    markClosed = resolve;
  });
  res.on("close", () => {
    if (!res.writableFinished) {
      aborted = true;
      archive.abort();
    }
    markClosed();
    if (onClose) onClose();
  });

  res.status(200);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="OrderzHouse_Approved_Identities.zip"');
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("X-Export-Total", String(summary.total));
  archive.pipe(res);

  const generatedAt = new Date();
  let outcome = "complete";
  try {
    let afterId = 0;
    for (;;) {
      if (aborted) break;
      const page = await loadApprovedPage(afterId);
      if (!page.length) break;
      afterId = page[page.length - 1].id;
      await runPool(page, CONCURRENCY, async (row) => {
        if (aborted) return;
        if (row.status !== "approved") return; // defensive: approved-only
        if (!row.has_front || !row.has_back) {
          job.failed.push({ requestId: row.id, reason: "missing_document_side" });
          job.processed += 1;
          return;
        }
        try {
          // Eligibility re-check at stream time: an approval invalidated by a recapture request
          // after this ticket was issued (or after the page was read) is never exported.
          if (!(await isStillExportable(row.id))) {
            job.skippedInvalidated = (job.skippedInvalidated || 0) + 1;
            job.processed += 1;
            return;
          }
          const jpg = await buildCombinedForRequest(row.id, generatedAt);
          if (aborted) return;
          archive.append(jpg, { name: identityFileName(row.id), date: generatedAt });
          job.exported += 1;
        } catch (err) {
          job.failed.push({ requestId: row.id, reason: failureReason(err) });
        }
        job.processed += 1;
      });
      // Back-pressure: let the archive flush before fetching the next page.
      if (res.writableNeedDrain) {
        await waitForDrainOrClose(res);
      }
      if (res.destroyed && !res.writableFinished) aborted = true;
    }
    if (aborted) {
      outcome = "aborted";
    } else {
      archive.append(buildReport(job), { name: "EXPORT_REPORT.txt", date: generatedAt });
      outcome = job.failed.length ? "partial" : "complete";
      // finalize() may never settle once the client is gone.
      await Promise.race([archive.finalize(), closed]);
      if (aborted) outcome = "aborted";
    }
  } catch (err) {
    outcome = "failed";
    archive.abort();
    if (!res.headersSent) throw err;
    res.destroy(err);
  } finally {
    job.outcome = outcome;
    job.finishedAt = new Date().toISOString();
    activeJob = null;
    lastJobByActor.set(job.actorUserId, publicJob(job));
    await audit({
      actorAdminId: job.actorUserId,
      targetUserId: job.actorUserId,
      action: "kyc_approved_identities_exported",
      reason: "approved identities bulk ZIP export",
      metadata: {
        jobId: job.id,
        role: job.role,
        scope: "approved",
        channel: job.channel,
        recordCount: job.total,
        exportedCount: job.exported,
        failedCount: job.failed.length,
        failedRequestIds: job.failed.slice(0, 200).map((f) => String(f.requestId)),
        outcome,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
      },
    }).catch(() => {});
  }
  return publicJob(job);
}

function __resetForTests() {
  tickets.clear();
  activeJob = null;
  lastJobByActor = new Map();
}

module.exports = {
  CANVAS_W,
  CANVAS_H,
  canExportApprovedIdentities,
  composeIdentitySheetJpg,
  identityFileName,
  waitForDrainOrClose,
  summarizeApprovedExport,
  buildApprovedIdentityImage,
  createApprovedExportTicket,
  streamApprovedExport,
  getExportProgress,
  buildReport,
  __resetForTests,
};
