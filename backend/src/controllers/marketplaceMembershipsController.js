const marketplaceMembershipsService = require("../services/marketplaceMembershipsService");
const marketplaceMembershipCyclesService = require("../services/marketplaceMembershipCyclesService");
const marketplacePriorityBidUsageService = require("../services/marketplacePriorityBidUsageService");

async function getMyMarketplaceMembership(req, res, next) {
  try {
    const freelancerUserId = req.auth?.userId || req.user?.sub;
    const snapshot = await marketplaceMembershipsService.getFreelancerMarketplaceMembershipSnapshot(
      freelancerUserId,
    );
    return res.json({
      success: true,
      data: snapshot,
    });
  } catch (err) {
    return next(err);
  }
}

async function listAdminMarketplaceMemberships(req, res, next) {
  try {
    const freelancerUserId = req.query.freelancerUserId || null;
    const limit = req.query.limit;
    const offset = req.query.offset;
    const rows = await marketplaceMembershipsService.listMarketplaceMembershipsForAdmin({
      freelancerUserId,
      limit,
      offset,
    });
    return res.json({ success: true, data: rows });
  } catch (err) {
    return next(err);
  }
}

async function getAdminMarketplaceMembership(req, res, next) {
  try {
    const membership = await marketplaceMembershipsService.getMarketplaceMembershipById(req.params.id);
    if (!membership) {
      return res.status(404).json({
        success: false,
        code: "MEMBERSHIP_NOT_FOUND",
        message: "عضوية Marketplace غير موجودة.",
      });
    }
    const cycle = await marketplaceMembershipCyclesService.getCurrentActiveCycle(membership.id);
    const allowance = cycle
      ? {
          allowed: cycle.priorityBidUsesAllowed,
          used: cycle.priorityBidUsesConsumed,
          remaining: cycle.priorityBidUsesRemaining,
        }
      : null;
    return res.json({
      success: true,
      data: {
        membership,
        currentCycle: cycle,
        priorityBid: allowance,
        // Payment integration not built in Phase 3
        paymentIntegration: "not_wired",
      },
    });
  } catch (err) {
    return next(err);
  }
}

/** Internal reconciliation tick — secret-gated; no Freelancer consume endpoint. */
async function runMembershipCyclesReconcileTick(req, res, next) {
  try {
    const result =
      await marketplaceMembershipCyclesService.reconcileAllMarketplaceMembershipCycles({
        limit: req.body?.limit || 200,
      });
    return res.json({ success: true, data: result });
  } catch (err) {
    return next(err);
  }
}

async function activateStarter(req, res, next) {
  try {
    // Legacy path → start trial (identity + training). Prefer /starter/start-trial.
    const out = await marketplaceMembershipsService.startStarterTrial({
      freelancerUserId: req.auth?.userId || req.user?.id,
      actorUserId: req.auth?.userId || req.user?.id,
    });
    return res.status(out?.idempotent ? 200 : 201).json({ success: true, data: out });
  } catch (err) {
    return next(err);
  }
}

async function startStarterTrial(req, res, next) {
  try {
    const out = await marketplaceMembershipsService.startStarterTrial({
      freelancerUserId: req.auth?.userId || req.user?.id,
      actorUserId: req.auth?.userId || req.user?.id,
    });
    return res.status(out?.idempotent ? 200 : 201).json({ success: true, data: out });
  } catch (err) {
    return next(err);
  }
}

async function requestPaidActivation(req, res, next) {
  try {
    const activation = require("../services/marketplaceMembershipActivationRequestService");
    const out = await activation.createActivationRequest({
      freelancerUserId: req.auth?.userId || req.user?.id,
      marketplacePlanId: Number(req.body.marketplacePlanId),
      // A freelancer cannot declare their own payment; staff confirm it before approving.
      paymentRecordedAt: null,
    });
    return res.status(201).json({ success: true, data: out });
  } catch (err) {
    return next(err);
  }
}

async function approveActivationRequest(req, res, next) {
  try {
    const activation = require("../services/marketplaceMembershipActivationRequestService");
    const out = await activation.approveActivationRequest({
      requestId: Number(req.params.requestId),
      actorUserId: req.user?.id || req.auth?.userId,
    });
    return res.json({ success: true, data: out });
  } catch (err) {
    return next(err);
  }
}

async function rejectActivationRequest(req, res, next) {
  try {
    const activation = require("../services/marketplaceMembershipActivationRequestService");
    const out = await activation.rejectActivationRequest({
      requestId: Number(req.params.requestId),
      actorUserId: req.user?.id || req.auth?.userId,
      reason: req.body?.reason || null,
    });
    return res.json({ success: true, data: out });
  } catch (err) {
    return next(err);
  }
}

/**
 * Marketplace-M2: Stripe Checkout for SILVER/PRO/ELITE.
 * Does NOT grant membership — M3 webhook only.
 */
async function createMarketplaceMembershipCheckout(req, res, next) {
  try {
    const checkoutService = require("../services/marketplaceMembershipCheckoutService");
    const freelancerUserId = req.auth?.userId ?? req.user?.sub ?? req.user?.id;
    const planCode = req.body?.planCode ?? req.body?.tierCode;
    const { parseAllowlistedUiLocale, channelFromRequest } = require("../utils/requestUiLocale");
    const result = await checkoutService.createMarketplaceMembershipCheckoutSession({
      freelancerUserId,
      planCode,
      locale: parseAllowlistedUiLocale(req.headers["accept-language"] || req.body?.locale, "ar"),
      channel: channelFromRequest(req),
    });
    return res.status(201).json({ success: true, data: result });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/freelancer/marketplace-membership/checkout-attempts
 * The caller's own unresolved checkouts, reconciled with Stripe: [{ marketplacePlanId, planCode, state }]
 * with state open | processing | unknown. Never returns checkout URLs or session ids
 * (resuming goes through POST checkout, which re-checks ownership and eligibility).
 */
async function getMyMarketplaceMembershipCheckoutAttempts(req, res, next) {
  try {
    const attemptsService = require("../services/marketplaceMembershipCheckoutAttemptsService");
    const freelancerUserId = req.auth?.userId ?? req.user?.sub ?? req.user?.id;
    const data = await attemptsService.listMembershipCheckoutAttempts(freelancerUserId);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getMyMarketplaceMembership,
  getMyMarketplaceMembershipCheckoutAttempts,
  listAdminMarketplaceMemberships,
  getAdminMarketplaceMembership,
  runMembershipCyclesReconcileTick,
  activateStarter,
  startStarterTrial,
  requestPaidActivation,
  approveActivationRequest,
  rejectActivationRequest,
  createMarketplaceMembershipCheckout,
  // Exported for route wiring clarity — usage mutations stay internal
  _internalUsageService: marketplacePriorityBidUsageService,
};
