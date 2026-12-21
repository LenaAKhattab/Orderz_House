import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import DashboardPageHeader from "../../components/dashboard/DashboardPageHeader";
import DashboardShell from "../../components/dashboard/DashboardShell";
import DashboardSection from "../../components/dashboard/DashboardSection";
import DashboardEmptyState from "../../components/dashboard/DashboardEmptyState";
import DashboardLoadingState from "../../components/dashboard/DashboardLoadingState";
import DashboardErrorState from "../../components/dashboard/DashboardErrorState";
import { adminBreadcrumbs, superAdminBreadcrumbs } from "../../components/dashboard/dashboardBreadcrumbs";
import { getSafeApiErrorMessage, isAxiosNetworkError } from "../../utils/apiErrorMessage";
import {
  listSuperAdminFreelancerActivationRequestsRequest,
  getSuperAdminFreelancerActivationRequestRequest,
  approveSuperAdminFreelancerActivationRequestRequest,
  rejectSuperAdminFreelancerActivationRequestRequest,
  fetchSuperAdminFreelancerActivationKycFileBlob,
  recordSuperAdminFreelancerActivationPrintRequest,
  getApprovedIdentityExportSummaryRequest,
  createApprovedIdentityExportTicketRequest,
  getApprovedIdentityExportProgressRequest,
  approvedIdentityExportDownloadUrl,
  fetchApprovedIdentityCombinedImageBlob,
  requestIdentityRecaptureRequest,
} from "../../services/api";
import { isAdminStaffShell, staffIdentityRequestsPath } from "../../lib/staff/staffDashboardPaths";
import { ADMIN_LIST_SEARCH_DEBOUNCE_MS } from "../../lib/staff/adminListLoad";
import { useAdminListLoad } from "../../hooks/useAdminListLoad";
import StatusBadge from "../../components/dashboard/StatusBadge";
import { useTranslation } from "../../i18n/LanguageProvider";
import { pickIntlTag } from "../../i18n/intlLocale.js";
import "../../i18n/activationResources";
import "./kycActivationReviewActions.css";
import "./identityVerificationCenter.css";

/** Same semantic palette as the Users control center (pending = amber, approved = green…). */
const KYC_STATUS_TONE = {
  pending_review: "pending",
  approved: "success",
  rejected: "danger",
  draft: "neutral",
  cancelled: "inactive",
  recapture_required: "pending",
  invalidated: "inactive",
};

const SECTIONS = ["pending_review", "approved", "rejected", "recapture_required", "all"];
const RECAPTURE_REASONS = ["blurry", "cropped", "glare", "incorrect_document", "approved_by_mistake", "expired", "other"];

/** Effective status: an approval invalidated by a recapture request is no longer "approved". */
function effectiveStatus(row) {
  if (!row) return null;
  if (row.status === "approved" && row.invalidatedAt) {
    return row.recaptureOpen === false ? "invalidated" : "recapture_required";
  }
  return row.status;
}

/**
 * Request identity recapture: sides + required reason + optional notes, consequences listed and an
 * explicit acknowledgement before the current approval is invalidated. Single request only.
 */
function RecaptureDialog({ open, requestId, busy, onSubmit, onCancel, error }) {
  const { t } = useTranslation();
  const r = (k, p) => t(`activation.requests.center.recapture.${k}`, p);
  const [sides, setSides] = useState("both");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [ack, setAck] = useState(false);
  useEffect(() => {
    if (open) {
      setSides("both");
      setReason("");
      setNotes("");
      setAck(false);
    }
  }, [open]);
  if (!open) return null;
  const notesNeeded = reason === "other" && !notes.trim();
  const canSubmit = Boolean(reason) && ack && !notesNeeded && !busy;
  return (
    <div className="oh-idc-modal" role="dialog" aria-modal="true" aria-labelledby="oh-idc-recapture-title" data-testid="identity-recapture-dialog">
      <div className="oh-idc-modal__card oh-idc-modal__card--wide">
        <h3 id="oh-idc-recapture-title">{r("title")}</h3>
        <p className="oh-idc-muted" dir="auto">{r("subtitle", { id: requestId })}</p>
        <fieldset className="oh-idc-fieldset">
          <legend>{r("sidesLabel")}</legend>
          {["front", "back", "both"].map((s) => (
            <label key={s} className="oh-idc-radio">
              <input type="radio" name="recapture-sides" value={s} checked={sides === s} onChange={() => setSides(s)} disabled={busy} data-testid={`recapture-side-${s}`} />
              <span>{r(`sides.${s}`)}</span>
            </label>
          ))}
        </fieldset>
        <label className="oh-idc-field">
          <span>{r("reasonLabel")}</span>
          <select value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} required data-testid="recapture-reason">
            <option value="">{r("reasonPlaceholder")}</option>
            {RECAPTURE_REASONS.map((x) => (
              <option key={x} value={x}>{r(`reasons.${x}`)}</option>
            ))}
          </select>
        </label>
        <label className="oh-idc-field">
          <span>{reason === "other" ? r("notesRequired") : r("notesOptional")}</span>
          <textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy} data-testid="recapture-notes" />
        </label>
        <div className="oh-idc-consequences" role="note">
          <strong>{r("consequencesTitle")}</strong>
          <ul>
            <li>{r("consequence1")}</li>
            <li>{r("consequence2")}</li>
            <li>{r("consequence3")}</li>
            <li>{r("consequence4")}</li>
            <li>{r("consequence5")}</li>
          </ul>
        </div>
        <label className="oh-idc-check">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} disabled={busy} data-testid="recapture-ack" />
          <span>{r("ack")}</span>
        </label>
        {error ? <p className="oh-idc-alert oh-idc-alert--error" role="alert">{error}</p> : null}
        <div className="kyc-review-actions">
          <button
            type="button"
            className="kyc-review-btn kyc-review-btn--reject"
            disabled={!canSubmit}
            onClick={() => onSubmit({ sides, reasonCode: reason, notes: notes.trim() || undefined, confirm: true })}
            data-testid="recapture-submit"
          >
            {busy ? r("submitting") : r("submit")}
          </button>
          <button type="button" className="oh-account-btn-ghost" disabled={busy} onClick={onCancel}>
            {t("activation.requests.center.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
const PAGE_SIZE = 20;
const SCROLL_KEY = "oh.identityCenter.scrollY";

function formatDate(value, locale, { dateOnly = false } = {}) {
  if (!value) return "—";
  try {
    const tag = pickIntlTag(locale, { ar: "ar-JO-u-nu-latn", en: "en-JO-u-nu-latn" });
    const d = new Date(value);
    return dateOnly ? d.toLocaleDateString(tag) : d.toLocaleString(tag);
  } catch {
    return String(value);
  }
}

function pendingAge(submittedAt, t) {
  if (!submittedAt) return "—";
  const ms = Date.now() - new Date(submittedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return t("activation.requests.center.ageLessHour");
  if (hours < 48) return t("activation.requests.center.ageHours", { count: hours });
  return t("activation.requests.center.ageDays", { count: Math.floor(hours / 24) });
}

function kycImageErrorMessage(err, t) {
  const status = err?.response?.status;
  if (status === 404) return t("activation.requests.kycNotFound");
  if (status === 401 || status === 403) return t("activation.requests.kycForbidden");
  if (isAxiosNetworkError(err)) return t("activation.requests.kycLoadFailed");
  return getSafeApiErrorMessage(err, "") || t("activation.requests.kycLoadFailed");
}

function isAbort(e) {
  return e?.code === "ERR_CANCELED" || e?.name === "CanceledError" || e?.name === "AbortError";
}

/** Authenticated, in-memory blob for one ID side. Never cached on disk or exposed as a public URL. */
function useKycBlob(requestId, side) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const key = `${requestId}:${side}:${attempt}`;
  const [state, setState] = useState({ key: "", src: "", error: "" });
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    const controller = new AbortController();
    (async () => {
      try {
        const blob = await fetchSuperAdminFreelancerActivationKycFileBlob(requestId, side, {
          signal: controller.signal,
        });
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ key, src: objectUrl, error: "" });
      } catch (e) {
        if (!active || isAbort(e)) return;
        setState({ key, src: "", error: kycImageErrorMessage(e, t) });
      }
    })();
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [key, requestId, side, t]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const current = state.key === key;
  return { src: current ? state.src : "", error: current ? state.error : "", loading: !current, retry };
}

