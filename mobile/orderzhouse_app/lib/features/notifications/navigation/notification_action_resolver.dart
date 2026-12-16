import '../../../core/router/routes.dart';
import '../data/notification_models.dart';
import '../../../core/i18n/i18n.dart';

/// Safe in-app navigation target resolved from a notification (no web URLs).
class NotificationActionTarget {
  const NotificationActionTarget({
    required this.route,
    required this.buttonLabel,
    this.showComingSoonMessage = false,
  });

  final String route;
  final String buttonLabel;
  final bool showComingSoonMessage;
}

final RegExp _numericIdPattern = RegExp(r'^\d+$');

/// Resolves a notification to a safe Flutter route, or null when unsafe/unknown.
NotificationActionTarget? resolveNotificationAction(
  AppNotification notification, {
  String? currentUserRole,
}) {
  if (_hasRecipientRoleMismatch(notification.recipientRole, currentUserRole)) {
    return null;
  }

  final role = _normalizeRole(currentUserRole);
  if (role == null) return null;

  var link = notification.actionUrl?.trim();
  if (link != null && _isStaffRole(role)) {
    link = _canonicalStaffLink(link);
  }
  if (link != null && link.isNotEmpty) {
    if (isNotificationLinkUnsafe(link)) return null;
    final fromLink = _resolveFromDashboardLink(link, role, notification);
    if (fromLink != null) return fromLink;
    return null;
  }

  return _resolveFromEntity(notification, role);
}

/// Returns true when [raw] must be rejected before any route mapping.
bool isNotificationLinkUnsafe(String raw) {
  final link = raw.trim();
  if (link.isEmpty) return false;

  final lower = link.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://')) return true;
  if (link.startsWith('//')) return true;
  if (lower.startsWith('javascript:')) return true;
  if (link.contains('..') || lower.contains('%2e%2e')) return true;

  try {
    if (Uri.decodeComponent(link).toLowerCase().contains('..')) return true;
  } catch (_) {
    return true;
  }

  if (!link.startsWith('/')) return true;

  if (_isBlockedDashboardPath(link)) return true;

  return false;
}

bool _isBlockedDashboardPath(String link) {
  final path = Uri.parse(link).path;
  final normalized = path.endsWith('/') && path.length > 1 ? path.substring(0, path.length - 1) : path;

  if (normalized == '/dashboard') return true;
  if (normalized.startsWith('/dashboard/admin')) return true;
  if (normalized == '/dashboard/freelancer/profile' ||
      normalized.startsWith('/dashboard/freelancer/profile/')) {
    return true;
  }

  return false;
}

