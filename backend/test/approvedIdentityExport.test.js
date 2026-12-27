/**
 * Approved identities archive export — focused unit tests.
 * No real database (pool.query stubbed) and no real documents: inputs are
 * synthetic images generated in-process. Run: node --test test/approvedIdentityExport.test.js
 */
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/approved_identity_export_placeholder";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const bcrypt = require("bcrypt");
const sharp = require("sharp");

const db = require("../src/config/db");
const usersControl = require("../src/services/superAdminUsersControlService");
const kyc = require("../src/services/freelancerAccountActivationKycService");
const exporter = require("../src/services/approvedIdentityExportService");

const calls = [];
const audits = [];
let responder = () => ({ rows: [] });
db.pool.query = async (sql, params) => {
  calls.push({ sql: String(sql), params: params || [] });
  return responder(String(sql), params || []);
};
usersControl.writeAudit = async (entry) => {
  audits.push(entry);
  return { id: audits.length, createdAt: new Date().toISOString() };
};

async function syntheticDoc(color, w = 1000, h = 630) {
  return sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();
}

let docs;
kyc.fetchAdminKycFileBytes = async ({ requestId, side }) => {
  if (Number(requestId) === 666) {
    const e = new Error("storage");
    e.publicCode = "KYC_STORAGE_UNAVAILABLE";
    throw e;
  }
  return { buffer: side === "front" ? docs.front : docs.back, mimeType: "image/jpeg" };
};

const PASSWORD_HASH = bcrypt.hashSync("Correct-Horse-1", 4);
const APPROVED = [
  { id: 240, freelancer_user_id: 1, status: "approved", has_front: true, has_back: true },
  { id: 241, freelancer_user_id: 2, status: "approved", has_front: true, has_back: true },
  { id: 242, freelancer_user_id: 3, status: "approved", has_front: true, has_back: false },
  { id: 666, freelancer_user_id: 4, status: "approved", has_front: true, has_back: true },
];

function approvedResponder(rows = APPROVED) {
  return (sql, params) => {
    if (/FROM users WHERE id/.test(sql)) return { rows: [{ password_hash: PASSWORD_HASH }] };
    if (/COUNT\(\*\)::int AS total/.test(sql)) {
      return { rows: [{ total: rows.length, missing: rows.filter((r) => !r.has_front || !r.has_back).length }] };
    }
    if (/WHERE id = \$1 AND status = 'approved' AND invalidated_at IS NULL/.test(sql)) {
      const hit = rows.find((r) => Number(r.id) === Number(params[0]));
      return { rows: hit && !hit.invalidatedLater ? [{ "?column?": 1 }] : [] };
    }
    if (/status = 'approved' AND invalidated_at IS NULL AND id > \$1/.test(sql)) {
      const after = Number(params[0]);
      const limit = Number(params[1]);
      return { rows: rows.filter((r) => r.id > after).slice(0, limit) };
    }
    return { rows: [] };
  };
}

function fakeRes() {
  const res = new PassThrough();
  const chunks = [];
  res.on("data", (c) => chunks.push(c));
  res.headers = {};
  res.statusCode = 0;
  res.headersSent = false;
  res.status = (c) => {
    res.statusCode = c;
    return res;
  };
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
    res.headersSent = true;
  };
  res.body = () => Buffer.concat(chunks);
  return res;
}

