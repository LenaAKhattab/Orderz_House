/**
 * Action-center count helpers — Flutter Super Admin parity (no misleading totals).
 */

function unwrapList(res, key) {
  const fromData = res?.data?.[key];
  const direct = res?.[key];
  const list = fromData ?? direct;
  return Array.isArray(list) ? list : [];
}

/** Article / pantry statuses in which a reached threshold still waits for an assignment. */
const OPEN_ITEM_STATUSES = new Set(["published", "open_for_bids"]);
/** Statuses with nothing left to decide about the bid collection ("closed" may still be relisted). */
const FINISHED_ITEM_STATUSES = new Set([
  "cancelled",
  "assigned",
  "in_progress",
  "submitted",
  "revision_requested",
  "approved",
  "archived",
]);

/**
 * Bid collection waiting for a staff decision. Keep in sync with bidCollectionAttentionSql in
 * backend/src/services/adminActionCenterSummaryService.js. `itemStatus` is the article / pantry request status.
 */
export function bidCollectionNeedsAttention(collection, itemStatus = "") {
  if (!collection || typeof collection !== "object") return false;

  const s = String(
    collection.status ||
      collection.bidCollectionStatus ||
      collection.bid_collection_status ||
      "",
  )
    .trim()
    .toLowerCase();
  const o = String(
    collection.outcome ||
      collection.bidCollectionOutcome ||
      collection.bid_collection_outcome ||
      "",
  )
    .trim()
    .toLowerCase();
  const thresholdReached =
    collection.thresholdReached === true || collection.threshold_reached === true;

  const item = String(itemStatus || "").trim().toLowerCase();

  if (s === "assigned" || s === "cancelled" || FINISHED_ITEM_STATUSES.has(item)) return false;
  if (collection.needsAttention === true || collection.needs_attention === true) return true;
  if (s === "minimum_not_met" || o === "minimum_not_met") return true;
  if (item && !OPEN_ITEM_STATUSES.has(item)) return false;
  return (
    s === "threshold_reached" ||
    s === "eligible_for_assignment" ||
    s === "locked" ||
    o === "threshold_reached" ||
    thresholdReached
  );
}

function collectionNeedsAttention(row) {
  const collection = row?.bidCollection || row?.bid_collection || null;
  return bidCollectionNeedsAttention(collection, row?.status);
}

export function countPendingKycIdentity(items) {
  return (Array.isArray(items) ? items : []).filter((row) => {
    const status = String(row?.status || "").trim().toLowerCase();
    return status === "pending_review";
  }).length;
}

export function countPantryAttention({ requestsRes, deliveriesRes } = {}) {
  const requests = unwrapList(requestsRes, "requests");
  // A submitted request is counted through its delivery; revision_requested waits for the freelancer.
  let n = requests.filter((row) => collectionNeedsAttention(row)).length;
  const deliveries = unwrapList(deliveriesRes, "deliveries");
  for (const row of deliveries) {
    const status = String(row?.status || "").trim().toLowerCase();
    if (status === "submitted") n += 1;
  }
  return n;
}

export function countArticlesAttention(articlesRes) {
  const articles = unwrapList(articlesRes, "articles");
  return articles.filter((row) => collectionNeedsAttention(row)).length;
}

export function countFeedbackNew(feedbackRes) {
  const summary = feedbackRes?.data?.summary || feedbackRes?.summary || null;
  if (summary && summary.new != null) {
    const n = Number(summary.new);
    return Number.isFinite(n) ? n : 0;
  }
  const items = unwrapList(feedbackRes, "feedback") || unwrapList(feedbackRes, "items");
  return items.filter((row) => String(row?.status || "").trim().toLowerCase() === "new").length;
}

export function countUnreadNotifications(notificationsRes) {
  const items = unwrapList(notificationsRes, "notifications");
  if (!items.length) {
    const unread = notificationsRes?.data?.unreadCount ?? notificationsRes?.unreadCount;
    const n = Number(unread);
    return Number.isFinite(n) ? n : 0;
  }
  return items.filter((n) => n?.isRead === false || n?.is_read === false).length;
}
