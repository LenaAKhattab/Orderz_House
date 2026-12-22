/**
 * Super Admin User Control Center 3.0 — extended profile + lazily loaded, paginated sections.
 *
 * Read-only. Every section reuses canonical tables/services and uses explicit column
 * allowlists: this module never exposes password_hash, reset tokens, Stripe identifiers,
 * raw payment-card data or national ID / social-security numbers.
 */
const { pool } = require("../config/db");
const { ROLES } = require("../constants/roles");
const { createAppError } = require("../utils/AppError");
const { getWalletSnapshot, mapLedger } = require("./freelancerCashWalletService");
const { listClaimsForFreelancer } = require("./financialClaimsService");
const { getUserRestrictionSummary } = require("./freelancerAccountRestrictionsService");

const MISSING_SCHEMA = new Set(["42P01", "42703"]);

/** Extra `users` columns surfaced in the workspace (allowlist — never `password_hash`). */
const EXTENDED_USER_COLUMNS = `
  website_url, linkedin_url, github_url, behance_url, portfolio_url,
  company_name, billing_name, billing_country, billing_city,
  onboarding_source, role_converted_at, identity_verification_source,
  legacy_verified_at, legacy_entry_method, legacy_work_areas, freelancer_member_id,
  privacy_accepted, privacy_accepted_at, terms_accepted_at, must_change_password,
  training_waiver_reason, final_exam_waiver_reason`;

/**
 * Legacy-invite answers that may be shown to Super Admin. Government identifiers
 * (national_id, social_security_number) and third-party reference phone numbers are
 * deliberately excluded and reported as restricted.
 */
const LEGACY_ALLOWED_FIELDS = [
  "birth_date",
  "birth_place",
  "nationality",
  "marital_status",
  "children_count",
  "city",
  "residence_area",
  "education_level",
  "specialization",
  "university_institute",
  "current_university",
  "graduation_year",
  "academic_average",
  "skills_programs",
  "freelance_joining_skills",
  "is_currently_employed",
  "current_employer",
  "is_university_student",
  "how_heard_about_freelance",
];
const LEGACY_RESTRICTED_FIELDS = [
  "national_id",
  "social_security_number",
  "reference_1_phone",
  "reference_2_phone",
];

const SECTIONS = [
  "orders",
  "offers",
  "bids",
  "deliveries",
  "subscriptions",
  "financial",
  "restrictions",
  "identity",
  "audit",
];

const FREELANCER_ONLY = new Set(["offers", "bids", "deliveries", "subscriptions", "restrictions", "identity"]);

function sectionsForRole(role) {
  if (role === ROLES.FREELANCER) {
    return ["overview", "personal", "identity", "subscriptions", "orders", "financial", "training", "restrictions", "audit"];
  }
  if (role === ROLES.CLIENT) {
    return ["overview", "personal", "orders", "financial", "audit"];
  }
  return ["overview", "personal", "audit"];
}

