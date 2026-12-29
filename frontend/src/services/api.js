import api, {
  AUTH_REGISTER_TIMEOUT_MS,
  ADMIN_LIST_TIMEOUT_MS,
  ADMIN_LIST_HEAVY_TIMEOUT_MS,
} from "./httpClient";
import { shareInFlight } from "./shareInFlight";
import { localeFromEnFlag, pt } from "../i18n/activeLocale.js";

/**
 * Client-side guard / fallback messages. They were Arabic-only (also on the English UI): Arabic and English keep
 * the Arabic copy, German / Dutch / Romanian get their catalog translation.
 */
const apiClientMessage = (key) => pt(`platformCore.api.${key}`, undefined, localeFromEnFlag(false));

export { default } from "./httpClient";
export {
  TOKEN_KEY,
  AUTH_SESSION_HINT_KEY,
  AUTH_REGISTER_TIMEOUT_MS,
  AUTH_LOGIN_TIMEOUT_MS,
  ADMIN_LIST_TIMEOUT_MS,
  ADMIN_LIST_HEAVY_TIMEOUT_MS,
} from "./httpClient";
export {
  fetchSessionBootstrap,
  resetSessionBootstrap,
  loginRequest,
  registerRequest,
  verifyRegisterOtpRequest,
  meRequest,
  logoutRequest,
} from "./authSessionApi";
export {
  getCurrencyDisplayRequest,
  getPublicFooterSettingsRequest,
  getPublicSitePagesRequest,
  probePublicWebsitePageForNav,
  postPublicPageViewRequest,
} from "./publicChromeApi";
export {
  NOTIFICATIONS_REFRESH_EVENT,
  listMyNotificationsRequest,
  getUnreadNotificationsCountRequest,
  markNotificationReadRequest,
  markAllNotificationsReadRequest,
  deleteNotificationRequest,
  deleteNotificationsBulkRequest,
} from "./notificationsApi";

export const getHealthStatus = async () => {
  const response = await api.get("/health");
  return response.data;
};

export const resendRegisterOtpRequest = async (email) => {
  const { data } = await api.post("/auth/resend-register-otp", { email }, { timeout: AUTH_REGISTER_TIMEOUT_MS });
  return data;
};

export const forgotPasswordRequest = async (email) => {
  const { data } = await api.post("/auth/forgot-password", { email });
  return data;
};

export const verifyForgotPasswordOtpRequest = async (email, otp) => {
  const { data } = await api.post("/auth/verify-forgot-password-otp", { email, otp });
  return data;
};

export const resetPasswordRequest = async (email, resetToken, newPassword) => {
  const { data } = await api.post("/auth/reset-password", { email, resetToken, newPassword });
  return data;
};

/** Forgot-password 401 is a request error only. There is no axios response interceptor that logs the current session out. */

/** Extended profile + dashboard stats + subscription (freelancer). */
export const getProfileMeRequest = async () => {
  const { data } = await api.get("/profile/me");
  return data;
};

export const patchProfileMeRequest = async (patch) => {
  const { data } = await api.patch("/profile/me", patch);
  return data;
};

export const patchProfileNotificationPreferencesRequest = async (prefs) => {
  const { data } = await api.patch("/profile/notification-preferences", prefs);
  return data;
};

export const patchBrowserNotificationsRequest = async ({ status }) => {
  const { data } = await api.patch("/profile/browser-notifications", { status });
  return data;
};

export const postBrowserNotificationTestRequest = async () => {
  const { data } = await api.post("/profile/browser-notifications/test");
  return data;
};

export const patchProfilePasswordRequest = async (payload) => {
  const { data } = await api.patch("/profile/password", payload);
  return data;
};

export const patchProfileAvatarRequest = async (file) => {
  const fd = new FormData();
  fd.append("avatar", file);
  const { data } = await api.patch("/profile/avatar", fd);
  return data;
};

export const deleteProfileAvatarRequest = async () => {
  const { data } = await api.delete("/profile/avatar");
  return data;
};

export const getRoleConversionEligibilityRequest = async () => {
  const { data } = await api.get("/profile/role-conversion");
  return data;
};

export const convertAccountRoleRequest = async ({ currentPassword, confirmation }) => {
  const { data } = await api.post("/profile/role-conversion", { currentPassword, confirmation });
  return data;
};

export const getCategoriesRequest = async () => {
  const { data } = await api.get("/categories");
  return data;
};

/** Marketplace filter tree — one request instead of N+1 sub-subcategory fetches. */
export const getCategoriesTreeRequest = async () => {
  const { data } = await api.get("/categories/tree");
  return data;
};

export const getSubcategoriesRequest = async (categoryId) => {
  const { data } = await api.get(`/categories/${categoryId}/subcategories`);
  return data;
};

export const getSubSubcategoriesRequest = async (subcategoryId) => {
  const { data } = await api.get(`/subcategories/${subcategoryId}/sub-subcategories`);
  return data;
};

export const getCategorySubSubcategoriesRequest = async (categoryId) => {
  const { data } = await api.get(`/categories/${categoryId}/sub-subcategories`);
  return data;
};

// Plans / Subscriptions (RBAC-protected on backend)
export const getPublicGeoRequest = async () => {
  const { data } = await api.get("/public/geo", { timeout: 8000 });
  return data;
};

export const listPublicPlansRequest = async () => {
  const { data } = await api.get("/plans");
  return data;
};

/** Marketplace Membership catalog — one of three Admin-selectable default catalogs. */
export const listPublicMarketplaceMembershipPlansRequest = () =>
  shareInFlight("public:marketplace-membership-plans", async () => (await api.get("/marketplace-membership-plans")).data);

/** Public special-offer package (null when hidden). */
export const getPublicSpecialOfferPackageRequest = async () => {
  const { data } = await api.get("/special-offer-package");
  return data;
};

export const getAdminSpecialOfferPackageRequest = async () => {
  const { data } = await api.get("/super-admin/plans/special-offer");
  return data;
};

export const updateAdminSpecialOfferPackageRequest = async (payload) => {
  const { data } = await api.put("/super-admin/plans/special-offer", payload, { timeout: 30000 });
  return data;
};

export const updateAdminSpecialOfferVisibilityRequest = async (isVisible) => {
  const { data } = await api.patch(
    "/super-admin/plans/special-offer/visibility",
    { isVisible: Boolean(isVisible) },
    { timeout: 30000 },
  );
  return data;
};

export const createAdminSpecialOfferNewVersionRequest = async (payload = {}) => {
  const { data } = await api.post(
    "/super-admin/plans/special-offer/new-version",
    {
      copyFromCurrent: payload.copyFromCurrent !== false,
      makeVisible: Boolean(payload.makeVisible),
    },
    { timeout: 30000 },
  );
  return data;
};

/** Public/read-safe: Super Admin-selected default plan catalog id only. */
export const getPublicDefaultPlanCatalogRequest = async () => {
  const { data } = await api.get("/default-plan-catalog");
  return data;
};

export const getAdminDefaultPlanCatalogRequest = async () => {
  const { data } = await api.get("/super-admin/default-plan-catalog");
  return data;
};

export const updateAdminDefaultPlanCatalogRequest = async (catalog) => {
  const { data } = await api.patch("/super-admin/default-plan-catalog", { catalog });
  return data;
};

/** Public/read-safe: `/plans` hero copy + initial Training/Work section. */
export const getPublicPlansContentRequest = async () => {
  const { data } = await api.get("/public-plans-content");
  return data;
};

export const getAdminPublicPlansContentRequest = async () => {
  const { data } = await api.get("/super-admin/public-plans-content");
  return data;
};

export const updateAdminPublicPlansContentRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/public-plans-content", payload);
  return data;
};

/** Active plans on special plan pages (باقات الصفحات) — existing page-package catalog. */
export const listPublicSpecialPagePlansRequest = async () => {
  const { data } = await api.get("/plan-pages/special-catalog");
  return data;
};

export const listPublicTrainingPackagesRequest = async () => {
  const { data } = await api.get("/public/training-packages");
  return data;
};

export const listAdminTrainingPackagesRequest = async () => {
  const { data } = await api.get("/super-admin/training-packages");
  return data;
};

export const createAdminTrainingPackageRequest = async (payload) => {
  const { data } = await api.post("/super-admin/training-packages", payload, { timeout: 30000 });
  return data;
};

export const updateAdminTrainingPackageRequest = async (code, patch) => {
  const { data } = await api.patch(
    `/super-admin/training-packages/${encodeURIComponent(code)}`,
    patch,
    { timeout: 30000 },
  );
  return data;
};

export const reorderAdminTrainingPackagesRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/training-packages/reorder", payload, { timeout: 30000 });
  return data;
};

export const listAdminMarketplaceMembershipPlansRequest = async ({ includeInactive = true } = {}) => {
  const { data } = await api.get("/super-admin/marketplace-membership-plans", {
    params: { includeInactive },
  });
  return data;
};

export const createMarketplaceMembershipPlanRequest = async (payload) => {
  const { data } = await api.post("/super-admin/marketplace-membership-plans", payload, { timeout: 30000 });
  return data;
};

export const updateMarketplaceMembershipPlanRequest = async (id, patch) => {
  const { data } = await api.patch(`/super-admin/marketplace-membership-plans/${id}`, patch, {
    timeout: 30000,
  });
  return data;
};

/** Marketplace Articles — Phase A2 Level model (applications use Bids). */
export const listAdminMarketplaceArticlesRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_TIMEOUT_MS } = options;
  const { data } = await api.get("/super-admin/marketplace-articles", { params, signal, timeout });
  return data;
};

export const createMarketplaceArticleRequest = async (payload) => {
  const { data } = await api.post("/super-admin/marketplace-articles", payload, { timeout: 30000 });
  return data;
};

export const updateMarketplaceArticleRequest = async (id, patch) => {
  const { data } = await api.patch(`/super-admin/marketplace-articles/${id}`, patch, {
    timeout: 30000,
  });
  return data;
};

/** OZ-Articles-Bildazo-02 — Bildazo leaf categories + package word/ref requirements. */
export const listAdminBildazoCategoriesRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/marketplace-articles/bildazo-categories", {
    params,
    timeout: 30000,
  });
  return data;
};

export const listAdminArticlePackageRequirementsRequest = async () => {
  const { data } = await api.get("/super-admin/marketplace-articles/package-requirements", {
    timeout: 30000,
  });
  return data;
};

export const updateAdminArticlePackageRequirementsRequest = async (payload) => {
  const { data } = await api.put("/super-admin/marketplace-articles/package-requirements", payload, {
    timeout: 30000,
  });
  return data;
};

export const getAdminArticleBildazoPublishPreviewRequest = async (applicationId) => {
  const { data } = await api.get(
    `/super-admin/article-applications/${encodeURIComponent(applicationId)}/bildazo-publish-preview`,
    { timeout: 30000 },
  );
  return data;
};

export const listPublishedMarketplaceArticlesRequest = async (params = {}) => {
  const { data } = await api.get("/marketplace-articles", { params });
  return data;
};

/** Phase A1 — Freelancer Activation Engine (flagged; default off). */
export const getFreelancerActivationTrialRequest = async () => {
  const { data } = await api.get("/freelancer/activation-trial");
  return data;
};

export const activateFreelancerActivationTrialRequest = async () => {
  const { data } = await api.post("/freelancer/activation-trial/activate");
  return data;
};

export const getFreelancerActivationEarnedBalanceRequest = async () => {
  const { data } = await api.get("/freelancer/activation/earned-balance");
  return data;
};

export const getFreelancerActivationConversionRequest = async () => {
  const { data } = await api.get("/freelancer/activation/conversion");
  return data;
};

export const recordFreelancerActivationCtaViewedRequest = async () => {
  const { data } = await api.post("/freelancer/activation/conversion/cta-viewed");
  return data;
};

export const startFreelancerSilverCheckoutRequest = async () => {
  const { data } = await api.post("/freelancer/activation/conversion/start-silver-checkout");
  return data;
};

export const getSuperAdminFreelancerActivationTrialsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/trials", { params });
  return data;
};

export const getSuperAdminFreelancerActivationSettingsRequest = async () => {
  const { data } = await api.get("/super-admin/freelancer-activation/settings");
  return data;
};

export const updateSuperAdminFreelancerActivationSettingsRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/freelancer-activation/settings", payload);
  return data;
};

export const getSuperAdminFreelancerActivationEarnedBalanceRequest = async () => {
  const { data } = await api.get("/super-admin/freelancer-activation/earned-balance");
  return data;
};

/** Phase A7.1/A7.2 — Super Admin Activation Engine KPIs (read-only). */
export const getSuperAdminFreelancerActivationKpisRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/kpis", { params });
  return data;
};

export const getSuperAdminWorkInventoryReserveRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/work-inventory-reserve", {
    params,
  });
  return data;
};

export const getSuperAdminActivationArticleFundRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/article-fund", { params });
  return data;
};

export const depositSuperAdminActivationArticleFundRequest = async (payload) => {
  const { data } = await api.post("/super-admin/freelancer-activation/article-fund/deposit", payload);
  return data;
};

export const withdrawSuperAdminActivationArticleFundRequest = async (payload) => {
  const { data } = await api.post("/super-admin/freelancer-activation/article-fund/withdraw", payload);
  return data;
};

/** Resolve/create the single internal article-operations setup (no multi-campaign UX). */
export const getSuperAdminArticleOperationsSetupRequest = async () => {
  const { data } = await api.get("/super-admin/freelancer-activation/article-operations/setup");
  return data;
};

export const ensureSuperAdminArticleOperationsSetupRequest = async () => {
  const { data } = await api.post("/super-admin/freelancer-activation/article-operations/setup");
  return data;
};

export const listSuperAdminActivationPlanAllocationsRequest = async (campaignId) => {
  if (campaignId == null || campaignId === "") {
    const { data } = await api.get("/super-admin/freelancer-activation/article-operations/plan-allocations");
    return data;
  }
  const { data } = await api.get(
    `/super-admin/freelancer-activation/campaigns/${campaignId}/plan-allocations`,
  );
  return data;
};

export const createSuperAdminActivationPlanAllocationRequest = async (campaignId, payload) => {
  if (campaignId == null || campaignId === "") {
    const { data } = await api.post(
      "/super-admin/freelancer-activation/article-operations/plan-allocations",
      payload,
    );
    return data;
  }
  const { data } = await api.post(
    `/super-admin/freelancer-activation/campaigns/${campaignId}/plan-allocations`,
    payload,
  );
  return data;
};

export const patchSuperAdminActivationPlanAllocationRequest = async (allocationId, payload) => {
  const { data } = await api.patch(
    `/super-admin/freelancer-activation/plan-allocations/${allocationId}`,
    payload,
  );
  return data;
};

export const listSuperAdminActivationArticleInventoryRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/article-inventory", { params });
  return data;
};

export const createSuperAdminActivationArticleInventoryRequest = async (payload) => {
  const { data } = await api.post("/super-admin/freelancer-activation/article-inventory", payload);
  return data;
};

export const patchSuperAdminActivationArticleInventoryRequest = async (id, payload) => {
  const { data } = await api.patch(
    `/super-admin/freelancer-activation/article-inventory/${id}`,
    payload,
  );
  return data;
};

export const releaseSuperAdminActivationArticleInventoryRequest = async (id) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation/article-inventory/${id}/release`,
  );
  return data;
};

/** OZ03: release marketplace_articles draft → published (same row). */
export const releaseMarketplaceArticleDraftRequest = async (id, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/marketplace-articles/${encodeURIComponent(id)}/release`,
    payload,
  );
  return data;
};

export const releaseMarketplaceArticleDraftBatchRequest = async (payload) => {
  const { data } = await api.post("/super-admin/marketplace-articles/release-batch", payload);
  return data;
};

export const previewSuperAdminActivationArticleReleaseRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/article-release/preview", {
    params,
  });
  return data;
};

export const runSuperAdminActivationArticleReleaseRequest = async (payload) => {
  const { data } = await api.post("/super-admin/freelancer-activation/article-release/run", payload);
  return data;
};

export const listSuperAdminActivationArticleReleaseRunsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/article-release/runs", {
    params,
  });
  return data;
};

export const getSuperAdminActivationArticleReleaseRunRequest = async (id) => {
  const { data } = await api.get(
    `/super-admin/freelancer-activation/article-release/runs/${encodeURIComponent(id)}`,
  );
  return data;
};

export const listSuperAdminActivationLiveArticlesRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/freelancer-activation/live-articles", { params });
  return data;
};

export const getSuperAdminActivationLiveArticleRequest = async (articleId) => {
  const { data } = await api.get(
    `/super-admin/freelancer-activation/live-articles/${encodeURIComponent(articleId)}`,
  );
  return data;
};

export const runSuperAdminActivationLiveArticleAutoAssignmentRequest = async (articleId) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation/live-articles/${encodeURIComponent(articleId)}/run-auto-assignment`,
    {},
    { timeout: 30000 },
  );
  return data;
};

export const releaseAnotherSuperAdminActivationLiveArticleRequest = async (articleId, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation/live-articles/${encodeURIComponent(articleId)}/release-another`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const listSuperAdminActivationCampaignsRequest = async () => {
  const { data } = await api.get("/super-admin/freelancer-activation/campaigns");
  return data;
};

