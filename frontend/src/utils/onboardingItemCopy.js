import arFreelancerDashboard from "../locales/ar/freelancerDashboard.json" with { type: "json" };

const SEEDED = arFreelancerDashboard.onboardingItems;
const FIELDS = [
  ["title", "title"],
  ["body", "body"],
  ["ctaLabel", "cta"],
  ["compactBody", "compact"],
];

/**
 * Onboarding items are stored in Arabic only. The texts shipped with the platform are translated through the
 * locale catalog; a text an administrator has edited no longer matches the shipped one and is shown as written.
 */
export function localizeOnboardingItem(item, t, locale) {
  const seeded = item && SEEDED[item.key];
  if (!seeded || locale === "ar") return item;
  const out = { ...item };
  for (const [field, key] of FIELDS) {
    if (seeded[key] && String(item[field] ?? "").trim() === seeded[key]) {
      out[field] = t(`freelancerDashboard.onboardingItems.${item.key}.${key}`);
    }
  }
  return out;
}