NotificationActionTarget? _resolveFromDashboardLink(
  String link,
  String role,
  AppNotification notification,
) {
  final uri = Uri.parse(link);
  final path = uri.path;

  if (_isStaffRole(role)) {
    final freelancerUserId = _numericIdOrNull(uri.queryParameters['freelancerUserId']);
    if (freelancerUserId != null &&
        (path == '/dashboard/super-admin/subscriptions/activation' || path == '/dashboard/super-admin/users')) {
      return NotificationActionTarget(
        route: AppRoutes.superAdminPackageUserPath(freelancerUserId),
        buttonLabel: tr('فتح المستخدم'),
      );
    }
    if (path == '/dashboard/super-admin/users') {
      return NotificationActionTarget(
        route: AppRoutes.superAdminPackageAssignment,
        buttonLabel: tr('فتح إدارة المستخدمين'),
      );
    }
    if (path == '/dashboard/super-admin/subscriptions') {
      return NotificationActionTarget(
        route: AppRoutes.superAdminSubscriptionActivation,
        buttonLabel: tr('فتح طلبات التفعيل'),
      );
    }
    return _staffScoped(_resolveSuperAdminDashboardLink(path), role);
  }

  if (_looksLikePantry(path, notification)) {
    if (role != 'freelancer') return null;
    final requestId = _extractPantryRequestId(path, uri, notification);
    if (requestId != null) {
      return NotificationActionTarget(
        route: AppRoutes.freelancerPantryDetail(requestId),
        buttonLabel: tr('فتح الطلب'),
      );
    }
    return NotificationActionTarget(
      route: AppRoutes.marketplace,
      buttonLabel: tr('فتح الطلبات المتاحة'),
    );
  }

  if (path == '/dashboard/freelancer/financial-claims') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.freelancerFinancialClaims,
      buttonLabel: tr('فتح المطالبات المالية'),
    );
  }

  if (path == '/dashboard/freelancer/articles') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.freelancerMiniArticles,
      buttonLabel: tr('فتح المقالات المصغّرة'),
    );
  }

  if (path == '/dashboard/freelancer/my-articles') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.freelancerMyArticles,
      buttonLabel: tr('فتح مقالاتي'),
    );
  }

  final articleMatch = RegExp(r'^/dashboard/freelancer/articles/([^/]+)$').firstMatch(path);
  if (articleMatch != null) {
    if (role != 'freelancer') return null;
    final id = articleMatch.group(1)!;
    return NotificationActionTarget(
      route: AppRoutes.freelancerMiniArticlePath(id),
      buttonLabel: tr('فتح المقال'),
    );
  }

  if (path == '/dashboard/freelancer/activate-account' ||
      path == '/dashboard/freelancer/account-activation') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.freelancerAccountActivation,
      buttonLabel: tr('فتح تفعيل الحساب'),
    );
  }

  if (path == '/dashboard/freelancer/plans') {
    // Phase 5K: no in-app plans screen — open profile instead of subscription UI.
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.profile,
      buttonLabel: tr('فتح حسابي'),
    );
  }

  if (path == '/dashboard/freelancer/courses') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.courses,
      buttonLabel: tr('فتح الدورات'),
    );
  }

  final courseMatch = RegExp(r'^/dashboard/freelancer/courses/(\d+)$').firstMatch(path);
  if (courseMatch != null) {
    if (role != 'freelancer') return null;
    final id = courseMatch.group(1)!;
    return NotificationActionTarget(
      route: AppRoutes.courseDetailsPath(id),
      buttonLabel: tr('فتح الدورة'),
    );
  }

  // Smart Orders S3/S4: assignment offers + compensation change requests.
  if (path == '/dashboard/freelancer/assignment-offers') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.freelancerAssignmentOffers,
      buttonLabel: tr('فتح عروض التكليف'),
    );
  }

  final assignedMatch = RegExp(r'^/dashboard/freelancer/my-orders/(\d+)$').firstMatch(path);
  if (assignedMatch != null) {
    if (role != 'freelancer') return null;
    final id = assignedMatch.group(1)!;
    return NotificationActionTarget(
      route: AppRoutes.freelancerOrderPath(id),
      buttonLabel: tr('فتح طلبي'),
    );
  }

  // Training-round summary (order.pool.summary): the available-orders list, not one order.
  if (path == '/dashboard/freelancer/orders') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.marketplace,
      buttonLabel: tr('فتح الطلبات المتاحة'),
    );
  }

  final poolMatch = RegExp(r'^/dashboard/freelancer/orders/(\d+)$').firstMatch(path);
  if (poolMatch != null) {
    if (role != 'freelancer') return null;
    final id = poolMatch.group(1)!;
    return NotificationActionTarget(
      route: AppRoutes.poolOrderPath(id),
      buttonLabel: tr('فتح في السوق'),
    );
  }

  if (path == '/dashboard/client/my-orders') {
    if (role != 'client') return null;
    final orderId = _extractOrderIdFromQuery(uri) ?? _numericIdOrNull(notification.entityId);
    if (orderId == null) return null;
    return NotificationActionTarget(
      route: AppRoutes.clientOrderPath(orderId),
      buttonLabel: tr('فتح الطلب'),
    );
  }

  return null;
}

