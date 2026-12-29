import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "../../../../i18n/LanguageProvider";
import { refreshTrainingLinkRequest } from "../../../../services/api";
import { getSafeApiErrorMessage } from "../../../../utils/apiErrorMessage.js";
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
import { cardTrainingAction, isLinkingUnfinished, journeyProgress, resolveGuidedAction, visibleStages } from "./guidedOverviewModel";
import { LinkConfirmPanel, LinkConsentPanel } from "./TrainingLinkPanel";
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

/** `flow` holds what the linking and refresh buttons do on this page. */
function ActionButton({ action, readiness, flow, variant = "primary" }) {
  const { t } = useTranslation();
  const behavior = resolveGuidedAction(action, readiness.training, readiness.trainingEntitlement);
  if (behavior.kind === "none") return null;
  const label = t(`${K}.actions.${action.code}.cta`);
  if (["link_start", "link_confirm", "refresh"].includes(behavior.kind)) {
    const run = behavior.kind === "refresh" ? flow.refresh : () => flow.open(behavior);
    return (
      <DashboardButton variant={variant} onClick={run} disabled={flow.busy}>
        {behavior.kind === "refresh" && flow.busy ? t(`${K}.linking.checking`) : label}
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

/** Optional training that has not started is only "optional", never "required from you". */
function stageText({ key, status, required }, t) {
  if (key !== "training") return t(`${K}.status.${status}`);
  const text = t(`${K}.status.${status === "waiting" ? "waiting_training" : status}`);
  if (required) return text;
  return status === "action_required" ? t(`${K}.optional`) : `${text} · ${t(`${K}.optional`)}`;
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
                  {stageText(stage, t)}
                </small>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function BlockerList({ title, items, readiness, primaryCode, flow }) {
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
                readiness={readiness}
                flow={flow}
                variant="secondary"
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The open linking panel, or null. */
function LinkPanel({ readiness, flow }) {
  if (flow.panel?.kind === "link_confirm") {
    return (
      <LinkConfirmPanel
        candidateId={readiness.training.candidate.id}
        onRestart={() => flow.open({ kind: "link_start", restart: true })}
        onChanged={flow.changed}
      />
    );
  }
  if (flow.panel?.kind === "link_start") {
    return <LinkConsentPanel restart={flow.panel.restart} onClose={flow.close} onChanged={flow.changed} />;
  }
  return null;
}

function StepButtons({ action, readiness, flow, variant }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="fgo-consent__actions">
        <ActionButton action={action} readiness={readiness} flow={flow} variant={variant} />
        {readiness.training.status === "link_pending" ? (
          <DashboardButton variant="secondary" onClick={flow.refresh} disabled={flow.busy}>
            {t(`${K}.linking.${flow.busy ? "checking" : "check"}`)}
          </DashboardButton>
        ) : null}
      </div>
      <p className="fgo-consent__status" role="status">
        {flow.error}
      </p>
    </>
  );
}

function StatusCards({ readiness, flow }) {
  const action = cardTrainingAction(readiness);
  return (
    <div className="fgo-cards">
      <AccountPackageCard readiness={readiness} />
      {visibleStages(readiness.stages).some((stage) => stage.key === "training") ? (
        <TrainingCard training={readiness.training}>
          {!action ? null : flow.panel ? (
            <LinkPanel readiness={readiness} flow={flow} />
          ) : (
            <StepButtons action={action} readiness={readiness} flow={flow} variant="secondary" />
          )}
        </TrainingCard>
      ) : null}
      <MembershipCard membership={readiness.membership} />
    </div>
  );
}

/**
 * Linking steps of this page. While a link is unfinished, StudyzHouse is asked again when the page opens and when
 * the freelancer returns to it, at most every 15 seconds.
 */
function useTrainingFlow(readiness, onReload) {
  const { t } = useTranslation();
  const [panel, setPanel] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lastCheck = useRef(0);
  const unfinished = isLinkingUnfinished(readiness.training);

  const refresh = useCallback(async () => {
    lastCheck.current = Date.now();
    setBusy(true);
    setError("");
    try {
      const result = await refreshTrainingLinkRequest();
      if (result?.data?.synced === false) setError(t("apiErrors.codes.STUDYZHOUSE_UNAVAILABLE"));
      await onReload();
    } catch (err) {
      setError(getSafeApiErrorMessage(err, t(`${K}.linking.error`)));
    } finally {
      setBusy(false);
    }
  }, [onReload, t]);

  useEffect(() => {
    if (!unfinished) return undefined;
    const check = () => {
      if (document.visibilityState === "visible" && Date.now() - lastCheck.current > 15000) void refresh();
    };
    const first = setTimeout(check, 0);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(first);
      document.removeEventListener("visibilitychange", check);
    };
  }, [unfinished, refresh]);

  const changed = async () => {
    await onReload();
    setPanel(null);
  };
  // The code form needs an account waiting to be confirmed; without one, the buttons are shown.
  const open = panel?.kind === "link_confirm" && !readiness.training.candidate ? null : panel;
  return { panel: open, open: setPanel, close: () => setPanel(null), changed, refresh, busy, error };
}

/** Shown inside the normal dashboard once the freelancer can take orders. */
export function FreelancerOperationalStrip({ readiness, onReload }) {
  const { t } = useTranslation();
  const flow = useTrainingFlow(readiness, onReload);
  return (
    <div className="fgo" aria-label={t(`${K}.ariaLabel`)} role="group">
      <BlockerList title={t(`${K}.todosTitle`)} items={readiness.blockers} readiness={readiness} flow={flow} />
      <StatusCards readiness={readiness} flow={flow} />
    </div>
  );
}

export default function FreelancerGuidedOverview({ readiness, welcomeName, onReload }) {
  const { t } = useTranslation();
  const flow = useTrainingFlow(readiness, onReload);
  const { stages, blockers, nextAction } = readiness;
  const inCard = Boolean(cardTrainingAction(readiness));
  const progress = journeyProgress(stages);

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
          {flow.panel && !inCard ? (
            <LinkPanel readiness={readiness} flow={flow} />
          ) : (
            <>
              <h3>{t(`${K}.actions.${nextAction.code}.title`)}</h3>
              <p>{t(`${K}.actions.${nextAction.code}.body`)}</p>
              {inCard ? (
                <ActionButton action={nextAction} readiness={readiness} flow={flow} />
              ) : (
                <StepButtons action={nextAction} readiness={readiness} flow={flow} />
              )}
            </>
          )}
        </div>
      </section>
      <StageList stages={visibleStages(stages)} currentKey={nextAction.stage} />
      <BlockerList
        title={t(`${K}.blockersTitle`)}
        items={blockers.filter((b) => b.blocksOrders)}
        readiness={readiness}
        primaryCode={nextAction.code}
        flow={flow}
      />
      <BlockerList
        title={t(`${K}.todosTitle`)}
        items={blockers.filter((b) => !b.blocksOrders)}
        readiness={readiness}
        primaryCode={nextAction.code}
        flow={flow}
      />
      <StatusCards readiness={readiness} flow={flow} />
    </div>
  );
}
