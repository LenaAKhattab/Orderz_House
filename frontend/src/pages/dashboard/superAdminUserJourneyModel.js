/** Pure helpers for the freelancer journey of the Super Admin workspace. */

/** Which readiness actions belong to which step. The server says which of them are open now. */
export const STAGE_ACTIONS = {
  account: ["resend_email_code", "approve_email", "revoke_email"],
  package: ["clear_payment_hold"],
  company_activation: ["approve_company", "revoke_company"],
  training: ["approve_training", "revoke_training"],
};

export const STATE_TONES = {
  completed: "success",
  admin_approved: "admin_assigned",
  exempt: "success",
  pending: "warning",
  in_progress: "warning",
  incomplete: "warning",
  rejected: "danger",
  blocked: "danger",
  not_available: "neutral",
};

const REJECTED = new Set(["identity_rejected", "company_approval_rejected"]);

/** The step as an administrator reads it. A step with something left that blocks work is never "completed". */
export function adminStageState(stage, blockers = []) {
  if (blockers.some((b) => REJECTED.has(b.code))) return "rejected";
  if (stage.status === "complete") {
    if (blockers.some((b) => b.blocksOrders)) return "blocked";
    return stage.source === "admin" ? "admin_approved" : "completed";
  }
  return { waiting: "pending", action_required: "incomplete", locked: "blocked" }[stage.status] || stage.status;
}

/** The confirmation window of one readiness action. */
export function readinessActionSpec(t, code) {
  const title = t(`users.journey.actions.${code}`);
  return {
    kind: "readiness",
    title,
    description: t(`users.journey.descriptions.${code}`),
    confirmLabel: title,
    checkboxLabel: t("users.journey.confirmCheck"),
    danger: code.startsWith("revoke_"),
    payload: { action: code, confirm: true },
  };
}
