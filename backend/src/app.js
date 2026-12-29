const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const morgan = require("morgan");
const path = require("node:path");
const stripeWebhookRoutes = require("./routes/stripeWebhookRoutes");
const referralRoutes = require("./routes/referralRoutes");
const superAdminReferralRoutes = require("./routes/superAdminReferralRoutes");
const healthRoutes = require("./routes/healthRoutes");
const authRoutes = require("./routes/authRoutes");
const categoriesRoutes = require("./routes/categoriesRoutes");
const plansRoutes = require("./routes/plansRoutes");
const planPagesRoutes = require("./routes/planPagesRoutes");
const marketplaceMembershipPlansRoutes = require("./routes/marketplaceMembershipPlansRoutes");
const defaultPlanCatalogRoutes = require("./routes/defaultPlanCatalogRoutes");
const superAdminDefaultPlanCatalogRoutes = require("./routes/superAdminDefaultPlanCatalogRoutes");
const publicPlansContentRoutes = require("./routes/publicPlansContentRoutes");
const publicSpecialOfferPackageRoutes = require("./routes/publicSpecialOfferPackageRoutes");
const superAdminPublicPlansContentRoutes = require("./routes/superAdminPublicPlansContentRoutes");
const superAdminSpecialOfferPackageRoutes = require("./routes/superAdminSpecialOfferPackageRoutes");
const superAdminTrainingPackagesRoutes = require("./routes/superAdminTrainingPackagesRoutes");
const superAdminMarketplaceMembershipPlansRoutes = require("./routes/superAdminMarketplaceMembershipPlansRoutes");
const superAdminMarketplaceEconomySettingsRoutes = require("./routes/superAdminMarketplaceEconomySettingsRoutes");
const superAdminMarketplaceArticlesRoutes = require("./routes/superAdminMarketplaceArticlesRoutes");
const superAdminMarketplaceArticleApplicationsRoutes = require("./routes/superAdminMarketplaceArticleApplicationsRoutes");
const marketplaceArticlesRoutes = require("./routes/marketplaceArticlesRoutes");
const freelancerMarketplaceArticleApplicationsRoutes = require("./routes/freelancerMarketplaceArticleApplicationsRoutes");
const freelancerBildazoAuthorLinkRoutes = require("./routes/freelancerBildazoAuthorLinkRoutes");
const superAdminBildazoAuthorLinkRoutes = require("./routes/superAdminBildazoAuthorLinkRoutes");
const adminPlanPagesRoutes = require("./routes/adminPlanPagesRoutes");
const adminPlansRoutes = require("./routes/adminPlansRoutes");
const adminSubscriptionsRoutes = require("./routes/adminSubscriptionsRoutes");
const adminActionCenterRoutes = require("./routes/adminActionCenterRoutes");
const adminUserOpsRoutes = require("./routes/adminUserOpsRoutes");
const adminOrdersRoutes = require("./routes/adminOrdersRoutes");
const adminCoursesRoutes = require("./routes/adminCoursesRoutes");
const adminFakeOrdersRoutes = require("./routes/adminFakeOrdersRoutes");
const institutionalStorageRoutes = require("./routes/institutionalStorageRoutes");
const institutionPoolRoutes = require("./routes/institutionPoolRoutes");
const adminAdsRoutes = require("./routes/adminAdsRoutes");
const freelancerSubscriptionsRoutes = require("./routes/freelancerSubscriptionsRoutes");
const freelancerMarketplaceMembershipRoutes = require("./routes/freelancerMarketplaceMembershipRoutes");
const freelancerTrainingPackageRoutes = require("./routes/freelancerTrainingPackageRoutes");
const freelancerActivationEngineRoutes = require("./routes/freelancerActivationEngineRoutes");
const freelancerAccountActivationKycRoutes = require("./routes/freelancerAccountActivationKycRoutes");
const superAdminFreelancerActivationRoutes = require("./routes/superAdminFreelancerActivationRoutes");
const superAdminFreelancerAccountActivationKycRoutes = require("./routes/superAdminFreelancerAccountActivationKycRoutes");
const freelancerWorkTokenWalletRoutes = require("./routes/freelancerWorkTokenWalletRoutes");
const freelancerBidCreditsRoutes = require("./routes/freelancerBidCreditsRoutes");
const freelancerPriorityAuctionRoutes = require("./routes/freelancerPriorityAuctionRoutes");
const freelancerEliteDirectOrdersRoutes = require("./routes/freelancerEliteDirectOrdersRoutes");
const clientEliteDirectOrdersRoutes = require("./routes/clientEliteDirectOrdersRoutes");
const freelancerCoursesRoutes = require("./routes/freelancerCoursesRoutes");
const freelancerDashboardRoutes = require("./routes/freelancerDashboardRoutes");
const superAdminMarketplaceMembershipsRoutes = require("./routes/superAdminMarketplaceMembershipsRoutes");
const superAdminWorkTokenWalletRoutes = require("./routes/superAdminWorkTokenWalletRoutes");
const superAdminBidCreditsRoutes = require("./routes/superAdminBidCreditsRoutes");
const superAdminBidDistributionPoolsRoutes = require("./routes/superAdminBidDistributionPoolsRoutes");
const superAdminPriorityAuctionRoutes = require("./routes/superAdminPriorityAuctionRoutes");
const superAdminFairDistributionRoutes = require("./routes/superAdminFairDistributionRoutes");
const superAdminEliteDirectOrdersRoutes = require("./routes/superAdminEliteDirectOrdersRoutes");
const ordersRoutes = require("./routes/ordersRoutes");
const externalOrderIntakeRoutes = require("./routes/externalOrderIntakeRoutes");
const orderCustomerRoutes = require("./routes/orderCustomerRoutes");
const serviceCatalogRoutes = require("./routes/serviceCatalogRoutes");
const orderCommercialRoutes = require("./routes/orderCommercialRoutes");
const financeRoutes = require("./routes/financeRoutes");
const notificationsRoutes = require("./routes/notificationsRoutes");
const deviceTokensRoutes = require("./routes/deviceTokensRoutes");
const profileRoutes = require("./routes/profileRoutes");
const portalFinancialClaimsRoutes = require("./routes/portalFinancialClaimsRoutes");
const superAdminFinancialCenterRoutes = require("./routes/superAdminFinancialCenterRoutes");
const financialUserRoutes = require("./routes/financialUserRoutes");
const superAdminFinancialClaimsRoutes = require("./routes/superAdminFinancialClaimsRoutes");
const superAdminFazatSettlementsRoutes = require("./routes/superAdminFazatSettlementsRoutes");
const superAdminAnalyticsRoutes = require("./routes/superAdminAnalyticsRoutes");
const superAdminAdminsRoutes = require("./routes/superAdminAdminsRoutes");
const superAdminUsersControlRoutes = require("./routes/superAdminUsersControlRoutes");
const superAdminAccountRestrictionsRoutes = require("./routes/superAdminAccountRestrictionsRoutes");
const superAdminLegacyFreelancerInviteRoutes = require("./routes/superAdminLegacyFreelancerInviteRoutes");
const rateLimitExemptionsRoutes = require("./routes/rateLimitExemptionsRoutes");
const superAdminFeedbackRoutes = require("./routes/superAdminFeedbackRoutes");
const feedbackRoutes = require("./routes/feedbackRoutes");
const superAdminWebsiteRoutes = require("./routes/superAdminWebsiteRoutes");
const mobilePaymentReturnRoutes = require("./routes/mobilePaymentReturnRoutes");
const paymentCheckoutFunnelRoutes = require("./routes/paymentCheckoutFunnelRoutes");
const publicRoutes = require("./routes/publicRoutes");
const translationRoutes = require("./routes/translationRoutes");
const internalAutomationRoutes = require("./routes/internalAutomationRoutes");
const fazatIntegrationRoutes = require("./routes/fazatIntegrationRoutes");
const onboardingRoutes = require("./routes/onboardingRoutes");
const studyzhouseIntegrationRoutes = require("./routes/studyzhouseIntegrationRoutes");
const freelancerReadinessRoutes = require("./routes/freelancerReadinessRoutes");
const superAdminTrainingLinkRoutes = require("./routes/superAdminTrainingLinkRoutes");
const adminOnboardingRoutes = require("./routes/adminOnboardingRoutes");
const { adminPantryRouter, freelancerPantryRouter } = require("./routes/pantryRoutes");
const { notFoundMiddleware, errorMiddleware } = require("./middleware/errorMiddleware");
const { requestTimingMiddleware } = require("./middleware/requestTimingMiddleware");
const { applySecurityHeaders } = require("./middleware/securityHeaders");
const { createApiGeneralLimiter } = require("./middleware/apiRateLimiter");
const { createPublicReadLimiter } = require("./middleware/publicReadRateLimiter");
const { originGuardMiddleware } = require("./middleware/originGuardMiddleware");
const { isProduction } = require("./config/env");
const { parseAllowedClientOrigins } = require("./config/clientUrl");