function zipEntryNames(buf) {
  const names = [];
  let i = 0;
  while ((i = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), i)) !== -1) {
    const nameLen = buf.readUInt16LE(i + 28);
    const extraLen = buf.readUInt16LE(i + 30);
    const commentLen = buf.readUInt16LE(i + 32);
    names.push(buf.slice(i + 46, i + 46 + nameLen).toString("utf8"));
    i += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

beforeEach(async () => {
  calls.length = 0;
  audits.length = 0;
  exporter.__resetForTests();
  docs = docs || { front: await syntheticDoc("#3366cc"), back: await syntheticDoc("#cc6633", 800, 1200) };
});

describe("combined identity image", () => {
  it("is a 2480×3508 white A4 JPG at 300 dpi with both sides", async () => {
    const jpg = await exporter.composeIdentitySheetJpg({ requestId: 240, front: docs.front, back: docs.back });
    const meta = await sharp(jpg).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 2480);
    assert.equal(meta.height, 3508);
    assert.equal(meta.density, 300);
    const { data, info } = await sharp(jpg).raw().toBuffer({ resolveWithObject: true });
    const px = (x, y) => data.slice((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3);
    const corner = px(5, 5);
    assert.ok(corner.every((v) => v > 245), "white background");
    // Front (blue) in the upper half, back (orange) in the lower half — both present.
    let blue = 0;
    let orange = 0;
    for (let y = 0; y < info.height; y += 20) {
      const p = px(1240, y);
      if (p[2] > 180 && p[0] < 90) blue += y < info.height / 2 ? 1 : -1000;
      if (p[0] > 180 && p[2] < 90) orange += y > info.height / 2 ? 1 : -1000;
    }
    assert.ok(blue > 0, "front side rendered in the upper panel");
    assert.ok(orange > 0, "back side rendered in the lower panel");
  });

  it("preserves the document aspect ratio (no cropping)", async () => {
    const jpg = await exporter.composeIdentitySheetJpg({ requestId: 1, front: docs.front, back: docs.back });
    const { data, info } = await sharp(jpg).raw().toBuffer({ resolveWithObject: true });
    let minX = Infinity;
    let maxX = -1;
    let minY = Infinity;
    let maxY = -1;
    for (let y = 0; y < info.height / 2; y += 2) {
      for (let x = 0; x < info.width; x += 2) {
        const o = (y * info.width + x) * 3;
        if (data[o + 2] > 180 && data[o] < 90 && data[o + 1] < 140) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      }
    }
    const ratio = (maxX - minX) / (maxY - minY);
    assert.ok(Math.abs(ratio - 1000 / 630) < 0.03, `aspect ratio kept (${ratio})`);
  });

  it("uses request-id file names without personal data", () => {
    assert.equal(exporter.identityFileName(240), "Identity_000240.jpg");
    assert.equal(exporter.identityFileName("7"), "Identity_000007.jpg");
  });

  it("refuses to compose when a side is missing", async () => {
    await assert.rejects(
      exporter.composeIdentitySheetJpg({ requestId: 1, front: docs.front, back: null }),
      (e) => e.publicCode === "KYC_EXPORT_SIDES_MISSING",
    );
  });
});

describe("individual download", () => {
  it("only approved requests; audited without document content", async () => {
    responder = (sql) =>
      /WHERE id = \$1/.test(sql)
        ? { rows: [{ id: 9, freelancer_user_id: 50, status: "pending_review", id_front_file_key: "a", id_back_file_key: "b" }] }
        : { rows: [] };
    await assert.rejects(
      exporter.buildApprovedIdentityImage({ requestId: 9, actorUserId: 7, roleNames: ["admin"] }),
      (e) => e.publicCode === "KYC_EXPORT_NOT_APPROVED",
    );
    responder = (sql) =>
      /WHERE id = \$1/.test(sql)
        ? { rows: [{ id: 9, freelancer_user_id: 50, status: "approved", id_front_file_key: "a", id_back_file_key: "b" }] }
        : { rows: [] };
    const out = await exporter.buildApprovedIdentityImage({
      requestId: 9,
      actorUserId: 7,
      roleNames: ["super_admin"],
      channel: "android",
    });
    assert.equal(out.fileName, "Identity_000009.jpg");
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, "kyc_identity_image_downloaded");
    assert.deepEqual(Object.keys(audits[0].metadata).sort(), ["channel", "kycRequestId", "outcome", "role"]);
    assert.equal(audits[0].metadata.role, "super_admin");
  });

  it("rejects roles outside admin/super_admin", async () => {
    await assert.rejects(
      exporter.buildApprovedIdentityImage({ requestId: 9, actorUserId: 7, roleNames: ["freelancer"] }),
      (e) => e.publicCode === "KYC_EXPORT_FORBIDDEN",
    );
    assert.equal(exporter.canExportApprovedIdentities(["client"]), false);
    assert.equal(exporter.canExportApprovedIdentities(["admin"]), true);
  });
});

