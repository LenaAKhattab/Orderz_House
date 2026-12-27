import { FEEDBACK_TYPES, feedbackTypeLabel } from "../constants/feedback.js";
import { pt } from "../i18n/activeLocale.js";
import { resources } from "../i18n/resources.js";
import { isNewLocale, translateSystemContent } from "../i18n/systemContent.js";

/** System-content label (category / topic snapshot) in a new locale; original text when no translation exists. */
function systemLabel(text, locale) {
  const value = String(text || "").trim();
  if (!value || !isNewLocale(locale)) return value;
  return translateSystemContent(value, locale) || value;
}

function actorLabel(actor) {
  if (!actor) return "";
  const name = String(actor.fullName || "").trim();
  const acc = String(actor.accountId || "").trim();
  if (name && acc) return `${name} (${acc})`;
  return name || acc || "";
}

function truncateLabel(value, maxLen = 72) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

/**
 * Resolve feedback category for notification cards.
 * Prefer submission-time snapshot (metadata.categoryLabel); legacy type fallback only.
 * Returns "" when nothing usable (caller must omit the row — never "null").
 */
export function resolveFeedbackNotificationCategoryLabel(metadata, locale = "ar") {
  const meta = metadata && typeof metadata === "object" ? metadata : {};
  const snapshot = String(meta.categoryLabel || "").trim();
  if (snapshot) return systemLabel(snapshot, locale);

  const legacyKey = String(meta.categoryKey || meta.feedbackType || meta.type || "").trim();
  if (!legacyKey) return "";
  if (!FEEDBACK_TYPES.some((row) => row.value === legacyKey)) return "";
  return feedbackTypeLabel(legacyKey, isNewLocale(locale) ? locale : locale === "en" ? "en" : "ar");
}

function feedbackDetailLabels(options = {}) {
  if (isNewLocale(options.locale)) {
    const loc = options.locale;
    return {
      locale: loc,
      categoryPrefix:
        options.categoryPrefix != null && String(options.categoryPrefix).trim()
          ? String(options.categoryPrefix).trim()
          : pt("notificationTypes.details.category", undefined, loc),
      topicPrefix:
        options.topicPrefix != null && String(options.topicPrefix).trim()
          ? String(options.topicPrefix).trim()
          : pt("notificationTypes.details.topic", undefined, loc),
    };
  }
  const locale = options.locale === "en" ? "en" : "ar";
  const categoryPrefix =
    options.categoryPrefix != null && String(options.categoryPrefix).trim()
      ? String(options.categoryPrefix).trim()
      : locale === "en"
        ? "Category"
        : "التصنيف";
  const topicPrefix =
    options.topicPrefix != null && String(options.topicPrefix).trim()
      ? String(options.topicPrefix).trim()
      : locale === "en"
        ? "Ready-made topic"
        : "الموضوع الجاهز";
  return { locale, categoryPrefix, topicPrefix };
}

/**
 * Secondary line for bell dropdown / notifications page cards.
 * Feedback: "التصنيف: …" first, optional topic/title — compact, no null placeholders.
 */
export function getNotificationDetails(n, canShowOrderReference = false, options = {}) {
  const type = String(n?.type || "").trim();
  const actor = actorLabel(n?.actor);
  const actorFallbackName = String(n?.metadata?.actorName || "").trim();
  const actorFallbackAcc = String(n?.metadata?.actorAccountId || "").trim();
  const actorFallback =
    actorFallbackName && actorFallbackAcc
      ? `${actorFallbackName} (${actorFallbackAcc})`
      : actorFallbackName || actorFallbackAcc || "";
  const actorPart = actor || actorFallback;
  const projectName = String(n?.metadata?.projectName || "").trim();
  const orderCode = String(n?.metadata?.orderCode || "").trim();
  const orderId = String(n?.metadata?.orderId || n?.entityId || "").trim();

  if (type === "feedback.created" || type.startsWith("feedback.")) {
    const { locale, categoryPrefix, topicPrefix } = feedbackDetailLabels(options);
    const categoryLabel = resolveFeedbackNotificationCategoryLabel(n?.metadata, locale);
    const subject = truncateLabel(n?.metadata?.subject || "");
    const topicLabel = systemLabel(n?.metadata?.topicLabel, locale);
    const parts = [];
    if (categoryLabel) parts.push(`${categoryPrefix}: ${categoryLabel}`);
    if (topicLabel) parts.push(`${topicPrefix}: ${topicLabel}`);
    if (subject) parts.push(`«${subject}»`);
    return parts.join(" · ");
  }

  if (type === "order.created") {
    const categoryName = systemLabel(n?.metadata?.categoryName, options.locale);
    const subcategoryName = systemLabel(n?.metadata?.subcategoryName, options.locale);
    if (categoryName && subcategoryName && projectName) {
      return `«${categoryName}» — «${subcategoryName}»: ${projectName}`;
    }
    if (categoryName && projectName) {
      return `«${categoryName}»: ${projectName}`;
    }
    return projectName;
  }

  const orderPart =
    canShowOrderReference && (orderCode || orderId) ? (orderCode ? `${orderCode}` : `#${orderId}`) : "";
  const projectPart = projectName ? projectName : "";
  const parts = [actorPart, projectPart, orderPart].filter(Boolean);
  return parts.join(" - ");
}