export const createSuperAdminActivationCampaignRequest = async (payload) => {
  const { data } = await api.post("/super-admin/freelancer-activation/campaigns", payload);
  return data;
};

export const getSuperAdminActivationCampaignRequest = async (id) => {
  const { data } = await api.get(`/super-admin/freelancer-activation/campaigns/${encodeURIComponent(id)}`);
  return data;
};

export const pauseSuperAdminActivationCampaignRequest = async (id) => {
  const { data } = await api.post(`/super-admin/freelancer-activation/campaigns/${encodeURIComponent(id)}/pause`);
  return data;
};

export const resumeSuperAdminActivationCampaignRequest = async (id) => {
  const { data } = await api.post(`/super-admin/freelancer-activation/campaigns/${encodeURIComponent(id)}/resume`);
  return data;
};

export const emergencyStopSuperAdminActivationCampaignRequest = async (id) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation/campaigns/${encodeURIComponent(id)}/emergency-stop`,
  );
  return data;
};

export const createSuperAdminActivationWaveRequest = async (campaignId, payload) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation/campaigns/${encodeURIComponent(campaignId)}/waves`,
    payload,
  );
  return data;
};

/** Phase 0B — OrderzHouse-side Bildazo writer link (no live Bildazo call). */
export const getFreelancerBildazoAuthorLinkRequest = async () => {
  const { data } = await api.get("/freelancer/bildazo-author-link/me");
  return data;
};

export const submitFreelancerBildazoAuthorLinkRequest = async (payload = {}) => {
  const { data } = await api.post("/freelancer/bildazo-author-link/request", payload, {
    timeout: 30000,
  });
  return data;
};

export const changeFreelancerBildazoAuthorLinkRequest = async (payload = {}) => {
  const { data } = await api.post("/freelancer/bildazo-author-link/change", payload, {
    timeout: 30000,
  });
  return data;
};

/** Phase 0C — Super Admin manual Bildazo author link (no live Bildazo call). */
export const listSuperAdminBildazoAuthorLinksRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/bildazo-author-links", { params });
  return data;
};