NotificationActionTarget? _resolveFromEntity(AppNotification notification, String role) {
  if (role == 'admin') {
    return _staffScoped(_resolveFromEntity(notification, 'super_admin'), role);
  }
  final entityType = notification.entityType?.trim().toLowerCase();
  final type = notification.type?.trim().toLowerCase() ?? '';

  if (role == 'super_admin') {
    if (entityType == 'financial_claim' || type.startsWith('financial_claim')) {
      return NotificationActionTarget(
        route: AppRoutes.superAdminClaims,
        buttonLabel: tr('فتح المطالبات'),
      );
    }
    if (entityType == 'pantry_delivery' || type.contains('pantry_delivery') || type.contains('pantry_revision')) {
      final id = _numericIdOrNull(notification.entityId);
      if (id != null) {
        return NotificationActionTarget(
          route: AppRoutes.superAdminPantryDeliveryPath(id),
          buttonLabel: tr('فتح التسليم'),
        );
      }
      return NotificationActionTarget(
        route: AppRoutes.superAdminPantry,
        buttonLabel: tr('فتح بيت المونة'),
      );
    }
    if (entityType == 'pantry_request' || type.contains('pantry')) {
      final id = _numericIdOrNull(notification.entityId);
      if (id != null) {
        return NotificationActionTarget(
          route: AppRoutes.superAdminPantryRequestPath(id),
          buttonLabel: tr('فتح طلب بيت المونة'),
        );
      }
      return NotificationActionTarget(
        route: AppRoutes.superAdminPantry,
        buttonLabel: tr('فتح بيت المونة'),
      );
    }
    if (entityType == 'freelancer_activation_request' ||
        entityType == 'freelancer_account_activation_request' ||
        type.contains('kyc') ||
        type.contains('freelancer_activation')) {
      final id = _numericIdOrNull(notification.entityId);
      if (id != null) {
        return NotificationActionTarget(
          route: AppRoutes.superAdminActivationKycPath(id),
          buttonLabel: tr('فتح طلب التفعيل'),
        );
      }
      return NotificationActionTarget(
        route: AppRoutes.superAdminActivation,
        buttonLabel: tr('فتح طلبات التفعيل'),
      );
    }
    if (entityType == 'subscription' ||
        type.contains('activation') ||
        type.startsWith('subscription')) {
      final id = _numericIdOrNull(notification.entityId);
      if (id != null) {
        return NotificationActionTarget(
          route: AppRoutes.superAdminActivationSubscriptionPath(id),
          buttonLabel: tr('فتح طلب التفعيل'),
        );
      }
      return NotificationActionTarget(
        route: AppRoutes.superAdminActivation,
        buttonLabel: tr('فتح طلبات التفعيل'),
      );
    }
    if (entityType == 'marketplace_article' ||
        entityType == 'marketplace_article_application' ||
        type.contains('article')) {
      if (entityType == 'marketplace_article') {
        final id = _numericIdOrNull(notification.entityId);
        if (id != null) {
          return NotificationActionTarget(
            route: AppRoutes.superAdminArticlePath(id),
            buttonLabel: tr('فتح المقال'),
          );
        }
      }
      return NotificationActionTarget(
        route: AppRoutes.superAdminArticles,
        buttonLabel: tr('فتح المقالات'),
      );
    }
    if (entityType == 'feedback' ||
        type.contains('feedback') ||
        type.contains('problem') ||
        type.contains('suggestion')) {
      final id = _numericIdOrNull(notification.entityId);
      if (id != null) {
        return NotificationActionTarget(
          route: AppRoutes.superAdminFeedbackDetailPath(id),
          buttonLabel: tr('فتح الملاحظة'),
        );
      }
      return NotificationActionTarget(
        route: AppRoutes.superAdminFeedback,
        buttonLabel: tr('فتح المشاكل والاقتراحات'),
      );
    }
    return NotificationActionTarget(
      route: AppRoutes.home,
      buttonLabel: tr('فتح مركز المهام'),
      showComingSoonMessage: true,
    );
  }

  if (entityType == 'pantry_request' ||
      entityType == 'pantry_delivery' ||
      type.contains('pantry')) {
    if (role != 'freelancer') return null;
    if (entityType == 'pantry_request') {
      final id = _numericIdOrNull(notification.entityId);
      if (id != null) {
        return NotificationActionTarget(
          route: AppRoutes.freelancerPantryDetail(id),
          buttonLabel: tr('فتح الطلب'),
        );
      }
    }
    return NotificationActionTarget(
      route: AppRoutes.marketplace,
      buttonLabel: tr('فتح الطلبات المتاحة'),
    );
  }

  if (entityType == 'financial_claim') {
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.freelancerFinancialClaims,
      buttonLabel: tr('فتح المطالبات المالية'),
    );
  }

  if (entityType == 'subscription' || entityType == 'plan') {
    // Phase 5K: do not deep-link into removed plans UI.
    if (role != 'freelancer') return null;
    return NotificationActionTarget(
      route: AppRoutes.profile,
      buttonLabel: tr('فتح حسابي'),
    );
  }

  if (entityType == 'order') {
    final orderId = _numericIdOrNull(notification.entityId);
    if (orderId == null) return null;

    final recipient = _normalizeRole(notification.recipientRole);
    if (recipient == 'client') {
      if (role != 'client') return null;
      return NotificationActionTarget(
        route: AppRoutes.clientOrderPath(orderId),
        buttonLabel: tr('فتح الطلب'),
      );
    }

    if (recipient == 'freelancer') {
      if (role != 'freelancer') return null;
      return null;
    }

    if (role == 'client') {
      return NotificationActionTarget(
        route: AppRoutes.clientOrderPath(orderId),
        buttonLabel: tr('فتح الطلب'),
      );
    }
  }

  return null;
}