/** View-only zoom / rotate / fullscreen. The stored original image is never modified. */
function DocumentViewer({ label, doc, testId }) {
  const { t } = useTranslation();
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [isFull, setIsFull] = useState(false);
  const frameRef = useRef(null);

  useEffect(() => {
    const onChange = () => setIsFull(document.fullscreenElement === frameRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFull = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await frameRef.current?.requestFullscreen?.();
    } catch {
      /* fullscreen not permitted — viewer still works inline */
    }
  };

  const v = (k) => t(`activation.requests.center.viewer.${k}`);
  return (
    <figure className="oh-idc-viewer" data-testid={testId}>
      <figcaption className="oh-idc-viewer__label">{label}</figcaption>
      <div className="oh-idc-viewer__frame" ref={frameRef}>
        {doc.loading ? <div className="oh-idc-skeleton oh-idc-skeleton--doc" aria-busy="true" /> : null}
        {doc.error ? (
          <div className="oh-idc-viewer__error" role="alert">
            <p>{doc.error}</p>
            <button type="button" className="btn btn-secondary" onClick={doc.retry}>
              {v("retry")}
            </button>
          </div>
        ) : null}
        {doc.src ? (
          <img
            src={doc.src}
            alt={label}
            draggable={false}
            className="oh-idc-viewer__img"
            style={{ transform: `rotate(${rotation}deg) scale(${scale})` }}
          />
        ) : null}
      </div>
      {doc.src ? (
        <div className="oh-idc-viewer__tools" role="toolbar" aria-label={label}>
          <button type="button" onClick={() => setScale((s) => Math.min(4, +(s + 0.25).toFixed(2)))} aria-label={v("zoomIn")} title={v("zoomIn")}>＋</button>
          <button type="button" onClick={() => setScale((s) => Math.max(0.5, +(s - 0.25).toFixed(2)))} aria-label={v("zoomOut")} title={v("zoomOut")}>－</button>
          <button type="button" onClick={() => setRotation((r) => (r + 270) % 360)} aria-label={v("rotateLeft")} title={v("rotateLeft")}>⟲</button>
          <button type="button" onClick={() => setRotation((r) => (r + 90) % 360)} aria-label={v("rotateRight")} title={v("rotateRight")}>⟳</button>
          <button type="button" onClick={() => { setScale(1); setRotation(0); }} aria-label={v("fit")} title={v("fit")}>⤢</button>
          <button type="button" onClick={() => void toggleFull()} aria-label={isFull ? v("exitFullscreen") : v("fullscreen")} title={isFull ? v("exitFullscreen") : v("fullscreen")}>⛶</button>
          <span className="oh-idc-viewer__zoom" dir="ltr">{Math.round(scale * 100)}%</span>
        </div>
      ) : null}
    </figure>
  );
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/**
 * One-page A4 portrait print of both ID sides through the browser's own print dialog.
 * Uses the already-loaded in-memory blob URLs inside a hidden same-origin iframe; nothing is
 * uploaded, stored or sent to a printer without the user's choice in the dialog.
 */
function printIdentitySheet({ frontSrc, backSrc, requestId, locale, t, dir }) {
  const c = (k) => escapeHtml(t(`activation.requests.center.${k}`));
  const html = `<!doctype html><html lang="${escapeHtml(locale)}" dir="${dir}"><head><meta charset="utf-8">
<title>${c("printTitle")} #${escapeHtml(requestId)}</title>
<style>
@page { size: A4 portrait; margin: 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; font-family: "Cairo", "Segoe UI", Arial, sans-serif; color: #0f172a; }
.sheet { width: 186mm; height: 271mm; display: flex; flex-direction: column; }
.head { display: flex; align-items: center; justify-content: space-between; border-bottom: 1.5px solid #1e2a5a; padding-bottom: 3mm; }
.brand { display: flex; align-items: center; gap: 3mm; font-weight: 800; font-size: 15pt; color: #1e2a5a; }
.brand img { height: 10mm; width: auto; }
.meta { font-size: 9pt; color: #475569; text-align: end; line-height: 1.5; }
.sides { flex: 1; display: flex; flex-direction: column; gap: 5mm; padding: 5mm 0; min-height: 0; }
.side { flex: 1; display: flex; flex-direction: column; min-height: 0; border: 1px solid #cbd5e1; border-radius: 3mm; padding: 3mm; }
.side h2 { margin: 0 0 2mm; font-size: 10.5pt; color: #1e2a5a; }
.side .img { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
.side img { max-width: 100%; max-height: 100%; object-fit: contain; }
.foot { border-top: 1px solid #cbd5e1; padding-top: 2.5mm; font-size: 8.5pt; color: #b91c1c; text-align: center; font-weight: 700; }
</style></head><body><div class="sheet">
<div class="head"><div class="brand"><img src="${window.location.origin}/logo.png" alt="">OrderzHouse</div>
<div class="meta"><div>${c("printTitle")}</div><div>${c("printRef")}: #${escapeHtml(requestId)}</div><div>${c("printDate")}: ${escapeHtml(formatDate(new Date(), locale))}</div></div></div>
<div class="sides">
<section class="side"><h2>${c("printFront")}</h2><div class="img"><img src="${frontSrc}" alt=""></div></section>
<section class="side"><h2>${c("printBack")}</h2><div class="img"><img src="${backSrc}" alt=""></div></section>
</div>
<div class="foot">${c("printConfidential")}</div>
</div></body></html>`;

  return new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
    document.body.appendChild(iframe);
    const cleanup = () => setTimeout(() => iframe.remove(), 1000);
    try {
      const doc = iframe.contentDocument;
      doc.open();
      doc.write(html);
      doc.close();
      const imgs = Array.from(doc.images);
      Promise.all(
        imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; }))),
      ).then(() => {
        try {
          iframe.contentWindow.focus();
          iframe.contentWindow.addEventListener("afterprint", cleanup, { once: true });
          iframe.contentWindow.print();
          resolve();
        } catch (e) {
          cleanup();
          reject(e);
        }
      });
    } catch (e) {
      cleanup();
      reject(e);
    }
  });
}