export const manualLinkSuperAdminBildazoAuthorRequest = async (id, payload = {}) => {
  const { data } = await api.patch(
    `/super-admin/bildazo-author-links/${encodeURIComponent(id)}/manual-link`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const updateSuperAdminBildazoAuthorLinkStatusRequest = async (id, payload = {}) => {
  const { data } = await api.patch(
    `/super-admin/bildazo-author-links/${encodeURIComponent(id)}/status`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

/** Phase B5 — Freelancer Article applications (no Bid cost displayed until approved). */
export const getFreelancerArticleApplicationContextRequest = async (articleId) => {
  const { data } = await api.get(
    `/freelancer/marketplace-articles/${encodeURIComponent(articleId)}/application`,
  );
  return data;
};

export const submitFreelancerArticleApplicationRequest = async (articleId, payload = {}) => {
  const { data } = await api.post(
    `/freelancer/marketplace-articles/${encodeURIComponent(articleId)}/applications`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const withdrawFreelancerArticleApplicationRequest = async (applicationId) => {
  const { data } = await api.post(
    `/freelancer/article-applications/${encodeURIComponent(applicationId)}/withdraw`,
    {},
    { timeout: 30000 },
  );
  return data;
};

export const submitFreelancerFinalArticleManuscriptRequest = async (applicationId, payload = {}) => {
  const { data } = await api.post(
    `/freelancer/article-applications/${encodeURIComponent(applicationId)}/final-manuscript`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const listAdminArticleApplicationsRequest = async (articleId, params = {}) => {
  const { data } = await api.get(
    `/super-admin/marketplace-articles/${encodeURIComponent(articleId)}/applications`,
    { params },
  );
  return data;
};

export const getAdminArticleAutoAssignmentRequest = async (articleId) => {
  const { data } = await api.get(
    `/super-admin/marketplace-articles/${encodeURIComponent(articleId)}/auto-assignment`,
  );
  return data;
};

export const runAdminArticleAutoAssignmentRequest = async (articleId) => {
  const { data } = await api.post(
    `/super-admin/marketplace-articles/${encodeURIComponent(articleId)}/auto-assignment/run`,
    {},
    { timeout: 30000 },
  );
  return data;
};

export const relistAdminMarketplaceArticleBidCollectionRequest = async (articleId, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/marketplace-articles/${encodeURIComponent(articleId)}/relist-bid-collection`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const selectAdminArticleApplicationRequest = async (applicationId, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/article-applications/${encodeURIComponent(applicationId)}/select`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const rejectAdminArticleApplicationRequest = async (applicationId) => {
  const { data } = await api.post(
    `/super-admin/article-applications/${encodeURIComponent(applicationId)}/reject`,
    {},
    { timeout: 30000 },
  );
  return data;
};

export const finalizeAdminArticleApplicationRequest = async (applicationId) => {
  const { data } = await api.post(
    `/super-admin/article-applications/${encodeURIComponent(applicationId)}/finalize-approval`,
    {},
    { timeout: 30000 },
  );
  return data;
};

export const requestAdminArticleRevisionRequest = async (applicationId, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/article-applications/${encodeURIComponent(applicationId)}/request-revision`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const retryAdminArticleBildazoPublishRequest = async (applicationId) => {
  const { data } = await api.post(
    `/super-admin/article-applications/${encodeURIComponent(applicationId)}/bildazo-publish/retry`,
    {},
    { timeout: 30000 },
  );
  return data;
};

export const retryAdminMarketplaceArticleBildazoPublishRequest = async (articleId) => {
  const { data } = await api.post(
    `/super-admin/marketplace-articles/${encodeURIComponent(articleId)}/bildazo-publish/retry`,
    {},
    { timeout: 30000 },
  );
  return data;
};

export const reorderMarketplaceMembershipPlansRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/marketplace-membership-plans/reorder", payload, {
    timeout: 30000,
  });
  return data;
};

export const deleteMarketplaceMembershipPlanRequest = async (id) => {
  const { data } = await api.delete(`/super-admin/marketplace-membership-plans/${id}`);
  return data;
};

/** Marketplace Economy settings (باقات العمل) — Phase 2 policy only; Super Admin. */
export const getMarketplaceEconomySettingsRequest = async () => {
  const { data } = await api.get("/super-admin/marketplace-economy-settings");
  return data;
};

export const updateMarketplaceEconomySettingsRequest = async (payload) => {
  const { data } = await api.put("/super-admin/marketplace-economy-settings", payload, {
    timeout: 30000,
  });
  return data;
};

/** Marketplace Membership (باقات العمل) — Phase 3 read-only snapshot for Freelancer. */
export const getFreelancerMarketplaceMembershipRequest = async () => {
  const { data } = await api.get("/freelancer/marketplace-membership");
  return data;
};

/** Marketplace STARTER trial start (identity + training required). */
export const startMarketplaceStarterTrialRequest = async () => {
  const { data } = await api.post("/freelancer/marketplace-membership/starter/start-trial", {}, {
    timeout: 30000,
  });
  return data;
};

/** @deprecated Prefer startMarketplaceStarterTrialRequest */
export const activateMarketplaceStarterMembershipRequest = startMarketplaceStarterTrialRequest;

/** Marketplace-M2: start Stripe Checkout for SILVER/PRO/ELITE (does not grant membership). */
export const getMyTrainingPackagesRequest = async () => {
  const { data } = await api.get("/freelancer/training-packages/me");
  return data;
};

export const createTrainingPackageCheckoutRequest = async (packageCode) => {
  const code = typeof packageCode === "string" ? packageCode.trim() : "";
  if (!code) {
    throw new Error("Invalid training package code.");
  }
  const { data } = await api.post(
    "/freelancer/training-packages/checkout",
    { packageCode: code },
    { timeout: 30000 },
  );
  return data;
};

export const cancelTrainingPackageCheckoutRequest = async (sessionId) => {
  const { data } = await api.post("/freelancer/training-packages/checkout/cancel", { sessionId });
  return data;
};

/** Caller's unresolved membership checkouts, reconciled with Stripe server-side (no URLs / session ids). */
export const getMarketplaceMembershipCheckoutAttemptsRequest = () =>
  shareInFlight("freelancer:membership-checkout-attempts", async () =>
    (await api.get("/freelancer/marketplace-membership/checkout-attempts", { timeout: 30000 })).data,
  );

export const createMarketplaceMembershipCheckoutRequest = async (planCode) => {
  const code = typeof planCode === "string" ? planCode.trim() : "";
  if (!code) {
    throw new Error(apiClientMessage("invalidMembershipPlanCode"));
  }
  const { data } = await api.post(
    "/freelancer/marketplace-membership/checkout",
    { planCode: code },
    { timeout: 30000 },
  );
  return data;
};

/** Special offer → existing marketplace membership Stripe checkout (linked plan). */
export const createSpecialOfferCheckoutRequest = async () => {
  const { data } = await api.post("/freelancer/special-offer-package/checkout", {}, { timeout: 30000 });
  return data;
};

/** Bid Credits — Phase B1 active Bids product + B6 packages. */
export const getFreelancerBidCreditsRequest = async () => {
  const { data } = await api.get("/freelancer/bid-credits");
  return data;
};

export const listFreelancerBidCreditPackagesRequest = async () => {
  const { data } = await api.get("/freelancer/bid-credit-packages");
  return data;
};

export const createFreelancerBidCreditPurchaseCheckoutRequest = async (payload) => {
  const { data } = await api.post("/freelancer/bid-credit-purchases/checkout", payload, {
    timeout: 30000,
  });
  return data;
};

export const confirmFreelancerBidCreditPurchaseRequest = async (payload) => {
  const { data } = await api.post("/freelancer/bid-credit-purchases/confirm", payload, {
    timeout: 30000,
  });
  return data;
};

export const listFreelancerBidCreditPurchasesRequest = async (params = {}) => {
  const { data } = await api.get("/freelancer/bid-credit-purchases", { params });
  return data;
};

export const listAdminBidCreditPackagesRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/bid-credit-packages", { params });
  return data;
};

export const listAdminBidCreditPurchasesRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/bid-credit-purchases", { params });
  return data;
};

export const resolveAdminBidCreditPurchaseManualReviewRequest = async (purchaseId, payload) => {
  const { data } = await api.post(
    `/super-admin/bid-credit-purchases/${encodeURIComponent(purchaseId)}/manual-review`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const createAdminBidCreditPackageRequest = async (payload) => {
  const { data } = await api.post("/super-admin/bid-credit-packages", payload, { timeout: 30000 });
  return data;
};

export const updateAdminBidCreditPackageRequest = async (id, patch) => {
  const { data } = await api.patch(`/super-admin/bid-credit-packages/${encodeURIComponent(id)}`, patch, {
    timeout: 30000,
  });
  return data;
};

export const getAdminFreelancerBidCreditsRequest = async (freelancerUserId) => {
  const { data } = await api.get(
    `/super-admin/bid-credits/freelancers/${encodeURIComponent(freelancerUserId)}`,
  );
  return data;
};

export const adminGrantBidCreditsRequest = async (payload) => {
  const { data } = await api.post("/super-admin/bid-credits/grants", payload, { timeout: 30000 });
  return data;
};

/** Super Admin Marketplace Membership inspection (Phase 3 read-only). */
export const listAdminMarketplaceMembershipsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/marketplace-memberships", { params });
  return data;
};

export const getAdminMarketplaceMembershipRequest = async (id) => {
  const { data } = await api.get(`/super-admin/marketplace-memberships/${encodeURIComponent(id)}`);
  return data;
};

export const getPublicPlanPageBySlugRequest = async (slug) => {
  const { data } = await api.get(`/plan-pages/${encodeURIComponent(slug)}`);
  return data;
};

export const listAdminPlanPagesRequest = async () => {
  const { data } = await api.get("/admin/plan-pages");
  return data;
};

export const createPlanPageRequest = async (payload) => {
  const { data } = await api.post("/admin/plan-pages", payload);
  return data;
};

export const updatePlanPageRequest = async (id, patch) => {
  const { data } = await api.patch(`/admin/plan-pages/${id}`, patch);
  return data;
};

export const deletePlanPageRequest = async (id) => {
  const { data } = await api.delete(`/admin/plan-pages/${id}`);
  return data;
};

export const listAdminPlansRequest = async (includeDeleted = false, planPageId = null) => {
  const params = { includeDeleted };
  if (planPageId != null) params.planPageId = planPageId;
  const { data } = await api.get("/admin/plans", { params });
  return data;
};

export const replacePlanFeaturesRequest = async (planId, features) => {
  const { data } = await api.put(`/admin/plans/${planId}/features`, { features });
  return data;
};

export const createPlanRequest = async (payload) => {
  const { data } = await api.post("/admin/plans", payload, { timeout: 30000 });
  return data;
};

export const updatePlanRequest = async (id, patch) => {
  const { data } = await api.patch(`/admin/plans/${id}`, patch, { timeout: 30000 });
  return data;
};

export const deletePlanRequest = async (id) => {
  const { data } = await api.delete(`/admin/plans/${id}`);
  return data;
};

export const archivePlanRequest = async (id) => {
  const { data } = await api.patch(`/admin/plans/${id}/archive`);
  return data;
};

export const assignPlanToFreelancerRequest = async (payload) => {
  const { data } = await api.post("/admin/subscriptions/assign", payload);
  return data;
};

export const listAssignablePlansAdminRequest = async () => {
  const { data } = await api.get("/admin/subscriptions/assignable-plans");
  return data;
};

export const listSubscriptionsRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_TIMEOUT_MS } = options;
  const { data } = await api.get("/admin/subscriptions", { params, signal, timeout });
  return data;
};

export const listActivationQueueRequest = async (params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const query = { ...params };
  if (query.search != null) {
    const trimmed = String(query.search).trim();
    if (trimmed) query.search = trimmed;
    else delete query.search;
  }
  const { data } = await api.get("/admin/subscriptions/activation-queue", {
    params: query,
    signal,
    ...rest,
  });
  return data;
};

/** Single-response Admin Action Center counts (admin + super_admin). */
export const getAdminActionCenterSummaryRequest = async (options = {}) => {
  const { signal, timeout = 15000, ...rest } = options;
  const { data } = await api.get("/admin/action-center/summary", {
    timeout,
    signal,
    ...rest,
  });
  return data;
};

/** Fetches all subscription pages (for admin screens that need the full filtered set). */
export const listAllSubscriptionsRequest = async (filters = {}) => {
  const all = [];
  let page = 1;
  const limit = 100;
  let pagination = null;

  for (;;) {
    const res = await listSubscriptionsRequest({ ...filters, page, limit });
    const batch = res?.data?.subscriptions || [];
    all.push(...batch);
    pagination = res?.data?.pagination || null;
    if (!pagination?.hasNextPage || batch.length === 0) break;
    page += 1;
    if (page > 500) break;
  }

  return {
    success: true,
    data: {
      subscriptions: all,
      pagination: pagination
        ? { ...pagination, page: 1, limit: all.length, total: pagination.total, totalPages: 1 }
        : { page: 1, limit: all.length, total: all.length, totalPages: 1, hasNextPage: false, hasPrevPage: false },
    },
  };
};

export const updateSubscriptionRequest = async (id, patch) => {
  const { data } = await api.patch(`/admin/subscriptions/${id}`, patch);
  return data;
};

/** Super-admin only: read the admin email that receives paid-subscription notifications. */
export const getSubscriptionNotificationEmailRequest = async () => {
  const { data } = await api.get("/admin/subscriptions/notification-email");
  return data;
};

/** Super-admin only: update (or clear) the paid-subscription notification email. */
export const updateSubscriptionNotificationEmailRequest = async (email) => {
  const { data } = await api.put("/admin/subscriptions/notification-email", { email });
  return data;
};

/** Super-admin only: read global subscription activation fee settings. */
export const getSubscriptionActivationFeeSettingsRequest = async () => {
  const { data } = await api.get("/admin/subscriptions/activation-fee-settings");
  return data;
};

/** Super-admin only: update global subscription activation fee settings. */
export const updateSubscriptionActivationFeeSettingsRequest = async (payload) => {
  const { data } = await api.put("/admin/subscriptions/activation-fee-settings", payload);
  return data;
};

export const activateSubscriptionCompanyRequest = async (id, payload = {}) => {
  const body =
    payload && typeof payload === "object" && (payload.overrideReason || payload.kycOverrideReason)
      ? {
          overrideReason: String(payload.overrideReason || payload.kycOverrideReason || "").trim(),
        }
      : {};
  const { data } = await api.patch(`/admin/subscriptions/${id}/company-activate`, body);
  return data;
};

export const getFreelancerEligibilityAdminRequest = async (freelancerUserId) => {
  const { data } = await api.get(`/admin/freelancers/${freelancerUserId}/eligibility`);
  return data;
};

export const getFreelancerCurrentSubscriptionAdminRequest = async (freelancerUserId) => {
  const { data } = await api.get(`/admin/freelancers/${freelancerUserId}/subscription`);
  return data;
};

export const getMyEligibilityRequest = async () => {
  const { data } = await api.get("/freelancer/eligibility");
  return data;
};

export const getMySubscriptionRequest = async () => {
  const { data } = await api.get("/freelancer/subscription");
  return data;
};

/** Freelancer self-service account activation — starts subscription period immediately. */
export const selfActivateFreelancerAccountRequest = async () => {
  const { data } = await api.post("/freelancer/subscription/activate-account");
  return data;
};

/** Phase A11 — Account activation KYC status (not marketplace article activation). */
export const getFreelancerAccountActivationRequest = async () => {
  const { data } = await api.get("/freelancer/account-activation");
  return data;
};

export const submitFreelancerAccountActivationRequest = async ({
  idFront,
  idBack,
  termsAccepted,
  termsVersion,
} = {}) => {
  const fd = new FormData();
  if (idFront) fd.append("idFront", idFront);
  if (idBack) fd.append("idBack", idBack);
  fd.append("termsAccepted", termsAccepted ? "true" : "false");
  if (termsVersion) fd.append("termsVersion", String(termsVersion));
  const { data } = await api.post("/freelancer/account-activation/submit", fd, {
    headers: { "Content-Type": "multipart/form-data" },
    timeout: 120000,
  });
  return data;
};

export const listSuperAdminFreelancerActivationRequestsRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_TIMEOUT_MS } = options;
  const { data } = await api.get("/super-admin/freelancer-activation-requests", {
    params,
    signal,
    timeout,
  });
  return data;
};

export const getSuperAdminFreelancerActivationRequestRequest = async (id) => {
  const { data } = await api.get(
    `/super-admin/freelancer-activation-requests/${encodeURIComponent(id)}`,
  );
  return data;
};

export const approveSuperAdminFreelancerActivationRequestRequest = async (id, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation-requests/${encodeURIComponent(id)}/approve`,
    payload,
  );
  return data;
};

/** Audit-only: records that staff opened the identity print dialog (no document content sent). */
export const recordSuperAdminFreelancerActivationPrintRequest = async (id, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation-requests/${encodeURIComponent(id)}/print-audit`,
    payload,
  );
  return data;
};

/** Identity recapture (reverification) — admin + super_admin; explicit confirmation required. */
export const requestIdentityRecaptureRequest = async (id, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation-requests/${encodeURIComponent(id)}/recapture`,
    { ...payload, channel: "web" },
  );
  return data;
};

/* Approved identities archive export (ZIP of combined A4 JPGs). */
export const getApprovedIdentityExportSummaryRequest = async () => {
  const { data } = await api.get("/super-admin/freelancer-activation-requests/approved-export/summary");
  return data;
};

/** Password re-authentication → single-use, 5-minute download ticket. */
export const createApprovedIdentityExportTicketRequest = async (password) => {
  const { data } = await api.post(
    "/super-admin/freelancer-activation-requests/approved-export/tickets",
    { password, channel: "web" },
    { timeout: 30000 },
  );
  return data;
};

export const getApprovedIdentityExportProgressRequest = async () => {
  const { data } = await api.get("/super-admin/freelancer-activation-requests/approved-export/progress");
  return data;
};

/** Streamed download URL — authenticated only by the opaque single-use ticket. */
export const approvedIdentityExportDownloadUrl = (token) => {
  const base = String(api.defaults.baseURL || "/api").replace(/\/+$/, "");
  return `${base}/super-admin/freelancer-activation-requests/approved-export/download/${encodeURIComponent(token)}`;
};

export const fetchApprovedIdentityCombinedImageBlob = async (id) => {
  const response = await api.get(
    `/super-admin/freelancer-activation-requests/${encodeURIComponent(id)}/combined-image`,
    { params: { channel: "web" }, responseType: "blob", timeout: 90000 },
  );
  return response.data;
};

export const rejectSuperAdminFreelancerActivationRequestRequest = async (id, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/freelancer-activation-requests/${encodeURIComponent(id)}/reject`,
    payload,
  );
  return data;
};

export const fetchSuperAdminFreelancerActivationKycFileBlob = async (id, side, options = {}) => {
  const { signal } = options;
  try {
    const response = await api.get(
      `/super-admin/freelancer-activation-requests/${encodeURIComponent(id)}/files/${encodeURIComponent(side)}`,
      {
        params: { disposition: "inline" },
        responseType: "blob",
        timeout: 60000,
        maxRedirects: 0,
        signal,
      },
    );
    const data = response.data;
    const ct = String(response.headers?.["content-type"] || "").toLowerCase();
    if (data instanceof Blob && ct.includes("application/json")) {
      const text = await data.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      const err = new Error(json?.message || apiClientMessage("identityImageUnavailable"));
      err.response = { status: response.status, data: json || { message: err.message } };
      throw err;
    }
    return data;
  } catch (err) {
    if (err?.code === "ERR_CANCELED" || err?.name === "CanceledError" || err?.name === "AbortError") {
      throw err;
    }
    const blob = err?.response?.data;
    if (blob instanceof Blob) {
      try {
        const text = await blob.text();
        const json = JSON.parse(text);
        const wrapped = new Error(json?.message || apiClientMessage("identityImageUnavailable"));
        wrapped.response = { status: err.response?.status, data: json };
        throw wrapped;
      } catch (parseErr) {
        if (parseErr?.response) throw parseErr;
      }
    }
    throw err;
  }
};

/** Freelancer control-center dashboard: single aggregated summary (Phase 2). */
export const getFreelancerDashboardSummaryRequest = async () => {
  const { data } = await api.get("/freelancer/dashboard-summary", { timeout: 20000 });
  return data;
};

/** Server-side readiness projection. 404 while the guided overview is off. */
export const getFreelancerReadinessRequest = async () => {
  const { data } = await api.get("/freelancer/readiness", { timeout: 20000 });
  return data;
};

/** Starts or resumes StudyzHouse account linking, only after the freelancer agreed. */
export const startTrainingLinkRequest = async ({ restart = false } = {}) => {
  const { data } = await api.post("/freelancer/training/link", { consent: true, restart }, { timeout: 30000 });
  return data;
};

/** Reads the link and the latest training state from StudyzHouse again. */
export const refreshTrainingLinkRequest = async () => {
  const { data } = await api.post("/freelancer/training/link/refresh", {}, { timeout: 30000 });
  return data;
};

export const confirmTrainingLinkRequest = async ({ candidateId, confirmationCode, currentPassword }) => {
  const { data } = await api.post(
    "/freelancer/training/link/confirm",
    { candidateId, confirmationCode, currentPassword, consent: true },
    { timeout: 40000 },
  );
  return data;
};

export const getOnboardingMyCurrentRequest = async () => {
  const { data } = await api.get("/onboarding/my-current", { timeout: 12000 });
  return data;
};

export const getOnboardingGettingStartedRequest = async () => {
  const { data } = await api.get("/onboarding/getting-started", { timeout: 12000 });
  return data;
};

export const postOnboardingEventRequest = async (payload) => {
  const { data } = await api.post("/onboarding/events", payload);
  return data;
};

export const adminListOnboardingItemsRequest = async () => {
  const { data } = await api.get("/admin/onboarding/items");
  return data;
};

export const adminCreateOnboardingItemRequest = async (payload) => {
  const { data } = await api.post("/admin/onboarding/items", payload);
  return data;
};

export const adminUpdateOnboardingItemRequest = async (id, payload) => {
  const { data } = await api.patch(`/admin/onboarding/items/${id}`, payload);
  return data;
};

export const adminEnableOnboardingItemRequest = async (id) => {
  const { data } = await api.post(`/admin/onboarding/items/${id}/enable`);
  return data;
};

export const adminDisableOnboardingItemRequest = async (id) => {
  const { data } = await api.post(`/admin/onboarding/items/${id}/disable`);
  return data;
};

/** Lightweight courses sidebar badge — avoids full dashboard-summary on every page. */
export const getFreelancerCoursesFocusRequest = async () => {
  const { data } = await api.get("/freelancer/courses-focus", { timeout: 15000 });
  return data;
};

export const createFreelancerSubscriptionCheckoutRequest = async (planId) => {
  const id = Number(planId);
  if (!Number.isInteger(id) || id < 1) {
    throw new Error(apiClientMessage("invalidPlanId"));
  }
  const { data } = await api.post("/freelancer/subscriptions/checkout", { planId: id });
  return data;
};

/** Server-side confirm after Stripe redirect (webhook is still source of truth; this picks up if webhook lags or local dev). */
export const confirmFreelancerSubscriptionCheckoutRequest = async (sessionId) => {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid || sid.length > 255) {
    throw new Error(apiClientMessage("invalidCheckoutSessionId"));
  }
  const { data } = await api.post("/freelancer/subscriptions/confirm-checkout", { sessionId: sid });
  return data;
};

/** Server verifies Stripe session is unpaid freelancer checkout before creating a persistent notification. */
export const notifyFreelancerSubscriptionCheckoutCancelledRequest = async (sessionId) => {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid || sid.length > 255) {
    throw new Error(apiClientMessage("invalidCheckoutSessionId"));
  }
  const { data } = await api.post("/freelancer/subscriptions/checkout-cancel-notify", { sessionId: sid });
  return data;
};

export const listMyAssignedOrdersRequest = async (params = {}) => {
  const { data } = await api.get("/freelancer/my-orders", { params });
  return data;
};

export const getMyAssignedOrderByIdRequest = async (orderId) => {
  const { data } = await api.get(`/freelancer/my-orders/${orderId}`);
  return data;
};

// Orders (internal admin-created pool)
export const listPoolOrdersRequest = async (params = {}, options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/orders/pool", {
    params,
    timeout: 30000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getPoolOrderByIdRequest = async (orderId, options = {}) => {
  const { data } = await api.get(`/orders/pool/${orderId}`, { timeout: 30000, ...options });
  return data;
};

export const takePoolOrderRequest = async (orderId) => {
  const { data } = await api.post(`/orders/pool/${orderId}/take`);
  return data;
};

export const listClientMyOrdersRequest = async (params = {}) => {
  const { data } = await api.get("/client/orders", { params, timeout: 45000 });
  return data;
};

/** Client-owned order + submission timeline (GET). */
export const getClientOrderByIdRequest = async (orderId) => {
  const { data } = await api.get(`/client/orders/${orderId}`, { timeout: 45000 });
  return data;
};

export const getClientOrderReviewStatusRequest = async (orderId) => {
  const { data } = await api.get(`/client/orders/${orderId}/review`);
  return data;
};

export const submitClientOrderReviewRequest = async (orderId, payload) => {
  const { data } = await api.post(`/client/orders/${orderId}/review`, payload);
  return data;
};

export const updateClientOrderReviewRequest = async (orderId, payload) => {
  const { data } = await api.patch(`/client/orders/${orderId}/review`, payload);
  return data;
};

export const listFreelancerReviewsRequest = async (params = {}) => {
  const { data } = await api.get("/freelancer/reviews", { params });
  return data;
};

export const getFreelancerReviewsSummaryRequest = async () => {
  const { data } = await api.get("/freelancer/reviews/summary");
  return data;
};

export const listClientOrderClaimsRequest = async (orderId) => {
  const { data } = await api.get(`/client/orders/${orderId}/claims`);
  return data;
};

export const approveClientOrderClaimRequest = async (orderId, claimId) => {
  const { data } = await api.post(`/client/orders/${orderId}/claims/approve`, { claimId });
  return data;
};

export const rejectClientOrderClaimRequest = async (orderId, claimId) => {
  const { data } = await api.post(`/client/orders/${orderId}/claims/reject`, { claimId });
  return data;
};

export const listClientOrderBidsRequest = async (orderId) => {
  const { data } = await api.get(`/client/orders/${orderId}/bids`);
  return data;
};

export const acceptClientOrderBidRequest = async (orderId, bidId) => {
  const { data } = await api.post(`/client/orders/${orderId}/bids/accept`, { bidId });
  return data;
};

export const selectClientOrderBidRequest = async (orderId, bidId) => {
  const { data } = await api.post(`/client/orders/${orderId}/bids/${bidId}/select`);
  return data;
};

export const confirmClientOrderBidPaidRequest = async (orderId, bidId) => {
  const { data } = await api.post(`/client/orders/${orderId}/bids/${bidId}/confirm-paid`);
  return data;
};

export const rejectClientOrderBidRequest = async (orderId, bidId) => {
  const { data } = await api.post(`/client/orders/${orderId}/bids/reject`, { bidId });
  return data;
};

export const createClientOrderRequest = async (payload) => {
  const isFormData = typeof FormData !== "undefined" && payload instanceof FormData;
  const { data } = await api.post("/client/orders", payload, {
    timeout: isFormData ? 120000 : 10000,
  });
  return data;
};

export const createClientFixedOrderCheckoutRequest = async (orderId) => {
  const { data } = await api.post(`/client/orders/${orderId}/pay-checkout`);
  return data;
};

export const confirmClientFixedOrderPaidRequest = async (orderId) => {
  const { data } = await api.post(`/client/orders/${orderId}/pay-confirm`);
  return data;
};

export const cancelClientFixedOrderPaymentRequest = async (orderId) => {
  const { data } = await api.post(`/client/orders/${orderId}/pay-cancel`);
  return data;
};

export const submitPoolOrderBidRequest = async (orderId, payload) => {
  const { data } = await api.post(`/orders/pool/${orderId}/bids`, payload);
  return data;
};

/** Phase B4 — upgrade an existing normal application to Priority Boost. */
export const upgradePoolOrderBidPriorityRequest = async (orderId) => {
  const { data } = await api.post(`/orders/pool/${orderId}/bids/priority-boost`);
  return data;
};

/** Phase B2 — normal application Bid Credit quote (cost = 1 Bid). */
export const getPoolOrderNormalApplicationBidQuoteRequest = async (orderId) => {
  const { data } = await api.get(`/orders/pool/${orderId}/normal-application-bid-quote`);
  return data;
};

// Admin — الطلبات التجريبية (Training / fake orders)
const TRAINING_ORDERS_API_TIMEOUT_MS = 30000;

export const adminGetTrainingOrdersAutomationHealthRequest = async () => {
  const { data } = await api.get("/admin/training-orders/automation/health", {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminGetTrainingOrdersReadinessRequest = async () => {
  const { data } = await api.get("/admin/training-orders/health/readiness", {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListTrainingVisibleOrdersRequest = async (params = {}) => {
  const { data } = await api.get("/admin/training-orders/visible-orders", {
    params,
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminRunTrainingOrdersAutomationTickRequest = async () => {
  const { data } = await api.post("/admin/training-orders/automation/tick", {}, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminGetTrainingOrdersSettingsRequest = async () => {
  const { data } = await api.get("/admin/training-orders/settings", {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminPatchTrainingOrdersSettingsRequest = async (payload) => {
  const { data } = await api.patch("/admin/training-orders/settings", payload, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListTrainingTemplatesRequest = async (params = {}) => {
  const { data } = await api.get("/admin/training-orders/templates", {
    params,
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminGetTrainingFakeOrdersCountRequest = async () => {
  const { data } = await api.get("/admin/training-orders/fake-orders/count", {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListTrainingFakeOrdersRequest = async (params = {}) => {
  const { data } = await api.get("/admin/training-orders/fake-orders", {
    params,
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminGetTrainingFakeOrderRequest = async (id) => {
  const { data } = await api.get(`/admin/training-orders/fake-orders/${id}`, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminCreateTrainingFakeOrderRequest = async (payload) => {
  const { data } = await api.post("/admin/training-orders/fake-orders", payload, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminPatchTrainingFakeOrderRequest = async (id, payload) => {
  const { data } = await api.patch(`/admin/training-orders/fake-orders/${id}`, payload, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminHideTrainingFakeOrderFromRoundRequest = async (id) => {
  const { data } = await api.patch(`/admin/training-orders/fake-orders/${id}/hide-current-round`, {}, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminDeleteTrainingFakeOrderRequest = async (id) => {
  const { data } = await api.delete(`/admin/training-orders/fake-orders/${id}`, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

/** @deprecated Legacy template read — admin pool UI uses fake-orders, not templates. */
export const adminGetTrainingTemplateRequest = async (id) => {
  const { data } = await api.get(`/admin/training-orders/templates/${id}`, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

/** Blocked — admin manual orders must use adminCreateTrainingFakeOrderRequest (fake_orders). */
export const adminCreateTrainingTemplateRequest = async () => {
  throw new Error(
    "Template creation from the admin UI is disabled. Use adminCreateTrainingFakeOrderRequest (POST /admin/training-orders/fake-orders).",
  );
};

/** Blocked — admin pool edits use adminPatchTrainingFakeOrderRequest. */
export const adminPatchTrainingTemplateRequest = async () => {
  throw new Error(
    "Template updates from the admin UI are disabled. Use adminPatchTrainingFakeOrderRequest.",
  );
};

/** Blocked — admin pool deletes use adminDeleteTrainingFakeOrderRequest. */
export const adminDeleteTrainingTemplateRequest = async () => {
  throw new Error(
    "Template deletion from the admin UI is disabled. Use adminDeleteTrainingFakeOrderRequest.",
  );
};

export const adminListTrainingRoundsRequest = async (params = {}) => {
  const { data } = await api.get("/admin/training-orders/rounds", {
    params,
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminStartTrainingRoundRequest = async () => {
  const { data } = await api.post("/admin/training-orders/rounds/start", {}, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminCancelTrainingRoundRequest = async (id) => {
  const { data } = await api.post(`/admin/training-orders/rounds/${id}/cancel`, {}, {
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListTrainingApplicationsRequest = async (params = {}) => {
  const { data } = await api.get("/admin/training-orders/applications", {
    params,
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListTrainingApplicationsSummaryRequest = async (params = {}) => {
  const { data } = await api.get("/admin/training-orders/applications/summary", {
    params,
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListTrainingApplicationsByFakeOrderRequest = async (fakeOrderId, { page = 1, limit = 5 } = {}) => {
  const { data } = await api.get(`/admin/training-orders/fake-orders/${fakeOrderId}/applications`, {
    params: { page, limit },
    timeout: TRAINING_ORDERS_API_TIMEOUT_MS,
  });
  return data;
};

// Institutions + Institutional Order Storage
/** Institutions admin reads — remote DB latency; keep above default 10s after query fixes. */
const INSTITUTIONS_ADMIN_READ_TIMEOUT_MS = 20000;

export const adminListInstitutionsRequest = async (params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get("/admin/institutions", {
    params,
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminCreateInstitutionRequest = async (payload) => {
  const { data } = await api.post("/admin/institutions", payload, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

/** In-flight dedupe for institution detail bundle (Strict Mode remount / rapid remount). */
const institutionBundleInflight = new Map();

export const adminGetInstitutionRequest = async (id, options = {}) => {
  const { signal, bundle, membersPage, storagesPage, membersLimit, storagesLimit, ...rest } = options;
  const params = bundle
    ? {
        bundle: 1,
        membersPage,
        storagesPage,
        membersLimit,
        storagesLimit,
      }
    : undefined;

  if (bundle) {
    const key = `${id}:${membersPage || 1}:${storagesPage || 1}:${membersLimit || 20}:${storagesLimit || 20}`;
    const existing = institutionBundleInflight.get(key);
    if (existing) {
      // Share the same network call; still honor abort for this consumer's state updates.
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          const err = new Error("canceled");
          err.code = "ERR_CANCELED";
          err.name = "CanceledError";
          reject(err);
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        existing.then(
          (data) => {
            signal?.removeEventListener("abort", onAbort);
            if (signal?.aborted) onAbort();
            else resolve(data);
          },
          (err) => {
            signal?.removeEventListener("abort", onAbort);
            if (signal?.aborted) onAbort();
            else reject(err);
          },
        );
      });
    }
    const promise = api
      .get(`/admin/institutions/${id}`, {
        params,
        timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
        ...rest,
      })
      .then((res) => res.data)
      .finally(() => {
        if (institutionBundleInflight.get(key) === promise) institutionBundleInflight.delete(key);
      });
    institutionBundleInflight.set(key, promise);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const err = new Error("canceled");
        err.code = "ERR_CANCELED";
        err.name = "CanceledError";
        reject(err);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (data) => {
          signal?.removeEventListener("abort", onAbort);
          if (signal?.aborted) onAbort();
          else resolve(data);
        },
        (err) => {
          signal?.removeEventListener("abort", onAbort);
          if (signal?.aborted) onAbort();
          else reject(err);
        },
      );
    });
  }

  const { data } = await api.get(`/admin/institutions/${id}`, {
    params,
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminPatchInstitutionRequest = async (id, payload) => {
  const { data } = await api.patch(`/admin/institutions/${id}`, payload, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminDeleteInstitutionRequest = async (id) => {
  const { data } = await api.delete(`/admin/institutions/${id}`, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminGetInstitutionStatisticsRequest = async (id, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(`/admin/institutions/${id}/statistics`, {
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminFreezeInstitutionRequest = async (id, payload = {}) => {
  const { data } = await api.post(`/admin/institutions/${id}/freeze`, payload, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminUnfreezeInstitutionRequest = async (id, payload = {}) => {
  const { data } = await api.post(`/admin/institutions/${id}/unfreeze`, payload, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminGetInstitutionDeactivationImpactRequest = async (id, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(`/admin/institutions/${id}/deactivation-impact`, {
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminListInstitutionStoragesRequest = async (id, params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(`/admin/institutions/${id}/storages`, {
    params,
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminListInstitutionMembersRequest = async (id, params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(`/admin/institutions/${id}/members`, {
    params,
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminAddInstitutionMemberRequest = async (id, payload) => {
  const { data } = await api.post(`/admin/institutions/${id}/members`, payload, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminRemoveInstitutionMemberRequest = async (id, userId) => {
  const { data } = await api.delete(`/admin/institutions/${id}/members/${userId}`, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminUpdateInstitutionMemberRequest = async (id, userId, payload) => {
  const { data } = await api.patch(`/admin/institutions/${id}/members/${userId}`, payload, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminListInstitutionOrdersRequest = async (id, params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(`/admin/institutions/${id}/orders`, {
    params: {
      page: params.page,
      limit: params.limit,
      q: params.q,
      workType: params.workType ?? params.type,
    },
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminCreateInstitutionWorkRequest = async (institutionId, formDataOrPayload) => {
  const isFormData =
    typeof FormData !== "undefined" && formDataOrPayload instanceof FormData;
  if (isFormData) {
    if (!formDataOrPayload.has("workType")) {
      formDataOrPayload.append("workType", "order");
    }
    const { data } = await api.post(`/admin/institutions/${institutionId}/work`, formDataOrPayload, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 120000,
    });
    return data;
  }
  const payload = {
    workType: "article",
    publish: true,
    ...(formDataOrPayload && typeof formDataOrPayload === "object" ? formDataOrPayload : {}),
  };
  const { data } = await api.post(`/admin/institutions/${institutionId}/work`, payload, {
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
  });
  return data;
};

export const adminGetInstitutionWorkRequest = async (institutionId, workType, workId, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(
    `/admin/institutions/${institutionId}/work/${encodeURIComponent(workType)}/${encodeURIComponent(workId)}`,
    {
      signal,
      timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
      ...rest,
    },
  );
  return data;
};

export const adminAcceptInstitutionWorkApplicantRequest = async (
  institutionId,
  workType,
  workId,
  applicantId,
  payload = {},
) => {
  const { data } = await api.post(
    `/admin/institutions/${institutionId}/work/${encodeURIComponent(workType)}/${encodeURIComponent(workId)}/applicants/${encodeURIComponent(applicantId)}/accept`,
    payload,
    { timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS },
  );
  return data;
};

export const adminRejectInstitutionWorkApplicantRequest = async (
  institutionId,
  workType,
  workId,
  applicantId,
  payload = {},
) => {
  const { data } = await api.post(
    `/admin/institutions/${institutionId}/work/${encodeURIComponent(workType)}/${encodeURIComponent(workId)}/applicants/${encodeURIComponent(applicantId)}/reject`,
    payload,
    { timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS },
  );
  return data;
};

export const adminApproveInstitutionWorkDeliveryRequest = async (
  institutionId,
  workType,
  workId,
  payload = {},
) => {
  const { data } = await api.post(
    `/admin/institutions/${institutionId}/work/${encodeURIComponent(workType)}/${encodeURIComponent(workId)}/delivery/approve`,
    payload,
    { timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS },
  );
  return data;
};

export const adminRequestInstitutionWorkRevisionRequest = async (
  institutionId,
  workType,
  workId,
  note,
  files = [],
  extra = {},
) => {
  const hasFiles = Array.isArray(files) && files.length > 0;
  let body;
  if (hasFiles) {
    body = new FormData();
    body.append("note", note || "");
    for (const f of files) body.append("files", f);
    Object.entries(extra || {}).forEach(([key, value]) => {
      if (value != null && value !== "") body.append(key, String(value));
    });
  } else {
    body = { note: note || "", ...extra };
  }
  const { data } = await api.post(
    `/admin/institutions/${institutionId}/work/${encodeURIComponent(workType)}/${encodeURIComponent(workId)}/delivery/revision`,
    body,
    {
      headers: hasFiles ? { "Content-Type": "multipart/form-data" } : undefined,
      timeout: hasFiles ? 120000 : INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    },
  );
  return data;
};

export const adminSearchUsersForInstitutionRequest = async (params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get("/admin/institutions/users/search", {
    params,
    signal,
    timeout: INSTITUTIONS_ADMIN_READ_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

/** Institutional storage list/detail can hit remote DB latency; keep above default 10s but rely on query fixes. */
const INSTITUTIONAL_STORAGE_API_TIMEOUT_MS = 20000;

export const adminListInstitutionalStoragesRequest = async (params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get("/admin/institutional-order-storage", {
    params,
    signal,
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminCreateInstitutionalStorageRequest = async (payload) => {
  const { data } = await api.post("/admin/institutional-order-storage", payload, {
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
  });
  return data;
};

export const adminGetInstitutionalStorageRequest = async (storageId, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(`/admin/institutional-order-storage/${storageId}`, {
    signal,
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminPatchInstitutionalStorageRequest = async (storageId, payload) => {
  const { data } = await api.patch(`/admin/institutional-order-storage/${storageId}`, payload, {
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListInstitutionalStorageOrdersRequest = async (storageId, params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get(`/admin/institutional-order-storage/${storageId}/orders`, {
    params,
    signal,
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminCreateInstitutionalStorageOrderRequest = async (storageId, formData) => {
  const { data } = await api.post(`/admin/institutional-order-storage/${storageId}/orders`, formData, {
    headers: { "Content-Type": "multipart/form-data" },
    timeout: 120000,
  });
  return data;
};

export const adminSubmitInstitutionalOrderRequest = async (orderId) => {
  const { data } = await api.post(`/admin/institutional-order-storage/orders/${orderId}/submit`, {}, {
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
  });
  return data;
};

export const adminApproveInstitutionalOrderRequest = async (orderId, payload = {}) => {
  const { data } = await api.post(`/admin/institutional-order-storage/orders/${orderId}/approve`, payload, {
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
  });
  return data;
};

export const adminTransferInstitutionalOrderRequest = async (orderId, payload = {}) => {
  const { data } = await api.post(
    `/admin/institutional-order-storage/orders/${orderId}/transfer-to-training`,
    payload,
    { timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS },
  );
  return data;
};

export const adminArchiveInstitutionalOrderRequest = async (orderId, payload = {}) => {
  const { data } = await api.post(`/admin/institutional-order-storage/orders/${orderId}/archive`, payload, {
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
  });
  return data;
};

export const adminDeleteInstitutionalOrderRequest = async (orderId) => {
  const { data } = await api.delete(`/admin/institutional-order-storage/orders/${orderId}`, {
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
  });
  return data;
};

export const adminListInstitutionalPendingApprovalsRequest = async (params = {}, options = {}) => {
  const { signal, ...rest } = options;
  const { data } = await api.get("/admin/institutional-order-storage/pending-approvals", {
    params,
    signal,
    timeout: INSTITUTIONAL_STORAGE_API_TIMEOUT_MS,
    ...rest,
  });
  return data;
};

export const adminGetInstitutionalScheduleRequest = async (storageId) => {
  const { data } = await api.get(`/admin/institutional-order-storage/${storageId}/schedule`);
  return data;
};

export const adminGenerateInstitutionalScheduleRequest = async (storageId, payload = {}) => {
  const { data } = await api.post(
    `/admin/institutional-order-storage/${storageId}/schedule/generate`,
    payload,
  );
  return data;
};

export const adminRetryInstitutionalBatchRequest = async (batchId) => {
  const { data } = await api.post(`/admin/institutional-order-storage/batches/${batchId}/retry`, {});
  return data;
};

export const adminTransitionInstitutionalStorageStatusRequest = async (storageId, payload) => {
  const { data } = await api.post(`/admin/institutional-order-storage/${storageId}/status`, payload);
  return data;
};

export const adminListInstitutionalBatchOrdersRequest = async (batchId) => {
  const { data } = await api.get(`/admin/institutional-order-storage/batches/${batchId}/orders`);
  return data;
};

export const adminUpdateInstitutionalBatchRequest = async (batchId, payload) => {
  const { data } = await api.patch(`/admin/institutional-order-storage/batches/${batchId}`, payload);
  return data;
};

export const adminCancelInstitutionalBatchRequest = async (batchId) => {
  const { data } = await api.post(`/admin/institutional-order-storage/batches/${batchId}/cancel`, {});
  return data;
};

export const adminRemoveInstitutionalOrderFromBatchRequest = async (batchId, orderId) => {
  const { data } = await api.delete(`/admin/institutional-order-storage/batches/${batchId}/orders/${orderId}`);
  return data;
};

export const adminMoveInstitutionalOrderToBatchRequest = async (orderId, payload) => {
  const { data } = await api.post(`/admin/institutional-order-storage/orders/${orderId}/move-to-batch`, payload);
  return data;
};

export const adminListInstitutionalReleaseLogsRequest = async (storageId, params = {}) => {
  const { data } = await api.get(`/admin/institutional-order-storage/${storageId}/release-logs`, { params });
  return data;
};

export const adminGetInstitutionalSchedulerHealthRequest = async () => {
  const { data } = await api.get("/admin/institutional-order-storage/scheduler/health");
  return data;
};

export const getInstitutionMembershipRequest = () =>
  shareInFlight("institution:membership", async () => (await api.get("/institution/membership")).data);

export const getInstitutionPoolOrdersRequest = async (params = {}) => {
  const { data } = await api.get("/institution/orders/pool", { params });
  return data;
};

// Admin/Super Admin internal order creation
export const adminListInternalOrdersRequest = async (params = {}) => {
  // Avoid 304 with empty body in browsers (would clear the list on the client).
  const { data } = await api.get("/admin/orders", {
    params: { ...params, _ts: Date.now() },
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
    timeout: 60000,
  });
  return data;
};

export const adminOrderFollowUpRequest = async (params = {}) => {
  const { data } = await api.get("/admin/orders/follow-up", { params, timeout: 60000 });
  return data;
};

export const adminGetInternalOrderRequest = async (orderId) => {
  const { data } = await api.get(`/admin/orders/${orderId}`, {
    params: { _ts: Date.now() },
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
  });
  return data;
};

export const adminCreateInternalOrderRequest = async (formData) => {
  // Same upload budget as client order creation: up to 5 files / 5 MB must not hit the 10 s default.
  const { data } = await api.post("/admin/orders", formData, {
    headers: { "Content-Type": "multipart/form-data" },
    timeout: 120000,
  });
  return data;
};

export const adminSearchFreelancersRequest = async (params = {}) => {
  const { data } = await api.get("/admin/freelancers", { params });
  return data;
};

/** Admin/super_admin only: freelancers for internal order assignment (`GET /api/admin/freelancers`). */
export const getAdminFreelancersForAssignment = async ({
  search = "",
  limit = 50,
  status = "all",
  eligibleOnly = false,
} = {}) => {
  const { data } = await api.get("/admin/freelancers", {
    params: {
      search: String(search || "").trim() || undefined,
      limit,
      status,
      eligibleOnly: eligibleOnly ? true : undefined,
    },
  });
  return data;
};

export const adminListOrderClaimsRequest = async (orderId) => {
  const { data } = await api.get(`/admin/orders/${orderId}/claims`, { timeout: 30000 });
  return data;
};

/** Internal priced-bidding orders: list bids (admin/super_admin only). */
export const adminListInternalOrderBidsRequest = async (orderId) => {
  const { data } = await api.get(`/admin/orders/${orderId}/bids`, { timeout: 30000 });
  return data;
};

/** Award winning bid on internal priced-bidding pool job without Stripe. */
export const adminApproveInternalPricedBidRequest = async (orderId, bidId) => {
  const { data } = await api.post(`/admin/orders/${orderId}/bids/${bidId}/approve`);
  return data;
};

export const adminGetFreelancerRegistrationRequest = async (userId) => {
  const { data } = await api.get(`/admin/freelancers/${userId}/registration`);
  return data;
};

export const adminAcceptTakenOrderRequest = async (orderId, payload = {}) => {
  // Pool approval flow: backend requires { claimId }
  const { data } = await api.patch(`/admin/orders/${orderId}/accept`, payload);
  return data;
};

export const approveAdminInternalOrderDeliveryRequest = async (orderId) => {
  const { data } = await api.post(`/admin/orders/${orderId}/delivery/approve`);
  return data;
};

export const requestAdminInternalOrderRevisionRequest = async (orderId, note, files = []) => {
  const hasFiles = Array.isArray(files) && files.length > 0;
  const payload = hasFiles ? new FormData() : { note };
  if (hasFiles) {
    payload.append("note", note || "");
    for (const f of files) payload.append("files", f);
  }
  const { data } = await api.post(`/admin/orders/${orderId}/delivery/revision`, payload, {
    headers: hasFiles ? { "Content-Type": "multipart/form-data" } : undefined,
    timeout: hasFiles ? 120000 : 10000,
  });
  return data;
};

export const approveClientOrderDeliveryRequest = async (orderId) => {
  const { data } = await api.post(`/client/orders/${orderId}/delivery/approve`);
  return data;
};

export const requestClientOrderRevisionRequest = async (orderId, note, files = []) => {
  const hasFiles = Array.isArray(files) && files.length > 0;
  const payload = hasFiles ? new FormData() : { note };
  if (hasFiles) {
    payload.append("note", note || "");
    for (const f of files) payload.append("files", f);
  }
  const { data } = await api.post(`/client/orders/${orderId}/delivery/revision`, payload, {
    headers: hasFiles ? { "Content-Type": "multipart/form-data" } : undefined,
    timeout: hasFiles ? 120000 : 10000,
  });
  return data;
};

export const submitFreelancerOrderDeliveryRequest = async (orderId, formData) => {
  const { data } = await api.post(`/freelancer/my-orders/${orderId}/delivery`, formData, {
    headers: { "Content-Type": "multipart/form-data" },
    timeout: 120000,
  });
  return data;
};

function triggerBlobDownload(blob, fileName) {
  const name = String(fileName || "file").trim() || "file";
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking synchronously can cancel the download in some browsers.
  scheduleBlobUrlRevoke(url, 30000);
}

function scheduleBlobUrlRevoke(url, ms = 120000) {
  window.setTimeout(() => {
    try {
      window.URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }, ms);
}

/** Open a tab synchronously on user click (before await) to avoid popup blockers. */
export function openPdfPreviewTab(label = apiClientMessage("openingFile")) {
  try {
    const w = window.open("about:blank", "_blank");
    if (w) {
      try {
        w.document.title = label;
        const p = w.document.createElement("p");
        p.setAttribute("style", "font-family:system-ui,sans-serif;padding:2rem;text-align:center");
        p.textContent = label;
        w.document.body.appendChild(p);
      } catch {
        /* ignore */
      }
    }
    return w;
  } catch {
    return null;
  }
}

function toPdfBlob(data) {
  if (data instanceof Blob) {
    return data.type === "application/pdf" ? data : new Blob([data], { type: "application/pdf" });
  }
  return new Blob([data], { type: "application/pdf" });
}

/** Show PDF in previewWindow; if unavailable, download instead (no popup error). */
function showPdfBlobInTab(previewWindow, blob, fileName) {
  const pdfBlob = toPdfBlob(blob);
  const url = window.URL.createObjectURL(pdfBlob);
  if (previewWindow && !previewWindow.closed) {
    previewWindow.location.href = url;
    scheduleBlobUrlRevoke(url);
    return;
  }
  window.URL.revokeObjectURL(url);
  triggerBlobDownload(pdfBlob, fileName);
}

function orderFileDownloadPath(orderId, fileId, scope) {
  const oid = encodeURIComponent(String(orderId));
  const fid = encodeURIComponent(String(fileId));
  if (scope === "client") return `/client/orders/${oid}/files/${fid}/download`;
  if (scope === "freelancer") return `/freelancer/my-orders/${oid}/files/${fid}/download`;
  if (scope === "admin") return `/admin/orders/${oid}/files/${fid}/download`;
  throw new Error("Invalid order file scope.");
}

/** Types the browser may render inline; everything else (DOCX, ZIP, …) is downloaded. */
const ORDER_FILE_INLINE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);

/**
 * Blob responses hide the JSON error body: expose its `code` (FILE_NOT_FOUND, STORAGE_UNAVAILABLE, …)
 * as `err.fileErrorCode` and clear the message, so callers map status/code to localized copy
 * (never a raw "Network Error" or an Arabic server string in the English UI).
 */
async function attachBlobErrorMessage(err) {
  const data = err?.response?.data;
  const st = Number(err?.response?.status || 0);
  if (data instanceof Blob && st >= 400) {
    try {
      const j = JSON.parse(await data.text());
      if (j?.code) err.fileErrorCode = String(j.code);
    } catch {
      /* ignore */
    }
  }
  err.message = "";
  return err;
}

export async function fetchOrderFileBlob(orderId, fileId, scope, disposition = "attachment") {
  const base = orderFileDownloadPath(orderId, fileId, scope);
  const qs = disposition === "inline" ? "?disposition=inline" : "";
  try {
    return await api.get(`${base}${qs}`, { responseType: "blob", timeout: 120000 });
  } catch (e) {
    await attachBlobErrorMessage(e);
    throw e;
  }
}

function closePreviewTab(w) {
  try {
    if (w && !w.closed) w.close();
  } catch {
    /* ignore */
  }
}

function responseContentType(response) {
  const header = response?.headers?.["content-type"] || response?.data?.type || "";
  return String(header).split(";")[0].trim().toLowerCase();
}

/** Authenticated blob download for order_files by role (client | freelancer | admin). */
export async function downloadOrderFileForRole(orderId, fileId, fileName, scope) {
  const response = await fetchOrderFileBlob(orderId, fileId, scope, "attachment");
  triggerBlobDownload(response.data, fileName);
}

/**
 * Preview an order file in a new tab (images/PDF) via an authenticated same-origin fetch.
 * The tab is opened before the first await so popup blockers allow it; unsupported types
 * fall back to a download.
 * @returns {Promise<{ previewed: boolean }>}
 */
export async function viewOrderFileForRole(orderId, fileId, fileName, scope, previewWindow = null, openingLabel) {
  const tab = previewWindow || openPdfPreviewTab(openingLabel);
  try {
    const response = await fetchOrderFileBlob(orderId, fileId, scope, "inline");
    const type = responseContentType(response);
    if (!ORDER_FILE_INLINE_TYPES.has(type)) {
      closePreviewTab(tab);
      triggerBlobDownload(response.data, fileName);
      return { previewed: false };
    }
    const blob = response.data instanceof Blob && response.data.type === type ? response.data : new Blob([response.data], { type });
    if (tab && !tab.closed) {
      const url = window.URL.createObjectURL(blob);
      tab.location.href = url;
      scheduleBlobUrlRevoke(url);
      return { previewed: true };
    }
    triggerBlobDownload(blob, fileName);
    return { previewed: false };
  } catch (e) {
    closePreviewTab(tab);
    throw e;
  }
}

export const downloadClientOrderFile = (orderId, fileId, fileName) =>
  downloadOrderFileForRole(orderId, fileId, fileName, "client");

export const downloadFreelancerOrderFile = (orderId, fileId, fileName) =>
  downloadOrderFileForRole(orderId, fileId, fileName, "freelancer");

export const downloadAdminInternalOrderFile = (orderId, fileId, fileName) =>
  downloadOrderFileForRole(orderId, fileId, fileName, "admin");

// Freelancer financial claims (portal)
export const listPortalFinancialClaimsRequest = async (params = {}) => {
  const { data } = await api.get("/portal/financial-claims", { params });
  return data;
};

// Mount reload and the search effect ask together with the same params: share the in-flight request.
export const listPortalDoneProjectsRequest = (params = {}) =>
  shareInFlight(`portal:done-projects:${JSON.stringify(params)}`, async () => {
    const { data } = await api.get("/portal/financial-claims/done-projects", {
      params: { ...params, _ts: Date.now() },
      headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
    });
    return data;
  });

export const createPortalFinancialClaimRequest = async (payload) => {
  const { data } = await api.post("/portal/financial-claims", payload);
  return data;
};

// Super Admin financial claims management
export const listSuperAdminFinancialClaimsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/financial-claims", { params });
  return data;
};

export const getSuperAdminFinancialClaimByIdRequest = async (id) => {
  const { data } = await api.get(`/super-admin/financial-claims/${id}`);
  return data;
};

export const updateSuperAdminFinancialClaimStatusRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/financial-claims/${id}/status`, payload);
  return data;
};

export const updateSuperAdminFinancialClaimPricingRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/financial-claims/${id}/pricing`, payload);
  return data;
};

export const createSuperAdminFreelancerPaymentRequest = async (payload) => {
  const { data } = await api.post("/super-admin/freelancer-payments", payload);
  return data;
};

export const listFazatSettlementsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/fazat-settlements", { params });
  return data;
};

export const getFazatSettlementRequest = async (id) => {
  const { data } = await api.get(`/super-admin/fazat-settlements/${id}`);
  return data;
};

export const approveFazatSettlementRequest = async (id, payload = {}) => {
  const { data } = await api.post(`/super-admin/fazat-settlements/${id}/approve`, payload);
  return data;
};

export const rejectFazatSettlementRequest = async (id, payload) => {
  const { data } = await api.post(`/super-admin/fazat-settlements/${id}/reject`, payload);
  return data;
};

export const adjustFazatSettlementRequest = async (id, payload) => {
  const { data } = await api.post(`/super-admin/fazat-settlements/${id}/adjust`, payload);
  return data;
};

export const adjustAndApproveFazatSettlementRequest = async (id, payload) => {
  const { data } = await api.post(`/super-admin/fazat-settlements/${id}/adjust-and-approve`, payload);
  return data;
};

export const listLegacyFreelancerInvitesRequest = async () => {
  const { data } = await api.get("/super-admin/legacy-freelancer-invites");
  return data;
};

export const createLegacyFreelancerInviteRequest = async (payload) => {
  const { data } = await api.post("/super-admin/legacy-freelancer-invites", payload, { timeout: 30000 });
  return data;
};

export const updateLegacyFreelancerInviteRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}`, payload);
  return data;
};

export const revokeLegacyFreelancerInviteRequest = async (id) => {
  const { data } = await api.post(`/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/revoke`);
  return data;
};

export const regenerateLegacyFreelancerInviteTokenRequest = async (id) => {
  const { data } = await api.post(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/regenerate-token`,
  );
  return data;
};

export const getLegacyFreelancerInviteLinkRequest = async (id) => {
  const { data } = await api.get(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/invite-link`,
  );
  return data;
};

export const getLegacyFreelancerInviteWorkspaceRequest = async (id) => {
  const { data } = await api.get(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/workspace`,
  );
  return data;
};

export const deleteLegacyFreelancerInviteRequest = async (id) => {
  const { data } = await api.delete(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}`,
  );
  return data;
};

export const getLegacyFreelancerInviteRequest = async (id) => {
  const { data } = await api.get(`/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}`);
  return data;
};

export const listLegacyFreelancerInviteRedemptionsRequest = async (id) => {
  const { data } = await api.get(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/redemptions`,
  );
  return data;
};

export const getLegacyFreelancerInviteFieldCatalogRequest = async () => {
  const { data } = await api.get("/super-admin/legacy-freelancer-invite-field-catalog");
  return data;
};

export const getLegacyFreelancerInviteFieldsRequest = async (id) => {
  const { data } = await api.get(`/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/fields`);
  return data;
};

export const putLegacyFreelancerInviteFieldsRequest = async (id, fields) => {
  const { data } = await api.put(`/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/fields`, {
    fields,
  });
  return data;
};

export const restoreLegacyFreelancerInviteFieldsRequest = async (id) => {
  const { data } = await api.post(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(id)}/fields/restore-defaults`,
  );
  return data;
};

export const getLegacyFreelancerInviteAnswersRequest = async (campaignId, userId) => {
  const { data } = await api.get(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(campaignId)}/redemptions/${encodeURIComponent(userId)}/answers`,
  );
  return data;
};

export const previewLegacyFreelancerInviteRequest = async (campaignSlug, token) => {
  const { data } = await api.get(`/auth/legacy-freelancer-invite/${encodeURIComponent(campaignSlug)}`, {
    params: { token },
  });
  return data;
};

/** Anonymous vocabulary suggestions for Legacy smart fields (strings only). */
export const legacyFreelancerFieldSuggestionsRequest = async (fieldKey, q = "") => {
  const { data } = await api.get("/auth/legacy-freelancer-field-suggestions", {
    params: { field: fieldKey, q: q || undefined },
    timeout: 12000,
  });
  return data;
};

/** KYC image uploads on slow mobile links need more headroom than plain register OTP. */
export const LEGACY_FREELANCER_REGISTER_TIMEOUT_MS = 120000;

export const legacyFreelancerRegisterRequest = async (payload) => {
  const isFormData = typeof FormData !== "undefined" && payload instanceof FormData;
  const { data } = await api.post("/auth/legacy-freelancer-register", payload, {
    timeout: isFormData ? LEGACY_FREELANCER_REGISTER_TIMEOUT_MS : AUTH_REGISTER_TIMEOUT_MS,
    // Never force Content-Type without a boundary — browser/XHR must set multipart boundary.
    transformRequest: isFormData
      ? [
          (body, headers) => {
            if (headers && typeof headers === "object") {
              if (typeof headers.delete === "function") headers.delete("Content-Type");
              else {
                delete headers["Content-Type"];
                delete headers["content-type"];
              }
            }
            return body;
          },
        ]
      : undefined,
  });
  return data;
};

// --- Legacy Freelancer Admin Center ---

export const listLegacyFreelancersRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/legacy-freelancers", { params });
  return data;
};

export const getLegacyFreelancerRequest = async (userId) => {
  const { data } = await api.get(`/super-admin/legacy-freelancers/${encodeURIComponent(userId)}`);
  return data;
};

export const createLegacyFreelancerRequest = async (payload) => {
  const isFormData = typeof FormData !== "undefined" && payload instanceof FormData;
  const { data } = await api.post("/super-admin/legacy-freelancers", payload, {
    timeout: 120000,
    headers: isFormData ? { "Content-Type": "multipart/form-data" } : undefined,
  });
  return data;
};

export const bulkAssignLegacyFreelancerPackageRequest = async (payload) => {
  const { data } = await api.post("/super-admin/legacy-freelancers/bulk-package", payload, {
    timeout: 60000,
  });
  return data;
};

export const listLegacyFreelancerAssignablePackagesRequest = async ({ diagnostic = false } = {}) => {
  const { data } = await api.get("/super-admin/legacy-freelancers/assignable-packages", {
    params: diagnostic ? { diagnostic: 1 } : undefined,
  });
  return data;
};

export const assignLegacyFreelancerPackageRequest = async (userId, payload) => {
  const { data } = await api.post(
    `/super-admin/legacy-freelancers/${encodeURIComponent(userId)}/package`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const setLegacyFreelancerSignedDocumentRequest = async (userId, payload) => {
  const { data } = await api.post(
    `/super-admin/legacy-freelancers/${encodeURIComponent(userId)}/signed-documents`,
    payload,
  );
  return data;
};

export const removeLegacyFreelancerSignedDocumentRequest = async (userId, documentTypeId) => {
  const { data } = await api.delete(
    `/super-admin/legacy-freelancers/${encodeURIComponent(userId)}/signed-documents/${encodeURIComponent(documentTypeId)}`,
  );
  return data;
};

export const addLegacyFreelancerHistoricalMoneyRequest = async (userId, payload) => {
  const { data } = await api.post(
    `/super-admin/legacy-freelancers/${encodeURIComponent(userId)}/historical-money`,
    payload,
  );
  return data;
};

export const voidLegacyFreelancerHistoricalMoneyRequest = async (userId, id, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/legacy-freelancers/${encodeURIComponent(userId)}/historical-money/${encodeURIComponent(id)}/void`,
    payload,
  );
  return data;
};

export const fetchLegacyFreelancerIdentityBlob = async (userId, side, options = {}) => {
  const { signal } = options;
  const normalizedSide = String(side || "").toLowerCase() === "back" ? "back" : "front";
  try {
    const response = await api.get(
      `/super-admin/legacy-freelancers/${encodeURIComponent(userId)}/identity/${encodeURIComponent(normalizedSide)}`,
      {
        responseType: "blob",
        timeout: 60000,
        maxRedirects: 0,
        signal,
      },
    );
    const data = response.data;
    const ct = String(response.headers?.["content-type"] || "").toLowerCase();
    if (data instanceof Blob && ct.includes("application/json")) {
      const text = await data.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      const err = new Error(json?.message || apiClientMessage("identityImageUnavailable"));
      err.response = { status: response.status, data: json || { message: err.message } };
      throw err;
    }
    return data;
  } catch (err) {
    if (err?.code === "ERR_CANCELED" || err?.name === "CanceledError" || err?.name === "AbortError") {
      throw err;
    }
    const blob = err?.response?.data;
    if (blob instanceof Blob) {
      try {
        const text = await blob.text();
        const json = JSON.parse(text);
        const wrapped = new Error(json?.message || apiClientMessage("identityImageUnavailable"));
        wrapped.response = { status: err.response?.status, data: json };
        throw wrapped;
      } catch (parseErr) {
        if (parseErr?.response) throw parseErr;
      }
    }
    throw err;
  }
};

export const replaceLegacyFreelancerIdentityRequest = async (userId, side, file) => {
  const normalizedSide = String(side || "").toLowerCase() === "back" ? "back" : "front";
  const fd = new FormData();
  fd.append("file", file);
  fd.append(normalizedSide === "back" ? "idBack" : "idFront", file);
  const { data } = await api.put(
    `/super-admin/legacy-freelancers/${encodeURIComponent(userId)}/identity/${encodeURIComponent(normalizedSide)}`,
    fd,
    {
      timeout: 120000,
      headers: { "Content-Type": "multipart/form-data" },
    },
  );
  return data;
};

export const listLegacyDocumentTypesRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/legacy-document-types", { params });
  return data;
};

export const createLegacyDocumentTypeRequest = async (payload) => {
  const { data } = await api.post("/super-admin/legacy-document-types", payload);
  return data;
};

export const updateLegacyDocumentTypeRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/legacy-document-types/${encodeURIComponent(id)}`, payload);
  return data;
};

export const getLegacyCampaignDocumentRequirementsRequest = async (campaignId) => {
  const { data } = await api.get(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(campaignId)}/document-requirements`,
  );
  return data;
};

