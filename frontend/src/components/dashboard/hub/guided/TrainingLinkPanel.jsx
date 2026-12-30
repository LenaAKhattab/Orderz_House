import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../../../../i18n/LanguageProvider";
import { confirmTrainingLinkRequest } from "../../../../services/api";
import { getSafeApiErrorMessage } from "../../../../utils/apiErrorMessage.js";
import DashboardButton from "../DashboardButton";
import { LINK_PANEL_ID } from "./guidedOverviewModel";

const K = "freelancerDashboard.guided";

function AgreeBox({ checked, onChange, label }) {
  return (
    <label className="fgo-consent__check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function PanelError({ children }) {
  return (
    <p className="fgo-consent__status" role="alert">
      {children}
    </p>
  );
}

/** Linking always starts with this agreement; the freelancer then signs in and agrees on StudyzHouse. */
export function LinkConsentPanel({ restart, flow }) {
  const { t } = useTranslation();
  const [agreed, setAgreed] = useState(false);
  const form = useRef(null);

  // It can be opened by a button elsewhere on the page.
  // The braces matter: scrollIntoView returns a promise in new browsers, and React would call it as a cleanup.
  useEffect(() => {
    form.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <form
      ref={form}
      id={LINK_PANEL_ID}
      className="fgo-consent"
      onSubmit={(event) => {
        event.preventDefault();
        void flow.start({ restart });
      }}
      aria-labelledby="fgo-consent-title"
    >
      <h3 id="fgo-consent-title">{t(`${K}.consent.title`)}</h3>
      <ul className="fgo-facts">
        <li>{t(`${K}.consent.separate`)}</li>
        <li>{t(`${K}.consent.account`)}</li>
        <li>{t(`${K}.consent.code`)}</li>
      </ul>
      <p>{t(`${K}.consent.body`)}</p>
      <AgreeBox checked={agreed} onChange={setAgreed} label={t(`${K}.consent.agree`)} />
      <PanelError>{flow.error}</PanelError>
      <div className="fgo-consent__actions">
        <DashboardButton type="submit" disabled={!agreed || flow.busy}>
          {t(`${K}.consent.${flow.busy ? "sending" : "submit"}`)}
        </DashboardButton>
        <DashboardButton variant="secondary" onClick={flow.close}>
          {t(`${K}.consent.cancel`)}
        </DashboardButton>
      </div>
      <p className="fgo-muted">{t(`${K}.linking.newTab`)}</p>
    </form>
  );
}

/**
 * Second confirmation, on screen from the moment StudyzHouse was opened. The code shown there is typed here and can be
 * sent once StudyzHouse has reported who agreed. It is never stored in the browser.
 */
export function LinkCodePanel({ candidateId, flow, onChanged }) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const ready = Boolean(candidateId);

  const submit = async (event) => {
    event.preventDefault();
    setSending(true);
    setError("");
    try {
      await confirmTrainingLinkRequest({ candidateId, confirmationCode: code, currentPassword: password || undefined });
      await onChanged();
    } catch (err) {
      const reason = err?.response?.data?.code;
      if (reason === "STUDYZHOUSE_REAUTH_REQUIRED") setNeedsPassword(true);
      if (reason === "STUDYZHOUSE_CODE_INVALID") setCode("");
      setPassword("");
      setError(getSafeApiErrorMessage(err, t(`${K}.linking.error`)));
      // Without a clear answer the link may have been made, or this attempt may be over. Only StudyzHouse knows.
      if (!["STUDYZHOUSE_REAUTH_REQUIRED", "STUDYZHOUSE_CODE_INVALID"].includes(reason)) await flow.sync();
    } finally {
      setSending(false);
    }
  };

  const { url, blocked } = flow.activation;
  const openLabel = t(`${K}.linking.openAgain`);
  return (
    <form id={LINK_PANEL_ID} tabIndex={-1} className="fgo-consent" onSubmit={submit} aria-labelledby="fgo-code-title">
      <h3 id="fgo-code-title">{t(`${K}.linking.title`)}</h3>
      <ol className="fgo-facts fgo-facts--numbered">
        <li>{t(`${K}.linking.step1`)}</li>
        <li>{t(`${K}.linking.step2`)}</li>
        <li>{t(`${K}.linking.step3`)}</li>
      </ol>
      <p className={`fgo-wait${ready ? " fgo-wait--ready" : ""}`} role="status">
        {t(`${K}.linking.${ready ? "ready" : flow.paused ? "paused" : "waiting"}`)}
      </p>
      {blocked && !ready ? <PanelError>{t(`${K}.linking.blocked`)}</PanelError> : null}
      {ready ? null : (
        <div className="fgo-consent__actions">
          {url ? (
            <DashboardButton href={url} target="_blank" rel="noopener noreferrer">
              {openLabel}
            </DashboardButton>
          ) : (
            <DashboardButton onClick={() => void flow.start()} disabled={flow.busy}>
              {openLabel}
            </DashboardButton>
          )}
          <DashboardButton variant="secondary" onClick={() => void flow.refresh()} disabled={flow.busy}>
            {t(`${K}.linking.${flow.busy ? "checking" : "check"}`)}
          </DashboardButton>
        </div>
      )}
      <label className="fgo-field">
        <span>{t(`${K}.linking.code`)}</span>
        <input
          dir="ltr"
          name="confirmationCode"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={14}
          required
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
        <small>{t(`${K}.linking.codeHint`)}</small>
      </label>
      {needsPassword ? (
        <label className="fgo-field">
          <span>{t(`${K}.linking.password`)}</span>
          <input
            type="password"
            dir="ltr"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
      ) : null}
      <AgreeBox checked={agreed} onChange={setAgreed} label={t(`${K}.linking.agree`)} />
      <PanelError>{error || flow.error}</PanelError>
      <div className="fgo-consent__actions">
        <DashboardButton type="submit" disabled={!ready || !agreed || !code.trim() || sending}>
          {t(`${K}.linking.${sending ? "sending" : "submit"}`)}
        </DashboardButton>
        <DashboardButton variant="secondary" onClick={() => flow.open({ kind: "link_start", restart: true })}>
          {t(`${K}.linking.restart`)}
        </DashboardButton>
      </div>
    </form>
  );
}
