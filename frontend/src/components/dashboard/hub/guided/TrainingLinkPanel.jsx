import { useState } from "react";
import { useTranslation } from "../../../../i18n/LanguageProvider";
import { confirmTrainingLinkRequest, startTrainingLinkRequest } from "../../../../services/api";
import { getSafeApiErrorMessage } from "../../../../utils/apiErrorMessage.js";
import DashboardButton from "../DashboardButton";

const K = "freelancerDashboard.guided";

function AgreeBox({ checked, onChange, label }) {
  return (
    <label className="fgo-consent__check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** Linking always starts with this agreement; the freelancer then signs in and agrees on StudyzHouse. */
export function LinkConsentPanel({ restart, onClose, onChanged }) {
  const { t } = useTranslation();
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event) => {
    event.preventDefault();
    setSending(true);
    setError("");
    try {
      const url = (await startTrainingLinkRequest({ restart }))?.data?.activationUrl;
      if (url) {
        window.location.assign(url);
        return;
      }
      // Already agreed on StudyzHouse: the next step is on this page.
      await onChanged();
    } catch (err) {
      setError(getSafeApiErrorMessage(err, t(`${K}.consent.error`)));
      setSending(false);
    }
  };

  return (
    <form className="fgo-consent" onSubmit={submit} aria-labelledby="fgo-consent-title">
      <h3 id="fgo-consent-title">{t(`${K}.consent.title`)}</h3>
      <p>{t(`${K}.consent.body`)}</p>
      <AgreeBox checked={agreed} onChange={setAgreed} label={t(`${K}.consent.agree`)} />
      <p className="fgo-consent__status" role="alert">
        {error}
      </p>
      <div className="fgo-consent__actions">
        <DashboardButton type="submit" disabled={!agreed || sending}>
          {t(`${K}.consent.${sending ? "sending" : "submit"}`)}
        </DashboardButton>
        <DashboardButton variant="secondary" onClick={onClose}>
          {t(`${K}.consent.cancel`)}
        </DashboardButton>
      </div>
    </form>
  );
}

/** Second confirmation: the code shown on StudyzHouse is typed here. It is never stored in the browser. */
export function LinkConfirmPanel({ candidateId, onRestart, onChanged }) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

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
      setPassword("");
      setError(getSafeApiErrorMessage(err, t(`${K}.linking.error`)));
      setSending(false);
      if (reason === "STUDYZHOUSE_CONFIRMATION_EXPIRED") await onChanged();
    }
  };

  return (
    <form className="fgo-consent" onSubmit={submit} aria-labelledby="fgo-confirm-title">
      <h3 id="fgo-confirm-title">{t(`${K}.linking.title`)}</h3>
      <p>{t(`${K}.linking.body`)}</p>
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
      <p className="fgo-consent__status" role="alert">
        {error}
      </p>
      <div className="fgo-consent__actions">
        <DashboardButton type="submit" disabled={!agreed || !code.trim() || sending}>
          {t(`${K}.linking.${sending ? "sending" : "submit"}`)}
        </DashboardButton>
        <DashboardButton variant="secondary" onClick={onRestart}>
          {t(`${K}.linking.restart`)}
        </DashboardButton>
      </div>
    </form>
  );
}
