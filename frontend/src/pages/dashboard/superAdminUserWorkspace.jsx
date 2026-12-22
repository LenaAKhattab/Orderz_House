/**
 * Super Admin User Control Center 3.0 — workspace building blocks.
 *
 * Heavy history is lazy-loaded per section from
 * GET /api/super-admin/users/:id/workspace/:section (server-paginated, read-only).
 * Every value is rendered as recorded; missing data shows an explicit
 * "Not recorded" / "Not applicable" state instead of a fabricated value.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import StatusBadge from "../../components/dashboard/StatusBadge";
import {
  IDENTITY_CENTER_PATH,
  displayValue,
  formatMinor,
  tOr,
  useWorkspaceSection,
} from "./superAdminUserWorkspaceModel";
import { useTranslation } from "../../i18n/LanguageProvider";
import { formatLocaleDate, formatLocaleDateTime } from "../../i18n/formatLocale";

export function NotRecorded({ kind = "notRecorded" }) {
  const { t } = useTranslation();
  return <span className="oh-ucc-empty-value">{t(`users.ucc.${kind}`)}</span>;
}

export function Field({ label, value, dir, mono = false, children }) {
  const { t } = useTranslation();
  const content = children ?? (
    value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length) ? (
      <NotRecorded />
    ) : (
      displayValue(value, { notRecorded: t("users.ucc.notRecorded"), yes: t("users.ucc.yes"), no: t("users.ucc.no") })
    )
  );
  return (
    <div className="oh-ucc-field">
      <dt>{label}</dt>
      <dd dir={dir} className={mono ? "oh-ucc-mono" : undefined}>
        {content}
      </dd>
    </div>
  );
}

export function Card({ title, actions, children, className = "", testId }) {
  return (
    <section className={`oh-ucc-card ${className}`.trim()} data-testid={testId}>
      {title || actions ? (
        <header className="oh-ucc-card__head">
          {title ? <h3>{title}</h3> : <span />}
          {actions ? <div className="oh-ucc-card__actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function SectionState({ state, onRetry, emptyKey = "users.ucc.emptySection" }) {
  const { t } = useTranslation();
  if (state.status === "loading" && !state.data) {
    return (
      <div className="oh-ucc-state" role="status">
        <span className="oh-ucc-spinner" aria-hidden="true" /> {t("users.ucc.loadingSection")}
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="oh-ucc-state oh-ucc-state--error" role="alert">
        {t("users.ucc.sectionError")}
        <button type="button" className="oh-ucc-link-btn" onClick={onRetry}>
          {t("users.ucc.retry")}
        </button>
      </div>
    );
  }
  if (state.status === "not_applicable") {
    return <div className="oh-ucc-state">{t("users.ucc.notApplicableSection")}</div>;
  }
  if (state.status === "ready" && state.data && state.data.available === false) {
    return <div className="oh-ucc-state">{t("users.ucc.unavailableSection")}</div>;
  }
  if (state.status === "ready" && state.data && (state.data.items || []).length === 0) {
    return <div className="oh-ucc-state">{t(emptyKey)}</div>;
  }
  return null;
}

export function Pager({ state }) {
  const { t } = useTranslation();
  const p = state.data?.pagination;
  if (!p || p.pages <= 1) return null;
  return (
    <div className="oh-ucc-pager">
      <button type="button" disabled={state.page <= 1 || state.status === "loading"} onClick={() => state.setPage(state.page - 1)}>
        {t("users.ucc.prev")}
      </button>
      <span>{t("users.ucc.pageOf", { page: p.page, pages: p.pages, total: p.total })}</span>
      <button
        type="button"
        disabled={state.page >= p.pages || state.status === "loading"}
        onClick={() => state.setPage(state.page + 1)}
      >
        {t("users.ucc.next")}
      </button>
    </div>
  );
}

function statusText(t, group, value) {
  if (!value) return t("users.ucc.notRecorded");
  return tOr(t, `users.ucc.status.${group}.${value}`, value);
}

function DataTable({ columns, rows, rowKey = (r) => r.id }) {
  return (
    <div className="oh-ucc-table-wrap">
      <table className="oh-ucc-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)}>
              {columns.map((c) => (
                <td key={c.key} data-label={c.label}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ─────────────────────────── Executive overview ─────────────────────────── */

