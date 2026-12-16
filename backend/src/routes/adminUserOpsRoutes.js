const express = require("express");
const { body, param, query } = require("express-validator");
const { requireAuth, requireAnyRole } = require("../middleware/rbacMiddleware");
const validateRequest = require("../middleware/validateRequest");
const { adminWriteLimiter } = require("../middleware/orderWriteRateLimiters");
const service = require("../services/adminUserOpsService");

/**
 * Android staff user operations (admin + super_admin). Narrow scope — see adminUserOpsService.
 * The Super Admin Users Control Center (/api/super-admin/users) keeps its super_admin-only guard.
 */
const router = express.Router();
const guard = [requireAuth, requireAnyRole(["admin", "super_admin"])];
const writeGuard = [...guard, adminWriteLimiter];

const userIdParam = [param("userId").isInt({ min: 1 }).withMessage("Invalid user id.")];
const reasonBody = body("reason").isString().trim().isLength({ min: 3, max: 4000 }).withMessage("Reason is required.");

function actorRole(req) {
  return String(req.auth?.primaryRole || req.user?.role || "").toLowerCase();
}

router.get(
  "/user-ops/users",
  ...guard,
  [
    query("q").optional().isString().trim().isLength({ max: 120 }),
    query("page").optional().isInt({ min: 1 }),
    query("limit").optional().isInt({ min: 1, max: 50 }),
  ],
  validateRequest,
  async (req, res, next) => {
    try {
      const data = await service.searchFreelancers({
        q: req.query.q || "",
        page: Number(req.query.page) || 1,
        limit: Number(req.query.limit) || 20,
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  },
);

router.get("/user-ops/users/:userId", ...guard, userIdParam, validateRequest, async (req, res, next) => {
  try {
    const data = await service.getUserOpsView(req.params.userId);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
});

router.post(
  "/user-ops/users/:userId/plan",
  ...writeGuard,
  [...userIdParam, body("planId").isInt({ min: 1 }).withMessage("planId is required."), reasonBody],
  validateRequest,
  async (req, res, next) => {
    try {
      const data = await service.changePlan({
        actorUserId: req.auth?.userId,
        userId: req.params.userId,
        planId: req.body.planId,
        reason: req.body.reason,
        requestId: req.id || null,
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  },
);

router.post(
  "/user-ops/users/:userId/activate",
  ...writeGuard,
  [...userIdParam, reasonBody],
  validateRequest,
  async (req, res, next) => {
    try {
      const data = await service.activateAccount({
        actorUserId: req.auth?.userId,
        actorRole: actorRole(req),
        userId: req.params.userId,
        reason: req.body.reason,
        requestId: req.id || null,
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  },
);

module.exports = router;
