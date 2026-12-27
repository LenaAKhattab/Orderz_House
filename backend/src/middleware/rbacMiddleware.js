const { authenticate, optionalAuthenticate } = require("./authMiddleware");

const authService = require("../services/authService");

const rbacService = require("../services/rbacService");

const { collectResolvedRoleNames } = require("../utils/roleResolution");

const { logAccessDenied } = require("../services/securityAuditService");



const FORBIDDEN_MESSAGE = "ليس لديك صلاحية لهذا الإجراء.";

const PERMISSION_FORBIDDEN_MESSAGE = "ليس لديك صلاحية الوصول إلى هذا المورد.";

const MUST_CHANGE_PASSWORD_MESSAGE =
  "يجب تغيير كلمة المرور قبل متابعة استخدام المنصة.";

/** Paths allowed while must_change_password is true (method-agnostic). */
const PASSWORD_CHANGE_ALLOWLIST = [
  /^\/api\/auth\/logout\/?$/i,
  /^\/api\/auth\/me\/?$/i,
  /^\/api\/profile\/me\/?$/i,
  /^\/api\/profile\/password\/?$/i,
];

function isPasswordChangeAllowlisted(req) {
  const raw = String(req.originalUrl || req.url || "").split("?")[0];
  return PASSWORD_CHANGE_ALLOWLIST.some((re) => re.test(raw));
}



function sendUnauthorized(res) {

  return res.status(401).json({ success: false, message: "يجب تسجيل الدخول.", code: "UNAUTHORIZED" });

}



function sendForbidden(res, message = FORBIDDEN_MESSAGE) {

  return res.status(403).json({ success: false, message, code: "FORBIDDEN" });

}



function isAdminDashboardPermission(permissionKey) {

  return String(permissionKey || "").startsWith("dashboard.admin.");

}



function isDashboardPermission(permissionKey) {

  return String(permissionKey || "").startsWith("dashboard.");

}



function requireAdminRoleForDashboardPermission(req, res, permissionKey) {

  if (!isDashboardPermission(permissionKey)) return true;

  const roles = resolvedRoleNames(req);

  if (!roles.includes("admin")) {

    logAccessDenied(req, { type: "role", permissionKey, requiredRoles: ["admin"] });

    sendForbidden(res, PERMISSION_FORBIDDEN_MESSAGE);

    return false;

  }

  return true;

}



/**

 * Hydrate req.auth with roles + permissions from DB.

 * Keeps req.user (JWT claims) intact for backward compatibility.

 */

async function attachAuthContext(req, res, next) {

  try {

    if (!req.user?.sub) {

      return next();

    }



    const legacyUser = await authService.getUserRowByIdForAuthz(req.user.sub);

    if (!legacyUser) {

      logAccessDenied(req, { type: "unauthenticated", message: "user_not_found" });

      return res.status(401).json({ success: false, message: "رمز الدخول غير صالح.", code: "INVALID_TOKEN" });

    }

    if (!legacyUser.is_active) {

      logAccessDenied(req, {

        type: "account_disabled",

        message: "inactive_account",

        userId: String(legacyUser.id),

        email: legacyUser.email,

      });

      return res.status(403).json({ success: false, message: "تم تعطيل هذا الحساب.", code: "ACCOUNT_DISABLED" });

    }

    if (authService.isTokenRevokedForUser(req.user, legacyUser)) {

      // Public routes: a revoked token is worth as much as an expired one, i.e. a guest.
      if (req.authOptional) {

        delete req.user;

        return next();

      }

      logAccessDenied(req, { type: "unauthenticated", message: "session_revoked" });

      return res.status(401).json({ success: false, message: "رمز الدخول غير صالح.", code: "INVALID_TOKEN" });

    }



    const authz = await rbacService.resolveAuthzContext({ userId: legacyUser.id, legacyRole: legacyUser.role });



    req.auth = {

      userId: String(legacyUser.id),

      accountId: legacyUser.account_id,

      email: legacyUser.email,

      legacyRole: legacyUser.role ? String(legacyUser.role).trim() : null,

      primaryRole: authz.primaryRole,

      roles: authz.roles,

      permissions: authz.permissions,

      isSuperAdmin: authz.isSuperAdmin,

      rbacReady: authz.rbacReady,

      mustChangePassword: Boolean(legacyUser.must_change_password),

    };

    req[VERIFIED_AUTH] = req.auth;



    req.user.role = req.auth.primaryRole || req.user.role;
    req.user.id = Number(legacyUser.id);
    if (!req.user.sub) req.user.sub = String(legacyUser.id);

    if (req.auth.mustChangePassword && !isPasswordChangeAllowlisted(req)) {
      logAccessDenied(req, {
        type: "must_change_password",
        message: "password_change_required",
        userId: String(legacyUser.id),
      });
      return res.status(403).json({
        success: false,
        message: MUST_CHANGE_PASSWORD_MESSAGE,
        code: "MUST_CHANGE_PASSWORD",
        mustChangePassword: true,
      });
    }

    return next();

  } catch (err) {

    return next(err);

  }

}



// Many routers share one mount path and each guards itself, so one request can reach requireAuth
// up to a dozen times. The identity it proved stays valid for that request only (never across requests).
const VERIFIED_AUTH = Symbol("verifiedAuth");

function requireAuth(req, res, next) {

  if (req.auth && req.user && req[VERIFIED_AUTH] === req.auth) return next();

  return authenticate(req, res, (err) => {

    if (err) return next(err);

    return attachAuthContext(req, res, next);

  });

}