function typeCatalogEntry(key) {
  const types = resources.en && resources.en.notificationTypes && resources.en.notificationTypes.types;
  return types && Object.prototype.hasOwnProperty.call(types, key) ? types[key] : null;
}

/** Catalog key of a row; types sent to two audiences with different meanings have one entry per audience. */
function typeCatalogKey(n, meta) {
  const key = String(n?.type || "").trim().replace(/\./g, "_");
  if (key === "order_pool_summary" && /training/i.test(String(meta.titleEn || ""))) return "order_pool_summary_training";
  if (key === "order_created" && String(n?.link || "").startsWith("/dashboard/client/")) return "order_created_owner";
  const forStaff = n?.recipientRole === "admin" || n?.recipientRole === "super_admin";
  if (forStaff && (key === "financial_claim_created" || key === "pantry_bid_submitted")) return `${key}_staff`;
  return key;
}

/**
 * Title / message from the type catalog (notificationTypes.types.<type with "_">), interpolating only reliable
 * metadata: numbers, and an amount with its currency code. Null when the type has no entry. User content
 * referenced by the row (project names …) is shown by the details line.
 */
function catalogNotificationText(n, locale) {
  const meta = n?.metadata && typeof n.metadata === "object" ? n.metadata : {};
  const key = typeCatalogKey(n, meta);
  const entry = typeCatalogEntry(key);
  if (!entry) return null;
  const vars = {};
  for (const [k, v] of Object.entries(meta)) {
    if (typeof v === "number" && Number.isFinite(v)) vars[k] = v;
    else if (typeof v === "string" && /^\d{1,9}$/.test(v.trim())) vars[k] = Number(v.trim());
  }
  if (/^\d{1,9}\.\d{1,3}$/.test(String(meta.amount ?? ""))) vars.amount = String(meta.amount);
  if (/^[A-Z]{3}$/.test(String(meta.currency ?? ""))) vars.currency = meta.currency;
  const needed = [...String(entry.message || "").matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
  const message = needed.every((name) => vars[name] !== undefined)
    ? pt(`notificationTypes.types.${key}.message`, vars, locale)
    : "";
  return { title: pt(`notificationTypes.types.${key}.title`, vars, locale), message };
}

const ARABIC_TEXT = /[\u0600-\u06FF]/;

/**
 * Title/message for the viewer's locale. Rows store Arabic (a few producers store English only).
 * - German / Dutch / Romanian: type catalog; unknown types get a localized category title.
 * - English: metadata.titleEn / metadata.messageEn, then stored text that is already English, then the catalog,
 *   then the stored text.
 * - Arabic: the stored text; the catalog only when the stored text has no Arabic.
 */
export function getNotificationText(n, locale = "ar") {
  const title = String(n?.title || "").trim();
  const message = String(n?.message || "").trim();
  if (isNewLocale(locale)) {
    return (
      catalogNotificationText(n, locale) || {
        title: pt(
          `notificationTypes.fallback.${getNotificationTypeIconKind(String(n?.type || "").trim())}`,
          undefined,
          locale,
        ),
        message: "",
      }
    );
  }
  const storedIsArabic = ARABIC_TEXT.test(`${title} ${message}`);
  if (locale !== "en") {
    const catalog = storedIsArabic ? null : catalogNotificationText(n, "ar");
    return catalog ? { title: catalog.title, message: catalog.message || message } : { title, message };
  }
  const meta = n?.metadata && typeof n.metadata === "object" ? n.metadata : {};
  const base = (storedIsArabic && catalogNotificationText(n, "en")) || { title, message };
  return {
    title: String(meta.titleEn || "").trim() || base.title,
    message: String(meta.messageEn || "").trim() || base.message,
  };
}

export function getNotificationTypeIconKind(type) {
  const raw = String(type || "").toLowerCase();
  if (raw.includes("feedback") || raw.includes("message") || raw.includes("chat")) return "message";
  if (
    raw.includes("claim") ||
    raw.includes("financial") ||
    raw.includes("payment") ||
    raw.includes("pay") ||
    raw.includes("stripe") ||
    raw.includes("invoice")
  ) {
    return "wallet";
  }
  if (raw.includes("course") || raw.includes("lesson")) return "course";
  if (raw.includes("order")) return "order";
  return "bell";
}
