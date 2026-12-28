/**
 * Retry queued activation grants and reconcile quiet qualifications. Meant for a schedule once the
 * integration is approved; it is not scheduled anywhere yet.
 *   node scripts/studyzhouseSync.js
 */
const { loadBackendEnv } = require("../src/config/loadBackendEnv");
loadBackendEnv({ profile: "default", failClosed: false, quiet: true });

const { pool } = require("../src/config/db");
const { assertStudyzhouseOutboundReady } = require("../src/config/studyzhouseIntegration");
const { deliverDueGrants } = require("../src/services/studyzhouseAccountLinkService");
const { reconcileQualifications } = require("../src/services/studyzhouseQualificationService");
const { sendActivationGrant, fetchQualification } = require("../src/services/studyzhouseClient");

async function main() {
  assertStudyzhouseOutboundReady();
  const grants = await deliverDueGrants({ send: sendActivationGrant });
  const qualifications = await reconcileQualifications({ fetchState: fetchQualification });
  const by = (status) => grants.filter((g) => g.status === status).length;
  console.log(
    JSON.stringify({ grants: { accepted: by("accepted"), pending: by("pending"), failed: by("failed") }, qualifications }),
  );
}

main()
  .catch((err) => {
    console.error(err.code || err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