export const putLegacyCampaignDocumentRequirementsRequest = async (campaignId, requirements) => {
  const { data } = await api.put(
    `/super-admin/legacy-freelancer-invites/${encodeURIComponent(campaignId)}/document-requirements`,
    { requirements },
  );
  return data;
};

export const getPortalCashWalletRequest = async (params = {}) => {
  const { data } = await api.get("/portal/cash-wallet", { params });
  return data;
};

// Problems & Suggestions (client / freelancer)
export const createFeedbackRequest = async (payload) => {
  const { data } = await api.post("/feedback", payload);
  return data;
};

export const listMyFeedbackRequest = async (params = {}) => {
  const { data } = await api.get("/feedback/my", { params });
  return data;
};

export const getMyFeedbackByIdRequest = async (id) => {
  const { data } = await api.get(`/feedback/my/${id}`);
  return data;
};

export const listFeedbackCategoriesRequest = async () => {
  const { data } = await api.get("/feedback/categories");
  return data;
};

export const listFeedbackTopicsRequest = async (params = {}) => {
  const { data } = await api.get("/feedback/topics", { params });
  return data;
};

// Super Admin — Problems & Suggestions
export const listSuperAdminFeedbackRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_TIMEOUT_MS } = options;
  const { data } = await api.get("/super-admin/feedback", { params, signal, timeout });
  return data;
};

