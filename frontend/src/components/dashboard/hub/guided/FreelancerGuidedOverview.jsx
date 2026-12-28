import { useState } from "react";
import { useTranslation } from "../../../../i18n/LanguageProvider";
import { createTrainingGrantRequest } from "../../../../services/api";
import DashboardButton from "../DashboardButton";
import {
  IconBookOpen,
  IconBriefcase,
  IconChevronStart,
  IconClipboardCheck,
  IconShieldCheck,
  IconUserCheck,
  IconWallet,
} from "../icons/DashboardIcons";
import { AccountPackageCard, MembershipCard, TrainingCard } from "./GuidedStatusCards";
import { journeyProgress, resolveGuidedAction } from "./guidedOverviewModel";
import "./guidedOverview.css";

const K = "freelancerDashboard.guided";

const STAGE_ICONS = {
  account: IconUserCheck,
  identity: IconShieldCheck,
  package: IconWallet,
  company_activation: IconClipboardCheck,
  training: IconBookOpen,
  orders: IconBriefcase,
};

function ActionButton({ action, training, onLink, variant = "primary" }) {
  const { t } = useTranslation();
  const behavior = resolveGuidedAction(action, training);
  if (behavior.kind === "none") return null;
  const label = t(`${K}.actions.${action.code}.cta`);
  if (behavior.kind === "grant") {
    return (
      <DashboardButton variant={variant} onClick={onLink}>
        {label}
      </DashboardButton>
    );
  }
  if (behavior.kind === "external") {
    return (
      <DashboardButton variant={variant} href={behavior.href} rel="noopener noreferrer">
        {label}
      </DashboardButton>
    );
  }
  return (
    <DashboardButton variant={variant} to={behavior.to} icon={IconChevronStart} iconEnd>
      {label}
    </DashboardButton>
  );
}

/** Linking always needs this explicit agreement; the freelancer then signs in on StudyzHouse. */
function LinkConsentPanel({ courseId, onClose }) {
  const { t } = useTranslation();
  const [agreed, setAgreed] = useState(false);
  const [state, setState] = useState("idle");

  const submit = async (event) => {
    event.preventDefault();
    setState("sending");
    try {
      const res = await createTrainingGrantRequest({ courseId, consent: true });
      const url = res?.data?.activationUrl;
      if (url) {
        window.location.assign(url);
        return;
      }
      setState("queued");
    } catch {
      setState("error");
    }
  };

  return (
    <form className="fgo-consent" onSubmit={submit} aria-labelledby="fgo-consent-title">
      <h3 id="fgo-consent-title">{t(`${K}.consent.title`)}</h3>
      <p>{t(`${K}.consent.body`)}</p>
      <label className="fgo-consent__check">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>{t(`${K}.consent.agree`)}</span>
      </label>
      <p className="fgo-consent__status" role="status">
        {state === "queued" || state === "error" ? t(`${K}.consent.${state}`) : ""}
      </p>
      <div className="fgo-consent__actions">
        <DashboardButton type="submit" disabled={!agreed || state === "sending"}>
          {state === "sending" ? t(`${K}.consent.sending`) : t(`${K}.actions.start_training.cta`)}
        </DashboardButton>
        <DashboardButton variant="secondary" onClick={onClose}>
          {t(`${K}.consent.cancel`)}
        </DashboardButton>
      </div>
    </form>
  );
}

function StageList({ stages, currentKey }) {
  const { t } = useTranslation();
  return (
    <section className="fgo-stages fdash-surface-3d fdash-surface-3d--soft" aria-labelledby="fgo-stages-title">
      <h3 id="fgo-stages-title" className="fgo-card__title">
        {t(`${K}.stagesTitle`)}
      </h3>
      <ol>
        {stages.map((stage) => {
          const Icon = STAGE_ICONS[stage.key] || IconClipboardCheck;
          const current = stage.key === currentKey;
          return (
            <li
              key={stage.key}
              className={`fgo-stage fgo-stage--${stage.status}${current ? " is-current" : ""}`}
              aria-current={current ? "step" : undefined}
            >
              <span className="fgo-stage__icon" aria-hidden>
                <Icon />
              </span>
              <span className="fgo-stage__text">
                <strong>{t(`${K}.stages.${stage.key}`)}</strong>
                <small>
                  {t(`${K}.status.${stage.status}`)}
                  {stage.key === "training" && !stage.required ? ` · ${t(`${K}.optional`)}` : ""}
                </small>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function BlockerList({ title, items, training, primaryCode, onLink }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <section className="fgo-blockers fdash-surface-3d fdash-surface-3d--soft">
      <h3 className="fgo-card__title">{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item.code}>
            <span>{t(`${K}.blockers.${item.code}`)}</span>
            {item.action && item.action !== primaryCode ? (
              <ActionButton
                action={{ code: item.action, target: item.target }}
                training={training}
                onLink={onLink}
                variant="secondary"
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function StatusCards({ readiness }) {
  return (
    <div className="fgo-cards">
      <AccountPackageCard readiness={readiness} />
      <TrainingCard training={readiness.training} />
      <MembershipCard membership={readiness.membership} />
    </div>
  );
}

/** Shown inside the normal dashboard once the freelancer can take orders. */
export function FreelancerOperationalStrip({ readiness }) {
  const { t } = useTranslation();
  return (
    <div className="fgo" aria-label={t(`${K}.ariaLabel`)} role="group">
      <BlockerList title={t(`${K}.todosTitle`)} items={readiness.blockers} training={readiness.training} />
      <StatusCards readiness={readiness} />
    </div>
  );
}

export default function FreelancerGuidedOverview({ readiness, welcomeName }) {
  const { t } = useTranslation();
  const [linking, setLinking] = useState(false);
  const { stages, blockers, nextAction, training } = readiness;
  const progress = journeyProgress(stages);
  const openLinking = () => setLinking(true);

  return (
    <div className="fgo">
      <section className="fgo-hero" aria-labelledby="fgo-title">
        <div className="fgo-hero__main">
          <p className="fgo-hero__eyebrow">{t(`${K}.eyebrow`)}</p>
          <h2 id="fgo-title">
            {welcomeName ? t(`${K}.title`, { name: welcomeName }) : t(`${K}.titleNoName`)}
          </h2>
          <div className="fgo-hero__progress">
            <div
              className="fgo-hero__track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.percent}
              aria-label={t(`${K}.ariaLabel`)}
            >
              <span style={{ width: `${progress.percent}%` }} />
            </div>
            <small>{t(`${K}.progress`, { done: progress.done, total: progress.total })}</small>
          </div>
        </div>
        <div className="fgo-next">
          {linking ? (
            <LinkConsentPanel courseId={training.offeredCourseId} onClose={() => setLinking(false)} />
          ) : (
            <>
              <h3>{t(`${K}.actions.${nextAction.code}.title`)}</h3>
              <p>{t(`${K}.actions.${nextAction.code}.body`)}</p>
              <ActionButton action={nextAction} training={training} onLink={openLinking} />
            </>
          )}
        </div>
      </section>
      <StageList stages={stages} currentKey={nextAction.stage} />
      <BlockerList
        title={t(`${K}.blockersTitle`)}
        items={blockers.filter((b) => b.blocksOrders)}
        training={training}
        primaryCode={nextAction.code}
        onLink={openLinking}
      />
      <BlockerList
        title={t(`${K}.todosTitle`)}
        items={blockers.filter((b) => !b.blocksOrders)}
        training={training}
        primaryCode={nextAction.code}
        onLink={openLinking}
      />
      <StatusCards readiness={readiness} />
    </div>
  );
}
