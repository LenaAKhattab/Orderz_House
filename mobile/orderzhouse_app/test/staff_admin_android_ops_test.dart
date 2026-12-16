import 'package:flutter_test/flutter_test.dart';

import 'package:orderzhouse_app/core/router/routes.dart';
import 'package:orderzhouse_app/core/router/super_admin_access.dart';
import 'package:orderzhouse_app/features/notifications/data/notification_models.dart';
import 'package:orderzhouse_app/features/notifications/navigation/notification_action_resolver.dart';
import 'package:orderzhouse_app/features/push/data/push_notification_service.dart';
import 'package:orderzhouse_app/features/super_admin/data/super_admin_package_models.dart';

AppNotification _n({String? link, String? role, String? type, String? entityType, String? entityId}) {
  return AppNotification(
    id: '1',
    title: 'طلب توثيق هوية جديد',
    message: 'يوجد طلب بانتظار المراجعة.',
    actionUrl: link,
    recipientRole: role,
    type: type,
    entityType: entityType,
    entityId: entityId,
  );
}

void main() {
  group('staff notification destinations', () {
    test('admin identity push opens the exact KYC request', () {
      final route = routeFromPushNotification(
        _n(link: '/dashboard/admin/identity/77', role: 'admin', type: 'staff.identity.submitted'),
        currentUserRole: 'admin',
      );
      expect(route, AppRoutes.superAdminActivationKycPath('77'));
    });

    test('super admin identity push opens the exact KYC request', () {
      final route = routeFromPushNotification(
        _n(
          link: '/dashboard/super-admin/freelancer-activation-requests/77',
          role: 'super_admin',
          type: 'staff.identity.resubmitted',
        ),
        currentUserRole: 'super_admin',
      );
      expect(route, AppRoutes.superAdminActivationKycPath('77'));
    });

    test('paid subscription push opens the paying user for both staff roles', () {
      final admin = routeFromPushNotification(
        _n(link: '/dashboard/admin/membership-activations?freelancerUserId=501', role: 'admin'),
        currentUserRole: 'admin',
      );
      final sa = routeFromPushNotification(
        _n(link: '/dashboard/super-admin/subscriptions/activation?freelancerUserId=501', role: 'super_admin'),
        currentUserRole: 'super_admin',
      );
      expect(admin, AppRoutes.superAdminPackageUserPath('501'));
      expect(sa, AppRoutes.superAdminPackageUserPath('501'));
    });

    test('admin cannot open Super Admin-addressed notifications or Super Admin-only screens', () {
      final saOnly = resolveNotificationAction(
        _n(link: '/dashboard/super-admin/freelancer-activation-requests/77', role: 'super_admin'),
        currentUserRole: 'admin',
      );
      expect(saOnly, isNull);
      final claims = resolveNotificationAction(
        _n(link: '/dashboard/admin/financial-claims', role: 'admin'),
        currentUserRole: 'admin',
      );
      expect(claims, isNull, reason: 'unknown admin web pages stay web-only');
      final saClaims = resolveNotificationAction(
        _n(link: '/dashboard/super-admin/financial-claims', role: 'admin'),
        currentUserRole: 'admin',
      );
      expect(saClaims?.route, AppRoutes.home);
    });

    test('client / freelancer sessions never resolve staff notifications', () {
      expect(
        resolveNotificationAction(_n(link: '/dashboard/admin/identity/77', role: 'admin'), currentUserRole: 'freelancer'),
        isNull,
      );
    });
  });

  group('staff routing', () {
    test('admin may open staff screens but not Super Admin-only claims', () {
      expect(superAdminRoleRedirect(location: AppRoutes.superAdminIdentityRequests, effectiveRole: 'admin'), isNull);
      expect(superAdminRoleRedirect(location: '/super-admin/packages/501', effectiveRole: 'admin'), isNull);
      expect(superAdminRoleRedirect(location: AppRoutes.superAdminClaims, effectiveRole: 'admin'), AppRoutes.home);
      expect(superAdminRoleRedirect(location: AppRoutes.superAdminClaims, effectiveRole: 'super_admin'), isNull);
      expect(superAdminRoleRedirect(location: '/super-admin/packages/501', effectiveRole: 'freelancer'), AppRoutes.home);
    });
  });

  group('user operations view', () {
    test('parses identity, activation, payment and countdown separately', () {
      final d = parseUserOpsDetail(userId: '501', body: {
        'success': true,
        'data': {
          'profile': {'id': '501', 'fullName': 'QA User', 'email': 'qa@example.com', 'accountStatus': 'active'},
          'identity': {'status': 'approved', 'requestId': '77'},
          'subscription': {
            'planId': '3',
            'planTitle': 'SILVER',
            'status': 'assigned_not_started',
            'activationStatus': 'company_pending',
            'paymentStatus': 'paid',
            'hasFirstOrder': false,
          },
          'canActivate': true,
          'assignablePlans': [
            {'id': '3', 'name': 'silver', 'title': 'SILVER', 'priceJod': 40},
          ],
          'auditEvents': [
            {'action': 'change_plan', 'reason': 'طلب العميل', 'actorName': 'Admin', 'createdAt': '2026-12-16'},
          ],
        },
      });
      expect(d.identityStatus, 'approved');
      expect(d.identityRequestId, '77');
      expect(d.activationStatus, 'company_pending');
      expect(d.paymentStatus, 'paid');
      expect(d.hasFirstOrder, isFalse);
      expect(d.canActivate, isTrue);
      expect(d.currentPlanLabel, 'SILVER');
      expect(d.assignablePlans.single.marketplaceTier, 'SILVER');
      expect(d.auditEvents.single.action, 'change_plan');
      // Identity approval is not account activation.
      expect(identityStatusLabelFromKyc('approved'), isNot(accountActivationStatusLabel('company_pending')));
    });
  });
}