export const getSuperAdminFeedbackByIdRequest = async (id) => {
  const { data } = await api.get(`/super-admin/feedback/${id}`);
  return data;
};

export const updateSuperAdminFeedbackRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/feedback/${id}`, payload);
  return data;
};

export const listSuperAdminFeedbackTopicsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/feedback/topics", { params });
  return data;
};

export const createSuperAdminFeedbackTopicRequest = async (payload) => {
  const { data } = await api.post("/super-admin/feedback/topics", payload);
  return data;
};

export const updateSuperAdminFeedbackTopicRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/feedback/topics/${id}`, payload);
  return data;
};

export const deleteSuperAdminFeedbackTopicRequest = async (id) => {
  const { data } = await api.delete(`/super-admin/feedback/topics/${id}`);
  return data;
};

export const reorderSuperAdminFeedbackTopicsRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/feedback/topics/reorder", payload);
  return data;
};

export const listSuperAdminFeedbackCategoriesRequest = async () => {
  const { data } = await api.get("/super-admin/feedback/categories");
  return data;
};

export const createSuperAdminFeedbackCategoryRequest = async (payload) => {
  const { data } = await api.post("/super-admin/feedback/categories", payload);
  return data;
};

export const updateSuperAdminFeedbackCategoryRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/feedback/categories/${id}`, payload);
  return data;
};

export const deleteSuperAdminFeedbackCategoryRequest = async (id) => {
  const { data } = await api.delete(`/super-admin/feedback/categories/${id}`);
  return data;
};

export const reorderSuperAdminFeedbackCategoriesRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/feedback/categories/reorder", payload);
  return data;
};

// Super Admin — Users Control Center
export const getSuperAdminUsersStatsRequest = async () => {
  const { data } = await api.get("/super-admin/users/stats");
  return data;
};

export const listSuperAdminUsersRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/users", { params });
  return data;
};

export const getSuperAdminUserDetailRequest = async (userId) => {
  // Full workspace payload: independent reads run in parallel server-side; allow slow links.
  const { data } = await api.get(`/super-admin/users/${encodeURIComponent(userId)}`, { timeout: 25000 });
  return data;
};

export const patchSuperAdminUserAccountRequest = async (userId, payload) => {
  const { data } = await api.patch(`/super-admin/users/${encodeURIComponent(userId)}/account`, payload);
  return data;
};

export const patchSuperAdminUserIdentityRequest = async (userId, payload) => {
  const { data } = await api.patch(`/super-admin/users/${encodeURIComponent(userId)}/identity`, payload);
  return data;
};

export const patchSuperAdminUserMembershipRequest = async (userId, payload) => {
  const { data } = await api.patch(`/super-admin/users/${encodeURIComponent(userId)}/membership`, payload);
  return data;
};

export const patchSuperAdminUserTrainingRequest = async (userId, payload) => {
  const { data } = await api.patch(`/super-admin/users/${encodeURIComponent(userId)}/training`, payload);
  return data;
};

export const postSuperAdminUsersBulkActionsRequest = async (payload) => {
  const { data } = await api.post("/super-admin/users/bulk-actions", payload);
  return data;
};

export const listSuperAdminAccountRestrictionsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/account-restrictions", { params });
  return data;
};

export const createSuperAdminAccountRestrictionRequest = async (payload) => {
  const { data } = await api.post("/super-admin/account-restrictions", payload);
  return data;
};

export const updateSuperAdminAccountRestrictionRequest = async (id, payload = {}) => {
  const { data } = await api.patch(`/super-admin/account-restrictions/${encodeURIComponent(id)}`, payload);
  return data;
};

export const revokeSuperAdminAccountRestrictionRequest = async (id, payload = {}) => {
  const { data } = await api.post(`/super-admin/account-restrictions/${encodeURIComponent(id)}/revoke`, payload);
  return data;
};

export const extendSuperAdminAccountRestrictionRequest = async (id, payload) => {
  const { data } = await api.post(`/super-admin/account-restrictions/${encodeURIComponent(id)}/extend`, payload);
  return data;
};

/** UCC 3.0: lazily loaded, server-paginated user workspace section (Super Admin only). */
export const getSuperAdminUserSectionRequest = async (userId, section, params = {}) => {
  const { data } = await api.get(
    `/super-admin/users/${encodeURIComponent(userId)}/workspace/${encodeURIComponent(section)}`,
    { params, timeout: 20000 },
  );
  return data;
};

export const getSuperAdminUserAccountRestrictionsRequest = async (userId) => {
  const { data } = await api.get(`/super-admin/users/${encodeURIComponent(userId)}/account-restrictions`);
  return data;
};

export const listSuperAdminHeldBidsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/account-restrictions/held-bids", { params });
  return data;
};

export const releaseSuperAdminHeldBidRequest = async (bidId, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/account-restrictions/held-bids/${encodeURIComponent(bidId)}/release`,
    payload,
  );
  return data;
};

