const express = require("express");
const { requireAuth, requireSuperAdmin } = require("../middleware/rbacMiddleware");
const validateRequest = require("../middleware/validateRequest");
const { adminWriteLimiter } = require("../middleware/orderWriteRateLimiters");
const controller = require("../controllers/superAdminUsersControlController");
const {
  userIdParam,
  userSectionValidators,
  listUsersValidators,
  patchAccountValidators,
  patchIdentityValidators,
  patchMembershipValidators,
  bulkActionsValidators,
  readinessActionValidators,
} = require("../validators/superAdminUsersControlValidators");

const router = express.Router();

const guard = [requireAuth, requireSuperAdmin];
const writeGuard = [...guard, adminWriteLimiter];

router.get("/users/stats", ...guard, controller.getStats);
router.get("/users", ...guard, listUsersValidators, validateRequest, controller.listUsers);
router.get("/users/:userId", ...guard, userIdParam, validateRequest, controller.getUserDetail);
// UCC 3.0: lazily loaded, server-paginated workspace sections (read-only, Super Admin only).
router.get(
  "/users/:userId/workspace/:section",
  ...guard,
  userSectionValidators,
  validateRequest,
  controller.getUserSection,
);
router.get("/users/:userId/readiness", ...guard, userIdParam, validateRequest, controller.getReadiness);
router.post(
  "/users/:userId/readiness/actions",
  ...writeGuard,
  readinessActionValidators,
  validateRequest,
  controller.runReadinessAction,
);
router.patch(
  "/users/:userId/account",
  ...writeGuard,
  patchAccountValidators,
  validateRequest,
  controller.patchAccount,
);
router.patch(
  "/users/:userId/identity",
  ...writeGuard,
  patchIdentityValidators,
  validateRequest,
  controller.patchIdentity,
);
router.patch(
  "/users/:userId/membership",
  ...writeGuard,
  patchMembershipValidators,
  validateRequest,
  controller.patchMembership,
);
router.post(
  "/users/bulk-actions",
  ...writeGuard,
  bulkActionsValidators,
  validateRequest,
  controller.bulkActions,
);

module.exports = router;
