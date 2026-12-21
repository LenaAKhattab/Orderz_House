const express = require("express");
const { requireAuth, requireAdmin } = require("../middleware/rbacMiddleware");
const controller = require("../controllers/freelancerAccountActivationKycController");

const router = express.Router();
/** Web-Admin-A1: identity KYC queue — admin + super_admin (Flutter Super Admin parity). */
const guard = [requireAuth, requireAdmin];

router.get("/freelancer-activation-requests", ...guard, controller.listActivationRequests);
/* Approved identities archive export — registered before "/:id" routes. */
router.get(
  "/freelancer-activation-requests/approved-export/summary",
  ...guard,
  controller.approvedExportSummary,
);
router.get(
  "/freelancer-activation-requests/approved-export/progress",
  ...guard,
  controller.approvedExportProgress,
);
router.post(
  "/freelancer-activation-requests/approved-export/tickets",
  ...guard,
  controller.createApprovedExportTicket,
);
// Authenticated by the single-use, 5-minute ticket minted after password re-auth.
router.get(
  "/freelancer-activation-requests/approved-export/download/:token",
  controller.downloadApprovedExport,
);
router.get(
  "/freelancer-activation-requests/:id/combined-image",
  ...guard,
  controller.downloadApprovedIdentityImage,
);
router.get("/freelancer-activation-requests/:id", ...guard, controller.getActivationRequest);
router.post(
  "/freelancer-activation-requests/:id/approve",
  ...guard,
  controller.approveActivationRequest,
);
router.post(
  "/freelancer-activation-requests/:id/reject",
  ...guard,
  controller.rejectActivationRequest,
);
router.post(
  "/freelancer-activation-requests/:id/recapture",
  ...guard,
  controller.requestIdentityRecapture,
);
router.post(
  "/freelancer-activation-requests/:id/print-audit",
  ...guard,
  controller.recordIdentityPrint,
);
router.get(
  "/freelancer-activation-requests/:id/files/:side",
  ...guard,
  controller.downloadActivationRequestFile,
);

module.exports = router;