export const rejectSuperAdminHeldBidRequest = async (bidId, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/account-restrictions/held-bids/${encodeURIComponent(bidId)}/reject`,
    payload,
  );
  return data;
};

export const listSuperAdminPlanRestrictionsRequest = async () => {
  const { data } = await api.get("/super-admin/account-restrictions/plans");
  return data;
};

export const getSuperAdminPlanRestrictionRequest = async (id) => {
  const { data } = await api.get(
    `/super-admin/account-restrictions/plan-restrictions/${encodeURIComponent(id)}`,
  );
  return data;
};

export const getSuperAdminPlanRestrictionImpactRequest = async (planId) => {
  const { data } = await api.get(
    `/super-admin/account-restrictions/plans/${encodeURIComponent(planId)}/impact`,
  );
  return data;
};

export const createSuperAdminPlanRestrictionRequest = async (payload) => {
  const { data } = await api.post("/super-admin/account-restrictions/plans", payload);
  return data;
};

export const updateSuperAdminPlanRestrictionRequest = async (id, payload = {}) => {
  const { data } = await api.patch(
    `/super-admin/account-restrictions/plan-restrictions/${encodeURIComponent(id)}`,
    payload,
  );
  return data;
};

export const extendSuperAdminPlanRestrictionRequest = async (id, payload) => {
  const { data } = await api.post(
    `/super-admin/account-restrictions/plan-restrictions/${encodeURIComponent(id)}/extend`,
    payload,
  );
  return data;
};

export const revokeSuperAdminPlanRestrictionRequest = async (id, payload = {}) => {
  const { data } = await api.post(
    `/super-admin/account-restrictions/plan-restrictions/${encodeURIComponent(id)}/revoke`,
    payload,
  );
  return data;
};

// Super Admin — admin account management
export const listSuperAdminAdminsRequest = async () => {
  const { data } = await api.get("/super-admin/admins");
  return data;
};

export const listSuperAdminAdminPermissionsRequest = async () => {
  const { data } = await api.get("/super-admin/admin-permissions");
  return data;
};

export const createSuperAdminAdminRequest = async (payload) => {
  const { data } = await api.post("/super-admin/admins", payload);
  return data;
};

export const updateSuperAdminAdminRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/admins/${id}`, payload);
  return data;
};

// Super Admin — rate limit exemptions (scoped trusted users)
export const listRateLimitExemptionsRequest = async (params = {}) => {
  const { data } = await api.get("/super-admin/rate-limit-exemptions", {
    params: {
      includeInactive: params.includeInactive ? "1" : undefined,
      userId: params.userId || undefined,
    },
  });
  return data;
};

export const searchRateLimitExemptionUsersRequest = async (q) => {
  const { data } = await api.get("/super-admin/rate-limit-exemptions/users", {
    params: { q },
  });
  return data;
};

export const createRateLimitExemptionRequest = async (payload) => {
  const { data } = await api.post("/super-admin/rate-limit-exemptions", payload);
  return data;
};

export const updateRateLimitExemptionRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/rate-limit-exemptions/${id}`, payload);
  return data;
};

export const revokeRateLimitExemptionRequest = async (id) => {
  const { data } = await api.post(`/super-admin/rate-limit-exemptions/${id}/revoke`);
  return data;
};

export const getSuperadminVisitorsAnalyticsRequest = async (params = {}, options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/analytics/visitors", {
    params: {
      range: params.range || "7d",
      topLimit: params.topLimit || 10,
    },
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardSummaryRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/summary", {
    timeout: 10000,
    signal,
    ...axiosOptions,
  });
  return data;
};

/** Fast DB-only business KPIs (no PostHog) for Super Admin home. */
export const getSuperadminDashboardBusinessKpisRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/business-kpis", {
    timeout: 8000,
    signal,
    ...axiosOptions,
  });
  return data;
};

/** Super Admin home — single bundle (summary + KPIs + PostHog 7d + intelligence). Legacy / fallback. */
export const getSuperadminDashboardHomeBundleRequest = async (options = {}) => {
  const { signal, params, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/home-bundle", {
    timeout: 30000,
    signal,
    params,
    ...axiosOptions,
  });
  return data;
};

/** Super Admin home — fast first paint (summary, business KPIs, attention only). */
export const getSuperadminDashboardHomeFastRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/home-fast", {
    timeout: 10000,
    signal,
    ...axiosOptions,
  });
  return data;
};

/** Super Admin home — executive month comparison (non-blocking for hero KPIs). */
export const getSuperadminDashboardExecutiveKpisRequest = async (options = {}) => {
  const { signal, params, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/executive-kpis", {
    timeout: 12000,
    signal,
    params,
    ...axiosOptions,
  });
  return data;
};

/** Super Admin home — heavy SQL intelligence sections (no PostHog). */
export const getSuperadminDashboardHomeIntelligenceRequest = async (options = {}) => {
  const { signal, params, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/home-intelligence", {
    timeout: 30000,
    signal,
    params,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceSummaryRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/summary", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceOrdersRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/orders", {
    timeout: 15000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceClientsRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/clients", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceFreelancersRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/freelancers", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceSubscriptionsRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/subscriptions", {
    timeout: 15000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceCoursesRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/courses", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceCategoriesRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/categories", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceFinancialRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/financial", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceAttentionRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/attention", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardIntelligenceActivityRequest = async (options = {}) => {
  const { signal, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/intelligence/activity", {
    timeout: 12000,
    signal,
    ...axiosOptions,
  });
  return data;
};

export const getSuperadminDashboardAnalysisRequest = async (options = {}) => {
  const { signal, params, ...axiosOptions } = options;
  const { data } = await api.get("/superadmin/dashboard/analysis", {
    params,
    timeout: 20000,
    signal,
    ...axiosOptions,
  });
  return data;
};

/** Super Admin — Financial Center */
const fc = "/superadmin/financial-center";

export const getFinancialCenterSummaryRequest = async (params = {}) => {
  const { data } = await api.get(`${fc}/summary`, { params });
  return data;
};

export const listFinancialCenterPeopleRequest = async (params = {}) => {
  const { data } = await api.get(`${fc}/people`, { params });
  return data;
};

export const getFinancialCenterPersonRequest = async (id) => {
  const { data } = await api.get(`${fc}/people/${id}`);
  return data;
};

export const getFinancialCenterPersonBonusDetailsRequest = async (id, params = {}) => {
  const { data } = await api.get(`${fc}/people/${id}/bonus-details`, { params });
  return data;
};

export const createFinancialCenterPersonRequest = async (payload) => {
  const { data } = await api.post(`${fc}/people`, payload);
  return data;
};

export const updateFinancialCenterPersonRequest = async (id, payload) => {
  const { data } = await api.patch(`${fc}/people/${id}`, payload);
  return data;
};

export const deactivateFinancialCenterPersonRequest = async (id) => {
  const { data } = await api.post(`${fc}/people/${id}/deactivate`);
  return data;
};

export const listFinancialCenterBonusRowsRequest = async (params = {}) => {
  const { data } = await api.get(`${fc}/bonus-rows`, { params });
  return data;
};

export const getFinancialCenterBonusRowRequest = async (id) => {
  const { data } = await api.get(`${fc}/bonus-rows/${id}`);
  return data;
};

export const createFinancialCenterBonusRowRequest = async (payload) => {
  const { data } = await api.post(`${fc}/bonus-rows`, payload);
  return data;
};

export const updateFinancialCenterBonusRowRequest = async (id, payload) => {
  const { data } = await api.patch(`${fc}/bonus-rows/${id}`, payload);
  return data;
};

export const approveFinancialCenterBonusRowRequest = async (id) => {
  const { data } = await api.post(`${fc}/bonus-rows/${id}/approve`);
  return data;
};

export const markFinancialCenterBonusRowReceivedRequest = async (id, payload = {}) => {
  const { data } = await api.post(`${fc}/bonus-rows/${id}/mark-received`, payload);
  return data;
};

export const markFinancialCenterBonusRowPaidRequest = async (id) => {
  const { data } = await api.post(`${fc}/bonus-rows/${id}/mark-paid`);
  return data;
};

export const cancelFinancialCenterBonusRowRequest = async (id) => {
  const { data } = await api.post(`${fc}/bonus-rows/${id}/cancel`);
  return data;
};

export const markFinancialCenterAllocationPaidRequest = async (allocationId, payload = {}) => {
  const { data } = await api.post(`${fc}/allocations/${allocationId}/mark-paid`, payload);
  return data;
};

export const markFinancialCenterAllocationUnpaidRequest = async (allocationId, payload = {}) => {
  const { data } = await api.post(`${fc}/allocations/${allocationId}/mark-unpaid`, payload);
  return data;
};

export const markFinancialCenterAllocationHeldRequest = async (allocationId, payload = {}) => {
  const { data } = await api.post(`${fc}/allocations/${allocationId}/mark-held`, payload);
  return data;
};

export const listFinancialCenterSubscriptionPaymentsRequest = async (params = {}) => {
  const { data } = await api.get(`${fc}/source-payments/subscriptions`, { params });
  return data;
};

export const listFinancialCenterOrderPaymentsRequest = async (params = {}) => {
  const { data } = await api.get(`${fc}/source-payments/orders`, { params });
  return data;
};

export const listFinancialCenterDepartmentsRequest = async (params = {}) => {
  const { data } = await api.get(`${fc}/departments`, { params });
  return data;
};

export const createFinancialCenterDepartmentRequest = async (payload) => {
  const { data } = await api.post(`${fc}/departments`, payload);
  return data;
};

export const createFinancialCenterPersonAccountRequest = async (id, payload) => {
  const { data } = await api.post(`${fc}/people/${id}/create-account`, payload);
  return data;
};

export const suspendFinancialCenterPersonAccountRequest = async (id) => {
  const { data } = await api.post(`${fc}/people/${id}/suspend-account`);
  return data;
};

export const activateFinancialCenterPersonAccountRequest = async (id) => {
  const { data } = await api.post(`${fc}/people/${id}/activate-account`);
  return data;
};

/** Financial user — own bonuses only (backend-filtered by user_id) */
const fu = "/financial-user";

export const getFinancialUserSummaryRequest = async () => {
  const { data } = await api.get(`${fu}/summary`);
  return data;
};

export const getFinancialUserMyBonusesRequest = async (params = {}) => {
  const { data } = await api.get(`${fu}/my-bonuses`, { params });
  return data;
};

export const getPublicHomeStatsRequest = async ({ signal } = {}) => {
  const { data } = await api.get("/public/home-stats", { signal, timeout: 8000 });
  return data;
};

export const getPublicSubSubcategoriesRequest = async ({ page = 1, limit = 16 } = {}, { signal } = {}) => {
  const { data } = await api.get("/public/sub-subcategories", {
    params: { page, limit },
    signal,
    timeout: 8000,
  });
  return data;
};

export const getPublicFaqRequest = async ({ signal } = {}) => {
  const { data } = await api.get("/public/faq", { signal, timeout: 8000 });
  return data;
};

export const getPublicFooterAppDownloadsRequest = async ({ signal } = {}) => {
  const { data } = await api.get("/public/footer-app-downloads", { signal, timeout: 8000 });
  return data;
};

export const getSuperAdminFooterAppDownloadsRequest = async () => {
  const { data } = await api.get("/super-admin/website/footer-app-downloads");
  return data;
};

export const updateSuperAdminFooterAppDownloadsRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/website/footer-app-downloads", payload);
  return data;
};

export const getSuperAdminFooterSettingsRequest = async () => {
  const { data } = await api.get("/super-admin/website/footer");
  return data;
};

export const updateSuperAdminFooterContactRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/website/footer/contact", payload);
  return data;
};

export const updateSuperAdminFooterWorkingHoursRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/website/footer/working-hours", payload);
  return data;
};

export const updateSuperAdminFooterContactCenterRequest = async (payload) => {
  const { data } = await api.patch("/super-admin/website/footer/contact-center", payload);
  return data;
};

export const getPublicSitePageBySlugRequest = async (slug, { signal } = {}) => {
  const { data } = await api.get(`/public/site-pages/${encodeURIComponent(slug)}`, {
    signal,
    timeout: 8000,
  });
  return data;
};

export const listSuperAdminSitePagesRequest = async () => {
  const { data } = await api.get("/super-admin/site-pages");
  return data;
};

export const getSuperAdminSitePageRequest = async (id) => {
  const { data } = await api.get(`/super-admin/site-pages/${id}`);
  return data;
};

export const updateSuperAdminSitePageRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/site-pages/${id}`, payload);
  return data;
};