describe("bulk export", () => {
  it("requires the correct password and audits the failure", async () => {
    responder = approvedResponder();
    await assert.rejects(
      exporter.createApprovedExportTicket({ actorUserId: 7, roleNames: ["admin"], password: "wrong" }),
      (e) => e.publicCode === "KYC_EXPORT_REAUTH_FAILED",
    );
    assert.equal(audits[0].action, "kyc_approved_export_reauth_failed");
  });

  it("streams one JPG per approved request across pages, reports failures, single-use ticket, audits", async () => {
    // 205 approved requests → three server pages of 100 — none may be omitted.
    const many = Array.from({ length: 205 }, (_, i) => ({
      id: 1000 + i,
      freelancer_user_id: i + 1,
      status: "approved",
      has_front: true,
      has_back: true,
    }));
    const rows = [...APPROVED, ...many];
    responder = approvedResponder(rows);
    const ticket = await exporter.createApprovedExportTicket({
      actorUserId: 7,
      roleNames: ["admin"],
      password: "Correct-Horse-1",
    });
    assert.equal(ticket.total, 209);
    assert.equal(ticket.missingSides, 1);

    const res = fakeRes();
    const done = new Promise((r) => res.on("end", r));
    const job = await exporter.streamApprovedExport({ token: ticket.token, res });
    await done;
    const names = zipEntryNames(res.body());
    const jpgs = names.filter((n) => n.endsWith(".jpg"));
    assert.equal(jpgs.length, 207, "one JPG per exportable approved request");
    assert.equal(new Set(jpgs).size, jpgs.length);
    assert.ok(jpgs.includes("Identity_000240.jpg"));
    assert.ok(jpgs.includes("Identity_001204.jpg"), "last page included");
    assert.ok(!jpgs.includes("Identity_000242.jpg"));
    assert.ok(names.includes("EXPORT_REPORT.txt"));
    assert.equal(res.headers["content-type"], "application/zip");
    assert.equal(job.outcome, "partial");
    assert.equal(job.failed, 2);
    assert.deepEqual(
      job.failedRequests.map((f) => `${f.requestId}:${f.reason}`).sort(),
      ["242:missing_document_side", "666:storage_unavailable"],
    );
    // Only approved rows are ever selected.
    const selects = calls.filter((c) => /FROM freelancer_account_activation_requests/.test(c.sql));
    assert.ok(selects.every((c) => /status = 'approved'/.test(c.sql)));
    // Paginated retrieval.
    assert.ok(calls.filter((c) => /id > \$1/.test(c.sql)).length >= 3);

    const a = audits.find((x) => x.action === "kyc_approved_identities_exported");
    assert.ok(a);
    assert.equal(a.metadata.recordCount, 209);
    assert.equal(a.metadata.exportedCount, 207);
    assert.equal(a.metadata.failedCount, 2);
    assert.equal(a.metadata.scope, "approved");
    assert.equal(a.metadata.role, "admin");
    assert.equal(a.metadata.outcome, "partial");
    assert.ok(a.metadata.startedAt && a.metadata.finishedAt);
    assert.ok(!JSON.stringify(a).includes("file_key"));

    // Ticket is single-use.
    await assert.rejects(
      exporter.streamApprovedExport({ token: ticket.token, res: fakeRes() }),
      (e) => e.publicCode === "KYC_EXPORT_TICKET_INVALID",
    );
    const progress = exporter.getExportProgress(7);
    assert.equal(progress.running, false);
    assert.equal(progress.processed, 209);
  });

  it("prevents duplicate concurrent export jobs", async () => {
    responder = approvedResponder();
    const t1 = await exporter.createApprovedExportTicket({ actorUserId: 7, roleNames: ["admin"], password: "Correct-Horse-1" });
    const t2 = await exporter.createApprovedExportTicket({ actorUserId: 8, roleNames: ["super_admin"], password: "Correct-Horse-1" });
    const res = fakeRes();
    const done = new Promise((r) => res.on("end", r));
    const running = exporter.streamApprovedExport({ token: t1.token, res });
    await assert.rejects(
      exporter.streamApprovedExport({ token: t2.token, res: fakeRes() }),
      (e) => e.publicCode === "KYC_EXPORT_IN_PROGRESS",
    );
    await assert.rejects(
      exporter.createApprovedExportTicket({ actorUserId: 8, roleNames: ["admin"], password: "Correct-Horse-1" }),
      (e) => e.publicCode === "KYC_EXPORT_IN_PROGRESS",
    );
    await running;
    await done;
  });

  it("a client disconnect during back-pressure releases the export lock and is audited", async () => {
    responder = approvedResponder();
    const t = await exporter.createApprovedExportTicket({
      actorUserId: 1, roleNames: ["admin"], password: "Correct-Horse-1",
    });
    const res = fakeRes();
    // Buffer reported full, then the browser goes away: "drain" will never come.
    Object.defineProperty(res, "writableNeedDrain", {
      get: () => {
        setImmediate(() => res.destroy());
        return true;
      },
    });
    const job = await exporter.streamApprovedExport({ token: t.token, res });
    assert.equal(job.outcome, "aborted");
    assert.equal(exporter.getExportProgress(1).running, false);
    assert.equal(audits.filter((a) => a.action === "kyc_approved_identities_exported").length, 1);
  });

  it("never writes export files to disk", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src", "services", "approvedIdentityExportService.js"), "utf8");
    assert.ok(!/writeFile|createWriteStream|mkdtemp|tmpdir/.test(src));
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(src), "no external processing service");
  });
});

describe("routes", () => {
  it("guards export routes; download is ticket-only; registered before /:id", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "src", "routes", "superAdminFreelancerAccountActivationKycRoutes.js"),
      "utf8",
    );
    for (const p of ["approved-export/summary", "approved-export/progress", "approved-export/tickets", ":id/combined-image"]) {
      const re = new RegExp(`"/freelancer-activation-requests/${p.replace("/", "\\/")}",\\s*\\.\\.\\.guard`);
      assert.ok(re.test(src), `${p} guarded`);
    }
    assert.ok(src.indexOf("approved-export/summary") < src.indexOf('"/freelancer-activation-requests/:id", ...guard'));
  });
});


describe("recapture invalidation during export", () => {
  it("re-checks eligibility per row: an approval invalidated after the ticket was issued is skipped", async () => {
    const rows = APPROVED.map((r, i) => (i === 0 ? { ...r, invalidatedLater: true } : r));
    responder = approvedResponder(rows);
    const ticket = await exporter.createApprovedExportTicket({ actorUserId: 7, roleNames: ["admin"], password: "Correct-Horse-1" });
    const res = fakeRes();
    const done = new Promise((r) => res.on("end", r));
    await exporter.streamApprovedExport({ token: ticket.token, res });
    await done;
    const names = zipEntryNames(res.body());
    assert.ok(!names.includes(`Identity_${String(APPROVED[0].id).padStart(6, "0")}_individual.jpg`), "invalidated row not exported");
  });
});
