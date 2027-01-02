import { useTranslation } from "../../../../i18n/LanguageProvider";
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
import { AccountPackageCard, MembershipCard, StatusPill, TrainingCard } from "./GuidedStatusCards";
import { cardTrainingAction, journeyProgress, LINK_PANEL_ID, resolveGuidedAction, visibleStages } from "./guidedOverviewModel";
import { LinkCodePanel, LinkConsentPanel } from "./TrainingLinkPanel";
import { useTrainingFlow } from "./useTrainingFlow";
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

/** The code panel is already on the page; the button only takes the freelancer to it. */
function showLinkPanel() {
  const panel = document.getElementById(LINK_PANEL_ID);
  panel?.scrollIntoView({ block: "center" });
  panel?.focus({ preventScroll: true });
}

/** `flow` holds what the linking and refresh buttons do on this page. */
function ActionButton({ action, readiness, flow, variant = "primary" }) {
  const { t } = useTranslation();
  const behavior = resolveGuidedAction(action, readiness.training, readiness.trainingEntitlement);
  if (behavior.kind === "none") return null;
  const label = t(`${K}.actions.${action.code}.cta`);
  if (["link_start", "link_code", "refresh"].includes(behavior.kind)) {
    const run = { link_start: () => flow.open(behavior), link_code: showLinkPanel, refresh: () => void flow.refresh() }[behavior.kind];
    return (
      <DashboardButton variant={variant} onClick={run} disabled={flow.busy}>
        {behavior.kind === "refresh" && flow.busy ? t(`${K}.linking.checking`) : label}
      </DashboardButton>
    );
  }
  if (behavior.kind === "external") {
    return (
      <DashboardButton variant={variant} href={behavior.href} target="_blank" rel="noopener noreferrer">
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
function stageText({ key, status, required, source }, t) {
  if (key === "training" && source === "admin") return t(`${K}.status.admin_approved`);
  if (key !== "training") return t(`${K}.status.${status}`);
  const text = t(`${K}.status.${status === "waiting" ? "waiting_training" : status}`);
  if (required || status === "exempt") return text;
  return status === "action_required" ? t(`${K}.optional`) : `${text} · ${t(`${K}.optional`)}`;
}

function StageList({ stages, currentKey }) {
  const { t } = useTranslation();
  const steps = stages.find((stage) => stage.key === "training")?.steps || [];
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
      {steps.length ? (
        <div className="fgo-steps">
          <h4>{t(`${K}.stepsTitle`)}</h4>
          <ul>
            {steps.map((step) => (
              <li key={step.key} className="fgo-row">
                <span>{t(`${K}.steps.${step.key}`)}</span>
                <StatusPill status={step.status}>
                  {t(`${K}.status.${step.status === "waiting" ? "waiting_training" : step.status}`)}
                </StatusPill>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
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
function LinkPanel({ readiness, flow, onReload }) {
  if (flow.panel?.kind === "link_start") return <LinkConsentPanel restart={flow.panel.restart} flow={flow} />;
  if (flow.panel?.kind === "link_code") {
    return <LinkCodePanel candidateId={readiness.training.candidate?.id} flow={flow} onChanged={onReload} />;
  }
  return null;
}

function StepButtons({ action, readiness, flow, variant }) {
  return (
    <>
      <div className="fgo-consent__actions">
        <ActionButton action={action} readiness={readiness} flow={flow} variant={variant} />
      </div>
      <p className="fgo-consent__status" role="status">
        {flow.error}
      </p>
    </>
  );
}

function StatusCards({ readiness, flow, onReload }) {
  const action = cardTrainingAction(readiness);
  return (
    <div className="fgo-cards">
      <AccountPackageCard readiness={readiness} />
      {visibleStages(readiness.stages).some((stage) => stage.key === "training") ? (
        <TrainingCard training={readiness.training}>
          {!action ? null : flow.panel ? (
            <LinkPanel readiness={readiness} flow={flow} onReload={onReload} />
          ) : (
            <StepButtons action={action} readiness={readiness} flow={flow} variant="secondary" />
          )}
        </TrainingCard>
      ) : null}
      <MembershipCard membership={readiness.membership} />
    </div>
  );
}

/** Shown inside the normal dashboard once every step that applies is done. */
export function FreelancerOperationalStrip({ readiness, onReload }) {
  const { t } = useTranslation();
  const flow = useTrainingFlow(readiness, onReload);
  return (
    <div className="fgo" aria-label={t(`${K}.ariaLabel`)} role="group">
      <BlockerList title={t(`${K}.todosTitle`)} items={readiness.blockers} readiness={readiness} flow={flow} />
      <StatusCards readiness={readiness} flow={flow} onReload={onReload} />
    </div>
  );
}

export default function FreelancerGuidedOverview({ readiness, welcomeName, activeWorkload = 0, onReload }) {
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
            <LinkPanel readiness={readiness} flow={flow} onReload={onReload} />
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
      {activeWorkload > 0 ? (
        <section className="fgo-active fdash-surface-3d fdash-surface-3d--soft">
          <p>{t(`${K}.activeOrders`, { count: activeWorkload })}</p>
          <DashboardButton variant="secondary" to="/dashboard/freelancer/my-orders">
            {t("freelancerDashboard.hero.myOrders")}
          </DashboardButton>
        </section>
      ) : null}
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
      <StatusCards readiness={readiness} flow={flow} onReload={onReload} />
    </div>
  );
}
