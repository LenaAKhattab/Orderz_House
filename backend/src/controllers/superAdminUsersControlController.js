const service = require("../services/superAdminUsersControlService");
const workspaceService = require("../services/superAdminUserWorkspaceService");
const readinessService = require("../services/superAdminReadinessService");

function actorId(req) {
  return req.auth?.userId || req.user?.sub || req.user?.id;
}

function requestId(req) {
  return req.id || req.headers["x-request-id"] || null;
}

async function getStats(req, res, next) {
  try {
    const stats = await service.getStats();
    return res.json({ success: true, data: { stats } });
  } catch (err) {
    return next(err);
  }
}

async function listUsers(req, res, next) {
  try {
    const data = await service.listUsers(req.query || {});
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getUserDetail(req, res, next) {
  try {
    const detail = await service.getUserDetail(req.params.userId);
    return res.json({ success: true, data: detail });
  } catch (err) {
    return next(err);
  }
}

async function getUserSection(req, res, next) {
  try {
    const data = await workspaceService.getUserSection(req.params.userId, req.params.section, req.query || {});
    res.set("Cache-Control", "private, no-store");
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getReadiness(req, res, next) {
  try {
    res.set("Cache-Control", "private, no-store");
    return res.json({ success: true, data: await readinessService.getJourney(req.params.userId) });
  } catch (err) {
    return next(err);
  }
}

async function runReadinessAction(req, res, next) {
  try {
    const data = await readinessService.runAction({
      actorAdminId: actorId(req),
      userId: req.params.userId,
      action: req.body.action,
      reason: req.body.reason,
      confirm: req.body.confirm,
      requestId: requestId(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function patchAccount(req, res, next) {
  try {
    // `reason` is audit metadata, not an account field: keep it out of the field allowlist check.
    const { reason, ...patch } = req.body || {};
    const result = await service.patchAccount({
      actorAdminId: actorId(req),
      userId: req.params.userId,
      patch,
      reason,
      requestId: requestId(req),
    });
    return res.json({ success: true, data: result, message: "تم تحديث الحساب." });
  } catch (err) {
    return next(err);
  }
}

async function patchIdentity(req, res, next) {
  try {
    const result = await service.patchIdentity({
      actorAdminId: actorId(req),
      userId: req.params.userId,
      action: req.body?.action,
      reason: req.body?.reason,
      adminNote: req.body?.adminNote || req.body?.admin_note || null,
      verificationMethod: req.body?.verificationMethod || req.body?.verification_method || null,
      requestId: requestId(req),
    });
    return res.json({ success: true, data: result, message: "تم تحديث حالة الهوية." });
  } catch (err) {
    return next(err);
  }
}

async function patchMembership(req, res, next) {
  try {
    const result = await service.patchMembership({
      actorAdminId: actorId(req),
      userId: req.params.userId,
      action: req.body?.action,
      planId: req.body?.planId || req.body?.plan_id || null,
      durationMonths: req.body?.durationMonths || req.body?.duration_months || null,
      startsAt: req.body?.startsAt || req.body?.starts_at || null,
      reason: req.body?.reason,
      requestId: requestId(req),
    });
    return res.json({ success: true, data: result, message: "تم تحديث الباقة." });
  } catch (err) {
    return next(err);
  }
}

async function bulkActions(req, res, next) {
  try {
    const result = await service.bulkActions({
      actorAdminId: actorId(req),
      userIds: req.body?.userIds || req.body?.user_ids || [],
      action: req.body?.action,
      payload: req.body?.payload || {},
      reason: req.body?.reason,
      requestId: requestId(req),
    });
    return res.json({ success: true, data: result });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getStats,
  listUsers,
  getUserDetail,
  getUserSection,
  getReadiness,
  runReadinessAction,
  patchAccount,
  patchIdentity,
  patchMembership,
  bulkActions,
};
