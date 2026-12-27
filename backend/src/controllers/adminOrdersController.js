const ordersService = require("../services/ordersService");
const orderCustomerService = require("../services/orderCustomerService");
const serviceCatalogSchema = require("../services/serviceCatalogSchema");
const adminUsersService = require("../services/adminUsersService");
const { pipeOrderFileToResponse } = require("../utils/pipeOrderFileDownload");

function parsePreferredSkills(raw) {
  if (raw === undefined || raw === null || raw === "") return [];
  if (Array.isArray(raw)) return raw;
  const s = String(raw).trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    // Accept comma-separated as a fallback for simpler clients
    return s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }
}

const createInternalOrder = async (req, res, next) => {
  try {
    // Admin internal orders: description is the only long-form text. Legacy multipart fields
    // (`notes`, `additionalNotes`, etc.) are not read and have no effect if a cached client sends them.
    const actorRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role;
    let extraCategoryIds = [];
    try {
      const raw = req.body.extraCategoryIds;
      if (raw === undefined || raw === null || raw === "") {
        extraCategoryIds = [];
      } else if (Array.isArray(raw)) {
        extraCategoryIds = raw;
      } else {
        const parsed = JSON.parse(String(raw));
        extraCategoryIds = Array.isArray(parsed) ? parsed : [];
      }
    } catch {
      extraCategoryIds = [];
    }
    let extraCategoryDetails = {};
    try {
      const raw = req.body.extraCategoryDetails;
      if (raw === undefined || raw === null || raw === "") {
        extraCategoryDetails = {};
      } else if (typeof raw === "object" && !Array.isArray(raw)) {
        extraCategoryDetails = raw;
      } else {
        const parsed = JSON.parse(String(raw));
        extraCategoryDetails = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      }
    } catch {
      extraCategoryDetails = {};
    }
    const payload = {
      orderCode: req.body.orderCode,
      title: req.body.title,
      description: req.body.description,
      categoryId: req.body.categoryId,
      subcategoryId: req.body.subcategoryId || null,
      subSubcategoryId: req.body.subSubcategoryId || null,
      projectType: req.body.projectType,
      budget: req.body.budget ?? null,
      bidBudgetMin: req.body.bidBudgetMin ?? null,
      bidBudgetMax: req.body.bidBudgetMax ?? null,
      durationValue: req.body.durationValue,
      durationUnit: req.body.durationUnit,
      preferredSkills: parsePreferredSkills(req.body.preferredSkills),
      assignedFreelancerId: req.body.assignedFreelancerId || null,
      archive: String(req.body.archive || "").toLowerCase() === "true",
      extraCategoryIds,
      extraCategoryDetails,
      // Smart Orders S1: explicit customer mode (absent -> legacy internal order, unchanged).
      customer: orderCustomerService.parseCustomerInput(req.body.customer),
      // Smart Orders S2: catalog service + dynamic values (absent → legacy free-form order).
      serviceForm: serviceCatalogSchema.parseServiceFormInput(req.body.serviceForm),
      // Smart Orders S3: offer acceptance deadline (hours) when a freelancer is chosen for a customer order.
      offerDeadlineHours: req.body.offerDeadlineHours ? Number(req.body.offerDeadlineHours) : null,
    };

    const order = await ordersService.createInternalOrder({
      actorUserId: req.auth.userId,
      actorRole,
      payload,
      uploadedFiles: req.files || [],
      options: { returnCustomerLink: true },
    });
    const customerLink = order?.customerLink
      ? { claimUrl: order.customerLink.claimUrl, expiresAt: order.customerLink.expiresAt }
      : null;
    const customer = payload.customer ? await orderCustomerService.getAdminOrderCustomer(order.id) : null;
    return res.status(201).json({ success: true, data: { order, customer, customerLink } });
  } catch (err) {
    return next(err);
  }
};

