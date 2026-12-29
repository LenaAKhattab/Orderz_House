/**
 * Read-only aggregate report: migration cohorts and the shadow comparison. No names, ids or emails.
 *   node scripts/studyzhouseReadinessReport.js
 * Requires STUDYZHOUSE_SHADOW_ENABLED=1. Prints totals only and writes nothing.
 * Do not switch enforcement on while `shadow.would_be_blocked` is above zero without a decision about those people.
 */
const { loadBackendEnv } = require("../src/config/loadBackendEnv");
loadBackendEnv({ profile: "default", failClosed: false, quiet: true });

const { pool } = require("../src/config/db");
const { getStudyzhouseConfig } = require("../src/config/studyzhouseIntegration");
const { classifyMigrationCohort, compareShadowDecision } = require("../src/utils/freelancerReadinessModel");

async function buildReport() {
  const config = getStudyzhouseConfig();
  const { canFreelancerTakeOrders } = require("../src/services/subscriptionsService");
  const external = require("../src/services/externalTrainingRequirementService");
  const { rows } = await pool.query(
    `SELECT u.id, s.activation_status, m.status AS membership_status,
            EXISTS (SELECT 1 FROM training_package_purchases p WHERE p.user_id = u.id AND p.status = 'paid') AS paid_training
       FROM users u
       LEFT JOIN freelancer_subscriptions s ON s.freelancer_user_id = u.id AND s.is_current
       LEFT JOIN freelancer_marketplace_memberships m ON m.freelancer_user_id = u.id AND m.is_current
      WHERE u.role = 'freelancer' AND u.is_active`,
  );
  const report = { freelancers: rows.length, cohorts: {}, shadow: {}, paidTrainingPurchases: rows.filter((r) => r.paid_training).length };
  const count = (bucket, key) => {
    bucket[key] = (bucket[key] || 0) + 1;
  };

  // Only company-approved people can pass the live gate, so only they need the full check.
  const queue = [...rows];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let row = queue.pop(); row; row = queue.pop()) {
        const approved = row.activation_status === "company_approved";
        const eligibleNow = approved && (await canFreelancerTakeOrders(String(row.id))).eligible === true;
        const cohort = classifyMigrationCohort({
          eligibleNow,
          membershipStatus: row.membership_status,
          activationStatus: row.activation_status,
        });
        count(report.cohorts, cohort);
        if (!approved) continue;
        let trainingQualified = false;
        let protectedByCohort = false;
        try {
          const records = await external.loadExternalTrainingRecords(row.id);
          trainingQualified = external.evaluateRecords(records, config).training.verifiedForWork;
          protectedByCohort = Boolean(records.cohort);
        } catch (err) {
          if (err.code !== "42P01") throw err;
        }
        count(report.shadow, compareShadowDecision({ currentlyEligible: eligibleNow, trainingQualified, protectedByCohort }));
      }
    }),
  );
  return report;
}

if (require.main === module) {
  if (!getStudyzhouseConfig().shadowEnabled) {
    console.error("STUDYZHOUSE_SHADOW_ENABLED is off.");
    process.exit(1);
  }
  buildReport()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}

module.exports = { buildReport };
