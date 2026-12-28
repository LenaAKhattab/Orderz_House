import { useTranslation } from "../../../../i18n/LanguageProvider";
import { getLocalizedField } from "../../../../lib/i18n/getLocalizedField";
import { formatLocaleDate, formatLocaleDateTime } from "../../../../i18n/formatLocale";
import { IconBookOpen, IconTrendingUp, IconUserCheck } from "../icons/DashboardIcons";
import { daysUntil, progressPercent } from "./guidedOverviewModel";

const K = "freelancerDashboard.guided";

function Card({ id, icon: Icon, title, children }) {
  return (
    <section className="fgo-card fdash-surface-3d fdash-surface-3d--soft" aria-labelledby={id}>
      <h3 id={id} className="fgo-card__title">
        <span className="fgo-card__icon" aria-hidden>
          <Icon />
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

function StatusPill({ status, children }) {
  return <span className={`fgo-pill fgo-pill--${status}`}>{children}</span>;
}

function Meter({ label, done, total }) {
  const percent = progressPercent(done, total);
  return (
    <div className="fgo-meter">
      <div className="fgo-meter__head">
        <span>{label}</span>
        <bdi>{`${done} / ${total}`}</bdi>
      </div>
      <div
        className="fgo-meter__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function AccountPackageCard({ readiness }) {
  const { t, locale } = useTranslation();
  const planTitle = getLocalizedField(
    { title: readiness.package?.planTitle, title_en: readiness.package?.planTitleEn },
    "title",
    locale,
  );
  const status = (key) => readiness.stages.find((stage) => stage.key === key)?.status || "locked";
  const rows = [
    ["identity", t(`${K}.accountCard.identity`), null],
    ["package", t(`${K}.accountCard.package`), planTitle || t(`${K}.accountCard.noPackage`)],
    ["company_activation", t(`${K}.accountCard.company`), null],
  ];
  return (
    <Card id="fgo-account" icon={IconUserCheck} title={t(`${K}.accountCard.title`)}>
      <dl className="fgo-rows">
        {rows.map(([key, label, detail]) => (
          <div key={key} className="fgo-row">
            <dt>
              {label}
              {detail ? <small>{detail}</small> : null}
            </dt>
            <dd>
              <StatusPill status={status(key)}>{t(`${K}.status.${status(key)}`)}</StatusPill>
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export function TrainingCard({ training }) {
  const { t, locale } = useTranslation();
  const { progress, finalAssessment, status } = training;
  const unavailable = status === "unavailable" || status === "not_entitled";
  return (
    <Card id="fgo-training" icon={IconBookOpen} title={t(`${K}.training.title`)}>
      {training.qualified && training.qualifiedAt ? (
        <p className="fgo-note fgo-note--success">
          {t(`${K}.training.qualified`, { date: formatLocaleDate(training.qualifiedAt, locale) })}
        </p>
      ) : null}
      {progress ? (
        <>
          <Meter
            label={t(`${K}.training.lessons`)}
            done={progress.completedRequiredLessons}
            total={progress.requiredLessons}
          />
          <Meter label={t(`${K}.training.tasks`)} done={progress.passedRequiredTasks} total={progress.requiredTasks} />
          <div className="fgo-row">
            <span>{t(`${K}.training.assessment`)}</span>
            <StatusPill status={`assessment_${finalAssessment}`}>
              {t(`${K}.training.assessmentStatus.${finalAssessment}`)}
            </StatusPill>
          </div>
          {training.syncDelayed ? <p className="fgo-note">{t(`${K}.training.syncDelayed`)}</p> : null}
          <p className="fgo-muted">
            {t(`${K}.training.synced`, { date: formatLocaleDateTime(training.lastSyncedAt, locale) })}
          </p>
        </>
      ) : (
        <p className="fgo-card__text">
          {t(`${K}.training.${unavailable ? "unavailable" : "notStarted"}`)}
          {!unavailable && !training.required ? ` (${t(`${K}.optional`)})` : ""}
        </p>
      )}
    </Card>
  );
}

export function MembershipCard({ membership }) {
  const { t, locale } = useTranslation();
  const running = membership.countdown === "running";
  const waiting = String(membership.countdown).startsWith("waiting");
  const days = running ? daysUntil(membership.endsAt) : null;
  return (
    <Card id="fgo-membership" icon={IconTrendingUp} title={t(`${K}.membership.title`)}>
      {days != null ? (
        <p className="fgo-count">
          <strong>{days}</strong> <span>{t(`${K}.membership.daysLeft`)}</span>
        </p>
      ) : null}
      {waiting ? (
        <p className="fgo-count fgo-count--idle">
          <strong>{t(`${K}.membership.notStarted`)}</strong>
        </p>
      ) : null}
      <p className="fgo-card__text">
        {t(`${K}.membership.${membership.countdown}`, { date: formatLocaleDate(membership.endsAt, locale) })}
      </p>
    </Card>
  );
}
