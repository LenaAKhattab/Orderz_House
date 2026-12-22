import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orderzhouse_app/features/super_admin/data/super_admin_user_workspace_models.dart';
import 'package:orderzhouse_app/features/super_admin/presentation/super_admin_user_workspace.dart';

/// Synthetic SPECIMEN payloads only (shape of GET /super-admin/users/:id).
Map<String, dynamic> _freelancerPayload({String restrictions = 'ready', bool eligible = false}) => {
      'success': true,
      'data': {
        'profile': {
          'id': '9001',
          'accountId': 'SPECIMEN01',
          'firstName': 'Specimen',
          'familyName': 'Freelancer',
          'email': 'specimen.freelancer@example.test',
          'phone': '+962700000000',
          'role': 'freelancer',
          'accountStatus': 'active',
          'emailVerified': true,
          'gender': null,
          'memberId': null,
          'skills': ['Word', 'Excel'],
          'links': {'website': null, 'linkedin': 'https://linkedin.example/specimen'},
          'createdAt': '2026-09-20T09:21:42.864Z',
          'isOnline': false,
          'termsAccepted': true,
          'onboardingSource': 'LEGACY_INVITE',
        },
        'legacyProfile': {
          'recorded': true,
          'campaignName': 'Specimen campaign',
          'fields': {'birth_date': '1995-05-05', 'nationality': 'SPECIMEN', 'education_level': 'BSc'},
          'restrictedFields': ['national_id'],
        },
        'identity': {'status': 'approved', 'recaptureRequired': false},
        'subscription': {'paymentStatus': 'paid', 'activationStatus': 'company_approved', 'hasFirstOrder': false},
        'orderReadiness': {
          'eligible': eligible,
          'gates': [
            {'code': 'account_active', 'state': 'passed'},
            {'code': 'package', 'state': eligible ? 'passed' : 'failed'},
          ],
        },
        'restrictions': {
          'status': restrictions,
          'summary': restrictions == 'ready'
              ? {
                  'hasActiveRestriction': false,
                  'activeRestrictions': [],
                  'inheritedPlanRestrictions': [],
                }
              : null,
        },
        'workspaceSections': ['overview', 'personal', 'identity', 'subscriptions', 'orders', 'financial', 'training', 'restrictions', 'audit'],
      },
    };

void main() {
  group('UCC 3.0 Android models', () {
    test('renders recorded values and explicit nulls (no fabrication)', () {
      final ws = SaUserWorkspace.fromResponse(_freelancerPayload());
      final all = ws.groups.expand((g) => g.fields).toList();
      SaWorkspaceField f(String label) => all.firstWhere((x) => x.label == label);
      expect(f('رقم الحساب').value, 'SPECIMEN01');
      expect(f('رقم العضوية').value, isNull);
      expect(f('الجنس').value, isNull);
      expect(f('تاريخ الميلاد').value, '1995-05-05');
      expect(f('المهارات').value, 'Word · Excel');
      expect(f('آخر تسجيل دخول').value, 'لا تسجّله المنصة');
      expect(f('مصدر التسجيل').value, 'دعوة المستقلين القدامى');
    });

    test('government identifiers are reported as restricted, never shown', () {
      final ws = SaUserWorkspace.fromResponse(_freelancerPayload());
      expect(ws.legacyRestricted, ['الرقم الوطني']);
      final values = ws.groups.expand((g) => g.fields).map((x) => x.value).whereType<String>().join(' ');
      expect(values.contains('SPECIMEN01'), isTrue);
      expect(ws.groups.any((g) => g.title == 'سجل المستقل القديم'), isTrue);
    });

    test('executive status explains ineligibility and resolves restrictions', () {
      final ws = SaUserWorkspace.fromResponse(_freelancerPayload());
      expect(ws.ineligibleReasons, ['الباقة غير صالحة']);
      final restr = ws.executive.firstWhere((t) => t.label == 'القيود الفعّالة');
      expect(restr.value, 'لا توجد قيود فعّالة');
      expect(ws.restrictionStatus, 'ready');

      final unavailable = SaUserWorkspace.fromResponse(_freelancerPayload(restrictions: 'unavailable'));
      final t = unavailable.executive.firstWhere((t) => t.label == 'القيود الفعّالة');
      expect(t.value, 'غير متاح مؤقتاً');
      expect(t.tone, 'warning');
    });

    test('role-aware sections: client gets no freelancer-only panels', () {
      final payload = _freelancerPayload();
      final data = payload['data'] as Map<String, dynamic>;
      (data['profile'] as Map<String, dynamic>)['role'] = 'client';
      data['workspaceSections'] = ['overview', 'personal', 'orders', 'financial', 'audit'];
      data['restrictions'] = {'status': 'not_applicable', 'summary': null};
      final ws = SaUserWorkspace.fromResponse(payload);
      expect(ws.lazySections, ['orders', 'financial', 'audit']);
      expect(ws.groups.any((g) => g.title == 'الملف المهني'), isFalse);
      expect(ws.executive.map((t) => t.label), isNot(contains('أهلية استلام الطلبات')));
    });

    test('section pages parse pagination and rows', () {
      final pg = SaSectionPage.fromResponse({
        'success': true,
        'data': {
          'section': 'orders',
          'available': true,
          'items': [
            {'id': '1', 'code': 'SPEC-1', 'title': 'Specimen order', 'status': 'in_progress', 'paymentStatus': 'paid', 'createdAt': '2026-11-23T12:00:00Z'},
          ],
          'pagination': {'page': 2, 'pageSize': 10, 'total': 44, 'pages': 5},
        },
      });
      expect(pg.page, 2);
      expect(pg.pages, 5);
      expect(pg.total, 44);
      final row = saSectionRow('orders', pg.items.first);
      expect(row.title, contains('SPEC-1'));
      expect(row.subtitle, contains('قيد التنفيذ'));

      final na = SaSectionPage.fromResponse({'data': {'available': false, 'notApplicable': true, 'items': []}});
      expect(na.notApplicable, isTrue);
    });
  });

  testWidgets('panel shows executive summary, fields and lazy sections', (tester) async {
    final ws = SaUserWorkspace.fromResponse(_freelancerPayload());
    await tester.pumpWidget(
      ProviderScope(
        overrides: [saUserWorkspaceProvider('9001').overrideWith((ref) async => ws)],
        child: const MaterialApp(
          home: Scaffold(body: SingleChildScrollView(child: SuperAdminUserWorkspacePanel(userId: '9001'))),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sa-ucc-executive')), findsOneWidget);
    expect(find.text('لماذا لا يستطيع هذا المستخدم استلام الطلبات'), findsOneWidget);
    expect(find.text('غير مسجّل'), findsWidgets);
    expect(find.byKey(const Key('sa-ucc-legacy-restricted')), findsOneWidget);
    expect(find.byKey(const Key('sa-ucc-section-audit')), findsOneWidget);
    expect(find.byKey(const Key('sa-ucc-section-orders')), findsOneWidget);
  });
}
