/**
 * Phase A11 — Freelancer account activation KYC controllers.
 */

const service = require("../services/freelancerAccountActivationKycService");

function parseTruthy(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

const getMyAccountActivation = async (req, res, next) => {
  try {
    const data = await service.getFreelancerAccountActivationStatus(req.user.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const submitMyAccountActivation = async (req, res, next) => {
  try {
    const files = req.files || {};
    const idFront = Array.isArray(files.idFront) ? files.idFront[0] : null;
    const idBack = Array.isArray(files.idBack) ? files.idBack[0] : null;
    const termsAccepted = parseTruthy(req.body?.termsAccepted);
    const termsVersion = req.body?.termsVersion || undefined;
    const data = await service.submitFreelancerAccountActivationRequest({
      freelancerUserId: req.user.id,
      idFrontFile: idFront,
      idBackFile: idBack,
      termsAccepted,
      termsVersion,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const listActivationRequests = async (req, res, next) => {
  try {
    const data = await service.listActivationRequestsForAdmin({
      status: req.query.status || null,
      search: req.query.search || null,
      dateFrom: req.query.dateFrom || null,
      dateTo: req.query.dateTo || null,
      reviewedFrom: req.query.reviewedFrom || null,
      reviewedTo: req.query.reviewedTo || null,
      reviewerId: req.query.reviewerId || null,
      sort: req.query.sort || "newest",
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const getActivationRequest = async (req, res, next) => {
  try {
    const data = await service.getActivationRequestForAdmin(req.params.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const approveActivationRequest = async (req, res, next) => {
  try {
    const data = await service.approveActivationRequest({
      requestId: req.params.id,
      actorUserId: req.user.id,
      adminNotes: req.body?.adminNotes,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const recordIdentityPrint = async (req, res, next) => {
  try {
    const data = await service.recordIdentityPrintInitiated({
      requestId: req.params.id,
      actorUserId: req.user.id,
      channel: req.body?.channel,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const rejectActivationRequest = async (req, res, next) => {
  try {
    const data = await service.rejectActivationRequest({
      requestId: req.params.id,
      actorUserId: req.user.id,
      rejectionReason: req.body?.rejectionReason,
      adminNotes: req.body?.adminNotes,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const downloadActivationRequestFile = async (req, res, next) => {
  try {
    const sideRaw = String(req.params.side || "").toLowerCase();
    if (sideRaw !== "front" && sideRaw !== "back") {
      return res.status(400).json({ success: false, message: "side must be front or back" });
    }
    const side = sideRaw;
    const out = await service.fetchAdminKycFileBytes({
      requestId: req.params.id,
      side,
      viewerUserId: req.user.id,
    });
    if (!out?.buffer || !Buffer.isBuffer(out.buffer) || out.buffer.length < 1) {
      return res.status(404).json({
        success: false,
        message: "لم يتم العثور على صورة الهوية.",
        code: "KYC_FILE_NOT_FOUND",
      });
    }
    const inline = String(req.query.disposition || "").toLowerCase() === "inline";
    const cdType = inline ? "inline" : "attachment";
    const utf8Name = String(out.originalName || `${side}.jpg`);
    res.status(200);
    res.setHeader("Content-Type", out.mimeType || "image/jpeg");
    res.setHeader("Content-Length", String(out.buffer.length));
    res.setHeader(
      "Content-Disposition",
      `${cdType}; filename*=UTF-8''${encodeURIComponent(utf8Name)}`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.end(out.buffer);
  } catch (err) {
    return next(err);
  }
};

const approvedIdentityExport = require("../services/approvedIdentityExportService");
const { resolvedRoleNames } = require("../middleware/rbacMiddleware");

const approvedExportSummary = async (req, res, next) => {
  try {
    const data = await approvedIdentityExport.summarizeApprovedExport();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const createApprovedExportTicket = async (req, res, next) => {
  try {
    const data = await approvedIdentityExport.createApprovedExportTicket({
      actorUserId: req.user.id,
      roleNames: resolvedRoleNames(req),
      password: req.body?.password,
      channel: req.body?.channel,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

/** Ticket-authenticated (single-use, short-lived) streamed ZIP download. */
const downloadApprovedExport = async (req, res, next) => {
  try {
    await approvedIdentityExport.streamApprovedExport({
      token: String(req.params.token || ""),
      res,
    });
  } catch (err) {
    if (res.headersSent) return undefined;
    return next(err);
  }
  return undefined;
};

const approvedExportProgress = async (req, res, next) => {
  try {
    const data = approvedIdentityExport.getExportProgress(req.user.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const downloadApprovedIdentityImage = async (req, res, next) => {
  try {
    const out = await approvedIdentityExport.buildApprovedIdentityImage({
      requestId: req.params.id,
      actorUserId: req.user.id,
      roleNames: resolvedRoleNames(req),
      channel: req.query.channel,
    });
    res.status(200);
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Content-Disposition", `attachment; filename="${out.fileName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.end(out.buffer);
  } catch (err) {
    return next(err);
  }
};

const requestIdentityRecapture = async (req, res, next) => {
  try {
    const body = req.body || {};
    const data = await require("../services/identityRecaptureService").requestIdentityRecapture({
      requestId: req.params.id,
      actorUserId: req.user.id,
      roleNames: resolvedRoleNames(req),
      sides: body.sides,
      reasonCode: body.reasonCode,
      notes: body.notes,
      confirm: body.confirm === true || body.confirm === "true",
      channel: body.channel,
    });
    return res.status(201).json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  requestIdentityRecapture,
  getMyAccountActivation,
  submitMyAccountActivation,
  listActivationRequests,
  getActivationRequest,
  approveActivationRequest,
  rejectActivationRequest,
  recordIdentityPrint,
  downloadActivationRequestFile,
  approvedExportSummary,
  createApprovedExportTicket,
  downloadApprovedExport,
  approvedExportProgress,
  downloadApprovedIdentityImage,
};