String? _extractPantryRequestId(String path, Uri uri, AppNotification notification) {
  final fromQuery = _numericIdOrNull(
    uri.queryParameters['requestId'] ??
        uri.queryParameters['pantryRequestId'] ??
        uri.queryParameters['id'],
  );
  if (fromQuery != null) return fromQuery;

  final match = RegExp(r'/pantry/(?:requests/)?(\d+)(?:/|$)').firstMatch(path);
  if (match != null) return match.group(1);

  final entityType = notification.entityType?.trim().toLowerCase();
  if (entityType == 'pantry_request') {
    return _numericIdOrNull(notification.entityId);
  }
  return null;
}

bool _looksLikePantry(String path, AppNotification notification) {
  final haystack = [
    path.toLowerCase(),
    (notification.actionUrl ?? '').toLowerCase(),
    (notification.entityType ?? '').toLowerCase(),
    (notification.type ?? '').toLowerCase(),
  ].join(' ');
  return haystack.contains('pantry') ||
      haystack.contains('pantry_request') ||
      haystack.contains('pantry_delivery') ||
      haystack.contains('/freelancer/pantry');
}

String? _extractOrderIdFromQuery(Uri uri) {
  final raw = uri.queryParameters['orderId'] ?? uri.queryParameters['orderid'];
  return _numericIdOrNull(raw);
}

String? _numericIdOrNull(String? raw) {
  final value = raw?.trim();
  if (value == null || value.isEmpty) return null;
  if (!_numericIdPattern.hasMatch(value)) return null;
  return value;
}

String? _normalizeRole(String? role) {
  final normalized = role?.trim().toLowerCase();
  if (normalized == null || normalized.isEmpty) return null;
  if (normalized == 'super-admin') return 'super_admin';
  return normalized;
}