export const listSuperAdminWebsiteFaqRequest = async () => {
  const { data } = await api.get("/super-admin/website/faq");
  return data;
};

export const createSuperAdminWebsiteFaqRequest = async (payload) => {
  const { data } = await api.post("/super-admin/website/faq", payload);
  return data;
};

export const updateSuperAdminWebsiteFaqRequest = async (id, payload) => {
  const { data } = await api.patch(`/super-admin/website/faq/${id}`, payload);
  return data;
};

export const deleteSuperAdminWebsiteFaqRequest = async (id) => {
  const { data } = await api.delete(`/super-admin/website/faq/${id}`);
  return data;
};

export const reorderSuperAdminWebsiteFaqRequest = async (orderedIds) => {
  const { data } = await api.patch("/super-admin/website/faq/reorder", { orderedIds });
  return data;
};

export const getPublicWebsitePageRequest = async (slug, { signal } = {}) => {
  const { data } = await api.get(`/public/pages/${encodeURIComponent(slug)}`, { signal, timeout: 8000 });
  return data;
};

export const listSuperAdminWebsitePagesRequest = async () => {
  const { data } = await api.get("/super-admin/website/pages");
  return data;
};

export const getSuperAdminWebsitePageRequest = async (slug) => {
  const { data } = await api.get(`/super-admin/website/pages/${encodeURIComponent(slug)}`);
  return data;
};

export const updateSuperAdminWebsitePageRequest = async (slug, payload) => {
  const { data } = await api.patch(`/super-admin/website/pages/${encodeURIComponent(slug)}`, payload);
  return data;
};

export const createSuperAdminWebsitePageBlockRequest = async (slug, payload) => {
  const { data } = await api.post(`/super-admin/website/pages/${encodeURIComponent(slug)}/blocks`, payload);
  return data;
};

export const updateSuperAdminWebsitePageBlockRequest = async (slug, blockId, payload) => {
  const { data } = await api.patch(
    `/super-admin/website/pages/${encodeURIComponent(slug)}/blocks/${blockId}`,
    payload,
  );
  return data;
};

export const deleteSuperAdminWebsitePageBlockRequest = async (slug, blockId) => {
  const { data } = await api.delete(
    `/super-admin/website/pages/${encodeURIComponent(slug)}/blocks/${blockId}`,
  );
  return data;
};

export const reorderSuperAdminWebsitePageBlocksRequest = async (slug, orderedIds) => {
  const { data } = await api.patch(
    `/super-admin/website/pages/${encodeURIComponent(slug)}/blocks/reorder`,
    { orderedIds },
  );
  return data;
};

export const uploadSuperAdminWebsiteImageRequest = async (file) => {
  const fd = new FormData();
  fd.append("image", file);
  const { data } = await api.post("/super-admin/website/upload-image", fd, { timeout: 120000 });
  return data;
};

/** Public homepage / placement ads (active + scheduled window only). */
export const getPublicAdsRequest = async (params = {}) => {
  const { data } = await api.get("/public/ads", { params });
  return data;
};

/** إعلان منتهٍ أو غير ظاهر يعيد 404 — لا نعتبره خطأ Axios. */
export const postPublicAdImpressionRequest = async (adId, params = {}) => {
  await api.post(`/public/ads/${adId}/impression`, {}, {
    params,
    validateStatus: (s) => (s >= 200 && s < 300) || s === 404,
  });
};

export const postPublicAdClickRequest = async (adId, params = {}) => {
  await api.post(`/public/ads/${adId}/click`, {}, {
    params,
    validateStatus: (s) => (s >= 200 && s < 300) || s === 404,
  });
};

/** Active popup ads for current pathname (optional auth for audience targeting). */
export const getPublicPopupAdsRequest = ({ pathname = "/" } = {}) =>
  shareInFlight(`public:popup-ads:${pathname}`, async () =>
    (await api.get("/public/popup-ads", { params: { pathname }, timeout: 12000 })).data,
  );

export const postPublicPopupAdImpressionRequest = async (adId) => {
  await api.post(`/public/popup-ads/${adId}/impression`, {}, {
    validateStatus: (s) => (s >= 200 && s < 300) || s === 404,
  });
};

export const postPublicPopupAdClickRequest = async (adId) => {
  await api.post(`/public/popup-ads/${adId}/click`, {}, {
    validateStatus: (s) => (s >= 200 && s < 300) || s === 404,
  });
};

// Ads (admin / super_admin)
export const adminListAdsRequest = async () => {
  const { data } = await api.get("/admin/ads");
  return data;
};

export const adminGetAdRequest = async (adId) => {
  const { data } = await api.get(`/admin/ads/${adId}`);
  return data;
};

export const adminCreateAdRequest = async (payload) => {
  const { data } = await api.post("/admin/ads", payload);
  return data;
};

export const adminUpdateAdRequest = async (adId, payload) => {
  const { data } = await api.patch(`/admin/ads/${adId}`, payload);
  return data;
};

export const adminDeleteAdRequest = async (adId, { adminNote } = {}) => {
  const { data } = await api.delete(`/admin/ads/${adId}`, { data: { adminNote } });
  return data;
};

export const adminDuplicateAdRequest = async (adId, { adminNote } = {}) => {
  const { data } = await api.post(`/admin/ads/${adId}/duplicate`, { adminNote });
  return data;
};

export const adminReorderAdsRequest = async ({ placement, items, adminNote }) => {
  const { data } = await api.patch("/admin/ads/reorder", { placement, items, adminNote });
  return data;
};

/** @param {File} file @param {"background"|"main"} [purpose] */
export const adminUploadAdImageRequest = async (file, purpose = "background") => {
  const fd = new FormData();
  fd.append("image", file);
  fd.append("purpose", purpose === "main" ? "main" : "background");
  const { data } = await api.post("/admin/ads/upload-image", fd, { timeout: 120000 });
  return data;
};

// Popup ads (admin / super_admin)
export const adminListPopupAdsRequest = async () => {
  const { data } = await api.get("/admin/popup-ads");
  return data;
};

export const adminCreatePopupAdRequest = async (payload) => {
  const { data } = await api.post("/admin/popup-ads", payload);
  return data;
};

export const adminUpdatePopupAdRequest = async (id, payload) => {
  const { data } = await api.patch(`/admin/popup-ads/${id}`, payload);
  return data;
};

export const adminDeletePopupAdRequest = async (id) => {
  const { data } = await api.delete(`/admin/popup-ads/${id}`);
  return data;
};

export const getSuperadminHeroHomeStatsSettingRequest = async () => {
  const { data } = await api.get("/superadmin/platform/home-hero-stats");
  return data;
};

export const patchSuperadminHeroHomeStatsSettingRequest = async (payload) => {
  const { data } = await api.patch("/superadmin/platform/home-hero-stats", payload);
  return data;
};

export const getSuperadminAnalyticsHealthRequest = async (options = {}) => {
  const { data } = await api.get("/superadmin/analytics/health", {
    timeout: 20000,
    ...options,
  });
  return data;
};

// Courses (admin/super_admin)
export const adminListCoursesRequest = async (params = {}) => {
  const { data } = await api.get("/admin/courses", { params });
  return data;
};

export const adminCreateCourseRequest = async (payload) => {
  const { data } = await api.post("/admin/courses", payload);
  return data;
};

export const adminGetCourseByIdRequest = async (courseId) => {
  const { data } = await api.get(`/admin/courses/${courseId}`);
  return data;
};

export const adminUpdateCourseRequest = async (courseId, payload) => {
  const { data } = await api.patch(`/admin/courses/${courseId}`, payload);
  return data;
};

export const adminUploadCourseTestFileRequest = async (courseId, file) => {
  const fd = new FormData();
  fd.append("testFile", file);
  const { data } = await api.post(`/admin/courses/${courseId}/test-file`, fd, { timeout: 120000 });
  return data;
};

export const adminUploadCoursePromptFileRequest = async (courseId, file) => {
  const fd = new FormData();
  fd.append("promptFile", file);
  const { data } = await api.post(`/admin/courses/${courseId}/prompt-file`, fd, { timeout: 120000 });
  return data;
};

export const adminUploadCourseModelAnswerFileRequest = async (courseId, file) => {
  const fd = new FormData();
  fd.append("modelAnswerFile", file);
  const { data } = await api.post(`/admin/courses/${courseId}/model-answer-file`, fd, { timeout: 120000 });
  return data;
};

export const adminPublishCourseRequest = async (courseId) => {
  const { data } = await api.post(`/admin/courses/${courseId}/publish`);
  return data;
};

export const adminArchiveCourseRequest = async (courseId) => {
  const { data } = await api.post(`/admin/courses/${courseId}/archive`);
  return data;
};

export const adminDeleteCourseRequest = async (courseId) => {
  const { data } = await api.delete(`/admin/courses/${courseId}`);
  return data;
};

export const adminImportCourseLessonsRequest = async (courseId, payload) => {
  const { data } = await api.post(`/admin/courses/${courseId}/import-lessons`, payload);
  return data;
};

export const adminUpdateCourseLessonsRequest = async (courseId, payload) => {
  const { data } = await api.patch(`/admin/courses/${courseId}/lessons`, payload);
  return data;
};

export const adminAssignCourseFreelancersRequest = async (courseId, payload) => {
  const { data } = await api.post(`/admin/courses/${courseId}/assign`, payload);
  return data;
};

/** Add one freelancer to a course without replacing other assignments (send modal). */
export const adminAddCourseFreelancerRequest = async (courseId, freelancerUserId) => {
  const { data } = await api.post(`/admin/courses/${courseId}/assign-one`, {
    freelancerUserId: Number(freelancerUserId),
  });
  return data;
};

/** Remove one freelancer from a course (admin "unsend"). */
export const adminRemoveCourseFreelancerRequest = async (courseId, freelancerUserId) => {
  const { data } = await api.post(`/admin/courses/${courseId}/unassign-one`, {
    freelancerUserId: Number(freelancerUserId),
  });
  return data;
};

export const adminListCourseFreelancersRequest = async (params = {}) => {
  const { data } = await api.get("/admin/courses/freelancers", { params, timeout: 30000 });
  return data;
};

// Courses (freelancer)
export const freelancerListMyCoursesRequest = async () => {
  const { data } = await api.get("/freelancer/courses");
  return data;
};

export const freelancerGetCourseSideTextAdRequest = async ({ context, courseId } = {}) => {
  const params = { context };
  if (courseId != null) params.courseId = courseId;
  const { data } = await api.get("/freelancer/course-side-text-ad", { params, timeout: 12000 });
  return data;
};

export const adminListCourseTextAdsRequest = async () => {
  const { data } = await api.get("/admin/course-text-ads");
  return data;
};

export const adminCreateCourseTextAdRequest = async (payload) => {
  const { data } = await api.post("/admin/course-text-ads", payload);
  return data;
};

export const adminUpdateCourseTextAdRequest = async (id, payload) => {
  const { data } = await api.patch(`/admin/course-text-ads/${id}`, payload);
  return data;
};

export const adminDeleteCourseTextAdRequest = async (id) => {
  const { data } = await api.delete(`/admin/course-text-ads/${id}`);
  return data;
};

export const freelancerGetCourseDetailsRequest = async (courseId) => {
  const { data } = await api.get(`/freelancer/courses/${courseId}`);
  return data;
};

export const freelancerMarkLessonCompleteRequest = async (courseId, lessonId) => {
  const { data } = await api.post(`/freelancer/courses/${courseId}/lessons/${lessonId}/complete`);
  return data;
};

export const freelancerUploadCompletedExamFileRequest = async (courseId, file) => {
  const fd = new FormData();
  fd.append("completedExamFile", file);
  const { data } = await api.post(`/freelancer/courses/${courseId}/completed-exam-file`, fd, { timeout: 120000 });
  return data;
};

export const freelancerSubmitCourseCompletionRequest = async (courseId, payload = {}) => {
  const file = payload?.auditResponseFile;
  const marks = payload?.questionMarks;
  const hasMarks = Array.isArray(marks) && marks.length > 0;
  if (file instanceof File || hasMarks) {
    const fd = new FormData();
    if (payload.auditResponseText != null && String(payload.auditResponseText).trim()) {
      fd.append("auditResponseText", String(payload.auditResponseText).trim());
    }
    if (payload.auditNotes) fd.append("auditNotes", String(payload.auditNotes).trim());
    if (file instanceof File) fd.append("auditResponseFile", file);
    if (hasMarks) fd.append("questionMarks", JSON.stringify(marks));
    const { data } = await api.post(`/freelancer/courses/${courseId}/complete`, fd, { timeout: 120000 });
    return data;
  }
  const body = { ...payload };
  delete body.auditResponseFile;
  const { data } = await api.post(`/freelancer/courses/${courseId}/complete`, body);
  return data;
};

function filenameFromContentDisposition(header) {
  if (!header) return null;
  const m = /filename="([^"]+)"/i.exec(String(header));
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

async function fetchCourseFileBlob(scope, courseId, fileKind, download = false) {
  const cid = encodeURIComponent(String(courseId));
  const kind = encodeURIComponent(String(fileKind));
  const base =
    scope === "admin" ? `/admin/courses/${cid}/files/${kind}` : `/freelancer/courses/${cid}/files/${kind}`;
  const qs = download ? "?download=1" : "";
  try {
    return await api.get(`${base}${qs}`, { responseType: "blob", timeout: 120000 });
  } catch (e) {
    await attachBlobErrorMessage(e);
    throw e;
  }
}

export async function viewFreelancerCourseFile(courseId, fileKind, fallbackName, previewWindow = null) {
  const response = await fetchCourseFileBlob("freelancer", courseId, fileKind, false);
  const name =
    filenameFromContentDisposition(response.headers?.["content-disposition"]) || fallbackName || "course-file.pdf";
  showPdfBlobInTab(previewWindow, response.data, name);
  return name;
}

export async function downloadFreelancerCourseFile(courseId, fileKind, fallbackName) {
  const response = await fetchCourseFileBlob("freelancer", courseId, fileKind, true);
  const name =
    filenameFromContentDisposition(response.headers?.["content-disposition"]) || fallbackName || "course-file.pdf";
  const blob = response.data instanceof Blob ? response.data : new Blob([response.data], { type: "application/pdf" });
  triggerBlobDownload(blob, name);
}

export async function viewFreelancerCompletedExamFile(courseId, fallbackName, previewWindow = null) {
  return viewFreelancerCourseFile(courseId, "completed-exam", fallbackName, previewWindow);
}

export async function downloadFreelancerCompletedExamFile(courseId, fallbackName) {
  return downloadFreelancerCourseFile(courseId, "completed-exam", fallbackName);
}

export async function viewAdminCourseFile(courseId, fileKind, fallbackName, previewWindow = null) {
  const response = await fetchCourseFileBlob("admin", courseId, fileKind, false);
  const name =
    filenameFromContentDisposition(response.headers?.["content-disposition"]) || fallbackName || "course-file.pdf";
  showPdfBlobInTab(previewWindow, response.data, name);
  return name;
}

