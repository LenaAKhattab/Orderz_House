/**
 * Identity Verification Center 2.0 — focused unit tests (no real database; pool.query is stubbed).
 * Run: node --test test/identityVerificationCenter.test.js
 */
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://127.0.0.1:5432/identity_verification_center_placeholder";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const db = require("../src/config/db");
const usersControl = require("../src/services/superAdminUsersControlService");
const service = require("../src/services/freelancerAccountActivationKycService");

const calls = [];
let responder = () => ({ rows: [] });
db.pool.query = async (sql, params) => {
  calls.push({ sql: String(sql), params: params || [] });
  return responder(String(sql), params || []);
};

function schemaOk(sql) {
  return /information_schema|to_regclass/i.test(sql) ? { rows: [{ ok: true, exists: true, reg: "x", c: 1 }] } : null;
}

beforeEach(() => {
  calls.length = 0;
  service.clearSchemaCache();
});

describe("list — server-side filters, sorting, counters", () => {
  it("applies status, search (name/email/membership id/request id), review range, reviewer, oldest sort and paging", async () => {
    responder = (sql) => {
      const s = schemaOk(sql);
      if (s) return s;
      if (/GROUP BY (status|1)/.test(sql)) {
        return { rows: [{ status: "pending_review", c: 4 }, { status: "approved", c: 9 }, { status: "rejected", c: 2 }] };
      }
      if (/COUNT\(\*\)::int AS c/.test(sql)) return { rows: [{ c: 1 }] };
      if (/DISTINCT r\.reviewed_by_user_id/.test(sql)) return { rows: [{ id: 7, name: "Rana Admin" }] };
      return {
        rows: [
          {
            id: 18, freelancer_user_id: 50, status: "approved", submitted_at: "2026-12-01T00:00:00Z",
            reviewed_at: "2026-12-02T00:00:00Z", reviewed_by_user_id: 7, resubmission_count: 1,
            id_front_file_key: "k1", id_back_file_key: "k2", freelancer_name: "Synthetic Person",
            freelancer_email: "synthetic@orderzhouse.test", freelancer_account_id: "ABC123", reviewer_name: "Rana Admin",
          },
        ],
      };
    };
    const out = await service.listActivationRequestsForAdmin({
      status: "approved",
      search: "#18",
      reviewedFrom: "2026-12-01",
      reviewedTo: "2026-12-31T23:59:59",
      reviewerId: "7",
      sort: "oldest",
      page: 2,
      limit: 10,
    });
    const listCall = calls.find((c) => /LIMIT \$\d+ OFFSET \$\d+/.test(c.sql));
    assert.ok(listCall, "list query issued");
    assert.match(listCall.sql, /r\.status = 'approved' AND r\.invalidated_at IS NULL/);
    assert.match(listCall.sql, /u\.account_id::text/);
    assert.match(listCall.sql, /OR r\.id = \$\d+/);
    assert.match(listCall.sql, /r\.reviewed_at >= /);
    assert.match(listCall.sql, /r\.reviewed_at <= /);
    assert.match(listCall.sql, /r\.reviewed_by_user_id = /);
    assert.match(listCall.sql, /ORDER BY r\.submitted_at ASC, r\.id ASC/);
    assert.ok(listCall.params.includes(18), "numeric request id searched");
    assert.deepEqual(listCall.params.slice(-2), [10, 10], "limit + offset for page 2");
    assert.doesNotMatch(listCall.sql, /file_key\s*AS|id_number/i);
    assert.deepEqual(out.counts, { pending_review: 4, approved: 9, rejected: 2, recapture_required: 1, all: 15 });
    assert.equal(out.sort, "oldest");
    assert.equal(out.items[0].freelancerAccountId, "ABC123");
    assert.equal(out.items[0].reviewerName, "Rana Admin");
    assert.equal(out.items[0].resubmissionCount, 1);
    assert.deepEqual(out.reviewers, [{ id: "7", name: "Rana Admin" }]);
    assert.ok(!("idFrontFileKey" in out.items[0]), "storage keys never returned");
  });

  it("defaults to newest first and ignores an unknown status value", async () => {
    responder = (sql) => schemaOk(sql) || (/COUNT/.test(sql) ? { rows: [{ c: 0 }] } : { rows: [] });
    const out = await service.listActivationRequestsForAdmin({ status: "approved; DROP TABLE x" });
    const listCall = calls.find((c) => /LIMIT \$\d+ OFFSET \$\d+/.test(c.sql));
    assert.match(listCall.sql, /ORDER BY r\.submitted_at DESC, r\.id DESC/);
    assert.doesNotMatch(listCall.sql, /r\.status = /);
    assert.equal(out.sort, "newest");
  });
});

describe("print audit", () => {
  it("records only metadata in the admin audit trail", async () => {
    responder = (sql) =>
      schemaOk(sql) || {
        rows: [{ id: 18, freelancer_user_id: 50, status: "approved", id_front_file_key: "a", id_back_file_key: "b" }],
      };
    const writes = [];
    const orig = usersControl.writeAudit;
    usersControl.writeAudit = async (p) => {
      writes.push(p);
      return { id: "1", createdAt: "2026-12-21T00:00:00Z" };
    };
    try {
      const out = await service.recordIdentityPrintInitiated({ requestId: 18, actorUserId: 7, channel: "android" });
      assert.equal(out.recorded, true);
      assert.equal(writes.length, 1);
      assert.equal(writes[0].action, "kyc_identity_print_initiated");
      assert.equal(writes[0].targetUserId, 50);
      assert.deepEqual(writes[0].metadata, { kycRequestId: "18", requestStatus: "approved", channel: "android" });
      assert.doesNotMatch(JSON.stringify(writes[0]), /file_key|"a"|"b"/);
    } finally {
      usersControl.writeAudit = orig;
    }
  });

  it("refuses when a document side is missing (no misleading record)", async () => {
    responder = (sql) =>
      schemaOk(sql) || { rows: [{ id: 19, freelancer_user_id: 50, status: "pending_review", id_front_file_key: "a", id_back_file_key: null }] };
    await assert.rejects(
      () => service.recordIdentityPrintInitiated({ requestId: 19, actorUserId: 7 }),
      (err) => err.statusCode === 409 || err.status === 409,
    );
  });
});

describe("wiring and preserved rules", () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

  it("print-audit route uses the same admin + super_admin guard as the queue", () => {
    const routes = read("src/routes/superAdminFreelancerAccountActivationKycRoutes.js");
    assert.match(routes, /const guard = \[requireAuth, requireAdmin\]/);
    assert.match(routes, /"\/freelancer-activation-requests\/:id\/print-audit",\s*\.\.\.guard/);
  });

  it("approval keeps the row lock, accepts optional notes and never rewrites a decided request", () => {
    const svc = read("src/services/freelancerAccountActivationKycService.js");
    assert.match(svc, /FOR UPDATE/);
    assert.match(svc, /admin_notes = COALESCE\(\$3, admin_notes\)/);
    assert.match(svc, /Only pending requests can be approved/);
    assert.match(svc, /Only pending requests can be rejected/);
  });

  it("detail returns history and next pending without exposing storage keys", () => {
    const svc = read("src/services/freelancerAccountActivationKycService.js");
    const detail = svc.slice(svc.indexOf("async function getActivationRequestForAdmin"), svc.indexOf("async function recordIdentityPrintInitiated"));
    assert.match(detail, /nextPendingId/);
    assert.match(detail, /history:/);
    assert.doesNotMatch(detail, /file_key\s*,|fileKey:/);
  });
});