bool _hasRecipientRoleMismatch(String? recipientRole, String? currentUserRole) {
  final recipient = _normalizeRole(recipientRole);
  final current = _normalizeRole(currentUserRole);

  if (recipient == null) return false;

  // Admin-addressed items open for both staff roles; Super Admin-addressed items stay Super Admin-only.
  if (recipient == 'admin') {
    return current != 'admin' && current != 'super_admin';
  }
  if (recipient == 'super_admin') {
    return current != 'super_admin';
  }

  if (current == null) return true;

  return recipient != current;
}

bool _isStaffRole(String role) => role == 'admin' || role == 'super_admin';

/// Known web admin links (`/dashboard/admin/...`) → the equivalent Super Admin web path, which the
/// staff resolver maps to native screens. Applied only for staff sessions.
String _canonicalStaffLink(String link) {
  if (!link.startsWith('/dashboard/admin')) return link;
  final uri = Uri.tryParse(link);
  if (uri == null) return link;
  var path = uri.path;
  final identity = RegExp(r'^/dashboard/admin/identity(?:/(\d+))?/?$').firstMatch(path);
  if (identity != null) {
    path = identity.group(1) != null
        ? '/dashboard/super-admin/freelancer-activation-requests/${identity.group(1)}'
        : '/dashboard/super-admin/freelancer-activation-requests';
  } else if (path == '/dashboard/admin/membership-activations' || path == '/dashboard/admin/subscriptions') {
    path = '/dashboard/super-admin/subscriptions/activation';
  } else if (path == '/dashboard/admin/package-assignment') {
    path = '/dashboard/super-admin/users';
  } else {
    // Any other admin web page stays web-only (blocked as unsafe below).
    return link;
  }
  return uri.replace(path: path).toString();
}

/// Admin never lands on Super Admin-only screens (backend enforces too).
NotificationActionTarget? _staffScoped(NotificationActionTarget? target, String role) {
  if (target == null || role != 'admin') return target;
  if (target.route == AppRoutes.superAdminClaims || target.route.startsWith('${AppRoutes.superAdminClaims}/')) {
    return NotificationActionTarget(route: AppRoutes.home, buttonLabel: tr('فتح مركز المهام'));
  }
  return target;
}

