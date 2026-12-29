/**
 * Periodic StudyzHouse work: retry unlinks, read unfinished and active links, repair missed states.
 * What is due is stored in the database, so missed runs and restarts lose nothing. Prints counts only.
 *   node scripts/studyzhouseSync.js        intended every 5 minutes; not scheduled anywhere yet
 * Exit code 2 means an operator should look (stuck unlinks, or active links silent for 24 hours).
 */
const { loadBackendEnv } = require("../src/config/loadBackendEnv");
loadBackendEnv({ profile: "default", failClosed: false, quiet: true });

const { pool } = require("../src/config/db");
const { runSync } = require("../src/services/studyzhouseAccountLinkService");

runSync()
  .then((report) => {
    console.log(JSON.stringify(report));
    if (report.alerts.stuck_revocations || report.alerts.links_silent_24h) process.exitCode = 2;
  })
  .catch((err) => {
    console.error(err.code || err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