export function ExecutiveSummary({ detail, schedule, identityLabelText, accountLabelText, membershipText, children }) {
  const { t } = useTranslation();
  const profile = detail.profile;
  const isFreelancer = profile.role === "freelancer";
  const readiness = detail.orderReadiness;
  const subscription = detail.subscription;
  const restrictions = detail.restrictions;
  const failed = (readiness?.gates || []).filter((g) => g.state === "failed");

  const tiles = [
    {
      key: "account",
      label: t("users.ucc.exec.account"),
      value: accountLabelText,
      tone: profile.accountStatus === "active" ? "success" : "danger",
    },
  ];
  if (isFreelancer) {
    tiles.push(
      {
        key: "identity",
        label: t("users.ucc.exec.identity"),
        value: detail.identity?.recaptureRequired ? t("users.ucc.exec.recaptureRequired") : identityLabelText,
        tone: detail.identity?.status === "approved" ? "success" : detail.identity?.recaptureRequired ? "warning" : "neutral",
      },
      {
        key: "membership",
        label: t("users.ucc.exec.membership"),
        value: membershipText,
        tone: subscription ? "info" : "neutral",
      },
      {
        key: "payment",
        label: t("users.ucc.exec.payment"),
        value: subscription ? statusText(t, "payment", subscription.paymentStatus) : t("users.ucc.noSubscription"),
        tone: subscription?.paymentStatus === "paid" ? "success" : "neutral",
      },
      {
        key: "activation",
        label: t("users.ucc.exec.activation"),
        value: subscription ? statusText(t, "activation", subscription.activationStatus) : t("users.ucc.noSubscription"),
        tone: subscription?.activationStatus === "company_approved" ? "success" : "neutral",
      },
      {
        key: "countdown",
        label: t("users.ucc.exec.countdown"),
        value: !subscription
          ? t("users.ucc.noSubscription")
          : schedule?.statusLabel ||
            (subscription.hasFirstOrder ? t("users.ucc.exec.countdownStarted") : t("users.ucc.exec.countdownWaiting")),
        tone: subscription?.hasFirstOrder ? "success" : "neutral",
      },
      {
        key: "eligibility",
        label: t("users.ucc.exec.eligibility"),
        value: readiness ? (readiness.eligible ? t("users.eligibility.eligible") : t("users.eligibility.ineligible")) : t("users.ucc.unavailable"),
        tone: readiness?.eligible ? "success" : "danger",
      },
    );
  }
  tiles.push({
    key: "restrictions",
    label: t("users.ucc.exec.restrictions"),
    value:
      restrictions?.status === "not_applicable"
        ? t("users.ucc.notApplicable")
        : restrictions?.status === "unavailable"
          ? t("users.ucc.unavailable")
          : restrictions?.summary?.hasActiveRestriction
            ? t("users.ucc.exec.restrictionsActive", { count: (restrictions.summary.activeRestrictions || []).length + (restrictions.summary.inheritedPlanRestrictions || []).length })
            : t("users.ucc.exec.restrictionsNone"),
    tone:
      restrictions?.status === "unavailable"
        ? "warning"
        : restrictions?.summary?.hasActiveRestriction
          ? "danger"
          : restrictions?.status === "ready"
            ? "success"
            : "neutral",
  });

  return (
    <Card title={t("users.ucc.exec.title")} testId="ucc-exec-summary">
      <div className="oh-ucc-tiles">
        {tiles.map((tile) => (
          <div key={tile.key} className={`oh-ucc-tile oh-ucc-tile--${tile.tone}`} data-testid={`ucc-exec-${tile.key}`}>
            <span>{tile.label}</span>
            <strong>{tile.value}</strong>
          </div>
        ))}
      </div>
      {isFreelancer && readiness && !readiness.eligible ? (
        <div className="oh-ucc-reasons" data-testid="ucc-ineligible-reasons">
          <h4>{t("users.ucc.exec.whyIneligible")}</h4>
          <ul>
            {failed.length ? (
              failed.map((g) => <li key={g.code}>{tOr(t, `users.gates.${g.code}`, g.code)}</li>)
            ) : (
              <li>{t("users.ucc.exec.noGateDetail")}</li>
            )}
          </ul>
        </div>
      ) : null}
      {children}
    </Card>
  );
}

/* ─────────────────────────── Personal & professional ─────────────────────────── */

