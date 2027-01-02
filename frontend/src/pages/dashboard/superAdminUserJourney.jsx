/**
 * Super Admin User Control Center — the freelancer's own readiness steps, with the action that resolves each one.
 * The server decides every state and which actions are open; this only presents them.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Button from "../../components/ui/Button";
import StatusBadge from "../../components/dashboard/StatusBadge";
import { journeyProgress } from "../../components/dashboard/hub/guided/guidedOverviewModel";
import { useTranslation } from "../../i18n/LanguageProvider";
import { formatLocaleDateTime } from "../../i18n/formatLocale";
import { getSuperAdminUserReadinessRequest } from "../../services/api";
import { Card, SectionState } from "./superAdminUserWorkspace";
import { IDENTITY_CENTER_PATH, tOr } from "./superAdminUserWorkspaceModel";
import { adminStageState, readinessActionSpec, STAGE_ACTIONS, STATE_TONES } from "./superAdminUserJourneyModel";

const K = "users.journey";

function useUserJourney(userId) {
  const [round, setRound] = useState(0);
  const [answer, setAnswer] = useState(null);
  const key = `${userId}:${round}`;
  useEffect(() => {
    let current = true;
    getSuperAdminUserReadinessRequest(userId)
      .then((res) => current && setAnswer({ key, status: "ready", data: res?.data || null }))
      .catch(() => current && setAnswer({ key, status: "error", data: null }));
    return () => {
      current = false;
    };
  }, [userId, key]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  // An answer for another person or an earlier attempt is never shown.
  return { ...(answer?.key === key ? answer : { status: "loading", data: null }), reload };
}

function Approval({ approval }) {
  const { t, locale } = useTranslation();
  if (!approval) return null;
  return (
    <div className="oh-journey__approval">
      <span>
        {t(`${K}.approvedBy`, {
          name: approval.approvedByName || `#${approval.approvedByAdminId}`,
          date: formatLocaleDateTime(approval.approvedAt, locale),
        })}
      </span>
      <span dir="auto">{t(`${K}.reason`, { reason: approval.reason })}</span>
    </div>
  );
}

function History({ items, title }) {
  const { t, locale } = useTranslation();
  return (
    <Card title={title} testId="ucc-journey-history">
      {items.length ? (
        <ul className="oh-ucc-audit">
          {items.map((item) => (
            <li key={item.id}>
              <div className="oh-ucc-audit__top">
                <strong>{t(`${K}.actions.${item.action}`)}</strong>
                <time>{formatLocaleDateTime(item.createdAt, locale)}</time>
              </div>
              <div className="oh-ucc-muted">{t("users.byActor", { name: item.actorName || `#${item.actorAdminId}` })}</div>
              <p dir="auto">{item.reason}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="oh-ucc-muted">{t(`${K}.historyEmpty`)}</p>
      )}
    </Card>
  );
}

function ReadinessButtons({ codes, onAction }) {
  const { t } = useTranslation();
  return codes.map((code) => {
    const spec = readinessActionSpec(t, code);
    return (
      <Button
        key={code}
        type="button"
        variant={spec.danger || code === "resend_email_code" ? "secondary" : "primary"}
        data-testid={`journey-${code}`}
        onClick={() => onAction(spec)}
      >
        {spec.title}
      </Button>
    );
  });
}

/** `identityAction` is the same manual approve/revoke button the identity section offers. */
export function JourneySection({ userId, profile, identity, identityAction, onAction, onOpen }) {
  const { t } = useTranslation();
  const journey = useUserJourney(userId);
  const { data } = journey;
  if (!data) {
    return (
      <Card title={t(`${K}.title`)} testId="ucc-journey">
        <SectionState state={journey} onRetry={journey.reload} />
      </Card>
    );
  }
  const { readiness, approvals } = data;
  const progress = journeyProgress(readiness.stages);
  const eligible = readiness.orderEligibility.eligible;

  const extraActions = (key) => {
    if (key === "account") {
      return (
        <>
          {profile.accountStatus === "active" ? null : (
            <Button
              type="button"
              onClick={() =>
                onAction({ kind: "account", title: t("users.actions.enableAccount"), payload: { accountStatus: "active" } })
              }
            >
              {t("users.actions.enableAccount")}
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={() => onOpen("personal")}>
            {t(`${K}.links.personal`)}
          </Button>
        </>
      );
    }
    if (key === "identity") {
      return (
        <>
          {readiness.identity.verified && identity?.manualStatus !== "approved" ? null : (
            <Button type="button" variant={identityAction.danger ? "secondary" : "primary"} onClick={() => onAction(identityAction)}>
              {t(`users.identity.${identityAction.danger ? "revoke" : "approveManual"}`)}
            </Button>
          )}
          {identity?.requestId ? (
            <Link className="oh-ucc-link-btn" to={`${IDENTITY_CENTER_PATH}/${encodeURIComponent(identity.requestId)}`}>
              {t(`${K}.links.identity`)}
            </Link>
          ) : null}
        </>
      );
    }
    const target = { package: "subscriptions", training: "training", orders: "restrictions" }[key];
    return target ? (
      <Button type="button" variant="secondary" onClick={() => onOpen(target)}>
        {t(`${K}.links.${target}`)}
      </Button>
    ) : null;
  };

  return (
    <div className="oh-ucc-stack">
      <Card
        title={t(`${K}.title`)}
        testId="ucc-journey"
        actions={
          <StatusBadge tone={eligible ? "success" : "danger"}>{t(`${K}.${eligible ? "eligible" : "notEligible"}`)}</StatusBadge>
        }
      >
        <p className="oh-ucc-muted">{t(`${K}.intro`)}</p>
        <div className="oh-journey__progress">
          <div
            role="progressbar"
            aria-label={t(`${K}.title`)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
          >
            <span style={{ width: `${progress.percent}%` }} />
          </div>
          <strong>{t(`${K}.progress`, progress)}</strong>
        </div>
        <ol className="oh-journey">
          {readiness.stages.map((stage) => {
            const blockers = readiness.blockers.filter((b) => b.stage === stage.key);
            const state = adminStageState(stage, blockers);
            return (
              <li key={stage.key} className={`oh-journey__step oh-journey__step--${state}`} data-testid={`journey-step-${stage.key}`}>
                <div className="oh-journey__head">
                  <h4>{t(`${K}.stages.${stage.key}`)}</h4>
                  <StatusBadge tone={STATE_TONES[state]}>{t(`${K}.state.${state}`)}</StatusBadge>
                </div>
                {blockers.length ? (
                  <ul className="oh-journey__remaining" aria-label={t(`${K}.remaining`)}>
                    {blockers.map((b) => (
                      <li key={b.code}>{tOr(t, `${K}.blockers.${b.code}`, b.code)}</li>
                    ))}
                  </ul>
                ) : null}
                <Approval approval={{ account: approvals.email, training: approvals.training }[stage.key]} />
                <div className="oh-journey__actions">
                  <ReadinessButtons codes={data.actions.filter((code) => STAGE_ACTIONS[stage.key]?.includes(code))} onAction={onAction} />
                  {extraActions(stage.key)}
                </div>
              </li>
            );
          })}
        </ol>
      </Card>
      <History items={data.history} title={t(`${K}.history`)} />
    </div>
  );
}

export function TrainingApprovalCards({ userId, onAction }) {
  const { t } = useTranslation();
  const journey = useUserJourney(userId);
  const { data } = journey;
  const codes = STAGE_ACTIONS.training;
  return (
    <>
      <Card title={t(`${K}.trainingApproval`)} testId="ucc-training-approval">
        <p className="oh-ucc-muted">{t(`${K}.trainingApprovalNote`)}</p>
        {data ? (
          <>
            {data.approvals.training ? (
              <Approval approval={data.approvals.training} />
            ) : (
              <p className="oh-journey__approval">{t(`${K}.trainingNotApproved`)}</p>
            )}
            <div className="oh-journey__actions">
              <ReadinessButtons codes={data.actions.filter((code) => codes.includes(code))} onAction={onAction} />
            </div>
          </>
        ) : (
          <SectionState state={journey} onRetry={journey.reload} />
        )}
      </Card>
      {data ? (
        <History items={data.history.filter((item) => codes.includes(item.action))} title={t(`${K}.trainingHistory`)} />
      ) : null}
    </>
  );
}