NotificationActionTarget? _resolveSuperAdminDashboardLink(String path) {
  var normalized = path;
  if (normalized.endsWith('/') && normalized.length > 1) {
    normalized = normalized.substring(0, normalized.length - 1);
  }

  if (normalized == '/dashboard/super-admin' ||
      normalized == '/dashboard/super-admin/notifications') {
    return NotificationActionTarget(
      route: normalized.endsWith('/notifications') ? AppRoutes.notifications : AppRoutes.home,
      buttonLabel: normalized.endsWith('/notifications') ? tr('فتح الإشعارات') : tr('فتح مركز المهام'),
    );
  }

  if (normalized == '/dashboard/super-admin/subscriptions/activation' ||
      normalized.startsWith('/dashboard/super-admin/subscriptions/activation/')) {
    return NotificationActionTarget(
      route: AppRoutes.superAdminActivation,
      buttonLabel: tr('فتح طلبات التفعيل'),
    );
  }

  if (normalized == '/dashboard/super-admin/freelancer-activation-requests') {
    return NotificationActionTarget(
      route: AppRoutes.superAdminActivation,
      buttonLabel: tr('فتح طلبات التفعيل'),
    );
  }

  if (normalized.startsWith('/dashboard/super-admin/freelancer-activation-requests/')) {
    final rest = normalized.substring('/dashboard/super-admin/freelancer-activation-requests/'.length);
    final idMatch = RegExp(r'^(\d+)$').firstMatch(rest);
    if (idMatch != null) {
      return NotificationActionTarget(
        route: AppRoutes.superAdminActivationKycPath(idMatch.group(1)!),
        buttonLabel: tr('فتح طلب التفعيل'),
      );
    }
    return NotificationActionTarget(
      route: AppRoutes.superAdminActivation,
      buttonLabel: tr('فتح طلبات التفعيل'),
    );
  }

  if (normalized == '/dashboard/super-admin/financial-claims' ||
      normalized.startsWith('/dashboard/super-admin/financial-claims/')) {
    return NotificationActionTarget(
      route: AppRoutes.superAdminClaims,
      buttonLabel: tr('فتح المطالبات'),
    );
  }

  if (normalized == '/dashboard/super-admin/pantry') {
    return NotificationActionTarget(
      route: AppRoutes.superAdminPantry,
      buttonLabel: tr('فتح بيت المونة'),
    );
  }

  if (normalized.startsWith('/dashboard/super-admin/pantry/')) {
    final rest = normalized.substring('/dashboard/super-admin/pantry/'.length);
    final deliveryMatch = RegExp(r'^deliveries/([^/]+)$').firstMatch(rest);
    if (deliveryMatch != null) {
      return NotificationActionTarget(
        route: AppRoutes.superAdminPantryDeliveryPath(deliveryMatch.group(1)!),
        buttonLabel: tr('فتح التسليم'),
      );
    }
    final requestMatch = RegExp(r'^(?:requests/)?(\d+)$').firstMatch(rest);
    if (requestMatch != null) {
      return NotificationActionTarget(
        route: AppRoutes.superAdminPantryRequestPath(requestMatch.group(1)!),
        buttonLabel: tr('فتح طلب بيت المونة'),
      );
    }
    return NotificationActionTarget(
      route: AppRoutes.home,
      buttonLabel: tr('فتح مركز المهام'),
      showComingSoonMessage: true,
    );
  }

  if (normalized == '/dashboard/super-admin/marketplace-articles') {
    return NotificationActionTarget(
      route: AppRoutes.superAdminArticles,
      buttonLabel: tr('فتح المقالات'),
    );
  }

  if (normalized.startsWith('/dashboard/super-admin/marketplace-articles/')) {
    final rest = normalized.substring('/dashboard/super-admin/marketplace-articles/'.length);
    final idMatch = RegExp(r'^(\d+)(?:/applications)?$').firstMatch(rest);
    if (idMatch != null) {
      return NotificationActionTarget(
        route: AppRoutes.superAdminArticlePath(idMatch.group(1)!),
        buttonLabel: tr('فتح المقال'),
      );
    }
    return NotificationActionTarget(
      route: AppRoutes.home,
      buttonLabel: tr('فتح مركز المهام'),
      showComingSoonMessage: true,
    );
  }

  if (normalized == '/dashboard/super-admin/feedback' ||
      normalized.startsWith('/dashboard/super-admin/feedback/')) {
    final rest = normalized == '/dashboard/super-admin/feedback'
        ? ''
        : normalized.substring('/dashboard/super-admin/feedback/'.length);
    final idMatch = RegExp(r'^(\d+)$').firstMatch(rest);
    if (idMatch != null) {
      return NotificationActionTarget(
        route: AppRoutes.superAdminFeedbackDetailPath(idMatch.group(1)!),
        buttonLabel: tr('فتح الملاحظة'),
      );
    }
    return NotificationActionTarget(
      route: AppRoutes.superAdminFeedback,
      buttonLabel: tr('فتح المشاكل والاقتراحات'),
    );
  }

  if (normalized == '/dashboard/super-admin/settings') {
    return NotificationActionTarget(
      route: AppRoutes.accountSettings,
      buttonLabel: tr('فتح إعدادات الحساب'),
    );
  }

  if (normalized.startsWith('/dashboard/super-admin')) {
    return NotificationActionTarget(
      route: AppRoutes.home,
      buttonLabel: tr('فتح مركز المهام'),
      showComingSoonMessage: true,
    );
  }

  return NotificationActionTarget(
    route: AppRoutes.home,
    buttonLabel: tr('فتح مركز المهام'),
    showComingSoonMessage: true,
  );
}
