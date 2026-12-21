import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:orderzhouse_app/features/super_admin/data/super_admin_api.dart';
import 'package:orderzhouse_app/features/super_admin/data/super_admin_identity_center.dart';
import 'package:orderzhouse_app/features/super_admin/presentation/super_admin_activation_screens.dart';
import 'package:orderzhouse_app/features/super_admin/presentation/super_admin_identity_center_screens.dart';

/// 1×1 synthetic PNG — never a real identity document.
final Uint8List _syntheticPng = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

class _CenterFakeApi extends SuperAdminApi {
  _CenterFakeApi() : super(Dio());

  final calls = <Map<String, Object?>>[];
  int printAudits = 0;
  int fileFetches = 0;

  @override
  Future<dynamic> fetchKycActivationRequests({
    String? status = 'pending_review',
    int page = 1,
    int limit = 50,
    String? search,
    String? sort,
  }) async {
    calls.add({'status': status, 'page': page, 'search': search, 'sort': sort});
    final st = status ?? 'all';
    final items = List.generate(
      page == 1 ? 20 : 5,
      (i) => {
        'id': '${page * 100 + i}',
        'freelancerUserId': '9$i',
        'status': st == 'all' ? 'approved' : st,
        'freelancerName': 'Synthetic $page-$i',
        'freelancerEmail': 'synthetic$i@orderzhouse.test',
        'freelancerAccountId': 'QA$i',
        'submittedAt': '2026-12-01T10:00:00Z',
        'reviewedAt': st == 'pending_review' ? null : '2026-12-02T10:00:00Z',
        'reviewerName': st == 'pending_review' ? null : 'QA Reviewer',
        'resubmissionCount': i == 0 ? 2 : 0,
      },
    );
    return {
      'data': {
        'schemaReady': true,
        'items': items,
        'total': 25,
        'counts': {'pending_review': 25, 'approved': 40, 'rejected': 3, 'all': 68},
      },
    };
  }

  @override
  Future<dynamic> fetchKycActivationRequestDetail(String requestId) async => {
    'data': {
      'request': {
        'id': requestId,
        'freelancerUserId': '90',
        'status': 'approved',
        'submittedAt': '2026-12-01T10:00:00Z',
        'reviewedAt': '2026-12-02T10:00:00Z',
        'reviewerName': 'QA Reviewer',
        'hasFrontImage': true,
        'hasBackImage': true,
        'resubmissionCount': 1,
      },
      'freelancer': {
        'id': '90',
        'name': 'Synthetic Person',
        'email': 'synthetic@orderzhouse.test',
        'accountId': 'QA-ACC-1',
        'isActive': true,
        'plan': {'title': 'SILVER'},
      },
      'history': [
        {'id': '11', 'status': 'rejected', 'submittedAt': '2026-11-01T10:00:00Z', 'rejectionReason': 'blurry'},
      ],
      'nextPendingId': '55',
      'files': {'front': '/x', 'back': '/y'},
    },
  };

  @override
  Future<List<int>> fetchKycActivationFileBytes({required String requestId, required String side}) async {
    fileFetches++;
    return _syntheticPng;
  }

  @override
  Future<void> recordKycPrintInitiated(String requestId) async => printAudits++;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Identity center provider', () {
    test('defaults to pending, parses real counters, pages server-side', () async {
      final api = _CenterFakeApi();
      final c = ProviderContainer(overrides: [superAdminApiProvider.overrideWithValue(api)]);
      addTearDown(c.dispose);

      final s = await c.read(superAdminIdentityCenterProvider.future);
      expect(s.section, 'pending_review');
      expect(api.calls.single['status'], 'pending_review');
      expect(s.counts.pending, 25);
      expect(s.counts.approved, 40);
      expect(s.counts.forSection('all'), 68);
      expect(s.items, hasLength(20));
      expect(s.hasMore, isTrue);
      expect(s.items.first.freelancerAccountId, 'QA0');

      await c.read(superAdminIdentityCenterProvider.notifier).loadMore();
      final after = c.read(superAdminIdentityCenterProvider).value!;
      expect(after.items, hasLength(25));
      expect(api.calls.last['page'], 2);
      expect(after.hasMore, isFalse);
    });

