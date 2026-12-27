/**
 * Feedback notification category display helpers.
 * Run from frontend/: node --test src/utils/notificationDisplay.test.js
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getNotificationDetails,
  getNotificationText,
  getNotificationTypeIconKind,
  resolveFeedbackNotificationCategoryLabel,
} from "./notificationDisplay.js";

describe("resolveFeedbackNotificationCategoryLabel", () => {
  it("A: problem snapshot → مشكلة", () => {
    assert.equal(
      resolveFeedbackNotificationCategoryLabel({ categoryLabel: "مشكلة" }, "ar"),
      "مشكلة",
    );
  });

  it("B: suggestion snapshot → اقتراح", () => {
    assert.equal(
      resolveFeedbackNotificationCategoryLabel({ categoryLabel: "اقتراح" }, "ar"),
      "اقتراح",
    );
  });

  it("C: other snapshot → ملاحظة أخرى", () => {
    assert.equal(
      resolveFeedbackNotificationCategoryLabel({ categoryLabel: "ملاحظة أخرى" }, "ar"),
      "ملاحظة أخرى",
    );
  });

  it("D: dynamic category snapshot → استفسار", () => {
    assert.equal(
      resolveFeedbackNotificationCategoryLabel(
        { categoryLabel: "استفسار", categoryKey: "cat_12" },
        "ar",
      ),
      "استفسار",
    );
  });

  it("E: renamed live category does not override stored snapshot", () => {
    assert.equal(
      resolveFeedbackNotificationCategoryLabel(
        { categoryLabel: "مشكلة", categoryKey: "problem" },
        "ar",
      ),
      "مشكلة",
    );
  });

  it("F: old notification without categoryLabel uses legacy feedbackType", () => {
    assert.equal(
      resolveFeedbackNotificationCategoryLabel({ feedbackType: "problem" }, "ar"),
      "مشكلة",
    );
    assert.equal(
      resolveFeedbackNotificationCategoryLabel({ feedbackType: "suggestion" }, "en"),
      "Suggestion",
    );
    assert.equal(
      resolveFeedbackNotificationCategoryLabel({ categoryKey: "other" }, "ar"),
      "ملاحظة أخرى",
    );
  });

  it("G: no usable category data → empty string (omit row)", () => {
    assert.equal(resolveFeedbackNotificationCategoryLabel({}, "ar"), "");
    assert.equal(resolveFeedbackNotificationCategoryLabel({ categoryKey: "cat_99" }, "ar"), "");
    assert.equal(resolveFeedbackNotificationCategoryLabel(null, "ar"), "");
  });
});

describe("notificationDisplay — feedback.created details", () => {
  it("A–D: labeled category lines for legacy and dynamic labels", () => {
    assert.equal(
      getNotificationDetails(
        { type: "feedback.created", metadata: { categoryLabel: "مشكلة" } },
        false,
        { locale: "ar" },
      ),
      "التصنيف: مشكلة",
    );
    assert.equal(
      getNotificationDetails(
        { type: "feedback.created", metadata: { categoryLabel: "اقتراح" } },
        false,
        { locale: "ar" },
      ),
      "التصنيف: اقتراح",
    );
    assert.equal(
      getNotificationDetails(
        { type: "feedback.created", metadata: { categoryLabel: "ملاحظة أخرى" } },
        false,
        { locale: "ar" },
      ),
      "التصنيف: ملاحظة أخرى",
    );
    assert.equal(
      getNotificationDetails(
        { type: "feedback.created", metadata: { categoryLabel: "استفسار" } },
        false,
        { locale: "ar" },
      ),
      "التصنيف: استفسار",
    );
    assert.equal(
      getNotificationDetails(
        { type: "feedback.created", metadata: { categoryLabel: "Problem" } },
        false,
        { locale: "en", categoryPrefix: "Category" },
      ),
      "Category: Problem",
    );
  });

  it("H: topic present → category + topic both shown", () => {
    const details = getNotificationDetails(
      {
        type: "feedback.created",
        metadata: {
          categoryLabel: "مشكلة",
          topicLabel: "مشكلة في الدفع",
          subject: "عنوان يدوي",
        },
      },
      false,
      { locale: "ar" },
    );
    assert.equal(details, "التصنيف: مشكلة · الموضوع الجاهز: مشكلة في الدفع · «عنوان يدوي»");
  });

  it("I: topic absent → no empty topic row", () => {
    const details = getNotificationDetails(
      {
        type: "feedback.created",
        metadata: { categoryLabel: "مشكلة", subject: "عنوان قصير" },
      },
      false,
      { locale: "ar" },
    );
    assert.equal(details, "التصنيف: مشكلة · «عنوان قصير»");
    assert.ok(!details.includes("الموضوع"));
    assert.ok(!details.includes("null"));
    assert.ok(!details.includes("undefined"));
  });

  it("F: legacy feedbackType without categoryLabel still renders التصنيف", () => {
    assert.equal(
      getNotificationDetails(
        { type: "feedback.created", metadata: { feedbackType: "suggestion" } },
        false,
        { locale: "ar" },
      ),
      "التصنيف: اقتراح",
    );
  });

  it("G: omit category row when no usable category data", () => {
    assert.equal(
      getNotificationDetails({ type: "feedback.created", metadata: {} }, false, { locale: "ar" }),
      "",
    );
    assert.equal(
      getNotificationDetails(
        { type: "feedback.created", metadata: { subject: "فقط عنوان" } },
        false,
        { locale: "ar" },
      ),
      "«فقط عنوان»",
    );
  });

  it("maps feedback types to message icon kind", () => {
    assert.equal(getNotificationTypeIconKind("feedback.created"), "message");
    assert.equal(getNotificationTypeIconKind("feedback.status.resolved"), "message");
    assert.equal(getNotificationTypeIconKind("order.created"), "order");
  });
});

describe("getNotificationText (training-round summary, R1A)", () => {
  const summary = {
    type: "order.pool.summary",
    title: "تمت إضافة مجموعة جديدة من الطلبات",
    message: "يتوفر الآن 12 طلبًا جديدًا مناسبًا لك.",
    entityType: "marketplace",
    entityId: null,
    metadata: {
      visibleCount: 12,
      titleEn: "A new batch of orders was added",
      messageEn: "12 new orders suitable for you are now available.",
    },
  };

  it("Arabic locale shows the stored Arabic text", () => {
    assert.deepEqual(getNotificationText(summary, "ar"), { title: summary.title, message: summary.message });
  });

  it("English locale prefers metadata English copy", () => {
    assert.deepEqual(getNotificationText(summary, "en"), {
      title: "A new batch of orders was added",
      message: "12 new orders suitable for you are now available.",
    });
  });

  it("English locale uses the type catalog when no English copy exists, then the stored text", () => {
    const legacy = { type: "order.created", title: "طلب جديد متاح", message: "نص", metadata: {} };
    assert.deepEqual(getNotificationText(legacy, "en"), {
      title: "New bidding project",
      message: "A new project was published for bidding.",
    });
    const unknown = { type: "mystery.event", title: "عنوان", message: "نص", metadata: {} };
    assert.deepEqual(getNotificationText(unknown, "en"), { title: "عنوان", message: "نص" });
  });

  it("keeps stored English text for English and shows the catalog for Arabic", () => {
    const row = {
      type: "article_campaign_auto_stopped",
      title: "Article campaign auto-stopped",
      message: "Campaign 7 stopped: budget",
      metadata: {},
    };
    assert.deepEqual(getNotificationText(row, "en"), { title: row.title, message: row.message });
    assert.match(getNotificationText(row, "ar").title, /[\u0600-\u06FF]/);
    assert.match(getNotificationText(row, "ar").message, /[\u0600-\u06FF]/);
    const unknown = { type: "mystery.event", title: "Plain", message: "Text" };
    assert.deepEqual(getNotificationText(unknown, "ar"), { title: "Plain", message: "Text" });
  });

  it("distinguishes audiences that share a type", () => {
    const ar = { title: "تم", message: "تم", metadata: {} };
    const text = (row) => getNotificationText({ ...ar, ...row }, "en").title;
    assert.equal(text({ type: "order.created", link: "/dashboard/client/my-orders" }), "Your order was created");
    assert.equal(text({ type: "financial_claim.created", recipientRole: "super_admin" }), "New payment claim");
    assert.equal(text({ type: "financial_claim.created", recipientRole: "freelancer" }), "Your payment claim was submitted");
    assert.equal(text({ type: "pantry_bid_submitted", recipientRole: "admin" }), "New Bayt Al-Mooneh bid");
  });

  it("keeps the subscription amount, and never shows an empty amount", () => {
    const row = { type: "staff.subscription.paid", title: "اشتراك مدفوع جديد", message: "تم" };
    const paid = { ...row, metadata: { amount: "480.00", currency: "USD" } };
    assert.equal(getNotificationText(paid, "en").message, "A subscription payment of 480.00 USD was confirmed.");
    assert.equal(getNotificationText({ ...row, metadata: { amount: null, currency: null } }, "en").message, "");
  });

  it("summary has no order details line and an order icon", () => {
    assert.equal(getNotificationDetails(summary, true, { locale: "ar" }), "");
    assert.equal(getNotificationTypeIconKind(summary.type), "order");
  });
});