const LEGACY_FIELD_ORDER = [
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

export function PersonalSection({ detail, roleLabelText, genderText }) {
  const { t, locale } = useTranslation();
  const p = detail.profile;
  const legacy = detail.legacyProfile || { recorded: false, fields: {} };
  const isFreelancer = p.role === "freelancer";
  const dt = (v) => (v ? formatLocaleDateTime(v, locale) : null);
  const links = p.links || {};
  const linkEntries = Object.entries(links).filter(([, v]) => v);

  return (
    <div className="oh-ucc-grid-2">
      <Card title={t("users.ucc.personal.identityCard")} testId="ucc-personal-core">
        <dl className="oh-ucc-fields">
          <Field label={t("users.ucc.f.userId")} value={p.id} mono dir="ltr" />
          <Field label={t("users.ucc.f.accountId")} value={p.accountId} mono dir="ltr" />
          <Field label={t("users.ucc.f.memberId")} value={p.memberId} mono dir="ltr" />
          <Field label={t("users.fields.firstName")} value={p.firstName} />
          <Field label={t("users.fields.fatherName")} value={p.fatherName} />
          <Field label={t("users.fields.familyName")} value={p.familyName} />
          <Field label={t("users.fields.role")} value={roleLabelText} />
          <Field label={t("users.ucc.f.gender")} value={genderText} />
          <Field label={t("users.ucc.f.birthDate")} value={legacy.fields?.birth_date ?? null} />
          <Field label={t("users.ucc.f.nationality")} value={legacy.fields?.nationality ?? null} />
        </dl>
      </Card>

      <Card title={t("users.ucc.personal.contactCard")} testId="ucc-personal-contact">
        <dl className="oh-ucc-fields">
          <Field label={t("users.ucc.f.email")} value={p.email} dir="ltr" />
          <Field label={t("users.ucc.f.emailVerified")} value={p.emailVerified} />
          <Field label={t("users.fields.phone")} value={p.phone} dir="ltr" />
          <Field label={t("users.fields.whatsapp")} value={p.whatsapp} dir="ltr" />
          <Field label={t("users.ucc.f.country")} value={p.country} />
          <Field label={t("users.ucc.f.city")} value={legacy.fields?.city ?? p.billingCity ?? null} />
          <Field label={t("users.ucc.f.address")} value={legacy.fields?.residence_area ?? null} />
          {p.companyName || p.role === "client" ? <Field label={t("users.ucc.f.company")} value={p.companyName} /> : null}
          {p.billingName || p.billingCountry || p.role === "client" ? (
            <Field
              label={t("users.ucc.f.billing")}
              value={[p.billingName, p.billingCity, p.billingCountry].filter(Boolean).join(" · ") || null}
            />
          ) : null}
        </dl>
      </Card>

      {isFreelancer ? (
        <Card title={t("users.ucc.personal.professionalCard")} testId="ucc-personal-professional" className="oh-ucc-span-2">
          <dl className="oh-ucc-fields oh-ucc-fields--wide">
            <Field label={t("users.ucc.f.professionalTitle")} value={p.professionalTitle} />
            <Field label={t("users.ucc.f.specializations")} value={p.freelancerCategories?.length ? p.freelancerCategories : legacy.fields?.specialization ?? null} />
            <Field label={t("users.ucc.f.skills")} value={Array.isArray(p.skills) && p.skills.length ? p.skills : null} />
            <Field label={t("users.ucc.f.legacyWorkAreas")} value={p.legacyWorkAreas?.length ? p.legacyWorkAreas : null} />
            <Field label={t("users.ucc.f.education")} value={legacy.fields?.education_level ?? null} />
            <Field label={t("users.ucc.f.employment")} value={legacy.fields?.current_employer ?? (legacy.fields?.is_currently_employed ?? null)} />
          </dl>
          <div className="oh-ucc-bio">
            <span>{t("users.ucc.f.bio")}</span>
            {p.bio ? <p dir="auto">{p.bio}</p> : <NotRecorded />}
          </div>
          {linkEntries.length ? (
            <div className="oh-ucc-links">
              {linkEntries.map(([k, v]) => (
                <a key={k} href={v} target="_blank" rel="noopener noreferrer nofollow" dir="ltr">
                  {t(`users.ucc.links.${k}`)}
                </a>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card title={t("users.ucc.personal.lifecycleCard")} testId="ucc-personal-lifecycle">
        <dl className="oh-ucc-fields">
          <Field label={t("users.ucc.f.registeredAt")} value={dt(p.createdAt)} />
          <Field
            label={t("users.ucc.f.registrationSource")}
            value={p.onboardingSource ? tOr(t, `users.ucc.sources.${p.onboardingSource}`, p.onboardingSource) : p.legacyEntryMethod ? t("users.ucc.sources.legacy") : null}
          />
          <Field label={t("users.ucc.f.updatedAt")} value={dt(p.updatedAt)} />
          <Field label={t("users.ucc.f.lastLogin")}>
            <NotRecorded kind="notTracked" />
          </Field>
          <Field label={t("users.ucc.f.lastActivity")} value={dt(p.lastSeenAt)} />
          <Field label={t("users.ucc.f.online")}>
            <StatusBadge tone={p.isOnline ? "success" : "neutral"}>{p.isOnline ? t("users.online") : t("users.offline")}</StatusBadge>
          </Field>
          {p.roleConvertedAt ? <Field label={t("users.ucc.f.roleConvertedAt")} value={dt(p.roleConvertedAt)} /> : null}
          {p.mustChangePassword ? <Field label={t("users.ucc.f.mustChangePassword")} value={t("users.ucc.yes")} /> : null}
        </dl>
      </Card>

      <Card title={t("users.ucc.personal.consentCard")} testId="ucc-personal-consent">
        <dl className="oh-ucc-fields">
          <Field label={t("users.ucc.f.termsAccepted")} value={p.termsAccepted} />
          <Field label={t("users.ucc.f.termsAcceptedAt")} value={dt(p.termsAcceptedAt)} />
          <Field label={t("users.ucc.f.privacyAccepted")} value={p.privacyAccepted} />
          <Field label={t("users.ucc.f.privacyAcceptedAt")} value={dt(p.privacyAcceptedAt)} />
        </dl>
      </Card>

      {isFreelancer ? (
        <Card title={t("users.ucc.personal.legacyCard")} testId="ucc-personal-legacy" className="oh-ucc-span-2">
          {legacy.recorded || p.legacyEntryMethod || p.legacyVerifiedAt ? (
            <>
              <dl className="oh-ucc-fields oh-ucc-fields--wide">
                <Field label={t("users.ucc.f.legacyEntry")} value={p.legacyEntryMethod} />
                <Field label={t("users.ucc.f.legacyCampaign")} value={legacy.campaignName || null} />
                <Field label={t("users.ucc.f.legacyRedeemedAt")} value={dt(legacy.redeemedAt)} />
                <Field label={t("users.ucc.f.legacyVerifiedAt")} value={dt(p.legacyVerifiedAt)} />
                {LEGACY_FIELD_ORDER.filter((k) => legacy.fields?.[k] !== undefined).map((k) => (
                  <Field
                    key={k}
                    label={t(`users.ucc.legacy.${k}`)}
                    value={typeof legacy.fields[k] === "boolean" ? legacy.fields[k] : legacy.fields[k]}
                  />
                ))}
              </dl>
              {(legacy.restrictedFields || []).length ? (
                <p className="oh-ucc-muted" data-testid="ucc-legacy-restricted">
                  {t("users.ucc.legacyRestricted", {
                    fields: legacy.restrictedFields.map((k) => t(`users.ucc.legacy.${k}`)).join("، "),
                  })}
                </p>
              ) : null}
            </>
          ) : (
            <div className="oh-ucc-state">{t("users.ucc.noLegacy")}</div>
          )}
        </Card>
      ) : null}
    </div>
  );
}

/* ─────────────────────────── Lazy history sections ─────────────────────────── */

export function IdentityHistory({ userId }) {
  const { t, locale } = useTranslation();
  const state = useWorkspaceSection(userId, "identity");
  const rows = state.data?.items || [];
  return (
    <Card
      title={t("users.ucc.identity.history")}
      testId="ucc-identity-history"
      actions={
        <Link className="oh-ucc-link-btn" to={IDENTITY_CENTER_PATH}>
          {t("users.ucc.identity.openCenter")}
        </Link>
      }
    >
      <SectionState state={state} onRetry={state.reload} emptyKey="users.ucc.identity.none" />
      {rows.length ? (
        <DataTable
          columns={[
            { key: "id", label: "#", render: (r) => <span dir="ltr">#{r.id}</span> },
            {
              key: "status",
              label: t("users.fields.status"),
              render: (r) => (
                <StatusBadge tone={r.effectiveStatus === "approved" ? "success" : r.effectiveStatus === "rejected" ? "danger" : r.effectiveStatus === "invalidated" ? "warning" : "neutral"}>
                  {tOr(t, `users.ucc.status.identity.${r.effectiveStatus}`, r.effectiveStatus)}
                </StatusBadge>
              ),
            },
            { key: "sub", label: t("users.fields.submittedAt"), render: (r) => formatLocaleDateTime(r.submittedAt, locale) },
            {
              key: "rev",
              label: t("users.ucc.identity.decision"),
              render: (r) => (
                <>
                  {r.reviewedAt ? formatLocaleDateTime(r.reviewedAt, locale) : t("users.ucc.notRecorded")}
                  {r.reviewerName ? <div className="oh-ucc-muted">{t("users.byActor", { name: r.reviewerName })}</div> : null}
                  {r.rejectionReason ? <div className="oh-ucc-muted">{r.rejectionReason}</div> : null}
                </>
              ),
            },
            {
              key: "docs",
              label: t("users.ucc.identity.documents"),
              render: (r) => (
                <>
                  {r.hasFront ? t("users.identity.front") : null}
                  {r.hasFront && r.hasBack ? " · " : null}
                  {r.hasBack ? t("users.identity.back") : null}
                  {!r.hasFront && !r.hasBack ? t("users.ucc.notRecorded") : null}
                  {r.frontReusedFromRequestId || r.backReusedFromRequestId ? (
                    <div className="oh-ucc-muted">{t("users.ucc.identity.reused")}</div>
                  ) : null}
                </>
              ),
            },
            {
              key: "open",
              label: t("users.columns.actions"),
              render: (r) => (
                <Link className="oh-ucc-link-btn" to={r.reviewPath} data-testid={`ucc-open-kyc-${r.id}`}>
                  {t("users.ucc.identity.openRequest")}
                </Link>
              ),
            },
          ]}
          rows={rows}
        />
      ) : null}
      <Pager state={state} />
      {(state.data?.recaptures || []).length ? (
        <div className="oh-ucc-subblock">
          <h4>{t("users.ucc.identity.recaptures")}</h4>
          <ul className="oh-ucc-list">
            {state.data.recaptures.map((rc) => (
              <li key={rc.id}>
                <StatusBadge tone={rc.status === "open" ? "warning" : rc.status === "completed" ? "success" : "neutral"}>
                  {tOr(t, `users.ucc.status.recapture.${rc.status}`, rc.status)}
                </StatusBadge>{" "}
                {tOr(t, `users.ucc.identity.sides.${rc.sides}`, rc.sides || "")} · {tOr(t, `users.ucc.identity.reasons.${rc.reasonCode}`, rc.reasonCode || "")} ·{" "}
                {formatLocaleDate(rc.createdAt, locale)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

export function SubscriptionHistory({ userId }) {
  const { t, locale } = useTranslation();
  const state = useWorkspaceSection(userId, "subscriptions");
  const rows = state.data?.items || [];
  const memberships = state.data?.marketplaceMemberships || [];
  const fees = state.data?.activationFeePayments || [];
  const current = memberships.find((m) => m.isCurrent) || null;
  const d = (v) => (v ? formatLocaleDate(v, locale) : t("users.ucc.notRecorded"));
  return (
    <>
      <Card title={t("users.ucc.subs.history")} testId="ucc-subs-history">
        <SectionState state={state} onRetry={state.reload} emptyKey="users.ucc.subs.none" />
        {rows.length ? (
          <DataTable
            columns={[
              {
                key: "plan",
                label: t("users.ucc.subs.plan"),
                render: (r) => (
                  <>
                    {(locale === "ar" ? r.planTitle : r.planTitleEn || r.planTitle) || `#${r.planId || "—"}`}
                    {r.isCurrent ? <StatusBadge tone="info">{t("users.ucc.subs.current")}</StatusBadge> : null}
                  </>
                ),
              },
              { key: "status", label: t("users.fields.status"), render: (r) => statusText(t, "subscription", r.status) },
              { key: "pay", label: t("users.ucc.exec.payment"), render: (r) => statusText(t, "payment", r.paymentStatus) },
              { key: "act", label: t("users.ucc.exec.activation"), render: (r) => statusText(t, "activation", r.activationStatus) },
              {
                key: "dates",
                label: t("users.ucc.subs.dates"),
                render: (r) => (
                  <>
                    <div>{t("users.ucc.subs.paidAt")}: {d(r.paidAt)}</div>
                    <div>
                      {t("users.ucc.subs.start")}: {r.actualStartDate ? d(r.actualStartDate) : r.hasFirstOrder ? d(r.firstOrderDate) : t("users.ucc.exec.countdownWaiting")}
                    </div>
                    <div>{t("users.ucc.subs.expiry")}: {d(r.expiryDate)}</div>
                  </>
                ),
              },
              { key: "src", label: t("users.fields.source"), render: (r) => statusText(t, "source", r.source) },
            ]}
            rows={rows}
          />
        ) : null}
        <Pager state={state} />
      </Card>

      {state.status === "ready" ? (
        <div className="oh-ucc-grid-2">
          <Card title={t("users.ucc.subs.entitlements")} testId="ucc-subs-entitlements">
            {current ? (
              <dl className="oh-ucc-fields">
                <Field label={t("users.ucc.subs.tier")} value={(locale === "ar" ? current.nameAr : current.nameEn || current.nameAr) || current.tierCode} />
                <Field label={t("users.fields.status")} value={statusText(t, "membership", current.status)} />
                <Field label={t("users.ucc.subs.monthlyBids")} value={current.entitlements.monthlyBidAllowance} />
                <Field label={t("users.ucc.subs.dailyBids")} value={current.entitlements.dailyBidSpendLimit} />
                <Field label={t("users.ucc.subs.tokens")} value={current.entitlements.includedTokensPerCycle} />
                <Field
                  label={t("users.ucc.subs.maxOrder")}
                  value={current.entitlements.unlimitedRealOrderValue ? t("users.ucc.subs.unlimited") : current.entitlements.maxRealOrderValueJod}
                />
                <Field label={t("users.ucc.subs.withdrawal")} value={current.entitlements.withdrawalEnabled} />
                <Field label={t("users.ucc.subs.priorityBid")} value={current.entitlements.priorityBidEnabled} />
                <Field label={t("users.ucc.subs.paidTerm")} value={current.paidTermEndsAt ? `${d(current.paidTermStartsAt)} → ${d(current.paidTermEndsAt)}` : null} />
              </dl>
            ) : (
              <div className="oh-ucc-state">{t("users.ucc.subs.noMarketplace")}</div>
            )}
          </Card>
          <Card title={t("users.ucc.subs.fees")} testId="ucc-subs-fees">
            {fees.length ? (
              <ul className="oh-ucc-list">
                {fees.map((f) => (
                  <li key={f.id}>
                    {formatMinor(f.amountMinor, f.currency, locale) || t("users.ucc.notRecorded")} · {d(f.paidAt)} · {statusText(t, "source", f.source)}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="oh-ucc-state">{t("users.ucc.subs.noFees")}</div>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}

const WORK_TABS = [
  { id: "orders", labelKey: "users.ucc.work.orders" },
  { id: "offers", labelKey: "users.ucc.work.offers", freelancerOnly: true },
  { id: "bids", labelKey: "users.ucc.work.bids", freelancerOnly: true },
  { id: "deliveries", labelKey: "users.ucc.work.deliveries", freelancerOnly: true },
];

export function WorkSection({ userId, role, activity }) {
  const { t, locale } = useTranslation();
  const isFreelancer = role === "freelancer";
  const [tab, setTab] = useState("orders");
  const [scope, setScope] = useState(isFreelancer ? "freelancer" : "client");
  const state = useWorkspaceSection(userId, tab, { scope: tab === "orders" ? scope : null });
  const rows = state.data?.items || [];
  const counts = state.data?.countsByStatus || null;
  const tabs = WORK_TABS.filter((x) => isFreelancer || !x.freelancerOnly);
  const order = (r) => (
    <>
      <span dir="ltr" className="oh-ucc-mono">{r.orderCode || r.code || `#${r.orderId || r.id}`}</span>
      {r.orderTitle || r.title ? <div className="oh-ucc-muted" dir="auto">{r.orderTitle || r.title}</div> : null}
    </>
  );
  const columns = {
    orders: [
      { key: "o", label: t("users.ucc.work.order"), render: order },
      { key: "s", label: t("users.fields.status"), render: (r) => statusText(t, "order", r.status) },
      { key: "p", label: t("users.ucc.exec.payment"), render: (r) => statusText(t, "payment", r.paymentStatus) },
      { key: "b", label: t("users.ucc.work.budget"), render: (r) => (r.budget != null ? `${r.budget} ${r.currency || ""}` : t("users.ucc.notRecorded")) },
      { key: "c", label: t("users.ucc.work.created"), render: (r) => formatLocaleDate(r.createdAt, locale) },
    ],
    offers: [
      { key: "o", label: t("users.ucc.work.order"), render: order },
      { key: "s", label: t("users.fields.status"), render: (r) => statusText(t, "offer", r.status) },
      { key: "a", label: t("users.ucc.work.amount"), render: (r) => (r.amount != null ? `${r.amount} ${r.currency || ""}` : t("users.ucc.notRecorded")) },
      { key: "c", label: t("users.ucc.work.created"), render: (r) => formatLocaleDateTime(r.createdAt, locale) },
    ],
    bids: [
      { key: "o", label: t("users.ucc.work.order"), render: order },
      { key: "s", label: t("users.fields.status"), render: (r) => statusText(t, "bid", r.status) },
      { key: "a", label: t("users.ucc.work.amount"), render: (r) => (r.amount != null ? r.amount : t("users.ucc.notRecorded")) },
      { key: "c", label: t("users.ucc.work.created"), render: (r) => formatLocaleDateTime(r.createdAt, locale) },
    ],
    deliveries: [
      { key: "o", label: t("users.ucc.work.order"), render: order },
      { key: "n", label: t("users.ucc.work.submission"), render: (r) => (r.submissionNumber != null ? `#${r.submissionNumber}` : "—") },
      { key: "s", label: t("users.fields.status"), render: (r) => statusText(t, "submission", r.status) },
      { key: "r", label: t("users.ucc.work.revisions"), render: (r) => r.revisionRequests },
      { key: "c", label: t("users.fields.submittedAt"), render: (r) => formatLocaleDateTime(r.submittedAt, locale) },
    ],
  };
  return (
    <Card title={t("users.ucc.nav.orders")} testId="ucc-work">
      <div className="oh-ucc-kpis">
        {isFreelancer ? (
          <div>
            <span>{t("users.activity.asFreelancer")}</span>
            <strong>{activity?.ordersAsFreelancer ?? 0}</strong>
          </div>
        ) : null}
        <div>
          <span>{t("users.activity.asClient")}</span>
          <strong>{activity?.ordersAsClient ?? 0}</strong>
        </div>
        {isFreelancer ? (
          <div>
            <span>{t("users.activity.bids")}</span>
            <strong>{activity?.bids ?? 0}</strong>
          </div>
        ) : null}
      </div>
      <div className="oh-ucc-segment" role="tablist">
        {tabs.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? "is-active" : ""} onClick={() => setTab(x.id)}>
            {t(x.labelKey)}
          </button>
        ))}
        {tab === "orders" && isFreelancer ? (
          <select className="oh-ucc-scope" value={scope} onChange={(e) => setScope(e.target.value)} aria-label={t("users.ucc.work.scope")}>
            <option value="freelancer">{t("users.ucc.work.scopeFreelancer")}</option>
            <option value="client">{t("users.ucc.work.scopeClient")}</option>
          </select>
        ) : null}
      </div>
      {counts && Object.keys(counts).length ? (
        <div className="oh-ucc-chips">
          {Object.entries(counts).map(([k, v]) => (
            <span key={k} className="oh-ucc-chip">
              {statusText(t, "order", k)}: <strong>{v}</strong>
            </span>
          ))}
        </div>
      ) : null}
      <SectionState state={state} onRetry={state.reload} />
      {rows.length ? <DataTable columns={columns[tab]} rows={rows} /> : null}
      <Pager state={state} />
    </Card>
  );
}

export function FinancialSection({ userId, role }) {
  const { t, locale } = useTranslation();
  const state = useWorkspaceSection(userId, "financial");
  const data = state.data;
  const rows = data?.items || [];
  const d = (v) => (v ? formatLocaleDateTime(v, locale) : t("users.ucc.notRecorded"));
  if (role !== "freelancer") {
    return (
      <Card title={t("users.ucc.fin.clientPayments")} testId="ucc-fin-client">
        <SectionState state={state} onRetry={state.reload} emptyKey="users.ucc.fin.noPayments" />
        {rows.length ? (
          <DataTable
            columns={[
              { key: "o", label: t("users.ucc.work.order"), render: (r) => <span dir="ltr">{r.orderCode || (r.orderId ? `#${r.orderId}` : "—")}</span> },
              { key: "a", label: t("users.ucc.work.amount"), render: (r) => (r.amount != null ? `${r.amount} ${r.currency || ""}` : t("users.ucc.notRecorded")) },
              { key: "s", label: t("users.fields.status"), render: (r) => statusText(t, "payment", r.status) },
              { key: "p", label: t("users.ucc.fin.purpose"), render: (r) => r.purpose || t("users.ucc.notRecorded") },
              { key: "d", label: t("users.ucc.fin.paidAt"), render: (r) => d(r.paidAt) },
            ]}
            rows={rows}
          />
        ) : null}
        <Pager state={state} />
      </Card>
    );
  }
  return (
    <>
      {state.status === "ready" || data ? (
        <div className="oh-ucc-tiles oh-ucc-tiles--fin" data-testid="ucc-fin-summary">
          <div className="oh-ucc-tile oh-ucc-tile--info">
            <span>{t("users.ucc.fin.wallet")}</span>
            <strong>
              {data?.wallet
                ? data.wallet.exists
                  ? formatMinor(data.wallet.availableMinor, data.wallet.currency, locale)
                  : t("users.ucc.fin.noWallet")
                : t("users.ucc.unavailable")}
            </strong>
          </div>
          <div className="oh-ucc-tile oh-ucc-tile--neutral">
            <span>{t("users.ucc.fin.pending")}</span>
            <strong>{t("users.ucc.fin.pendingNotSeparate")}</strong>
          </div>
          <div className="oh-ucc-tile oh-ucc-tile--neutral">
            <span>{t("users.ucc.fin.tokens")}</span>
            <strong>
              {data?.workTokens ? t("users.ucc.fin.tokensValue", { available: data.workTokens.available, reserved: data.workTokens.reserved }) : t("users.ucc.notRecorded")}
            </strong>
          </div>
          <div className="oh-ucc-tile oh-ucc-tile--neutral">
            <span>{t("users.ucc.fin.claims")}</span>
            <strong>{data?.claimsTotal ?? 0}</strong>
          </div>
        </div>
      ) : null}
      <Card title={t("users.ucc.fin.ledger")} testId="ucc-fin-ledger">
        <SectionState state={state} onRetry={state.reload} emptyKey="users.ucc.fin.noLedger" />
        {rows.length ? (
          <DataTable
            columns={[
              { key: "d", label: t("users.ucc.fin.date"), render: (r) => formatLocaleDateTime(r.createdAt, locale) },
              { key: "e", label: t("users.ucc.fin.event"), render: (r) => r.description || r.eventType },
              {
                key: "a",
                label: t("users.ucc.work.amount"),
                render: (r) => `${r.direction < 0 ? "−" : "+"}${formatMinor(r.amountMinor, r.currency, locale)}`,
              },
              { key: "b", label: t("users.ucc.fin.balanceAfter"), render: (r) => formatMinor(r.balanceAfterMinor, r.currency, locale) },
            ]}
            rows={rows}
          />
        ) : null}
        <Pager state={state} />
      </Card>
      {state.status === "ready" ? (
        <div className="oh-ucc-grid-2">
          <Card title={t("users.ucc.fin.claimsTitle")} testId="ucc-fin-claims">
            {(data?.claims || []).length ? (
              <ul className="oh-ucc-list">
                {data.claims.map((c) => (
                  <li key={c.id}>
                    <strong dir="auto">{c.title || c.orderNumber || `#${c.id}`}</strong> · {statusText(t, "claim", c.status)} ·{" "}
                    {statusText(t, "payout", c.payoutStatus)}
                    <div className="oh-ucc-muted">
                      {t("users.ucc.fin.claimAmounts", { amount: c.userAmount ?? "—", paid: c.paidAmount ?? "—", remaining: c.remainingAmount ?? "—" })}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="oh-ucc-state">{t("users.ucc.fin.noClaims")}</div>
            )}
          </Card>
          <Card title={t("users.ucc.fin.payouts")} testId="ucc-fin-payouts">
            {(data?.payouts || []).length ? (
              <ul className="oh-ucc-list">
                {data.payouts.map((p) => (
                  <li key={p.id}>
                    {p.amount != null ? p.amount : "—"} · {p.method || t("users.ucc.notRecorded")} · {d(p.paidAt)}
                    {p.referenceMasked ? <span className="oh-ucc-muted" dir="ltr"> · {p.referenceMasked}</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="oh-ucc-state">{t("users.ucc.fin.noPayouts")}</div>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}

export function RestrictionsSection({ userId, profileId }) {
  const { t, locale } = useTranslation();
  const state = useWorkspaceSection(userId, "restrictions");
  const rows = state.data?.items || [];
  const current = state.data?.current;
  const holds = state.data?.holds || [];
  const scopeText = (scopes) =>
    (scopes || []).includes("ALL_MARKETPLACE")
      ? t("accountRestrictions.scopesLabels.ALL_MARKETPLACE")
      : (scopes || []).map((s) => tOr(t, `accountRestrictions.scopesLabels.${s}`, s)).join("، ");
  return (
    <>
      <Card
        title={t("users.ucc.restr.current")}
        testId="ucc-restr-current"
        actions={
          <Link className="oh-ucc-link-btn" to={`/dashboard/super-admin/account-restrictions?add=1&userId=${encodeURIComponent(profileId)}`}>
            {t("accountRestrictions.addFromUsers")}
          </Link>
        }
      >
        {current?.status === "ready" ? (
          current.summary?.hasActiveRestriction ? (
            <ul className="oh-ucc-list">
              {[...(current.summary.activeRestrictions || []), ...(current.summary.inheritedPlanRestrictions || [])].map((r) => (
                <li key={`${r.source}-${r.id}`}>
                  <StatusBadge tone="danger">{r.source === "plan" ? t("users.ucc.restr.inherited") : t("users.ucc.restr.individual")}</StatusBadge>{" "}
                  {scopeText(r.scopes)}
                  {r.internalReason ? ` — ${r.internalReason}` : ""}
                  <div className="oh-ucc-muted">
                    {t("users.ucc.restr.expires")}: {r.expiresAt ? formatLocaleDateTime(r.expiresAt, locale) : t("users.ucc.restr.noExpiry")}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="oh-ucc-state">{t("users.ucc.exec.restrictionsNone")}</div>
          )
        ) : current?.status === "unavailable" ? (
          <div className="oh-ucc-state oh-ucc-state--error">{t("users.ucc.unavailable")}</div>
        ) : (
          <SectionState state={state} onRetry={state.reload} />
        )}
      </Card>
      <Card title={t("users.ucc.restr.history")} testId="ucc-restr-history">
        {state.status !== "loading" ? <SectionState state={state} onRetry={state.reload} emptyKey="users.ucc.restr.noHistory" /> : null}
        {rows.length ? (
          <DataTable
            columns={[
              { key: "s", label: t("users.fields.status"), render: (r) => statusText(t, "restriction", r.status) },
              { key: "sc", label: t("users.ucc.restr.scope"), render: (r) => scopeText(r.scopes) },
              { key: "r", label: t("users.ucc.restr.reason"), render: (r) => r.reason || t("users.ucc.notRecorded") },
              {
                key: "d",
                label: t("users.ucc.restr.period"),
                render: (r) => (
                  <>
                    {formatLocaleDate(r.startsAt || r.createdAt, locale)} → {r.expiresAt ? formatLocaleDate(r.expiresAt, locale) : t("users.ucc.restr.noExpiry")}
                    {r.revokedAt ? <div className="oh-ucc-muted">{t("users.ucc.restr.revoked", { date: formatLocaleDate(r.revokedAt, locale) })}</div> : null}
                  </>
                ),
              },
            ]}
            rows={rows}
          />
        ) : null}
        <Pager state={state} />
        {holds.length ? (
          <div className="oh-ucc-subblock">
            <h4>{t("users.ucc.restr.holds")}</h4>
            <ul className="oh-ucc-list">
              {holds.map((h) => (
                <li key={h.id}>
                  <StatusBadge tone={h.clearedAt ? "neutral" : "warning"}>{h.clearedAt ? t("users.ucc.restr.cleared") : t("users.ucc.restr.activeHold")}</StatusBadge>{" "}
                  {tOr(t, `users.ucc.restr.holdReasons.${h.reasonCode}`, h.reasonCode)} · {formatLocaleDate(h.createdAt, locale)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Card>
    </>
  );
}

function snapshotDiff(before, after) {
  const b = before && typeof before === "object" ? before : {};
  const a = after && typeof after === "object" ? after : {};
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  return keys
    .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .slice(0, 12)
    .map((k) => ({ key: k, before: b[k], after: a[k] }));
}

function short(v) {
  if (v === null || v === undefined) return "—";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.length > 80 ? `${s.slice(0, 77)}…` : s;
}

export function AuditSection({ userId }) {
  const { t, locale } = useTranslation();
  const state = useWorkspaceSection(userId, "audit", { pageSize: 15 });
  const rows = state.data?.items || [];
  return (
    <Card title={t("users.ucc.nav.audit")} testId="ucc-audit">
      <SectionState state={state} onRetry={state.reload} emptyKey="users.audit.emptyTitle" />
      {rows.length ? (
        <ul className="oh-ucc-audit">
          {rows.map((ev) => {
            const diff = snapshotDiff(ev.before, ev.after);
            return (
              <li key={ev.id}>
                <div className="oh-ucc-audit__top">
                  <strong>{tOr(t, `users.ucc.auditActions.${ev.action}`, ev.action)}</strong>
                  <time>{formatLocaleDateTime(ev.createdAt, locale)}</time>
                </div>
                <div className="oh-ucc-muted">{t("users.byActor", { name: ev.actorName || ev.actorAdminId || "—" })}</div>
                <p dir="auto">{ev.reason || t("users.ucc.notRecorded")}</p>
                {diff.length ? (
                  <table className="oh-ucc-diff">
                    <thead>
                      <tr>
                        <th>{t("users.ucc.audit.field")}</th>
                        <th>{t("users.ucc.audit.before")}</th>
                        <th>{t("users.ucc.audit.after")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {diff.map((x) => (
                        <tr key={x.key}>
                          <td className="oh-ucc-mono">{x.key}</td>
                          <td dir="auto">{short(x.before)}</td>
                          <td dir="auto">{short(x.after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <Pager state={state} />
    </Card>
  );
}
