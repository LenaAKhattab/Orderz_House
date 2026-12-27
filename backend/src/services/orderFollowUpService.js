/**
 * Orders that need a staff follow-up, for the internal orders page. Read-only.
 * Admins see staff-created orders only; client-created orders (and client names) are for super admins.
 */
const { pool } = require("../config/db");

const STAFF = "o.source_type IN ('admin_created', 'super_admin_created')";
const CLIENT = "o.source_type = 'client_created'";

const KINDS = Object.freeze({
  overdue_review: {
    where: `${STAFF} AND o.order_status = 'pending_client_review' AND o.due_at < NOW()`,
    since: "o.due_at",
  },
  overdue_active: {
    where: `${STAFF} AND o.order_status = 'in_progress' AND o.due_at < NOW()`,
    since: "o.due_at",
  },
  completed_without_claim: {
    where: `${STAFF} AND o.order_status = 'completed' AND o.assigned_freelancer_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM financial_claims f
                             WHERE f.freelancer_id = o.assigned_freelancer_id
                               AND (f.project_id = o.id OR f.order_number = o.order_code))
            AND NOT EXISTS (SELECT 1 FROM fazat_settlements s
                             WHERE s.orderz_order_id = o.id AND s.status IN ('APPROVED_CREDITED', 'ADJUSTED_APPROVED'))`,
    since: "COALESCE(o.accepted_at, o.updated_at)",
  },
  unpaid_client: {
    where: `${CLIENT} AND o.order_status IN ('pending_payment', 'awaiting_payment_after_bid_selection')
            AND o.created_at < NOW() - INTERVAL '1 day'`,
    since: "o.created_at",
    superAdminOnly: true,
  },
  old_bidding: {
    where: `${CLIENT} AND o.order_status = 'open_for_bids'
            AND (o.created_at < NOW() - INTERVAL '30 days' OR o.application_deadline_at < NOW())`,
    since: "o.created_at",
    superAdminOnly: true,
  },
});

function kindsFor(isSuperAdmin) {
  return Object.keys(KINDS).filter((k) => isSuperAdmin || !KINDS[k].superAdminOnly);
}

function person(id, first, family) {
  return id == null ? null : { id: String(id), name: [first, family].filter(Boolean).join(" ").trim() };
}

async function listOrderFollowUp({ kind = null, isSuperAdmin = false, limit = 50, offset = 0 } = {}) {
  const kinds = kindsFor(isSuperAdmin);
  const selected = kind || kinds[0];
  if (!kinds.includes(selected)) {
    const err = new Error("تصنيف المتابعة غير صالح.");
    err.statusCode = 400;
    err.exposeToClient = true;
    throw err;
  }
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  const { where, since } = KINDS[selected];
  const [counts, list] = await Promise.all([
    pool.query(
      `SELECT ${kinds.map((k) => `(SELECT COUNT(*)::int FROM orders o WHERE COALESCE(o.is_archived, FALSE) = FALSE AND ${KINDS[k].where}) AS ${k}`).join(", ")}`,
    ),
    pool.query(
      `SELECT o.id, o.order_code, o.title, o.source_type, o.order_status, o.budget, o.payment_amount, o.currency_code,
              ${since} AS since, GREATEST(0, EXTRACT(DAY FROM NOW() - ${since}))::int AS days,
              EXISTS (SELECT 1 FROM partner_orders p WHERE p.orderz_order_id = o.id) AS is_partner,
              (SELECT COUNT(*)::int FROM order_freelancer_bids b WHERE b.order_id = o.id) AS bids,
              f.id AS f_id, f.first_name AS f_first, f.family_name AS f_family,
              c.id AS c_id, c.first_name AS c_first, c.family_name AS c_family
         FROM orders o
         LEFT JOIN users f ON f.id = o.assigned_freelancer_id
         LEFT JOIN users c ON c.id = o.created_by_user_id AND ${CLIENT}
        WHERE COALESCE(o.is_archived, FALSE) = FALSE AND ${where}
        ORDER BY ${selected === "unpaid_client" ? "since DESC" : "since ASC"}, o.id
        LIMIT $1 OFFSET $2`,
      [lim, off],
    ),
  ]);
  return {
    kind: selected,
    counts: counts.rows[0],
    orders: list.rows.map((r) => ({
      id: String(r.id),
      orderCode: r.order_code,
      title: r.title,
      orderStatus: r.order_status,
      amount: r.budget != null ? Number(r.budget) : r.payment_amount != null ? Number(r.payment_amount) : null,
      currencyCode: r.currency_code || "JOD",
      since: r.since,
      days: r.days,
      bids: r.bids,
      isPartner: r.is_partner,
      freelancer: person(r.f_id, r.f_first, r.f_family),
      client: person(r.c_id, r.c_first, r.c_family),
    })),
  };
}

module.exports = { listOrderFollowUp, kindsFor, KINDS };
