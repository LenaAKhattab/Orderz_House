/**
 * One reminder per freelancer who has completed staff orders without a financial claim.
 * Orders the claim form would refuse (partner-settled, already claimed) are left out by the follow-up query;
 * accounts that cannot claim yet are skipped here. Sending again within 30 days has no effect.
 *   node scripts/sendClaimReminders.js            preview (ids and order codes only)
 *   node scripts/sendClaimReminders.js --commit   send in-app notifications
 */
const { pool } = require("../src/config/db");
const { listOrderFollowUp } = require("../src/services/orderFollowUpService");
const { assertFreelancerCompanyApprovedForClaims } = require("../src/services/financialClaimsService");
const { notifyUsers } = require("../src/services/notificationEventsService");

function buildReminder(orders) {
  const codes = orders.map((o) => o.orderCode || `#${o.id}`).join("، ");
  return {
    title: "طلبات مكتملة بانتظار مطالبتك المالية",
    message:
      `اكتملت الطلبات التالية ولم تقدّم لها مطالبة مالية بعد: ${codes}. ` +
      "افتح «المطالبات المالية» واختر الطلب لإرسال المطالبة. إذا كنت قد استلمت مستحقاتك عنها، تجاهل هذه الرسالة.",
  };
}

async function run({ commit = false, now = new Date() } = {}) {
  const { orders } = await listOrderFollowUp({ kind: "completed_without_claim", limit: 200 });
  const byFreelancer = new Map();
  for (const o of orders) {
    if (o.isPartner || !o.freelancer) continue;
    byFreelancer.set(o.freelancer.id, [...(byFreelancer.get(o.freelancer.id) || []), o]);
  }
  const out = [];
  for (const [id, list] of byFreelancer) {
    const row = { freelancerId: id, orders: list.map((o) => o.id), status: "ready" };
    out.push(row);
    try {
      // eslint-disable-next-line no-await-in-loop
      await assertFreelancerCompanyApprovedForClaims(pool, id);
    } catch (err) {
      row.status = `skipped: ${err.publicCode || err.message}`;
      continue;
    }
    if (!commit) continue;
    // eslint-disable-next-line no-await-in-loop
    const sent = await notifyUsers({
      userIds: [id],
      recipientRole: "freelancer",
      type: "financial_claim_reminder",
      ...buildReminder(list),
      entityType: "financial_claim",
      link: "/dashboard/freelancer/financial-claims",
      dedupeKey: `claim_reminder_${now.toISOString().slice(0, 7)}_${row.orders.join("_")}`,
    });
    row.status = sent.length ? "sent" : "already sent";
  }
  return out;
}

module.exports = { run, buildReminder };

if (require.main === module) {
  run({ commit: process.argv.includes("--commit") })
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
