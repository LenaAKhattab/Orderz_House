/**
 * Presentation helpers for GET /freelancer/readiness. The server decides every status;
 * nothing here may turn an unknown or missing value into progress.
 */
export const SUPPORT_PATH = "/dashboard/freelancer/feedback";

const GRANT_ACTIONS = new Set(["start_training", "confirm_training_account"]);
const LEARNER_ACTIONS = new Set([
  "continue_training",
  "continue_lessons",
  "continue_tasks",
  "take_final_assessment",
  "review_assessment_result",
  "renew_qualification",
]);

/** How a button for this action behaves: internal page, StudyzHouse page, account linking, or none. */
export function resolveGuidedAction(action, training) {
  const code = action?.code;
  if (!code || code === "wait_for_review") return { kind: "none" };
  if (code === "contact_support") return { kind: "link", to: SUPPORT_PATH };
  if (GRANT_ACTIONS.has(code)) {
    return training?.entitled && training?.offeredCourseId ? { kind: "grant" } : { kind: "none" };
  }
  if (LEARNER_ACTIONS.has(code)) {
    return training?.learnerUrl ? { kind: "external", href: training.learnerUrl } : { kind: "none" };
  }
  return action.target ? { kind: "link", to: action.target } : { kind: "none" };
}

/** Optional training is not counted, so nobody looks incomplete because of it. */
export function countedStages(stages = []) {
  return stages.filter((stage) => stage.key !== "training" || stage.required);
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
