/**
 * Presentation helpers for GET /freelancer/readiness. The server decides every status;
 * nothing here may turn an unknown or missing value into progress.
 */
export const SUPPORT_PATH = "/dashboard/freelancer/feedback";

const LINK_ACTIONS = { start_training: false, confirm_training_account: false, restart_linking: true };
const LEARNER_ACTIONS = new Set([
  "continue_training",
  "continue_lessons",
  "continue_tasks",
  "review_tasks",
  "take_final_assessment",
  "review_assessment_result",
]);

/** How a button for this action behaves: internal page, StudyzHouse page, a linking step, a refresh, or none. */
export function resolveGuidedAction(action, training, entitlement) {
  const code = action?.code;
  if (!code || code.startsWith("wait_for_")) return { kind: "none" };
  if (code === "contact_support") return { kind: "link", to: SUPPORT_PATH };
  if (code in LINK_ACTIONS) return entitlement?.entitled ? { kind: "link_start", restart: LINK_ACTIONS[code] } : { kind: "none" };
  if (code === "enter_confirmation_code") return training?.candidate ? { kind: "link_confirm" } : { kind: "none" };
  if (code === "refresh_training") return { kind: "refresh" };
  if (LEARNER_ACTIONS.has(code)) {
    return training?.continueUrl ? { kind: "external", href: training.continueUrl } : { kind: "none" };
  }
  return action.target ? { kind: "link", to: action.target } : { kind: "none" };
}

/** The training step offered in the training card. Null when it is already the main step of the page, or there is none. */
export function cardTrainingAction(readiness) {
  const code = readiness.training?.action;
  if (!code || code === readiness.nextAction?.code) return null;
  const behavior = resolveGuidedAction({ code }, readiness.training, readiness.trainingEntitlement);
  return behavior.kind === "none" ? null : { code };
}

/** The freelancer may have just agreed on StudyzHouse in this or another tab. */
export function isLinkingUnfinished(training) {
  return ["link_pending", "link_confirm"].includes(training?.status);
}

/** Optional training is not counted, so nobody looks incomplete because of it. */
export function countedStages(stages = []) {
  return stages.filter((stage) => stage.key !== "training" || stage.required);
}

/** Training that is neither open nor required is left out: it would be a step nobody can take. */
export function visibleStages(stages = []) {
  return stages.filter((stage) => stage.key !== "training" || stage.required || stage.status !== "not_available");
}

export function journeyProgress(stages) {
  const counted = countedStages(stages);
  const done = counted.filter((stage) => stage.status === "complete").length;
  return { done, total: counted.length, percent: counted.length ? Math.round((done / counted.length) * 100) : 0 };
}

export function progressPercent(done, total) {
  const d = Number(done);
  const n = Number(total);
  if (!Number.isFinite(d) || !Number.isFinite(n) || n <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((d / n) * 100)));
}

export function daysUntil(value, now = Date.now()) {
  const end = value ? new Date(value).getTime() : NaN;
  if (!Number.isFinite(end)) return null;
  return Math.max(0, Math.ceil((end - now) / 86400000));
}

/** Unknown shapes fall back to the existing dashboard. */
export function isUsableReadiness(data) {
  return Boolean(data && data.version === 1 && Array.isArray(data.stages) && data.stages.length && data.nextAction);
}
