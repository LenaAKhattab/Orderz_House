/** Mirrors backend type → category mapping for browser push gating. */

const TYPE_CATEGORY = {
  "user.registered": "general",
  "user.account.activated": "general",
  "user.account.deactivated": "general",
  "user.account.suspended": "general",
  "user.account.reactivated": "general",
  "order.created": "orders",
  "order.pool.summary": "orders",
  "training.order.visible": "orders",
  "order.assigned": "orders",
  "order.freelancer.assigned": "orders",
  "order.freelancer.rejected": "orders",
  "order.claim.withdrawn": "orders",
  "order.bid.submitted": "offers",
  "order.bid.updated": "offers",
  "order.bid.rejected": "offers",
  "order.bid.selected": "offers",
  "order.payment.started": "payments",
  "payment.client_order.succeeded": "payments",
  "payment.client_order.failed": "payments",
  payment_success: "payments",
  payment_failed: "payments",
  payment_cancelled: "payments",
  "order.delivery.submitted": "delivery",
  "order.delivery.approved": "delivery",
  "order.revision.requested": "delivery",
  "subscription.assigned": "payments",
  "subscription.started": "payments",
  "subscription.company.activated": "payments",
  "subscription.company.activation.pending": "general",
  "subscription.payment.started": "payments",

  "readiness.training.approved": "general",
  "readiness.training.revoked": "general",
  "readiness.updated": "general",
  "financial_claim.created": "claims",
  "financial_claim.status.changed": "claims",
  "financial_claim.pricing.updated": "claims",
  "financial_claim.paid": "claims",
  "course.lesson.added": "courses",
  "course.assigned": "courses",
  "course.lesson.completed": "courses",
  "course.completed": "courses",
  "plan.created": "general",
  "plan.updated": "general",
  "plan.deleted": "general",
  "ad.created": "general",
  "ad.updated": "general",
  "ad.published": "general",
  "ad.unpublished": "general",
  "feedback.created": "general",
  "feedback.status.resolved": "general",
  "general.test": "general",
};

const CRITICAL_TYPES = new Set([
  "user.account.deactivated",
  "user.account.suspended",
  "payment.client_order.succeeded",
  "payment.client_order.failed",
  "payment_success",
  "payment_failed",
  "subscription.company.activation.pending",
]);

function getCategoryForType(type) {
  const t = String(type || "").trim();
  if (TYPE_CATEGORY[t]) return TYPE_CATEGORY[t];
  if (t.startsWith("order.")) return "orders";
  if (t.startsWith("payment.")) return "payments";
  if (t.startsWith("subscription.")) return "payments";
  if (t.startsWith("financial_claim.")) return "claims";
  if (t.startsWith("course.")) return "courses";
  if (t.startsWith("ad.")) return "general";
  if (t.startsWith("feedback.")) return "general";
  return "general";
}

export function shouldShowBrowserPush(notification, prefs) {
  const type = notification?.type;
  const priority = String(notification?.priority || "").toLowerCase();
  if (CRITICAL_TYPES.has(type) || priority === "critical") return true;
  const cat = getCategoryForType(type);
  const base = prefs && typeof prefs === "object" ? prefs : {};
  if (base[cat] === false) return false;
  return true;
}

export function shouldPromptForBrowserNotifications(user) {
  if (!user?.id) return false;
  if (user.notificationPromptAnsweredAt) return false;
  const status = String(user.browserNotificationStatus || "pending").toLowerCase();
  return status === "pending";
}