    test('section, search and sort go to the server and keep the other filters', () async {
      final api = _CenterFakeApi();
      final c = ProviderContainer(overrides: [superAdminApiProvider.overrideWithValue(api)]);
      addTearDown(c.dispose);
      await c.read(superAdminIdentityCenterProvider.future);
      final n = c.read(superAdminIdentityCenterProvider.notifier);

      await n.setSection('approved');
      await n.setQuery('#18');
      await n.setSort('oldest');
      expect(api.calls.last, {'status': 'approved', 'page': 1, 'search': '#18', 'sort': 'oldest'});

      await n.setSection('all');
      expect(api.calls.last['status'], isNull);
      expect(api.calls.last['search'], '#18');
    });

    test('pending age labels', () {
      final now = DateTime.utc(2026, 12, 21, 12);
      expect(identityPendingAge('2026-12-21T11:30:00Z', now: now), 'أقل من ساعة');
      expect(identityPendingAge('2026-12-21T07:00:00Z', now: now), '5 ساعة');
      expect(identityPendingAge('2026-12-17T12:00:00Z', now: now), '4 يوم');
    });
  });

  group('Identity center UI', () {
    testWidgets('four sections with counters, resubmission indicator, no document fetch', (tester) async {
      tester.view.physicalSize = const Size(420, 1600);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = _CenterFakeApi();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [superAdminApiProvider.overrideWithValue(api)],
          child: const MaterialApp(home: SuperAdminIdentityCenterScreen()),
        ),
      );
      await tester.pumpAndSettle();

      for (final s in identityCenterSections) {
        expect(find.byKey(Key('sa-identity-tab-$s')), findsOneWidget);
      }
      expect(tester.widget<Text>(find.byKey(const Key('sa-identity-count-approved'))).data, '40');
      expect(tester.widget<Text>(find.byKey(const Key('sa-identity-count-pending_review'))).data, '25');
      expect(find.textContaining('أُعيد الإرسال ×2'), findsOneWidget);
      expect(find.textContaining('مدة الانتظار'), findsWidgets);
      expect(api.fileFetches, 0, reason: 'list never loads identity documents');

      await tester.tap(find.byKey(const Key('sa-identity-tab-approved')));
      await tester.pumpAndSettle();
      expect(api.calls.last['status'], 'approved');
      expect(find.textContaining('QA Reviewer'), findsWidgets);
    });

    testWidgets('workspace shows member id, plan, history, next pending and print', (tester) async {
      tester.view.physicalSize = const Size(420, 2600);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = _CenterFakeApi();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [superAdminApiProvider.overrideWithValue(api)],
          child: const MaterialApp(home: SuperAdminActivationKycDetailScreen(requestId: '18')),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.textContaining('QA-ACC-1'), findsOneWidget);
      expect(find.textContaining('SILVER'), findsOneWidget);
      expect(find.textContaining('QA Reviewer'), findsWidgets);
      expect(find.byKey(const Key('sa-kyc-history-11')), findsOneWidget);
      expect(find.byKey(const Key('sa-kyc-next-pending')), findsOneWidget);
      expect(find.byKey(const Key('sa-kyc-image-front-18')), findsOneWidget);
      expect(find.byKey(const Key('sa-kyc-image-back-18')), findsOneWidget);
      expect(find.byKey(const Key('sa-print-kyc-18')), findsOneWidget);
      expect(find.byKey(const Key('sa-approve-kyc-18')), findsNothing, reason: 'decided requests cannot be re-decided');

      await tester.ensureVisible(find.byKey(const Key('sa-kyc-image-front-18')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('sa-kyc-image-front-18')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('sa-kyc-viewer')), findsOneWidget);
      expect(find.byKey(const Key('sa-kyc-rotate-left')), findsOneWidget);
      await tester.tap(find.byKey(const Key('sa-kyc-rotate-right')));
      await tester.pumpAndSettle();
      expect(tester.widget<RotatedBox>(find.byType(RotatedBox)).quarterTurns, 1);
    });
  });

  group('Identity print PDF', () {
    test('one A4 portrait page containing both sides', () async {
      final bytes = await buildIdentityPrintPdf(
        front: _syntheticPng,
        back: _syntheticPng,
        requestId: '18',
        printedAt: DateTime(2026, 12, 21, 10, 30),
      );
      final text = latin1.decode(bytes);
      expect(text.startsWith('%PDF'), isTrue);
      expect(RegExp(r'/Type\s*/Page[^s]').allMatches(text).length, 1, reason: 'exactly one page');
      expect(text, contains('595.27'));
      expect(text, contains('841.88'));
      expect(RegExp(r'/Subtype\s*/Image').allMatches(text).length, greaterThanOrEqualTo(2));
    });
  });
}
