import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { localizeOnboardingItem } from "./onboardingItemCopy.js";
import { feedbackCategoryLabel } from "../constants/feedback.js";

const catalog = (locale) =>
  JSON.parse(readFileSync(new URL(`../locales/${locale}/freelancerDashboard.json`, import.meta.url), "utf8")).onboardingItems;
const tFor = (locale) => (key) => key.split(".").slice(2).reduce((o, k) => o[k], catalog(locale));

describe("platform-authored Arabic content in the other languages", () => {
  const ar = catalog("ar").training;
  const item = { id: "4", key: "training", title: ar.title, body: ar.body, ctaLabel: ar.cta, compactBody: ar.compact };

  it("translates every shipped field and leaves Arabic untouched", () => {
    assert.equal(localizeOnboardingItem(item, tFor("ar"), "ar"), item);
    for (const locale of ["en", "de", "nl", "ro"]) {
      const out = localizeOnboardingItem(item, tFor(locale), locale);
      assert.doesNotMatch([out.title, out.body, out.ctaLabel, out.compactBody].join(" "), /[\u0600-\u06FF]/);
    }
  });

  it("shows an administrator's own text as written", () => {
    const out = localizeOnboardingItem({ ...item, title: "نص الإدارة" }, tFor("en"), "en");
    assert.equal(out.title, "نص الإدارة");
    assert.equal(out.body, catalog("en").training.body);
    const custom = { key: "custom", title: "x" };
    assert.equal(localizeOnboardingItem(custom, tFor("en"), "en"), custom);
    assert.equal(localizeOnboardingItem(null, tFor("en"), "en"), null);
  });

  it("feedback categories: shipped ones translated, custom ones as written", () => {
    assert.equal(feedbackCategoryLabel("مشكلة", "ar"), "مشكلة");
    assert.doesNotMatch(feedbackCategoryLabel("مشكلة", "en"), /[\u0600-\u06FF]/);
    assert.equal(feedbackCategoryLabel("استفسار", "en"), "استفسار");
  });
});