const app = express();

function parseAllowedOrigins() {
  return parseAllowedClientOrigins();
}

/** Non-prod: allow any localhost / 127.0.0.1 origin so Vite port drift and OS-level CLIENT_URL do not break CORS. */
function isDevLocalOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

// Behind nginx/Render/Fly/Cloudflare/etc., trust proxy so req.ip uses X-Forwarded-For (rate limits + logs).
// Set TRUST_PROXY=0 only when the API is reached directly without a reverse proxy.
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy === "0" || trustProxy === "false") {
  /* direct connection — do not trust X-Forwarded-For */
} else if (trustProxy === "1" || trustProxy === "true") {
  app.set("trust proxy", 1);
} else if (trustProxy && /^\d+$/.test(String(trustProxy))) {
  app.set("trust proxy", Number(trustProxy));
} else if (isProduction()) {
  app.set("trust proxy", 1);
}

// Stripe webhooks require the raw body for signature verification (must run before express.json()).
app.use("/api/webhooks/stripe", express.raw({ type: "application/json" }), stripeWebhookRoutes);

// FAZ3AT partner API: capture raw body for HMAC before the global JSON parser.
app.use(
  "/api/integrations/fazat",
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || "");
    },
  }),
  fazatIntegrationRoutes,
);

// StudyzHouse qualification events (off by default). Own raw-body parser, signature and rate limit.
app.use("/api/integrations/studyzhouse", studyzhouseIntegrationRoutes);

