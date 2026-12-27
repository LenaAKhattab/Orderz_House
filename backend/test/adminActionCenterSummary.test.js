/**
 * Admin action-center summary — unit tests (no DB).
 * Run: node --test test/adminActionCenterSummary.test.js
 */
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://127.0.0.1:5432/admin_action_center_placeholder";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  toCount,
  safeCount,
  withTimeout,
  EMPTY_COUNTS,
  buildEmptySummary,
  ARTICLE_ATTENTION_SQL,
  PANTRY_ATTENTION_SQL,
  COUNT_STATEMENT_TIMEOUT_MS,
} = require("../src/services/adminActionCenterSummaryService");

describe("adminActionCenterSummaryService helpers", () => {
  it("toCount floors and clamps", () => {
    assert.equal(toCount(3.9), 3);
    assert.equal(toCount(-2), 0);
    assert.equal(toCount("4"), 4);
    assert.equal(toCount(null), 0);
  });

  it("safeCount returns fallback 0 + error on failure", async () => {
    const ok = await safeCount("x", async () => 5, { timeoutMs: 1000 });
    assert.equal(ok.ok, true);
    assert.equal(ok.value, 5);

    const bad = await safeCount(
      "y",
      async () => {
        throw new Error("boom");
      },
      { timeoutMs: 1000 },
    );
    assert.equal(bad.ok, false);
    assert.equal(bad.value, 0);
    assert.match(bad.error, /boom/);
  });

  it("withTimeout rejects slow counts", async () => {
    await assert.rejects(
      () =>
        withTimeout(
          new Promise((resolve) => setTimeout(() => resolve(1), 200)),
          30,
          "slow",
        ),
      /slow_timeout/,
    );
  });

  it("EMPTY_COUNTS has all required keys", () => {
    for (const key of [
      "identityPendingCount",
      "paidActivationPendingCount",
      "packageAssignmentCount",
      "pantryPendingCount",
      "articlesPendingCount",
      "feedbackPendingCount",
      "unreadNotificationsCount",
    ]) {
      assert.equal(Object.prototype.hasOwnProperty.call(EMPTY_COUNTS, key), true);
      assert.equal(EMPTY_COUNTS[key], 0);
    }
  });

  it("buildEmptySummary returns stable fallback + partialErrors", () => {
    const summary = buildEmptySummary([{ key: "summary", error: "boom" }]);
    assert.equal(summary.identityPendingCount, 0);
    assert.equal(summary.feedbackPendingCount, 0);
    assert.equal(summary.partialErrors.length, 1);
    assert.ok(summary.updatedAt);
  });

  it("uses statement_timeout helper and pure KYC count (source contract)", () => {
    const root = path.join(__dirname, "..");
    const service = fs.readFileSync(
      path.join(root, "src/services/adminActionCenterSummaryService.js"),
      "utf8",
    );
    assert.match(service, /COUNT_STATEMENT_TIMEOUT_MS/);
    assert.equal(COUNT_STATEMENT_TIMEOUT_MS >= 1000, true);
    assert.match(service, /withDbStatementTimeout/);
    assert.doesNotMatch(service, /listActivationRequestsForAdmin/);

    const kyc = fs.readFileSync(
      path.join(root, "src/services/freelancerAccountActivationKycService.js"),
      "utf8",
    );
    const start = kyc.indexOf("async function countPendingReviewRequestsForAdmin");
    const end = kyc.indexOf("async function getActivationRequestForAdmin", start);
    assert.ok(start >= 0 && end > start);
    const fnBody = kyc.slice(start, end);
    assert.match(fnBody, /SELECT COUNT\(\*\)::int AS c/);
    assert.match(fnBody, /pending_review/);
    assert.doesNotMatch(fnBody, /JOIN users/);
    assert.doesNotMatch(fnBody, /LIMIT /);
  });
});

describe("bid collection attention rule", () => {
  const ROUND = [null, "collecting", "threshold_reached", "eligible_for_assignment", "assigned", "minimum_not_met", "cancelled", "locked"];
  const OUTCOME = [null, "threshold_reached", "minimum_not_met", "assigned"];
  const ARTICLE = ["draft", "published", "closed", "cancelled"];
  const PANTRY = ["draft", "open_for_bids", "assigned", "in_progress", "submitted", "revision_requested", "approved", "archived"];

  /** Evaluates the SQL condition itself (only COALESCE / IN / NOT IN / = / AND / OR are used). */
  function compile(sql, alias) {
    const js = sql
      .replace(/COALESCE\(([\w.]+), ''\)/g, "($1 || '')")
      .replace(/(\([\w.]+ \|\| ''\)|[\w.]+) NOT IN \(([^)]*)\)/g, "![$2].includes($1)")
      .replace(/(\([\w.]+ \|\| ''\)|[\w.]+) IN \(([^)]*)\)/g, "[$2].includes($1)")
      .replace(/ = /g, " === ")
      .replace(/\bAND\b/g, "&&")
      .replace(/\bOR\b/g, "||");
    // eslint-disable-next-line no-new-func
    return new Function("r", alias, `return Boolean(${js});`);
  }

  it("SQL and the web helper agree for every status combination", async () => {
    const { bidCollectionNeedsAttention } = await import("../../frontend/src/lib/staff/adminActionCenterCounts.js");
    for (const [sql, alias, statuses] of [
      [ARTICLE_ATTENTION_SQL, "a", ARTICLE],
      [PANTRY_ATTENTION_SQL, "pr", PANTRY],
    ]) {
      const evaluate = compile(sql, alias);
      for (const status of statuses) {
        for (const round of ROUND) {
          for (const outcome of OUTCOME) {
            assert.equal(
              evaluate({ bid_collection_status: round }, { status, bid_collection_outcome: outcome }),
              bidCollectionNeedsAttention({ status: round, outcome }, status),
              `${alias} status=${status} round=${round} outcome=${outcome}`,
            );
          }
        }
      }
    }
  });

  it("counts only submitted deliveries, once", () => {
    const service = fs.readFileSync(path.join(__dirname, "../src/services/adminActionCenterSummaryService.js"), "utf8");
    const body = service.slice(service.indexOf("async function countPantryPending"), service.indexOf("async function countFeedbackPending"));
    assert.match(body, /d\.status = 'submitted'/);
    assert.doesNotMatch(body, /revision_requested/);
    assert.doesNotMatch(body, /pr\.status/);
  });
});