function cleanText(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function legacyValue(valueJson) {
  if (valueJson == null) return null;
  if (typeof valueJson === "object" && !Array.isArray(valueJson) && "value" in valueJson) {
    return legacyValue(valueJson.value);
  }
  if (Array.isArray(valueJson)) {
    const parts = valueJson.map((x) => cleanText(x)).filter(Boolean);
    return parts.length ? parts.join("، ") : null;
  }
  if (typeof valueJson === "boolean") return valueJson;
  return cleanText(valueJson);
}

function mapExtendedProfileFields(row) {
  return {
    links: {
      website: cleanText(row.website_url),
      linkedin: cleanText(row.linkedin_url),
      github: cleanText(row.github_url),
      behance: cleanText(row.behance_url),
      portfolio: cleanText(row.portfolio_url),
    },
    companyName: cleanText(row.company_name),
    billingName: cleanText(row.billing_name),
    billingCountry: cleanText(row.billing_country),
    billingCity: cleanText(row.billing_city),
    onboardingSource: cleanText(row.onboarding_source),
    roleConvertedAt: row.role_converted_at || null,
    identityVerificationSource: cleanText(row.identity_verification_source),
    legacyVerifiedAt: row.legacy_verified_at || null,
    legacyEntryMethod: cleanText(row.legacy_entry_method),
    legacyWorkAreas: Array.isArray(row.legacy_work_areas) ? row.legacy_work_areas.filter(Boolean) : [],
    memberId: cleanText(row.freelancer_member_id),
    privacyAccepted: row.privacy_accepted == null ? null : Boolean(row.privacy_accepted),
    privacyAcceptedAt: row.privacy_accepted_at || null,
    termsAcceptedAt: row.terms_accepted_at || null,
    mustChangePassword: Boolean(row.must_change_password),
    trainingWaiverReason: cleanText(row.training_waiver_reason),
    finalExamWaiverReason: cleanText(row.final_exam_waiver_reason),
  };
}

async function loadExtendedUserFields(userId) {
  try {
    const { rows } = await pool.query(
      `SELECT ${EXTENDED_USER_COLUMNS} FROM users WHERE id = $1 LIMIT 1`,
      [Number(userId)],
    );
    return rows[0] ? mapExtendedProfileFields(rows[0]) : null;
  } catch (err) {
    if (MISSING_SCHEMA.has(err?.code)) return null;
    throw err;
  }
}

async function loadLegacyProfile(userId) {
  try {
    const { rows } = await pool.query(
      `SELECT a.field_key, a.value_json, a.updated_at,
              c.name AS campaign_name, r.redeemed_at
         FROM legacy_freelancer_invite_answers a
         LEFT JOIN legacy_freelancer_invite_campaigns c ON c.id = a.campaign_id
         LEFT JOIN legacy_freelancer_invite_redemptions r ON r.id = a.redemption_id
        WHERE a.user_id = $1
        ORDER BY a.updated_at DESC`,
      [Number(userId)],
    );
    if (!rows.length) return { recorded: false, fields: {}, restrictedFields: [] };
    const fields = {};
    const restricted = new Set();
    for (const r of rows) {
      if (LEGACY_RESTRICTED_FIELDS.includes(r.field_key)) {
        restricted.add(r.field_key);
        continue;
      }
      if (!LEGACY_ALLOWED_FIELDS.includes(r.field_key) || r.field_key in fields) continue;
      const v = legacyValue(r.value_json);
      if (v !== null && v !== "") fields[r.field_key] = v;
    }
    return {
      recorded: true,
      campaignName: cleanText(rows[0].campaign_name),
      redeemedAt: rows[0].redeemed_at || null,
      fields,
      restrictedFields: [...restricted],
    };
  } catch (err) {
    if (MISSING_SCHEMA.has(err?.code)) {
      // Older schema may not have the campaign name column — retry without joins.
      try {
        const { rows } = await pool.query(
          `SELECT field_key, value_json FROM legacy_freelancer_invite_answers WHERE user_id = $1`,
          [Number(userId)],
        );
        const fields = {};
        for (const r of rows) {
          if (LEGACY_ALLOWED_FIELDS.includes(r.field_key)) {
            const v = legacyValue(r.value_json);
            if (v !== null && v !== "") fields[r.field_key] = v;
          }
        }
        return { recorded: rows.length > 0, fields, restrictedFields: [] };
      } catch (inner) {
        if (MISSING_SCHEMA.has(inner?.code)) return { recorded: false, fields: {}, restrictedFields: [] };
        throw inner;
      }
    }
    throw err;
  }
}

/** Restriction summary that always resolves: ready | not_applicable | unavailable. */
async function loadRestrictionState(user) {
  if (!user || user.role !== ROLES.FREELANCER) return { status: "not_applicable", summary: null };
  try {
    const summary = await getUserRestrictionSummary(Number(user.id));
    return { status: "ready", summary };
  } catch (err) {
    return { status: "unavailable", summary: null, errorCode: err?.code || "RESTRICTIONS_UNAVAILABLE" };
  }
}

async function getWorkspaceExtras(user) {
  const [extended, legacy, restrictions] = await Promise.all([
    loadExtendedUserFields(user.id),
    user.role === ROLES.FREELANCER
      ? loadLegacyProfile(user.id)
      : Promise.resolve({ recorded: false, fields: {}, restrictedFields: [], notApplicable: true }),
    loadRestrictionState(user),
  ]);
  return {
    extended,
    legacy,
    restrictions,
    sections: sectionsForRole(user.role),
    // The platform does not record login events; last activity comes from device tokens.
    lastLoginRecorded: false,
  };
}

/* ───────────────────────────── paginated sections ───────────────────────────── */

function paging(query = {}) {
  const page = Math.min(1000, Math.max(1, Number.parseInt(query.page, 10) || 1));
  const pageSize = Math.min(50, Math.max(1, Number.parseInt(query.pageSize, 10) || 10));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function pageResult(items, total, { page, pageSize }, extra = {}) {
  return {
    available: true,
    items,
    pagination: { page, pageSize, total: Number(total) || 0, pages: Math.max(1, Math.ceil((Number(total) || 0) / pageSize)) },
    ...extra,
  };
}

async function safeSection(fn) {
  try {
    return await fn();
  } catch (err) {
    if (MISSING_SCHEMA.has(err?.code)) return { available: false, items: [], reason: "schema_unavailable" };
    throw err;
  }
}

function maskReference(ref) {
  const s = cleanText(ref);
  if (!s) return null;
  return s.length <= 4 ? "••••" : `••••${s.slice(-4)}`;
}

async function sectionOrders(user, q, p) {
  const scope = q.scope === "client" || q.scope === "freelancer"
    ? q.scope
    : user.role === ROLES.FREELANCER ? "freelancer" : "client";
  const where = scope === "client"
    ? "(o.created_by_user_id = $1 OR o.customer_user_id = $1)"
    : "(o.assigned_freelancer_id = $1 OR o.accepted_freelancer_id = $1)";
  const [list, counts] = await Promise.all([
    pool.query(
      `SELECT o.id, o.order_code, o.title, o.order_status, o.payment_status, o.budget,
              o.currency_code, o.created_at, o.due_at, o.submitted_at, o.accepted_at,
              COUNT(*) OVER()::int AS total
         FROM orders o
        WHERE ${where} AND COALESCE(o.is_archived, FALSE) = FALSE
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT $2 OFFSET $3`,
      [Number(user.id), p.pageSize, p.offset],
    ),
    pool.query(
      `SELECT o.order_status AS status, COUNT(*)::int AS c
         FROM orders o
        WHERE ${where} AND COALESCE(o.is_archived, FALSE) = FALSE
        GROUP BY 1`,
      [Number(user.id)],
    ),
  ]);
  const items = list.rows.map((r) => ({
    id: String(r.id),
    code: r.order_code || null,
    title: r.title || null,
    status: r.order_status || null,
    paymentStatus: r.payment_status || null,
    budget: r.budget != null ? Number(r.budget) : null,
    currency: r.currency_code || null,
    createdAt: r.created_at,
    dueAt: r.due_at || null,
    acceptedAt: r.accepted_at || null,
    submittedAt: r.submitted_at || null,
  }));
  const byStatus = Object.fromEntries(counts.rows.map((r) => [r.status || "unknown", r.c]));
  return pageResult(items, list.rows[0]?.total || 0, p, { scope, countsByStatus: byStatus });
}

async function sectionOffers(user, _q, p) {
  const { rows } = await pool.query(
    `SELECT f.id, f.order_id, f.status, f.compensation_amount, f.currency, f.expires_at,
            f.responded_at, f.rejection_reason_code, f.created_at, o.order_code, o.title,
            COUNT(*) OVER()::int AS total
       FROM order_assignment_offers f
       LEFT JOIN orders o ON o.id = f.order_id
      WHERE f.freelancer_user_id = $1
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT $2 OFFSET $3`,
    [Number(user.id), p.pageSize, p.offset],
  );
  return pageResult(
    rows.map((r) => ({
      id: String(r.id),
      orderId: String(r.order_id),
      orderCode: r.order_code || null,
      orderTitle: r.title || null,
      status: r.status,
      amount: r.compensation_amount != null ? Number(r.compensation_amount) : null,
      currency: r.currency || null,
      expiresAt: r.expires_at || null,
      respondedAt: r.responded_at || null,
      rejectionReasonCode: r.rejection_reason_code || null,
      createdAt: r.created_at,
    })),
    rows[0]?.total || 0,
    p,
  );
}

async function sectionBids(user, _q, p) {
  const { rows } = await pool.query(
    `SELECT b.id, b.order_id, b.amount, b.status, b.moderation_status, b.created_at,
            o.order_code, o.title, COUNT(*) OVER()::int AS total
       FROM order_freelancer_bids b
       LEFT JOIN orders o ON o.id = b.order_id
      WHERE b.freelancer_user_id = $1 AND COALESCE(b.is_fake_bid, FALSE) = FALSE
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT $2 OFFSET $3`,
    [Number(user.id), p.pageSize, p.offset],
  );
  return pageResult(
    rows.map((r) => ({
      id: String(r.id),
      orderId: String(r.order_id),
      orderCode: r.order_code || null,
      orderTitle: r.title || null,
      amount: r.amount != null ? Number(r.amount) : null,
      status: r.status,
      moderationStatus: r.moderation_status || null,
      createdAt: r.created_at,
    })),
    rows[0]?.total || 0,
    p,
  );
}

async function sectionDeliveries(user, _q, p) {
  const { rows } = await pool.query(
    `SELECT s.id, s.order_id, s.submission_number, s.status, s.is_current, s.submitted_at,
            o.order_code, o.title,
            (SELECT COUNT(*)::int FROM order_revision_requests rr WHERE rr.submission_id = s.id) AS revisions,
            COUNT(*) OVER()::int AS total
       FROM order_submissions s
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE s.freelancer_user_id = $1
      ORDER BY s.submitted_at DESC NULLS LAST, s.id DESC
      LIMIT $2 OFFSET $3`,
    [Number(user.id), p.pageSize, p.offset],
  );
  return pageResult(
    rows.map((r) => ({
      id: String(r.id),
      orderId: String(r.order_id),
      orderCode: r.order_code || null,
      orderTitle: r.title || null,
      submissionNumber: r.submission_number != null ? Number(r.submission_number) : null,
      status: r.status,
      isCurrent: r.is_current === true,
      revisionRequests: Number(r.revisions || 0),
      submittedAt: r.submitted_at || null,
    })),
    rows[0]?.total || 0,
    p,
  );
}

async function sectionSubscriptions(user, _q, p) {
  const uid = Number(user.id);
  const [subs, memberships, fees] = await Promise.all([
    pool.query(
      `SELECT s.id, s.plan_id, s.status, s.is_current, s.source, s.payment_status, s.activation_status,
              s.billing_mode, s.assigned_at, s.paid_at, s.has_first_order, s.first_order_date,
              s.actual_start_date, s.expiry_date, s.company_activated_at, s.cancelled_at, s.ended_at,
              s.next_renewal_at, s.payment_failure_at, s.entitlement_duration_months, s.created_at,
              p.title AS plan_title, p.name AS plan_name, p.title_en AS plan_title_en,
              COUNT(*) OVER()::int AS total
         FROM freelancer_subscriptions s
         LEFT JOIN plans p ON p.id = s.plan_id
        WHERE s.freelancer_user_id = $1
        ORDER BY s.created_at DESC, s.id DESC
        LIMIT $2 OFFSET $3`,
      [uid, p.pageSize, p.offset],
    ),
    pool.query(
      `SELECT m.id, m.status, m.is_current, m.source, m.started_at, m.purchased_at,
              m.first_order_started_at, m.paid_term_starts_at, m.paid_term_ends_at,
              m.cancel_at_period_end, m.cancelled_at, m.ended_at, m.auto_renew,
              mp.tier_code, mp.name_ar, mp.name_en, mp.monthly_bid_allowance, mp.daily_bid_spend_limit,
              mp.included_tokens_per_cycle, mp.max_real_order_value_jod, mp.unlimited_real_order_value,
              mp.withdrawal_enabled, mp.elite_direct_orders_enabled, mp.priority_bid_enabled
         FROM freelancer_marketplace_memberships m
         LEFT JOIN marketplace_membership_plans mp ON mp.id = m.marketplace_plan_id
        WHERE m.freelancer_user_id = $1
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT 20`,
      [uid],
    ).catch((err) => (MISSING_SCHEMA.has(err?.code) ? { rows: [] } : Promise.reject(err))),
    pool.query(
      `SELECT id, amount_minor, currency, paid_at, source, created_at
         FROM subscription_activation_fee_payments
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 20`,
      [uid],
    ).catch((err) => (MISSING_SCHEMA.has(err?.code) ? { rows: [] } : Promise.reject(err))),
  ]);
  return pageResult(
    subs.rows.map((r) => ({
      id: String(r.id),
      planId: r.plan_id != null ? String(r.plan_id) : null,
      planTitle: r.plan_title || r.plan_name || null,
      planTitleEn: r.plan_title_en || null,
      status: r.status,
      isCurrent: r.is_current === true,
      source: r.source || null,
      paymentStatus: r.payment_status || null,
      activationStatus: r.activation_status || null,
      billingMode: r.billing_mode || null,
      assignedAt: r.assigned_at || null,
      paidAt: r.paid_at || null,
      hasFirstOrder: r.has_first_order === true,
      firstOrderDate: r.first_order_date || null,
      actualStartDate: r.actual_start_date || null,
      expiryDate: r.expiry_date || null,
      companyActivatedAt: r.company_activated_at || null,
      cancelledAt: r.cancelled_at || null,
      endedAt: r.ended_at || null,
      nextRenewalAt: r.next_renewal_at || null,
      paymentFailureAt: r.payment_failure_at || null,
      entitlementDurationMonths: r.entitlement_duration_months != null ? Number(r.entitlement_duration_months) : null,
      createdAt: r.created_at,
    })),
    subs.rows[0]?.total || 0,
    p,
    {
      marketplaceMemberships: memberships.rows.map((m) => ({
        id: String(m.id),
        tierCode: m.tier_code || null,
        nameAr: m.name_ar || null,
        nameEn: m.name_en || null,
        status: m.status,
        isCurrent: m.is_current === true,
        source: m.source || null,
        purchasedAt: m.purchased_at || null,
        startedAt: m.started_at || null,
        firstOrderStartedAt: m.first_order_started_at || null,
        paidTermStartsAt: m.paid_term_starts_at || null,
        paidTermEndsAt: m.paid_term_ends_at || null,
        cancelAtPeriodEnd: m.cancel_at_period_end === true,
        cancelledAt: m.cancelled_at || null,
        endedAt: m.ended_at || null,
        autoRenew: m.auto_renew === true,
        entitlements: {
          monthlyBidAllowance: m.monthly_bid_allowance,
          dailyBidSpendLimit: m.daily_bid_spend_limit,
          includedTokensPerCycle: m.included_tokens_per_cycle,
          maxRealOrderValueJod: m.unlimited_real_order_value ? null : m.max_real_order_value_jod,
          unlimitedRealOrderValue: m.unlimited_real_order_value === true,
          withdrawalEnabled: m.withdrawal_enabled === true,
          eliteDirectOrdersEnabled: m.elite_direct_orders_enabled === true,
          priorityBidEnabled: m.priority_bid_enabled === true,
        },
      })),
      activationFeePayments: fees.rows.map((f) => ({
        id: String(f.id),
        amountMinor: f.amount_minor != null ? Number(f.amount_minor) : null,
        currency: f.currency || null,
        paidAt: f.paid_at || null,
        source: f.source || null,
        createdAt: f.created_at,
      })),
    },
  );
}

async function sectionFinancial(user, _q, p) {
  const uid = Number(user.id);
  if (user.role !== ROLES.FREELANCER) {
    const { rows } = await pool.query(
      `SELECT cp.id, cp.order_id, cp.amount, cp.currency, cp.status, cp.purpose, cp.payment_provider,
              cp.created_at, cp.paid_at, o.order_code, COUNT(*) OVER()::int AS total
         FROM client_order_payments cp
         LEFT JOIN orders o ON o.id = cp.order_id
        WHERE cp.client_id = $1
        ORDER BY cp.created_at DESC, cp.id DESC
        LIMIT $2 OFFSET $3`,
      [uid, p.pageSize, p.offset],
    );
    return pageResult(
      rows.map((r) => ({
        id: String(r.id),
        orderId: r.order_id != null ? String(r.order_id) : null,
        orderCode: r.order_code || null,
        amount: r.amount != null ? Number(r.amount) : null,
        currency: r.currency || null,
        status: r.status,
        purpose: r.purpose || null,
        provider: r.payment_provider || null,
        createdAt: r.created_at,
        paidAt: r.paid_at || null,
      })),
      rows[0]?.total || 0,
      p,
      { kind: "client_payments" },
    );
  }

  const [wallet, ledger, claims, payouts, tokens] = await Promise.all([
    getWalletSnapshot(uid).catch((err) => (MISSING_SCHEMA.has(err?.code) ? null : Promise.reject(err))),
    pool.query(
      `SELECT *, COUNT(*) OVER()::int AS total
         FROM freelancer_cash_ledger_entries
        WHERE freelancer_user_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2 OFFSET $3`,
      [uid, p.pageSize, p.offset],
    ).catch((err) => (MISSING_SCHEMA.has(err?.code) ? { rows: [] } : Promise.reject(err))),
    listClaimsForFreelancer({ freelancerUserId: uid }).catch((err) =>
      MISSING_SCHEMA.has(err?.code) ? [] : Promise.reject(err),
    ),
    pool.query(
      `SELECT id, total_amount, payment_method, payment_reference, paid_at, status, created_at
         FROM financial_freelancer_payments
        WHERE freelancer_id = $1
        ORDER BY COALESCE(paid_at, created_at) DESC, id DESC
        LIMIT 20`,
      [uid],
    ).catch((err) => (MISSING_SCHEMA.has(err?.code) ? { rows: [] } : Promise.reject(err))),
    pool.query(
      `SELECT available_tokens, reserved_tokens, updated_at
         FROM freelancer_work_token_wallets WHERE freelancer_user_id = $1 LIMIT 1`,
      [uid],
    ).catch((err) => (MISSING_SCHEMA.has(err?.code) ? { rows: [] } : Promise.reject(err))),
  ]);

  return pageResult(
    ledger.rows.map((r) => {
      const m = mapLedger(r);
      return {
        id: m.id,
        direction: m.direction,
        amountMinor: m.amountMinor,
        balanceAfterMinor: m.balanceAfterMinor,
        currency: m.currency,
        eventType: m.eventType,
        description: m.descriptionPublic || null,
        referenceType: m.referenceType || null,
        referenceId: m.referenceId != null ? String(m.referenceId) : null,
        createdAt: r.created_at,
      };
    }),
    ledger.rows[0]?.total || 0,
    p,
    {
      kind: "freelancer_finance",
      wallet: wallet
        ? {
            exists: wallet.exists === true,
            availableMinor: wallet.availableMinor,
            currency: wallet.currency,
            updatedAt: wallet.updatedAt || null,
          }
        : null,
      workTokens: tokens.rows[0]
        ? {
            available: Number(tokens.rows[0].available_tokens || 0),
            reserved: Number(tokens.rows[0].reserved_tokens || 0),
            updatedAt: tokens.rows[0].updated_at || null,
          }
        : null,
      claims: (claims || []).slice(0, 20).map((c) => ({
        id: c.id != null ? String(c.id) : null,
        orderNumber: c.orderNumber ?? c.order_number ?? null,
        title: c.requestTitle ?? c.request_title ?? null,
        status: c.status ?? null,
        payoutStatus: c.payoutStatus ?? c.payout_status ?? null,
        userAmount: c.userAmountSnapshot ?? c.user_amount_snapshot ?? null,
        paidAmount: c.paidAmount ?? c.paid_amount ?? null,
        remainingAmount: c.remainingAmount ?? c.remaining_amount ?? null,
        submittedAt: c.submittedAt ?? c.submitted_at ?? null,
      })),
      claimsTotal: (claims || []).length,
      payouts: payouts.rows.map((r) => ({
        id: String(r.id),
        amount: r.total_amount != null ? Number(r.total_amount) : null,
        method: r.payment_method || null,
        referenceMasked: maskReference(r.payment_reference),
        status: r.status || null,
        paidAt: r.paid_at || null,
        createdAt: r.created_at,
      })),
    },
  );
}

async function sectionRestrictions(user, _q, p) {
  const uid = Number(user.id);
  const [current, history, holds] = await Promise.all([
    loadRestrictionState(user),
    pool.query(
      `SELECT id, restriction_type, status, scopes, internal_reason, starts_at, expires_at,
              created_at, revoked_at, revoke_reason, COUNT(*) OVER()::int AS total
         FROM freelancer_account_restrictions
        WHERE user_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2 OFFSET $3`,
      [uid, p.pageSize, p.offset],
    ),
    pool.query(
      `SELECT id, reason_code, reason_detail, source, created_at, cleared_at, clear_reason
         FROM freelancer_account_holds
        WHERE freelancer_user_id = $1
        ORDER BY created_at DESC
        LIMIT 20`,
      [uid],
    ).catch((err) => (MISSING_SCHEMA.has(err?.code) ? { rows: [] } : Promise.reject(err))),
  ]);
  return pageResult(
    history.rows.map((r) => ({
      id: String(r.id),
      restrictionType: r.restriction_type,
      status: r.status,
      scopes: Array.isArray(r.scopes) ? r.scopes : [],
      reason: r.internal_reason || null,
      startsAt: r.starts_at || null,
      expiresAt: r.expires_at || null,
      createdAt: r.created_at,
      revokedAt: r.revoked_at || null,
      revokeReason: r.revoke_reason || null,
    })),
    history.rows[0]?.total || 0,
    p,
    {
      current,
      holds: holds.rows.map((h) => ({
        id: String(h.id),
        reasonCode: h.reason_code,
        reasonDetail: h.reason_detail || null,
        source: h.source || null,
        createdAt: h.created_at,
        clearedAt: h.cleared_at || null,
        clearReason: h.clear_reason || null,
      })),
    },
  );
}

async function sectionIdentity(user, _q, p) {
  const uid = Number(user.id);
  const [requests, recaptures] = await Promise.all([
    pool.query(
      `SELECT r.id, r.status, r.submitted_at, r.reviewed_at, r.rejection_reason, r.resubmission_count,
              r.invalidated_at, r.recapture_request_id, r.front_reused_from_request_id,
              r.back_reused_from_request_id, r.created_at,
              (r.id_front_file_key IS NOT NULL) AS has_front, (r.id_back_file_key IS NOT NULL) AS has_back,
              rv.first_name AS reviewer_first, rv.family_name AS reviewer_family,
              COUNT(*) OVER()::int AS total
         FROM freelancer_account_activation_requests r
         LEFT JOIN users rv ON rv.id = r.reviewed_by_user_id
        WHERE r.freelancer_user_id = $1
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $2 OFFSET $3`,
      [uid, p.pageSize, p.offset],
    ),
    pool.query(
      `SELECT id, status, requested_sides, reason_code, created_at, completed_at, updated_at
         FROM freelancer_identity_recapture_requests
        WHERE freelancer_user_id = $1
        ORDER BY created_at DESC
        LIMIT 20`,
      [uid],
    ).catch((err) => (MISSING_SCHEMA.has(err?.code) ? { rows: [] } : Promise.reject(err))),
  ]);
  return pageResult(
    requests.rows.map((r) => {
      const invalidated = Boolean(r.invalidated_at) && r.status === "approved";
      return {
        id: String(r.id),
        status: r.status,
        effectiveStatus: invalidated ? "invalidated" : r.status,
        submittedAt: r.submitted_at || null,
        reviewedAt: r.reviewed_at || null,
        reviewerName: [r.reviewer_first, r.reviewer_family].filter(Boolean).join(" ") || null,
        rejectionReason: r.rejection_reason || null,
        resubmissionCount: Number(r.resubmission_count || 0),
        invalidatedAt: r.invalidated_at || null,
        frontReusedFromRequestId: r.front_reused_from_request_id ? String(r.front_reused_from_request_id) : null,
        backReusedFromRequestId: r.back_reused_from_request_id ? String(r.back_reused_from_request_id) : null,
        hasFront: r.has_front === true,
        hasBack: r.has_back === true,
        // Images are only reachable through the authenticated, audited KYC file route.
        reviewPath: `/dashboard/super-admin/freelancer-activation-requests/${r.id}`,
        createdAt: r.created_at,
      };
    }),
    requests.rows[0]?.total || 0,
    p,
    {
      recaptures: recaptures.rows.map((r) => ({
        id: String(r.id),
        status: r.status,
        sides: r.requested_sides || null,
        reasonCode: r.reason_code || null,
        createdAt: r.created_at,
        completedAt: r.completed_at || null,
        updatedAt: r.updated_at || null,
      })),
    },
  );
}

async function sectionAudit(user, _q, p) {
  const { rows } = await pool.query(
    `SELECT a.id, a.actor_admin_id, a.action, a.reason, a.before_snapshot, a.after_snapshot,
            a.created_at, u.first_name, u.family_name, u.email,
            COUNT(*) OVER()::int AS total
       FROM super_admin_user_control_audit_logs a
       LEFT JOIN users u ON u.id = a.actor_admin_id
      WHERE a.target_user_id = $1
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $2 OFFSET $3`,
    [Number(user.id), p.pageSize, p.offset],
  );
  return pageResult(
    rows.map((r) => ({
      id: String(r.id),
      actorAdminId: r.actor_admin_id != null ? String(r.actor_admin_id) : null,
      actorName: [r.first_name, r.family_name].filter(Boolean).join(" ") || r.email || null,
      action: r.action,
      reason: r.reason || null,
      before: r.before_snapshot || null,
      after: r.after_snapshot || null,
      createdAt: r.created_at,
    })),
    rows[0]?.total || 0,
    p,
  );
}

const HANDLERS = {
  orders: sectionOrders,
  offers: sectionOffers,
  bids: sectionBids,
  deliveries: sectionDeliveries,
  subscriptions: sectionSubscriptions,
  financial: sectionFinancial,
  restrictions: sectionRestrictions,
  identity: sectionIdentity,
  audit: sectionAudit,
};

async function getUserSection(userId, section, query = {}) {
  if (!SECTIONS.includes(section)) {
    throw createAppError("قسم غير معروف.", 400, { exposeToClient: true, publicCode: "UNKNOWN_SECTION" });
  }
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid <= 0) {
    throw createAppError("معرّف المستخدم غير صالح.", 400, { exposeToClient: true, publicCode: "INVALID_USER_ID" });
  }
  const { rows } = await pool.query(`SELECT id, role FROM users WHERE id = $1 LIMIT 1`, [uid]);
  const user = rows[0];
  if (!user) {
    throw createAppError("المستخدم غير موجود.", 404, { exposeToClient: true, publicCode: "USER_NOT_FOUND" });
  }
  if (FREELANCER_ONLY.has(section) && user.role !== ROLES.FREELANCER) {
    return { available: false, notApplicable: true, items: [], section };
  }
  const p = paging(query);
  const startedAt = Date.now();
  const result = await safeSection(() => HANDLERS[section](user, query, p));
  return { section, ...result, tookMs: Date.now() - startedAt };
}

module.exports = {
  SECTIONS,
  LEGACY_ALLOWED_FIELDS,
  LEGACY_RESTRICTED_FIELDS,
  sectionsForRole,
  getWorkspaceExtras,
  getUserSection,
  loadRestrictionState,
  mapExtendedProfileFields,
  legacyValue,
  paging,
  maskReference,
};