applySecurityHeaders(app);

// Core middleware setup for parsing, CORS boundaries, and request logging.
app.use(
  cors({
    origin(origin, callback) {
      const allowed = parseAllowedOrigins();
      if (!origin) return callback(null, true);
      if (allowed.includes(origin)) return callback(null, true);
      if (!isProduction() && isDevLocalOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  }),
);
app.use(express.json());
app.use(cookieParser());
app.use(morgan("dev"));
app.use("/api", createApiGeneralLimiter());
// Relaxed bucket for homepage/public GET chrome (skipped from global_api).
app.use("/api", createPublicReadLimiter());
app.use("/api", originGuardMiddleware);
app.use("/api", requestTimingMiddleware);

// Static assets (e.g., category images) served from backend/images
app.use("/images", express.static(path.join(__dirname, "..", "images")));
// Order + KYC uploads live under backend/uploads — never expose via public static;
// use authenticated download routes only (staff/super-admin).

// Versioned API mounting keeps future domains modular (auth/orders/users/etc.).
app.use("/api/referrals", referralRoutes);
app.use("/api/super-admin/referrals", superAdminReferralRoutes);
app.use("/api", healthRoutes);
app.use("/api", publicRoutes);
app.use("/api", orderCustomerRoutes.claimRouter);
app.use("/api", serviceCatalogRoutes.publicRouter);
app.use("/api", orderCommercialRoutes.guestRouter);
app.use("/api", orderCommercialRoutes.clientRouter);
app.use("/api", translationRoutes);
// Optional: automation tick for external cron (see FAKE_ORDERS_AUTOMATION_CRON_SECRET).
app.use("/api/internal", internalAutomationRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api", categoriesRoutes);
app.use("/api", plansRoutes);
app.use("/api", planPagesRoutes);
app.use("/api", marketplaceMembershipPlansRoutes);
app.use("/api", defaultPlanCatalogRoutes);
app.use("/api", publicPlansContentRoutes);
app.use("/api", publicSpecialOfferPackageRoutes);
app.use("/api/admin", adminUserOpsRoutes);
app.use("/api/admin", adminPlansRoutes);
app.use("/api/admin", adminPlanPagesRoutes);
app.use("/api/admin", adminSubscriptionsRoutes);
app.use("/api/admin", adminActionCenterRoutes);
app.use("/api/admin", externalOrderIntakeRoutes.adminRouter);
app.use("/api/admin", orderCustomerRoutes.adminRouter);
app.use("/api/admin", serviceCatalogRoutes.adminRouter);
app.use("/api/admin", orderCommercialRoutes.adminRouter);
app.use("/api/admin", financeRoutes);
app.use("/api/admin", adminOrdersRoutes);
app.use("/api/admin", adminCoursesRoutes);
app.use("/api/admin", adminFakeOrdersRoutes);
app.use("/api/admin", adminPantryRouter);
app.use("/api/admin", institutionalStorageRoutes);
app.use("/api/institution", institutionPoolRoutes);
app.use("/api/admin", adminAdsRoutes);
app.use("/api/freelancer", freelancerSubscriptionsRoutes);
app.use("/api/freelancer", freelancerMarketplaceMembershipRoutes);
app.use("/api/freelancer", freelancerTrainingPackageRoutes);
app.use("/api/freelancer", freelancerActivationEngineRoutes);
app.use("/api/freelancer", freelancerAccountActivationKycRoutes);
app.use("/api/freelancer", freelancerWorkTokenWalletRoutes); // LEGACY_DEPRECATED_WORK_TOKEN_MODEL (read retained)
app.use("/api/freelancer", freelancerBidCreditsRoutes);
app.use("/api/freelancer", freelancerMarketplaceArticleApplicationsRoutes);
app.use("/api/freelancer", freelancerBildazoAuthorLinkRoutes);
app.use("/api/freelancer", freelancerPriorityAuctionRoutes);
app.use("/api/freelancer", freelancerEliteDirectOrdersRoutes);
app.use("/api/freelancer", externalOrderIntakeRoutes.freelancerRouter);
app.use("/api/freelancer", orderCommercialRoutes.freelancerRouter);
app.use("/api/freelancer", freelancerCoursesRoutes);
app.use("/api/freelancer", freelancerReadinessRoutes);
app.use("/api/freelancer", freelancerDashboardRoutes);
app.use("/api/freelancer", freelancerPantryRouter);
app.use("/api/portal", portalFinancialClaimsRoutes);
app.use("/api/superadmin/financial-center", superAdminFinancialCenterRoutes);
app.use("/api/financial-user", financialUserRoutes);
app.use("/api/super-admin", superAdminFinancialClaimsRoutes);
app.use("/api/super-admin", superAdminFazatSettlementsRoutes);
app.use("/api/super-admin", superAdminAdminsRoutes);
app.use("/api/super-admin", superAdminUsersControlRoutes);
app.use("/api/super-admin", superAdminAccountRestrictionsRoutes);
app.use("/api/super-admin", superAdminTrainingLinkRoutes);
app.use("/api/super-admin", superAdminLegacyFreelancerInviteRoutes);
app.use("/api/super-admin", superAdminWebsiteRoutes);
app.use("/api/super-admin", rateLimitExemptionsRoutes);
app.use("/api/super-admin", superAdminFeedbackRoutes);
app.use("/api/super-admin", superAdminMarketplaceMembershipPlansRoutes);
app.use("/api/super-admin", superAdminDefaultPlanCatalogRoutes);
app.use("/api/super-admin", superAdminPublicPlansContentRoutes);
app.use("/api/super-admin", superAdminSpecialOfferPackageRoutes);
app.use("/api/super-admin", superAdminTrainingPackagesRoutes);
app.use("/api/super-admin", superAdminMarketplaceEconomySettingsRoutes);
app.use("/api/super-admin", superAdminMarketplaceArticlesRoutes);
app.use("/api/super-admin", superAdminMarketplaceArticleApplicationsRoutes);
app.use("/api/super-admin", superAdminBildazoAuthorLinkRoutes);
app.use("/api", marketplaceArticlesRoutes);
app.use("/api/super-admin", superAdminMarketplaceMembershipsRoutes);
app.use("/api/super-admin", superAdminFreelancerActivationRoutes);
app.use("/api/super-admin", superAdminFreelancerAccountActivationKycRoutes);
app.use("/api/super-admin", superAdminWorkTokenWalletRoutes); // LEGACY_DEPRECATED_WORK_TOKEN_MODEL
app.use("/api/super-admin", superAdminBidCreditsRoutes);
app.use("/api/super-admin", superAdminBidDistributionPoolsRoutes);
app.use("/api/super-admin", superAdminPriorityAuctionRoutes);
app.use("/api/super-admin", superAdminFairDistributionRoutes);
app.use("/api/super-admin", superAdminEliteDirectOrdersRoutes);
app.use("/api", feedbackRoutes);
app.use("/api/payments", paymentCheckoutFunnelRoutes);
app.use("/api", onboardingRoutes);
app.use("/api/admin", adminOnboardingRoutes);
app.use("/api/superadmin", superAdminAnalyticsRoutes);
app.use("/api", clientEliteDirectOrdersRoutes);
app.use("/api", ordersRoutes);
app.use("/api", notificationsRoutes);
app.use("/api", deviceTokensRoutes);

// Mobile Stripe return bridge (HTTPS → custom scheme). Not under /api — public GET for Stripe redirect.
app.use(mobilePaymentReturnRoutes);

app.use(notFoundMiddleware);
app.use(errorMiddleware);

module.exports = app;