export async function downloadAdminCourseFile(courseId, fileKind, fallbackName) {
  const response = await fetchCourseFileBlob("admin", courseId, fileKind, true);
  const name =
    filenameFromContentDisposition(response.headers?.["content-disposition"]) || fallbackName || "course-file.pdf";
  const blob = response.data instanceof Blob ? response.data : new Blob([response.data], { type: "application/pdf" });
  triggerBlobDownload(blob, name);
}

/* ---------- بيت المونة (Pantry House) ---------- */
export const listAdminPantryRequestsRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_HEAVY_TIMEOUT_MS } = options;
  const { data } = await api.get("/admin/pantry/requests", { params, signal, timeout });
  return data;
};

export const createAdminPantryRequestRequest = async (payload) => {
  const { data } = await api.post("/admin/pantry/requests", payload);
  return data;
};

export const getAdminPantryRequestRequest = async (id) => {
  const { data } = await api.get(`/admin/pantry/requests/${id}`);
  return data;
};

export const patchAdminPantryRequestRequest = async (id, payload) => {
  const { data } = await api.patch(`/admin/pantry/requests/${id}`, payload);
  return data;
};

export const publishAdminPantryRequestRequest = async (id) => {
  const { data } = await api.post(`/admin/pantry/requests/${id}/publish`);
  return data;
};

export const relistAdminPantryBidCollectionRequest = async (id) => {
  const { data } = await api.post(`/admin/pantry/requests/${id}/relist-bid-collection`, {}, { timeout: 30000 });
  return data;
};

export const getAdminPantryFairRankingRequest = async (id) => {
  const { data } = await api.get(`/admin/pantry/requests/${id}/fair-ranking`);
  return data;
};

export const acceptAdminPantryBidRequest = async (requestId, bidId, payload = {}) => {
  const { data } = await api.post(
    `/admin/pantry/requests/${requestId}/bids/${bidId}/accept`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

export const rejectAdminPantryBidRequest = async (requestId, bidId) => {
  const { data } = await api.post(`/admin/pantry/requests/${requestId}/bids/${bidId}/reject`);
  return data;
};

export const listAdminPantryDeliveriesRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_HEAVY_TIMEOUT_MS } = options;
  const { data } = await api.get("/admin/pantry/deliveries", { params, signal, timeout });
  return data;
};

export const approveAdminPantryDeliveryRequest = async (deliveryId, payload = {}) => {
  const { data } = await api.post(`/admin/pantry/deliveries/${deliveryId}/approve`, payload);
  return data;
};

export const requestRevisionAdminPantryDeliveryRequest = async (deliveryId, payload = {}) => {
  const { data } = await api.post(`/admin/pantry/deliveries/${deliveryId}/request-revision`, payload);
  return data;
};

export const listFreelancerPantryRequestsRequest = async () => {
  const { data } = await api.get("/freelancer/pantry/requests");
  return data;
};

export const getFreelancerPantryRequestRequest = async (id) => {
  const { data } = await api.get(`/freelancer/pantry/requests/${id}`);
  return data;
};

export const submitFreelancerPantryBidRequest = async (id, payload) => {
  const { data } = await api.post(`/freelancer/pantry/requests/${id}/bids`, payload);
  return data;
};

export const listFreelancerPantryMyWorkRequest = async () => {
  const { data } = await api.get("/freelancer/pantry/my-work");
  return data;
};

export const submitFreelancerPantryDeliveryRequest = async (id, payload) => {
  const { data } = await api.post(`/freelancer/pantry/requests/${id}/deliveries`, payload);
  return data;
};


// External (WhatsApp) order intake — freelancer submits an Order ID; Admin prices + approves.
export const submitExternalOrderIntakeRequest = async (externalOrderId) => {
  const { data } = await api.post(
    "/freelancer/external-order-intakes",
    { externalOrderId },
    { timeout: 30000 },
  );
  return data;
};

export const listMyExternalOrderIntakesRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_TIMEOUT_MS } = options;
  const { data } = await api.get("/freelancer/external-order-intakes", { params, signal, timeout });
  return data;
};

export const listAdminExternalOrderIntakesRequest = async (params = {}, options = {}) => {
  const { signal, timeout = ADMIN_LIST_TIMEOUT_MS } = options;
  const { data } = await api.get("/admin/external-order-intakes", { params, signal, timeout });
  return data;
};

export const getAdminExternalOrderIntakesPendingCountRequest = async (options = {}) => {
  const { signal } = options;
  const { data } = await api.get("/admin/external-order-intakes/pending-count", { signal, timeout: 15000 });
  return data;
};

export const getAdminExternalOrderIntakeRequest = async (id, options = {}) => {
  const { signal } = options;
  const { data } = await api.get(`/admin/external-order-intakes/${encodeURIComponent(String(id))}`, {
    signal,
    timeout: ADMIN_LIST_TIMEOUT_MS,
  });
  return data;
};

/** Creates the canonical assigned order atomically — allow time for the server transaction. */
export const approveAdminExternalOrderIntakeRequest = async (id, payload) => {
  const { data } = await api.post(
    `/admin/external-order-intakes/${encodeURIComponent(String(id))}/approve`,
    payload,
    { timeout: 60000 },
  );
  return data;
};

export const rejectAdminExternalOrderIntakeRequest = async (id, payload) => {
  const { data } = await api.post(
    `/admin/external-order-intakes/${encodeURIComponent(String(id))}/reject`,
    payload,
    { timeout: 30000 },
  );
  return data;
};

// ---------------------------------------------------------------------------
// Smart Orders S1 — customer modes (Admin) + order claim (customer)
// ---------------------------------------------------------------------------
const noCache = { headers: { "Cache-Control": "no-cache", Pragma: "no-cache" } };

export const adminSearchCustomerAccountsRequest = async (q) => {
  const { data } = await api.get("/admin/customer-accounts/search", { params: { q, _ts: Date.now() }, ...noCache });
  return data;
};

export const adminCheckCustomerPhoneRequest = async (phone) => {
  const { data } = await api.post("/admin/customer-accounts/phone-check", { phone });
  return data;
};

export const adminListAccountManagersRequest = async () => {
  const { data } = await api.get("/admin/customer-accounts/account-managers", { params: { _ts: Date.now() }, ...noCache });
  return data;
};

export const adminCustomerOrdersSummaryRequest = async () => {
  const { data } = await api.get("/admin/customer-orders/summary", { params: { _ts: Date.now() }, ...noCache });
  return data;
};

export const adminGetOrderCustomerRequest = async (orderId) => {
  const { data } = await api.get(`/admin/orders/${encodeURIComponent(orderId)}/customer`, {
    params: { _ts: Date.now() },
    ...noCache,
  });
  return data;
};

export const adminRevealGuestContactRequest = async (orderId) => {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(orderId)}/customer/reveal-contact`);
  return data;
};

export const adminSetOrderAccountManagerRequest = async (orderId, accountManagerAdminId) => {
  const { data } = await api.patch(`/admin/orders/${encodeURIComponent(orderId)}/customer/account-manager`, {
    accountManagerAdminId,
  });
  return data;
};

export const adminSetOrderCustomerPricingRequest = async (orderId, { priceAmount, priceCurrency }) => {
  const { data } = await api.patch(`/admin/orders/${encodeURIComponent(orderId)}/customer/pricing`, {
    priceAmount,
    priceCurrency,
  });
  return data;
};

export const adminRegenerateActivationLinkRequest = async (orderId) => {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(orderId)}/customer/activation-link`);
  return data;
};

export const adminCreateGuestConversionLinkRequest = async (orderId, evidence) => {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(orderId)}/customer/conversion-link`, { evidence });
  return data;
};

export const adminRevokeCustomerLinkRequest = async (orderId) => {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(orderId)}/customer/revoke-link`);
  return data;
};

export const previewOrderClaimRequest = async (token) => {
  const { data } = await api.post("/order-claims/preview", { token });
  return data;
};

export const claimOrderRequest = async (token) => {
  const { data } = await api.post("/client/order-claims/claim", { token });
  return data;
};

// ---------------------------------------------------------------------------
// Smart Orders S2 — service catalog
// ---------------------------------------------------------------------------
export const publicServiceCatalogRequest = async () => {
  const { data } = await api.get("/catalog/services", { params: { _ts: Date.now() } });
  return data;
};

export const adminServiceCatalogOrderOptionsRequest = async () => {
  const { data } = await api.get("/admin/service-catalog/order-options", { params: { _ts: Date.now() }, ...noCache });
  return data;
};

export const adminListServiceCatalogRequest = async () => {
  const { data } = await api.get("/admin/service-catalog", { params: { _ts: Date.now() }, ...noCache });
  return data;
};

export const adminGetCatalogServiceRequest = async (id) => {
  const { data } = await api.get(`/admin/service-catalog/${encodeURIComponent(id)}`, { params: { _ts: Date.now() }, ...noCache });
  return data;
};

export const adminCreateCatalogServiceRequest = async (definition) => {
  const { data } = await api.post("/admin/service-catalog", { definition });
  return data;
};

export const adminUpdateCatalogServiceRequest = async (id, definition, changeNote) => {
  const { data } = await api.put(`/admin/service-catalog/${encodeURIComponent(id)}`, { definition, changeNote });
  return data;
};

export const adminSetCatalogServiceActiveRequest = async (id, active) => {
  const { data } = await api.patch(`/admin/service-catalog/${encodeURIComponent(id)}/active`, { active });
  return data;
};

// ---------------------------------------------------------------------------
// Smart Orders S3 — quotes, payment, assignment offers, terms
// ---------------------------------------------------------------------------
const oid = (id) => encodeURIComponent(id);
export const adminGetOrderCommercialRequest = async (orderId) =>
  (await api.get(`/admin/orders/${oid(orderId)}/commercial`, { params: { _ts: Date.now() }, ...noCache })).data;
export const adminIssueQuoteRequest = async (orderId, input) => (await api.post(`/admin/orders/${oid(orderId)}/quotes`, input)).data;
export const adminCancelQuoteRequest = async (orderId, reason) => (await api.post(`/admin/orders/${oid(orderId)}/quotes/cancel`, { reason })).data;
export const adminGuestQuoteLinkRequest = async (orderId) => (await api.post(`/admin/orders/${oid(orderId)}/quotes/guest-link`)).data;
export const adminRecordQuoteAcceptanceRequest = async (orderId, evidence) =>
  (await api.post(`/admin/orders/${oid(orderId)}/quotes/record-acceptance`, { evidence })).data;
export const adminCreateAssignmentOfferRequest = async (orderId, input) =>
  (await api.post(`/admin/orders/${oid(orderId)}/assignment-offers`, input)).data;
export const adminCancelAssignmentOfferRequest = async (orderId, reason) =>
  (await api.post(`/admin/orders/${oid(orderId)}/assignment-offers/cancel`, { reason })).data;
export const adminAuthorizeWorkRequest = async (orderId, reason) =>
  (await api.post(`/admin/orders/${oid(orderId)}/work-authorizations`, { reason })).data;
export const adminRequestCompensationChangeRequest = async (orderId, input) =>
  (await api.post(`/admin/orders/${oid(orderId)}/compensation-changes`, input)).data;
export const clientAcceptQuoteRequest = async (orderId) => (await api.post(`/client/orders/${oid(orderId)}/quote/accept`, { channel: "customer_web" })).data;
export const clientQuoteCheckoutRequest = async (orderId) => (await api.post(`/client/orders/${oid(orderId)}/quote/checkout`, { channel: "web" })).data;
export const guestQuoteViewRequest = async (token, event = null) => (await api.post("/guest-quotes/view", { token, event })).data;
export const guestQuoteCheckoutRequest = async (token) => (await api.post("/guest-quotes/checkout", { token })).data;
export const freelancerListAssignmentOffersRequest = async () =>
  (await api.get("/freelancer/assignment-offers", { params: { _ts: Date.now() }, ...noCache })).data;
export const freelancerAcceptAssignmentOfferRequest = async (offerId) => (await api.post(`/freelancer/assignment-offers/${oid(offerId)}/accept`)).data;
export const freelancerRejectAssignmentOfferRequest = async (offerId, reasonCode) =>
  (await api.post(`/freelancer/assignment-offers/${oid(offerId)}/reject`, { reasonCode })).data;
export const freelancerRespondToChangeRequest = async (changeId, approve) =>
  (await api.post(`/freelancer/commercial-changes/${oid(changeId)}/respond`, { approve })).data;

// ---------------------------------------------------------------------------
// Smart Orders S5/S6 — finance engine, multi-service items, rewards, management report (Admin)
// ---------------------------------------------------------------------------
const fresh = (params = {}) => ({ params: { ...params, _ts: Date.now() }, ...noCache });
export const adminFinancePoliciesRequest = async () => (await api.get("/admin/finance/policies", fresh())).data;
export const adminFinancePolicyHistoryRequest = async (key) =>
  (await api.get(`/admin/finance/policies/${oid(key)}/history`, fresh())).data;
export const adminSetFinancePolicyRequest = async (key, input) => (await api.post(`/admin/finance/policies/${oid(key)}`, input)).data;
export const adminListFxSnapshotsRequest = async (currency = "") =>
  (await api.get("/admin/finance/fx-snapshots", fresh(currency ? { currency } : {}))).data;
export const adminCreateFxSnapshotRequest = async (input) => (await api.post("/admin/finance/fx-snapshots", input)).data;
export const adminListPaymentExceptionsRequest = async (status = "open") =>
  (await api.get("/admin/finance/payment-exceptions", fresh({ status }))).data;
export const adminResolvePaymentExceptionRequest = async (id, input) =>
  (await api.post(`/admin/finance/payment-exceptions/${oid(id)}/resolve`, input)).data;
export const adminGetOrderFinanceRequest = async (orderId, fxIds = []) =>
  (await api.get(`/admin/orders/${oid(orderId)}/finance`, fresh(fxIds.length ? { fx: fxIds.join(",") } : {}))).data;
export const adminRecordOrderCostRequest = async (orderId, input) => (await api.post(`/admin/orders/${oid(orderId)}/finance/costs`, input)).data;
export const adminVoidOrderCostRequest = async (costId, reason) => (await api.post(`/admin/finance/costs/${oid(costId)}/void`, { reason })).data;
export const adminRecordOrderAdjustmentRequest = async (orderId, input) =>
  (await api.post(`/admin/orders/${oid(orderId)}/finance/adjustments`, input)).data;
export const adminCloseSettlementRequest = async (orderId, input) =>
  (await api.post(`/admin/orders/${oid(orderId)}/finance/settlements`, input)).data;
export const adminQuoteSuggestionRequest = async (orderId) => (await api.get(`/admin/orders/${oid(orderId)}/quote-suggestion`, fresh())).data;
export const adminListServiceItemsRequest = async (orderId) => (await api.get(`/admin/orders/${oid(orderId)}/service-items`, fresh())).data;
export const adminAddServiceItemRequest = async (orderId, input) => (await api.post(`/admin/orders/${oid(orderId)}/service-items`, input)).data;
export const adminRemoveServiceItemRequest = async (orderId, itemId) =>
  (await api.post(`/admin/orders/${oid(orderId)}/service-items/${oid(itemId)}/remove`)).data;
export const adminFinanceReportRequest = async ({ from, to, categoryId } = {}) =>
  (await api.get("/admin/finance/reports/summary", fresh({ from, to, ...(categoryId ? { categoryId } : {}) }))).data;
export const adminMyRewardsRequest = async () => (await api.get("/admin/finance/rewards/mine", fresh())).data;
export const adminRewardStaffRequest = async () => (await api.get("/admin/finance/rewards/staff", fresh())).data;
export const adminListRewardPeriodsRequest = async () => (await api.get("/admin/finance/rewards/periods", fresh())).data;
export const adminCreateRewardPeriodRequest = async (month) => (await api.post("/admin/finance/rewards/periods", { month })).data;
export const adminGetRewardPeriodRequest = async (id) => (await api.get(`/admin/finance/rewards/periods/${oid(id)}`, fresh())).data;
export const adminSetRewardWeightsRequest = async (id, weights) =>
  (await api.put(`/admin/finance/rewards/periods/${oid(id)}/weights`, { weights })).data;
export const adminCopyPreviousRewardWeightsRequest = async (id) =>
  (await api.post(`/admin/finance/rewards/periods/${oid(id)}/copy-previous-weights`)).data;
export const adminApproveRewardPeriodRequest = async (id) => (await api.post(`/admin/finance/rewards/periods/${oid(id)}/approve`)).data;
export const adminCloseRewardPeriodRequest = async (id) => (await api.post(`/admin/finance/rewards/periods/${oid(id)}/close`)).data;
export const adminMarkRewardPeriodPaidRequest = async (id, paymentReference) =>
  (await api.post(`/admin/finance/rewards/periods/${oid(id)}/mark-paid`, { paymentReference })).data;
export const adminAddRewardAdjustmentRequest = async (id, input) =>
  (await api.post(`/admin/finance/rewards/periods/${oid(id)}/adjustments`, input)).data;
