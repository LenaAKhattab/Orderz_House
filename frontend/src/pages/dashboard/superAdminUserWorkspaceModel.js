/**
 * Super Admin User Control Center 3.0 — pure helpers + lazy section hook.
 */
import { useEffect, useState } from "react";
import { getSuperAdminUserSectionRequest } from "../../services/api";

export const IDENTITY_CENTER_PATH = "/dashboard/super-admin/freelancer-activation-requests";

/** Section ids → translation keys. Server decides which apply to the account role. */
export const WORKSPACE_SECTION_LABELS = {
  overview: "users.ucc.nav.overview",
  journey: "users.ucc.nav.journey",
  personal: "users.ucc.nav.personal",
  identity: "users.ucc.nav.identity",
  subscriptions: "users.ucc.nav.subscriptions",
  orders: "users.ucc.nav.orders",
  financial: "users.ucc.nav.financial",
  training: "users.ucc.nav.training",
  restrictions: "users.ucc.nav.restrictions",
  audit: "users.ucc.nav.audit",
};

/** Translate with a literal fallback when the key is not defined (t() returns the key). */
export function tOr(t, key, fallback) {
  const v = t(key);
  return !v || v === key ? fallback ?? "" : v;
}

export function fallbackSectionsForRole(role) {
  if (role === "freelancer") {
    return ["overview", "personal", "identity", "subscriptions", "orders", "financial", "training", "restrictions", "audit"];
  }
  if (role === "client") return ["overview", "personal", "orders", "financial", "audit"];
  return ["overview", "personal", "audit"];
}

/** Pure helper (unit-tested): value → display string, never fabricates. */
export function displayValue(value, { notRecorded, yes, no } = {}) {
  if (value === null || value === undefined) return notRecorded;
  if (typeof value === "boolean") return value ? yes : no;
  if (Array.isArray(value)) return value.length ? value.join("، ") : notRecorded;
  const s = String(value).trim();
  return s ? s : notRecorded;
}

export function formatMinor(minor, currency, locale) {
  if (minor == null || !Number.isFinite(Number(minor))) return null;
  const n = Number(minor) / 100;
  try {
    return `${new Intl.NumberFormat(locale === "ar" ? "ar-JO" : locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${currency || ""}`.trim();
  } catch {
    return `${n.toFixed(2)} ${currency || ""}`.trim();
  }
}

/**
 * Lazy section loader with explicit states: loading → ready | error | not_applicable.
 * The api layer applies a 20 s timeout, so loading never spins forever.
 */
export function useWorkspaceSection(userId, section, { enabled = true, pageSize = 10, scope = null } = {}) {
  const baseKey = `${userId}|${section}|${scope || ""}|${pageSize}`;
  const [pageState, setPageState] = useState({ baseKey, page: 1 });
  const page = pageState.baseKey === baseKey ? pageState.page : 1;
  const [nonce, setNonce] = useState(0);
  const reqKey = `${baseKey}|${page}|${nonce}`;
  const [result, setResult] = useState({ key: null, baseKey: null, status: "loading", data: null, error: null });

  useEffect(() => {
    if (!userId || !enabled) return undefined;
    let cancelled = false;
    const params = { page, pageSize };
    if (scope) params.scope = scope;
    getSuperAdminUserSectionRequest(userId, section, params)
      .then((res) => {
        if (cancelled) return;
        const data = res?.data || null;
        setResult({ key: reqKey, baseKey, status: data?.notApplicable ? "not_applicable" : "ready", data, error: null });
      })
      .catch((err) => {
        if (cancelled) return;
        setResult({ key: reqKey, baseKey, status: "error", data: null, error: err });
      });
    return () => {
      cancelled = true;
    };
  }, [reqKey, baseKey, userId, section, page, pageSize, scope, enabled]);

  const fresh = result.key === reqKey;
  return {
    status: fresh ? result.status : "loading",
    // Keep the previous page visible while the next one loads (same section/scope only).
    data: fresh || result.baseKey === baseKey ? result.data : null,
    error: fresh ? result.error : null,
    page,
    setPage: (n) => setPageState({ baseKey, page: Math.max(1, n) }),
    reload: () => setNonce((n) => n + 1),
  };
}