function ConfirmDialog({ open, title, body, busy, onConfirm, onCancel, tone, children }) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <div className="oh-idc-modal" role="dialog" aria-modal="true" aria-labelledby="oh-idc-modal-title">
      <div className="oh-idc-modal__card">
        <h3 id="oh-idc-modal-title">{title}</h3>
        <p>{body}</p>
        {children}
        <div className="kyc-review-actions">
          <button
            type="button"
            className={`kyc-review-btn kyc-review-btn--${tone}`}
            disabled={busy}
            onClick={onConfirm}
            data-testid="identity-confirm"
          >
            {t("activation.requests.center.confirm")}
          </button>
          <button type="button" className="oh-account-btn-ghost" disabled={busy} onClick={onCancel}>
            {t("activation.requests.center.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}

function InfoRow({ label, children }) {
  return (
    <div className="oh-idc-info__row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function RequestWorkspace({ id, onBack, onOpen, listBase }) {
  const { t, locale, dir } = useTranslation();
  const c = useCallback((k, p) => t(`activation.requests.center.${k}`, p), [t]);
  const statusLabel = (s) => t(`activation.requests.statusLabels.${s}`) || s;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [payload, setPayload] = useState(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [adminNotes, setAdminNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(null);
  const [printError, setPrintError] = useState("");
  const front = useKycBlob(id, "front");
  const back = useKycBlob(id, "back");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await getSuperAdminFreelancerActivationRequestRequest(id);
      setPayload(res?.data ?? null);
    } catch (err) {
      setError(getSafeApiErrorMessage(err) || t("activation.requests.errLoadRequest"));
      setPayload(null);
    } finally {
      setLoading(false);
    }
  }, [id, t]);

  useEffect(() => {
    setNotice("");
    setActionError("");
    setRejectionReason("");
    setAdminNotes("");
    void load();
  }, [load]);

  const request = payload?.request;
  const freelancer = payload?.freelancer;
  const pending = request?.status === "pending_review";
  const effStatus = effectiveStatus(request);
  const openRecapture = payload?.openRecapture || null;
  const recaptures = payload?.recaptures || [];
  const rc = (k, p) => t(`activation.requests.center.recapture.${k}`, p);
  const [recaptureOpen, setRecaptureOpen] = useState(false);
  const [recaptureError, setRecaptureError] = useState("");

  const submitRecapture = async (body) => {
    if (busy) return;
    setBusy(true);
    setRecaptureError("");
    try {
      await requestIdentityRecaptureRequest(id, body);
      setRecaptureOpen(false);
      setNotice(rc("done"));
      await load();
    } catch (err) {
      const code = err?.response?.data?.code;
      setRecaptureError(
        code === "IDENTITY_RECAPTURE_ALREADY_OPEN" ? rc("errAlreadyOpen") : getSafeApiErrorMessage(err) || rc("errGeneric"),
      );
      if (err?.response?.status === 409) await load();
    } finally {
      setBusy(false);
    }
  };

  const decide = async (kind) => {
    if (!pending || busy) return;
    setBusy(true);
    setActionError("");
    try {
      if (kind === "approve") {
        const res = await approveSuperAdminFreelancerActivationRequestRequest(id, {
          adminNotes: adminNotes.trim() || undefined,
        });
        setNotice(res?.data?.alreadyApproved ? c("alreadyReviewed") : c("decisionApproved"));
      } else {
        const res = await rejectSuperAdminFreelancerActivationRequestRequest(id, {
          rejectionReason: rejectionReason.trim(),
          adminNotes: adminNotes.trim() || undefined,
        });
        setNotice(res?.data?.alreadyRejected ? c("alreadyReviewed") : c("decisionRejected"));
      }
      setConfirm(null);
      await load();
    } catch (err) {
      const status = err?.response?.status;
      setActionError(
        status === 409
          ? c("alreadyReviewed")
          : getSafeApiErrorMessage(err) || t(kind === "approve" ? "activation.requests.errApprove" : "activation.requests.errReject"),
      );
      setConfirm(null);
      if (status === 409) await load();
    } finally {
      setBusy(false);
    }
  };

  const askReject = () => {
    if (!String(rejectionReason || "").trim()) {
      setActionError(t("activation.requests.rejectReasonRequired"));
      return;
    }
    setActionError("");
    setConfirm("reject");
  };

  const handlePrint = async () => {
    setPrintError("");
    if (!front.src || !back.src) {
      setPrintError(c("printMissing"));
      return;
    }
    try {
      await recordSuperAdminFreelancerActivationPrintRequest(id, { channel: "web" });
      await printIdentitySheet({ frontSrc: front.src, backSrc: back.src, requestId: request.id, locale, t, dir: dir || (locale === "ar" ? "rtl" : "ltr") });
    } catch (err) {
      setPrintError(getSafeApiErrorMessage(err) || c("printBlocked"));
    }
  };

  if (loading && !payload) return <DashboardLoadingState />;
  if (error) return <DashboardErrorState message={error} onRetry={() => void load()} />;
  if (!request) return <DashboardEmptyState title={t("activation.requests.notFound")} />;

  const history = payload?.history || [];
  const nextPendingId = payload?.nextPendingId || null;

  return (
    <div className="oh-idc-workspace" data-testid="identity-workspace">
      <IdentitySectionNav listBase={listBase} active={effStatus} />
      <div className="oh-idc-workspace__bar">
        <button type="button" className="oh-account-btn-ghost" onClick={onBack} data-testid="identity-back">
          {t("activation.requests.backToList")}
        </button>
        <h2 className="oh-idc-workspace__title">
          {t("activation.requests.requestHeading", { id: request.id })}
          <StatusBadge tone={KYC_STATUS_TONE[effStatus] || "neutral"}>{statusLabel(effStatus)}</StatusBadge>
        </h2>
        <div className="oh-idc-workspace__bar-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handlePrint()}
            disabled={front.loading || back.loading}
            data-testid="identity-print"
          >
            {c("print")}
          </button>
          {effStatus === "approved" ? <DownloadIdentityImageButton requestId={request.id} /> : null}
          {request.canRequestRecapture ? (
            <button
              type="button"
              className="btn btn-secondary oh-idc-recapture-btn"
              onClick={() => {
                setRecaptureError("");
                setRecaptureOpen(true);
              }}
              disabled={busy}
              data-testid="identity-request-recapture"
            >
              {rc("action")}
            </button>
          ) : null}
          {nextPendingId ? (
            <button type="button" className="btn btn-secondary" onClick={() => onOpen(nextPendingId)} data-testid="identity-next">
              {c("nextPending")}
            </button>
          ) : null}
        </div>
      </div>
      {printError ? <p className="oh-idc-alert oh-idc-alert--error" role="alert">{printError}</p> : null}
      {notice ? <p className="oh-idc-alert oh-idc-alert--success" role="status" data-testid="identity-notice">{notice}</p> : null}

      <div className="oh-idc-workspace__grid">
        <section className="oh-idc-card oh-idc-info" aria-label={c("userInfo")}>
          <h3>{c("userInfo")}</h3>
          <dl>
            <InfoRow label={t("activation.requests.colFreelancer")}>{freelancer?.name || "—"}</InfoRow>
            <InfoRow label={c("membershipId")}><span dir="ltr">{freelancer?.accountId || "—"}</span></InfoRow>
            <InfoRow label={c("requestRef")}><span dir="ltr">#{request.id}</span></InfoRow>
            <InfoRow label={c("accountStatus")}>{freelancer?.isActive === false ? c("accountInactive") : c("accountActive")}</InfoRow>
            <InfoRow label={c("identityStatus")}>{statusLabel(effStatus)}</InfoRow>
            <InfoRow label={c("currentPlan")}>{freelancer?.plan?.title || c("noPlan")}</InfoRow>
            <InfoRow label={t("activation.requests.colSubmitted")}>{formatDate(request.submittedAt, locale)}</InfoRow>
            {request.resubmissionCount > 0 ? (
              <InfoRow label={c("previousSubmissions")}>{c("resubmitted", { count: request.resubmissionCount })}</InfoRow>
            ) : null}
            {request.reviewedAt ? (
              <InfoRow label={c("reviewer")}>
                {c("reviewedByOn", { name: request.reviewerName || "—", date: formatDate(request.reviewedAt, locale) })}
              </InfoRow>
            ) : null}
            {request.rejectionReason ? (
              <InfoRow label={t("activation.requests.rejectionReason")}>{request.rejectionReason}</InfoRow>
            ) : null}
            {request.adminNotes ? <InfoRow label={t("activation.requests.adminNotes")}>{request.adminNotes}</InfoRow> : null}
            {request.recaptureRequestId ? (
              <InfoRow label={rc("revisionLabel")}>
                {rc("revisionOf", { id: request.recaptureRequestId })}
                {request.frontReusedFromRequestId ? <div className="oh-idc-muted">{rc("frontReused", { id: request.frontReusedFromRequestId })}</div> : null}
                {request.backReusedFromRequestId ? <div className="oh-idc-muted">{rc("backReused", { id: request.backReusedFromRequestId })}</div> : null}
              </InfoRow>
            ) : null}
          </dl>
          {openRecapture ? (
            <div className="oh-idc-recapture-open" role="status" data-testid="identity-open-recapture">
              <strong>{rc("openTitle")}</strong>
              <p>
                {rc(`sides.${openRecapture.sides}`)} · {rc(`reasons.${openRecapture.reasonCode}`)}
              </p>
              <p className="oh-idc-muted">
                {rc("requestedByOn", { name: openRecapture.requestedByName || "—", date: formatDate(openRecapture.createdAt, locale) })}
              </p>
              {openRecapture.notes ? <p className="oh-idc-muted">{openRecapture.notes}</p> : null}
              {openRecapture.manualVerificationRevoked ? <p className="oh-idc-muted">{rc("manualRevoked")}</p> : null}
              <p className="oh-idc-muted">{openRecapture.submittedRequestId ? rc("awaitingReview", { id: openRecapture.submittedRequestId }) : rc("awaitingFreelancer")}</p>
            </div>
          ) : null}
          {recaptures.length ? (
            <>
              <h4>{rc("historyTitle")}</h4>
              <ul className="oh-idc-history" data-testid="identity-recapture-history">
                {recaptures.map((x) => (
                  <li key={x.id}>
                    <span dir="ltr">R{x.id}</span>
                    <StatusBadge tone={x.status === "open" ? "pending" : x.status === "completed" ? "success" : "inactive"}>{rc(`status.${x.status}`)}</StatusBadge>
                    <span>{rc(`sides.${x.sides}`)} · {rc(`reasons.${x.reasonCode}`)}</span>
                    <span className="oh-idc-muted">{x.requestedByName || "—"} · {formatDate(x.createdAt, locale, { dateOnly: true })}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h4>{c("previousSubmissions")}</h4>
          {history.length === 0 ? (
            <p className="oh-idc-muted">{c("noPrevious")}</p>
          ) : (
            <ul className="oh-idc-history">
              {history.map((h) => (
                <li key={h.id}>
                  <button type="button" className="oh-idc-linklike" onClick={() => onOpen(h.id)}>#{h.id}</button>
                  <StatusBadge tone={KYC_STATUS_TONE[effectiveStatus(h)] || "neutral"}>{statusLabel(effectiveStatus(h))}</StatusBadge>
                  <span className="oh-idc-muted">{formatDate(h.submittedAt, locale, { dateOnly: true })}</span>
                  {h.rejectionReason ? <span className="oh-idc-history__reason">{h.rejectionReason}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="oh-idc-card oh-idc-docs" aria-label={c("documents")}>
          <h3>{c("documents")}</h3>
          <div className="oh-idc-docs__pair">
            <DocumentViewer label={t("activation.requests.idFront")} doc={front} testId="identity-doc-front" />
            <DocumentViewer label={t("activation.requests.idBack")} doc={back} testId="identity-doc-back" />
          </div>
        </section>
      </div>

      {pending ? (
        <section className="oh-idc-card oh-idc-decision" aria-label={c("decision")}>
          <h3>{c("decision")}</h3>
          <label className="oh-idc-field">
            <span>{t("activation.requests.rejectReasonLabel")}</span>
            <textarea value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)} rows={3} maxLength={2000} disabled={busy} data-testid="identity-reject-reason" />
          </label>
          <label className="oh-idc-field">
            <span>{c("notesOptional")}</span>
            <textarea value={adminNotes} onChange={(e) => setAdminNotes(e.target.value)} rows={2} maxLength={2000} disabled={busy} />
          </label>
          {actionError ? <p className="oh-idc-alert oh-idc-alert--error" role="alert">{actionError}</p> : null}
          <div className="kyc-review-actions">
            <button type="button" className="kyc-review-btn kyc-review-btn--approve" disabled={busy} onClick={() => setConfirm("approve")} data-testid="identity-approve">
              {t("activation.requests.approve")}
            </button>
            <button type="button" className="kyc-review-btn kyc-review-btn--reject" disabled={busy} onClick={askReject} data-testid="identity-reject">
              {t("activation.requests.reject")}
            </button>
          </div>
        </section>
      ) : actionError ? (
        <p className="oh-idc-alert oh-idc-alert--error" role="alert">{actionError}</p>
      ) : null}

      <ConfirmDialog
        open={confirm === "approve"}
        tone="approve"
        title={c("approveConfirmTitle")}
        body={c("approveConfirmBody")}
        busy={busy}
        onConfirm={() => void decide("approve")}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === "reject"}
        tone="reject"
        title={c("rejectConfirmTitle")}
        body={c("rejectConfirmBody")}
        busy={busy}
        onConfirm={() => void decide("reject")}
        onCancel={() => setConfirm(null)}
      >
        <blockquote className="oh-idc-quote">{rejectionReason.trim()}</blockquote>
      </ConfirmDialog>
      <RecaptureDialog
        open={recaptureOpen}
        requestId={request.id}
        busy={busy}
        error={recaptureError}
        onSubmit={(body) => void submitRecapture(body)}
        onCancel={() => setRecaptureOpen(false)}
      />
    </div>
  );
}

function readFilters(params) {
  const section = SECTIONS.includes(params.get("section")) ? params.get("section") : "pending_review";
  return {
    section,
    q: params.get("q") || "",
    sort: params.get("sort") === "oldest" ? "oldest" : "newest",
    from: params.get("from") || "",
    to: params.get("to") || "",
    rfrom: params.get("rfrom") || "",
    rto: params.get("rto") || "",
    reviewer: params.get("reviewer") || "",
    page: Math.max(1, Number(params.get("page")) || 1),
  };
}

function endOfDay(dateStr) {
  return dateStr ? `${dateStr}T23:59:59.999` : undefined;
}

const LOCALE_NUM = { ar: "ar-JO-u-nu-latn", en: "en-JO-u-nu-latn" };

function identityImageFileName(id) {
  return `Identity_${String(Number(id)).padStart(6, "0")}.jpg`;
}

function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Download the combined front/back A4 JPG of one approved request. */
function DownloadIdentityImageButton({ requestId, compact = false }) {
  const { t } = useTranslation();
  const c = (k) => t(`activation.requests.center.export.${k}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const onClick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setBusy(true);
    setError("");
    try {
      const blob = await fetchApprovedIdentityCombinedImageBlob(requestId);
      saveBlob(blob, identityImageFileName(requestId));
    } catch (err) {
      setError(getSafeApiErrorMessage(err) || c("downloadOneError"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="oh-idc-dl">
      <button
        type="button"
        className={compact ? "oh-idc-dl__btn oh-idc-dl__btn--compact" : "btn btn-secondary"}
        onClick={(e) => void onClick(e)}
        disabled={busy}
        data-testid={`identity-download-${requestId}`}
      >
        {busy ? c("downloadingOne") : c("downloadOne")}
      </button>
      {error ? <span className="oh-idc-dl__error" role="alert">{error}</span> : null}
    </span>
  );
}

/** Always-visible archive navigation (pending / approved / rejected / all) with live counters. */
function IdentitySectionNav({ listBase, active }) {
  const { t, locale } = useTranslation();
  const [counts, setCounts] = useState(null);
  useEffect(() => {
    let alive = true;
    listSuperAdminFreelancerActivationRequestsRequest({ page: 1, limit: 1 })
      .then((res) => {
        if (alive) setCounts(res?.data?.counts || {});
      })
      .catch(() => {
        if (alive) setCounts({});
      });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <nav className="oh-idc-secnav" aria-label={t("activation.requests.center.tabsAria")} data-testid="identity-section-nav">
      {SECTIONS.map((s) => (
        <Link
          key={s}
          to={s === "pending_review" ? listBase : `${listBase}?section=${s}`}
          className={`oh-idc-secnav__link oh-idc-tab--${s}${active === s ? " is-active" : ""}`}
          data-testid={`identity-secnav-${s}`}
        >
          <span>{t(`activation.requests.center.tabs.${s}`)}</span>
          <strong>{counts ? Number(counts[s] || 0).toLocaleString(pickIntlTag(locale, LOCALE_NUM)) : "…"}</strong>
        </Link>
      ))}
    </nav>
  );
}

/** Bulk ZIP export of every approved identity (all pages), with confirmation + re-authentication. */
function ApprovedExportPanel() {
  const { t, locale } = useTranslation();
  const c = useCallback((k, p) => t(`activation.requests.center.export.${k}`, p), [t]);
  const fmt = (n) => Number(n || 0).toLocaleString(pickIntlTag(locale, LOCALE_NUM));
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(null);
  const pollRef = useRef(null);

  useEffect(() => () => clearInterval(pollRef.current), []);

  const openDialog = async () => {
    setOpen(true);
    setError("");
    setPassword("");
    setSummary(null);
    try {
      const res = await getApprovedIdentityExportSummaryRequest();
      setSummary(res?.data || { total: 0 });
    } catch (err) {
      setError(getSafeApiErrorMessage(err) || c("summaryError"));
    }
  };

  const startPolling = () => {
    clearInterval(pollRef.current);
    let sawRunning = false;
    let idle = 0;
    pollRef.current = setInterval(async () => {
      try {
        const res = await getApprovedIdentityExportProgressRequest();
        const d = res?.data || {};
        if (d.running && !d.otherActor) {
          sawRunning = true;
          setProgress({ ...d, running: true });
        } else if (!d.running && (sawRunning || d.finishedAt)) {
          if (d.finishedAt) {
            setProgress({ ...d, running: false });
            clearInterval(pollRef.current);
          }
        } else if (++idle > 40) {
          clearInterval(pollRef.current);
        }
      } catch {
        /* keep polling quietly */
      }
    }, 1500);
  };

  const confirmExport = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await createApprovedIdentityExportTicketRequest(password);
      const token = res?.data?.token;
      if (!token) throw new Error("ticket");
      setProgress({ running: true, total: res.data.total, processed: 0, exported: 0, failed: 0, starting: true });
      const a = document.createElement("a");
      a.href = approvedIdentityExportDownloadUrl(token);
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setOpen(false);
      setPassword("");
      startPolling();
    } catch (err) {
      const code = err?.response?.data?.code || err?.response?.data?.publicCode;
      if (code === "KYC_EXPORT_REAUTH_FAILED") setError(c("wrongPassword"));
      else if (code === "KYC_EXPORT_IN_PROGRESS") setError(c("inProgress"));
      else setError(getSafeApiErrorMessage(err) || c("startError"));
    } finally {
      setBusy(false);
    }
  };

  const running = progress?.running;
  const pct = progress?.total ? Math.min(100, Math.round(((progress.processed || 0) / progress.total) * 100)) : 0;

  return (
    <div className="oh-idc-export" data-testid="identity-export-panel">
      <div className="oh-idc-export__text">
        <strong>{c("title")}</strong>
        <span className="oh-idc-muted">{c("hint")}</span>
      </div>
      <button
        type="button"
        className="btn btn-primary oh-idc-export__btn"
        onClick={() => void openDialog()}
        disabled={running}
        data-testid="identity-export-all"
      >
        {c("button")}
      </button>

      {progress ? (
        <div className="oh-idc-export__progress" role="status" data-testid="identity-export-progress">
          {running ? (
            <>
              <div className="oh-idc-progress"><span style={{ width: `${pct}%` }} /></div>
              <span>{c("progress", { processed: fmt(progress.processed), total: fmt(progress.total) })}</span>
            </>
          ) : (
            <span className={progress.failed ? "oh-idc-alert oh-idc-alert--error" : "oh-idc-alert oh-idc-alert--success"}>
              {progress.failed
                ? c("donePartial", { exported: fmt(progress.exported), failed: fmt(progress.failed) })
                : c("doneComplete", { exported: fmt(progress.exported) })}
              {progress.failed && progress.failedRequests?.length ? (
                <span className="oh-idc-export__failed" dir="ltr">
                  {" "}
                  {progress.failedRequests.map((f) => `#${f.requestId}`).join(", ")}
                </span>
              ) : null}
            </span>
          )}
        </div>
      ) : null}

      {open ? (
        <div className="oh-idc-modal" role="dialog" aria-modal="true" aria-labelledby="oh-idc-export-title">
          <div className="oh-idc-modal__card">
            <h3 id="oh-idc-export-title">{c("confirmTitle")}</h3>
            {!summary && !error ? <p className="oh-idc-muted">{c("counting")}</p> : null}
            {summary ? (
              <>
                <p data-testid="identity-export-count">{c("confirmBody", { total: fmt(summary.total) })}</p>
                {summary.missingSides ? (
                  <p className="oh-idc-alert oh-idc-alert--error">{c("missingWarning", { count: fmt(summary.missingSides) })}</p>
                ) : null}
                <p className="oh-idc-muted">{c("security")}</p>
                <label className="oh-idc-field">
                  <span>{c("passwordLabel")}</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    data-testid="identity-export-password"
                  />
                </label>
              </>
            ) : null}
            {error ? <p className="oh-idc-alert oh-idc-alert--error" role="alert">{error}</p> : null}
            <div className="kyc-review-actions">
              <button
                type="button"
                className="kyc-review-btn kyc-review-btn--approve"
                disabled={busy || !summary || !summary.total || !password}
                onClick={() => void confirmExport()}
                data-testid="identity-export-confirm"
              >
                {busy ? c("starting") : c("confirm")}
              </button>
              <button type="button" className="oh-account-btn-ghost" disabled={busy} onClick={() => setOpen(false)}>
                {t("activation.requests.center.cancel")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function IdentityCenterList({ listBase }) {
  const { t, locale } = useTranslation();
  const c = useCallback((k, p) => t(`activation.requests.center.${k}`, p), [t]);
  const statusLabel = (s) => t(`activation.requests.statusLabels.${s}`) || s;
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const [searchInput, setSearchInput] = useState(filters.q);
  const [data, setData] = useState(null);
  const [showFilters, setShowFilters] = useState(Boolean(filters.from || filters.to || filters.rfrom || filters.rto || filters.reviewer));
  const restoredRef = useRef(false);
  const itemsLenRef = useRef(0);
  const { initialLoading, refreshing, initialLoadError, refreshError, rateLimited, run: runListLoad } = useAdminListLoad({
    mapError: (err) => getSafeApiErrorMessage(err) || t("activation.requests.errLoadList"),
  });

  const update = useCallback(
    (patch, { resetPage = true } = {}) => {
      const next = new URLSearchParams(params);
      for (const [k, v] of Object.entries(patch)) {
        if (v === "" || v == null) next.delete(k);
        else next.set(k, String(v));
      }
      if (resetPage && !("page" in patch)) next.delete("page");
      setParams(next, { replace: true });
    },
    [params, setParams],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchInput.trim() !== filters.q) update({ q: searchInput.trim() });
    }, ADMIN_LIST_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, filters.q, update]);

  useEffect(() => {
    itemsLenRef.current = data?.items?.length || 0;
  }, [data]);

  const queryKey = params.toString();
  const load = useCallback(async () => {
    const f = readFilters(new URLSearchParams(queryKey));
    const result = await runListLoad(
      ({ signal }) =>
        listSuperAdminFreelancerActivationRequestsRequest(
          {
            status: f.section === "all" ? undefined : f.section,
            search: f.q || undefined,
            sort: f.sort,
            dateFrom: f.from || undefined,
            dateTo: endOfDay(f.to),
            reviewedFrom: f.rfrom || undefined,
            reviewedTo: endOfDay(f.rto),
            reviewerId: f.reviewer || undefined,
            page: f.page,
            limit: PAGE_SIZE,
          },
          { signal },
        ),
      { hasExistingRows: itemsLenRef.current > 0 },
    );
    if (result.ok) setData(result.data?.data || null);
  }, [runListLoad, queryKey]);

  useEffect(() => {
    // Async fetch on filter change (same pattern as the other admin list pages).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Restore the scroll position once after returning from a request.
  useEffect(() => {
    if (restoredRef.current || !data) return;
    restoredRef.current = true;
    const y = Number(sessionStorage.getItem(SCROLL_KEY));
    if (Number.isFinite(y) && y > 0) requestAnimationFrame(() => window.scrollTo(0, y));
    sessionStorage.removeItem(SCROLL_KEY);
  }, [data]);

  const rememberScroll = () => sessionStorage.setItem(SCROLL_KEY, String(window.scrollY || 0));
  const items = data?.items || [];
  const counts = data?.counts || {};
  const total = Number(data?.total || 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const reviewers = data?.reviewers || [];
  const hasFilters = Boolean(filters.q || filters.from || filters.to || filters.rfrom || filters.rto || filters.reviewer);
  const showReviewed = filters.section !== "pending_review";
  const emptyKey = hasFilters
    ? "emptyFiltered"
    : { pending_review: "emptyPending", approved: "emptyApproved", rejected: "emptyRejected", recapture_required: "emptyRecapture", all: "emptyAll" }[filters.section];
  const controlsDisabled = refreshing || rateLimited;
  const detailHref = (rid) => `${listBase}/${rid}${queryKey ? `?${queryKey}` : ""}`;

  return (
    <div className="oh-idc" data-testid="identity-center">
      <div className="oh-idc-tabs" role="tablist" aria-label={c("tabsAria")}>
        {SECTIONS.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={filters.section === s}
            className={`oh-idc-tab oh-idc-tab--${s}${filters.section === s ? " is-active" : ""}`}
            onClick={() => update({ section: s === "pending_review" ? "" : s })}
            data-testid={`identity-tab-${s}`}
          >
            <span className="oh-idc-tab__label">{c(`tabs.${s}`)}</span>
            <span className="oh-idc-tab__count" data-testid={`identity-count-${s}`}>
              {data ? Number(counts[s] || 0).toLocaleString(pickIntlTag(locale, { ar: "ar-JO-u-nu-latn", en: "en-JO-u-nu-latn" })) : "…"}
            </span>
          </button>
        ))}
      </div>

      <DashboardSection title={c(`tabs.${filters.section}`)}>
        {filters.section === "approved" ? <ApprovedExportPanel /> : null}
        <div className="oh-idc-toolbar">
          <input
            type="search"
            className="oh-idc-search"
            placeholder={c("searchPlaceholder")}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label={c("searchPlaceholder")}
            disabled={rateLimited}
            data-testid="admin-identity-search"
          />
          <label className="oh-idc-inline">
            <span>{c("sortLabel")}</span>
            <select value={filters.sort} onChange={(e) => update({ sort: e.target.value === "oldest" ? "oldest" : "" })} disabled={controlsDisabled} data-testid="identity-sort">
              <option value="newest">{c("sortNewest")}</option>
              <option value="oldest">{c("sortOldest")}</option>
            </select>
          </label>
          <button type="button" className="btn btn-secondary" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
            {c("moreFilters")}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => void load()} disabled={controlsDisabled} data-testid="admin-identity-refresh">
            {t("activation.requests.refresh")}
          </button>
          {refreshing ? (
            <span className="oh-idc-muted" data-testid="admin-list-refreshing">
              {filters.q ? t("activation.requests.searching") : t("activation.requests.refreshing")}
            </span>
          ) : null}
          {rateLimited ? <span className="oh-idc-warn" data-testid="admin-list-rate-limit-cooldown">{t("activation.requests.softWait")}</span> : null}
        </div>
        {showFilters ? (
          <div className="oh-idc-filters" data-testid="identity-filters">
            <label className="oh-idc-field"><span>{c("submittedFrom")}</span><input type="date" value={filters.from} onChange={(e) => update({ from: e.target.value })} /></label>
            <label className="oh-idc-field"><span>{c("submittedTo")}</span><input type="date" value={filters.to} onChange={(e) => update({ to: e.target.value })} /></label>
            {showReviewed ? (
              <>
                <label className="oh-idc-field"><span>{c("reviewedFrom")}</span><input type="date" value={filters.rfrom} onChange={(e) => update({ rfrom: e.target.value })} /></label>
                <label className="oh-idc-field"><span>{c("reviewedTo")}</span><input type="date" value={filters.rto} onChange={(e) => update({ rto: e.target.value })} /></label>
                <label className="oh-idc-field">
                  <span>{c("reviewerLabel")}</span>
                  <select value={filters.reviewer} onChange={(e) => update({ reviewer: e.target.value })}>
                    <option value="">{c("reviewerAny")}</option>
                    {reviewers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
              </>
            ) : null}
            {hasFilters ? (
              <button type="button" className="oh-account-btn-ghost" onClick={() => { setSearchInput(""); update({ q: "", from: "", to: "", rfrom: "", rto: "", reviewer: "" }); }}>
                {c("clearFilters")}
              </button>
            ) : null}
          </div>
        ) : null}

        {refreshError ? <p role="status" className="oh-idc-warn" data-testid="admin-list-refresh-soft-note">{refreshError}</p> : null}

        {initialLoading && items.length === 0 ? (
          <div className="oh-idc-skeleton-list" aria-busy="true" data-testid="identity-skeleton">
            {Array.from({ length: 5 }).map((_, i) => <div key={i} className="oh-idc-skeleton oh-idc-skeleton--row" />)}
          </div>
        ) : null}
        {initialLoadError && items.length === 0 ? <DashboardErrorState message={initialLoadError} onRetry={() => void load()} /> : null}
        {!initialLoading && !initialLoadError && data && items.length === 0 ? <DashboardEmptyState title={c(emptyKey)} /> : null}

        {items.length > 0 ? (
          <>
            <p className="oh-idc-muted oh-idc-results">{c("resultsCount", { count: total })}</p>
            <ul className="oh-idc-list" data-testid="admin-identity-table">
              {items.map((row) => (
                <li key={row.id} className="oh-idc-row">
                  <Link to={detailHref(row.id)} onClick={rememberScroll} className="oh-idc-row__link" data-testid={`identity-row-${row.id}`}>
                    <div className="oh-idc-row__main">
                      <span className="oh-idc-row__name">{row.freelancerName || "—"}</span>
                      <span className="oh-idc-row__meta" dir="ltr">
                        #{row.id}{row.freelancerAccountId ? ` · ${row.freelancerAccountId}` : ""}
                      </span>
                    </div>
                    <div className="oh-idc-row__badges">
                      <StatusBadge tone={KYC_STATUS_TONE[effectiveStatus(row)] || "neutral"}>{statusLabel(effectiveStatus(row))}</StatusBadge>
                      {row.recaptureRequestId ? <span className="oh-idc-chip oh-idc-chip--resubmit">{c("recapture.revisionChip")}</span> : null}
                      {row.resubmissionCount > 0 ? (
                        <span className="oh-idc-chip oh-idc-chip--resubmit">{c("resubmitted", { count: row.resubmissionCount })}</span>
                      ) : null}
                    </div>
                    <div className="oh-idc-row__dates">
                      <span><small>{t("activation.requests.colSubmitted")}</small>{formatDate(row.submittedAt, locale)}</span>
                      {row.status === "pending_review" ? (
                        <span><small>{c("colAge")}</small><strong className="oh-idc-age">{pendingAge(row.submittedAt, t)}</strong></span>
                      ) : (
                        <span>
                          <small>{c("colReviewer")}</small>
                          {row.reviewerName || "—"} · {formatDate(row.reviewedAt, locale, { dateOnly: true })}
                        </span>
                      )}
                    </div>
                    <span className="oh-idc-row__open">{t("activation.requests.view")}</span>
                  </Link>
                  {effectiveStatus(row) === "approved" ? (
                    <div className="oh-idc-row__actions">
                      <DownloadIdentityImageButton requestId={row.id} compact />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            {pages > 1 ? (
              <nav className="oh-idc-pager" aria-label={c("pageOf", { page: filters.page, pages })}>
                <button type="button" className="btn btn-secondary" disabled={filters.page <= 1 || controlsDisabled} onClick={() => update({ page: filters.page - 1 }, { resetPage: false })}>
                  {c("prev")}
                </button>
                <span>{c("pageOf", { page: filters.page, pages })}</span>
                <button type="button" className="btn btn-secondary" disabled={filters.page >= pages || controlsDisabled} onClick={() => update({ page: filters.page + 1 }, { resetPage: false })} data-testid="identity-next-page">
                  {c("next")}
                </button>
              </nav>
            ) : null}
          </>
        ) : null}
      </DashboardSection>
    </div>
  );
}

export default function SuperAdminFreelancerActivationRequestsPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const listBase = staffIdentityRequestsPath(pathname);
  const crumbs = isAdminStaffShell(pathname)
    ? adminBreadcrumbs("dashboard.breadcrumbs.identityVerification")
    : superAdminBreadcrumbs("dashboard.breadcrumbs.freelancerActivationRequests");

  return (
    <DashboardShell>
      <DashboardPageHeader
        title={isAdminStaffShell(pathname) ? t("activation.requests.staffTitle") : t("activation.requests.title")}
        subtitle={t("activation.requests.subtitle")}
        crumbs={crumbs}
      />
      {id ? (
        <RequestWorkspace
          id={id}
          listBase={listBase}
          onBack={() => navigate(`${listBase}${search || ""}`)}
          onOpen={(rid) => navigate(`${listBase}/${rid}${search || ""}`)}
        />
      ) : (
        <IdentityCenterList listBase={listBase} />
      )}
    </DashboardShell>
  );
}