function optionalAuth(req, res, next) {

  return optionalAuthenticate(req, res, (err) => {

    if (err) return next(err);

    req.authOptional = true;

    return attachAuthContext(req, res, next);

  });

}



function resolvedRoleNames(req) {

  const merged = collectResolvedRoleNames(req.auth, req.user?.role);

  return merged.length ? merged : [];

}



function ensureAuthContext(req, res) {

  if (!req.user) {

    logAccessDenied(req, { type: "unauthenticated" });

    sendUnauthorized(res);

    return false;

  }

  if (!req.auth) {

    logAccessDenied(req, { type: "auth_context_missing", message: "attachAuthContext_not_run" });

    res.status(401).json({

      success: false,

      message: "جلسة غير صالحة. أعد تسجيل الدخول.",

      code: "AUTH_CONTEXT_REQUIRED",

    });

    return false;

  }

  return true;

}



function requireRole(roleName) {

  return (req, res, next) => {

    if (!ensureAuthContext(req, res)) return;

    const roles = resolvedRoleNames(req);

    if (!roles.includes(roleName)) {

      logAccessDenied(req, { type: "role", requiredRoles: [roleName] });

      return sendForbidden(res);

    }

    return next();

  };

}



function requireAnyRole(roleNames) {

  const allowed = Array.isArray(roleNames) ? roleNames : [];

  return (req, res, next) => {

    if (!ensureAuthContext(req, res)) return;

    const roles = resolvedRoleNames(req);

    if (!roles.some((r) => allowed.includes(r))) {

      logAccessDenied(req, { type: "role", requiredRoles: allowed });

      return sendForbidden(res);

    }

    return next();

  };

}



function requirePermission(permissionKey) {

  const key = String(permissionKey || "").trim();

  return (req, res, next) => {

    if (!ensureAuthContext(req, res)) return;

    if (req.auth.isSuperAdmin) return next();



    if (!requireAdminRoleForDashboardPermission(req, res, key)) return;



    const keys = Array.isArray(req.auth.permissions) ? req.auth.permissions : [];

    if (!keys.includes(key)) {

      logAccessDenied(req, { type: "permission", permissionKey: key });

      return sendForbidden(res, PERMISSION_FORBIDDEN_MESSAGE);

    }

    return next();

  };

}



function requireAnyPermission(permissionKeys) {

  const allowed = Array.isArray(permissionKeys) ? permissionKeys.map((k) => String(k).trim()).filter(Boolean) : [];

  return (req, res, next) => {

    if (!ensureAuthContext(req, res)) return;

    if (req.auth.isSuperAdmin) return next();



    const needsAdminRole = allowed.some(isDashboardPermission);

    if (needsAdminRole) {

      const roles = resolvedRoleNames(req);

      if (!roles.includes("admin")) {

        logAccessDenied(req, { type: "role", permissionKey: allowed.join("|"), requiredRoles: ["admin"] });

        return sendForbidden(res, PERMISSION_FORBIDDEN_MESSAGE);

      }

    }



    const keys = Array.isArray(req.auth.permissions) ? req.auth.permissions : [];

    if (!allowed.some((k) => keys.includes(k))) {

      logAccessDenied(req, { type: "permission", permissionKey: allowed.join("|") });

      return sendForbidden(res, PERMISSION_FORBIDDEN_MESSAGE);

    }

    return next();

  };

}



/**

 * Admin-panel pages: admin role + page permission. Super admin bypasses.

 * Use for dashboard.admin.* keys on admin-operator routes.

 */

function requireAdminPagePermission(permissionKey) {

  return requirePermission(permissionKey);

}



/**

 * Role-scoped permission: only listed roles must hold the permission; others pass with auth only.

 * Example: admin needs dashboard.admin.notifications; freelancer/client only need login.

 */

function requireRoleScopedPermission(permissionKey, rolesRequiringPermission = ["admin"]) {

  const key = String(permissionKey || "").trim();

  const scopedRoles = Array.isArray(rolesRequiringPermission) ? rolesRequiringPermission : ["admin"];

  return (req, res, next) => {

    if (!ensureAuthContext(req, res)) return;

    if (req.auth.isSuperAdmin) return next();



    const roles = resolvedRoleNames(req);

    const mustCheck = roles.some((r) => scopedRoles.includes(r));

    if (!mustCheck) return next();



    if (!keysIncludes(req.auth.permissions, key)) {

      logAccessDenied(req, { type: "permission", permissionKey: key, requiredRoles: scopedRoles });

      return sendForbidden(res, PERMISSION_FORBIDDEN_MESSAGE);

    }

    return next();

  };

}



function keysIncludes(permissions, key) {

  const keys = Array.isArray(permissions) ? permissions : [];

  return keys.includes(key);

}



function requireFreelancer(req, res, next) {

  return requireRole("freelancer")(req, res, next);

}



function requireSuperAdmin(req, res, next) {

  return requireRole("super_admin")(req, res, next);

}



function requireAdmin(req, res, next) {

  return requireAnyRole(["admin", "super_admin"])(req, res, next);

}



module.exports = {

  attachAuthContext,

  requireAuth,

  optionalAuth,

  resolvedRoleNames,

  requireRole,

  requireFreelancer,

  requireSuperAdmin,

  requireAdmin,

  requireAnyRole,

  requirePermission,

  requireAnyPermission,

  requireAdminPagePermission,

  requireRoleScopedPermission,

  isPasswordChangeAllowlisted,

  PASSWORD_CHANGE_ALLOWLIST,

};