const listInternalOrders = async (req, res, next) => {
  try {
    const limit = req.query.limit;
    const offset = req.query.offset;
    const orders = await ordersService.listAdminInternalOrders({
      limit,
      offset,
      customerMode: req.query.customerMode,
      channel: req.query.channel,
    });
    return res.status(200).json({ success: true, data: { orders } });
  } catch (err) {
    return next(err);
  }
};

const listOrderFollowUp = async (req, res, next) => {
  try {
    const role = req.auth?.primaryRole || req.auth?.legacyRole;
    const data = await require("../services/orderFollowUpService").listOrderFollowUp({
      kind: req.query.kind,
      limit: req.query.limit,
      offset: req.query.offset,
      isSuperAdmin: req.auth?.isSuperAdmin === true || role === "super_admin",
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const getInternalOrder = async (req, res, next) => {
  try {
    const order = await ordersService.getOrderById(req.params.id);
    if (!order || !["admin_created", "super_admin_created"].includes(order.sourceType)) {
      const err = new Error("الطلب غير موجود.");
      err.statusCode = 404;
      throw err;
    }
    const viewerRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role || "admin";
    await ordersService.enrichOrderWithSubmissionHistory(order, viewerRole);
    return res.status(200).json({ success: true, data: { order } });
  } catch (err) {
    return next(err);
  }
};

function queryBoolTrue(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "true" || s === "1";
}

const searchFreelancers = async (req, res, next) => {
  try {
    const eligibleOnly = queryBoolTrue(req.query.eligibleOnly) || queryBoolTrue(req.query.onlyActiveSubscription);
    const statusRaw = req.query.status != null && String(req.query.status).trim() !== "" ? String(req.query.status).trim() : "all";
    const freelancers = await adminUsersService.searchFreelancers({
      search: String(req.query.search || req.query.q || "").trim(),
      q: req.query.q,
      limit: req.query.limit,
      eligibleOnly,
      onlyActiveSubscription: false,
      status: statusRaw,
    });
    return res.status(200).json({ success: true, data: { freelancers } });
  } catch (err) {
    return next(err);
  }
};

const activateArchivedOrder = async (req, res, next) => {
  try {
    const actorRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role;
    if (actorRole !== "admin" && actorRole !== "super_admin") {
      const err = new Error("Forbidden");
      err.statusCode = 403;
      throw err;
    }
    const order = await ordersService.activateArchivedInternalOrder({ orderId: req.params.id });
    return res.status(200).json({ success: true, data: { order } });
  } catch (err) {
    return next(err);
  }
};

const acceptTakenOrder = async (req, res, next) => {
  try {
    const actorRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role;
    if (actorRole !== "admin" && actorRole !== "super_admin") {
      const err = new Error("Forbidden");
      err.statusCode = 403;
      throw err;
    }
    const order = await ordersService.approvePoolClaimAdmin({ actorUserId: req.auth.userId, orderId: req.params.id, claimId: req.body.claimId });
    return res.status(200).json({ success: true, data: { order } });
  } catch (err) {
    return next(err);
  }
};

const listInternalOrderBids = async (req, res, next) => {
  try {
    const out = await ordersService.listInternalOrderBidsForAdmin({ orderId: req.params.id });
    return res.status(200).json({ success: true, data: out });
  } catch (err) {
    return next(err);
  }
};

const approveInternalPricedBid = async (req, res, next) => {
  try {
    const actorRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role;
    if (actorRole !== "admin" && actorRole !== "super_admin") {
      const err = new Error("Forbidden");
      err.statusCode = 403;
      throw err;
    }
    const result = await ordersService.approveInternalPricedBidAdmin({
      actorUserId: req.auth.userId,
      orderId: req.params.id,
      bidId: req.params.bidId,
    });
    return res.status(200).json({
      success: true,
      data: {
        order: result.order,
        alreadyApplied: result.alreadyApplied === true,
      },
    });
  } catch (err) {
    return next(err);
  }
};

const cancelOpenBiddingOrderWithoutSelection = async (req, res, next) => {
  try {
    const out = await ordersService.endOpenBiddingOrderWithoutSelection({
      orderId: req.params.id,
      actorUserId: req.auth.userId,
      actorRole: "admin",
      reason: "admin_cancelled_before_selection",
    });
    return res.status(200).json({ success: true, data: out });
  } catch (err) {
    return next(err);
  }
};

/** E3: canonical economic-field mutation (locked after first valid application). */
const patchOrderEconomicFields = async (req, res, next) => {
  try {
    const order = await ordersService.patchPublishedOrderEconomicFields({
      orderId: Number(req.params.id),
      patch: req.body || {},
      actorUserId: req.auth?.userId,
    });
    return res.status(200).json({ success: true, data: { order } });
  } catch (err) {
    return next(err);
  }
};

const listOrderClaims = async (req, res, next) => {
  try {
    const actorRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role;
    if (actorRole !== "admin" && actorRole !== "super_admin") {
      const err = new Error("Forbidden");
      err.statusCode = 403;
      throw err;
    }
    const claims = await ordersService.listOrderClaimsAdmin({ orderId: req.params.id });
    return res.status(200).json({ success: true, data: { claims } });
  } catch (err) {
    return next(err);
  }
};

const approveInternalDelivery = async (req, res, next) => {
  try {
    const order = await ordersService.adminApproveInternalDelivery({ orderId: req.params.id });
    const viewerRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role || "admin";
    await ordersService.enrichOrderWithSubmissionHistory(order, viewerRole);
    return res.status(200).json({ success: true, data: { order } });
  } catch (err) {
    return next(err);
  }
};

const requestInternalDeliveryRevision = async (req, res, next) => {
  try {
    const revisionRequestedByRole = req.auth?.isSuperAdmin ? "super_admin" : "admin";
    const order = await ordersService.adminRequestInternalDeliveryRevision({
      orderId: req.params.id,
      note: req.body.note || "",
      uploadedFiles: req.files || [],
      staffUserId: req.auth.userId,
      revisionRequestedByRole,
    });
    const viewerRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role || "admin";
    await ordersService.enrichOrderWithSubmissionHistory(order, viewerRole);
    return res.status(200).json({ success: true, data: { order } });
  } catch (err) {
    return next(err);
  }
};

const downloadInternalOrderFile = async (req, res, next) => {
  try {
    const out = await ordersService.prepareStaffOrderFileDownload({
      orderId: req.params.id,
      fileId: req.params.fileId,
      // Operational admins: internal orders only; super admin: oversight on every order.
      internalOnly: req.auth?.isSuperAdmin !== true,
    });
    return pipeOrderFileToResponse(req, res, next, out);
  } catch (err) {
    return next(err);
  }
};

const getFreelancerRegistrationProfile = async (req, res, next) => {
  try {
    const actorRole = req.auth?.primaryRole || req.auth?.legacyRole || req.user?.role;
    if (actorRole !== "admin" && actorRole !== "super_admin") {
      const err = new Error("Forbidden");
      err.statusCode = 403;
      throw err;
    }
    const profile = await adminUsersService.getFreelancerRegistrationProfileForAdmin(req.params.id);
    if (!profile) return res.status(404).json({ success: false, message: "المستخدم غير موجود." });
    return res.status(200).json({ success: true, data: { profile } });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  createInternalOrder,
  listInternalOrders,
  listOrderFollowUp,
  getInternalOrder,
  searchFreelancers,
  activateArchivedOrder,
  acceptTakenOrder,
  listInternalOrderBids,
  approveInternalPricedBid,
  cancelOpenBiddingOrderWithoutSelection,
  patchOrderEconomicFields,
  listOrderClaims,
  approveInternalDelivery,
  requestInternalDeliveryRevision,
  downloadInternalOrderFile,
  getFreelancerRegistrationProfile,
};

