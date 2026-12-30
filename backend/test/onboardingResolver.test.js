const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildFreelancerFacts,
  conditionMatches,
  pickBannerItem,
  computeProgress,
  resolveAccountStatusKey,
} = require("../src/services/onboardingConditionResolver");

describe("onboarding condition resolver", () => {
  it("marks training incomplete from the training requirement", () => {
    const facts = buildFreelancerFacts({
      userRow: { first_name: "أ", family_name: "ب", email_verified: true },
      subscription: { activationStatus: "company_pending" },
      trainingComplete: false,
    });
    assert.equal(facts.trainingIncomplete, true);
    assert.equal(conditionMatches("training_incomplete", facts), false);
    assert.equal(conditionMatches("activation_pending_review", facts), true);
  });

  it("requires profile before training banner", () => {
    const facts = buildFreelancerFacts({
      userRow: { first_name: "", family_name: "", email_verified: false },
      subscription: { activationStatus: "" },
      trainingComplete: false,
      welcomeCompleted: true,
    });
    assert.equal(conditionMatches("profile_incomplete", facts), true);
    assert.equal(conditionMatches("training_incomplete", facts), false);
  });

  it("picks the first matching banner by safe priority", () => {
    const facts = buildFreelancerFacts({
      userRow: { first_name: "أ", family_name: "ب", email_verified: true },
      subscription: { activationStatus: "" },
      trainingComplete: false,
      welcomeCompleted: true,
    });
    const items = [
      { id: 1, placement: "dashboard_banner", is_enabled: true, target_role: "freelancer", condition_key: "training_incomplete", item_type: "required" },
      { id: 2, placement: "dashboard_banner", is_enabled: true, target_role: "freelancer", condition_key: "activation_not_requested", item_type: "required" },
    ];
    const picked = pickBannerItem(items, facts, new Map());
    assert.equal(picked.id, 1);
  });

  it("hides pre-activation banners when company approved", () => {
    const facts = buildFreelancerFacts({
      userRow: { first_name: "أ", family_name: "ب", email_verified: true },
      subscription: { activationStatus: "company_approved" },
      trainingComplete: true,
      welcomeCompleted: true,
    });
    assert.equal(resolveAccountStatusKey(facts), "activated");
    assert.equal(computeProgress(facts).completedSteps, 5);
    const items = [
      { id: 1, placement: "dashboard_banner", is_enabled: true, target_role: "freelancer", condition_key: "training_incomplete" },
    ];
    assert.equal(pickBannerItem(items, facts, new Map()), null);
  });

  it("does not execute arbitrary condition keys", () => {
    const facts = buildFreelancerFacts({
      userRow: { first_name: "أ", family_name: "ب", email_verified: true },
      subscription: {},
      trainingComplete: true,
    });
    assert.equal(conditionMatches("process.exit", facts), false);
    assert.equal(conditionMatches("mini_bid_intro", facts), true);
  });
});
