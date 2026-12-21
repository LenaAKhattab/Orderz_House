import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:orderzhouse_app/features/super_admin/data/super_admin_api.dart';
import 'package:orderzhouse_app/features/super_admin/data/super_admin_identity_center.dart';
import 'package:orderzhouse_app/features/super_admin/presentation/super_admin_activation_screens.dart';
import 'package:orderzhouse_app/features/super_admin/presentation/super_admin_identity_center_screens.dart';
import 'package:orderzhouse_app/features/super_admin/presentation/super_admin_identity_export.dart';

/// Synthetic bytes only — never a real identity document.
final List<int> _fakeJpg = [0xFF, 0xD8, 0xFF, 0xD9];
final List<int> _fakeZip = [0x50, 0x4B, 0x05, 0x06, ...List.filled(18, 0)];

class _ExportFakeApi extends SuperAdminApi {
  _ExportFakeApi() : super(Dio());

  final statusCalls = <String?>[];
  String? ticketPassword;
  String? downloadedToken;
  final imageRequests = <String>[];

  @override
  Future<dynamic> fetchKycActivationRequests({
    String? status = 'pending_review',
    int page = 1,
    int limit = 50,
    String? search,
    String? sort,
  }) async {
    statusCalls.add(status);
    final st = status ?? 'all';
    return {
      'data': {
        'schemaReady': true,
        'items': [
          {
            'id': '240',
            'freelancerUserId': '1',
            'status': st == 'all' ? 'approved' : st,
            'freelancerName': 'Synthetic A',
            'freelancerAccountId': 'QA1',
            'submittedAt': '2026-12-01T10:00:00Z',
            'reviewedAt': '2026-12-02T10:00:00Z',
            'reviewerName': 'QA Reviewer',
          },
        ],
        'total': 1,
        'counts': {'pending_review': 2, 'approved': 3, 'rejected': 1, 'all': 6},
      },
    };
  }

  @override
  Future<dynamic> fetchKycActivationRequestDetail(String requestId) async => {
    'data': {
      'request': {
        'id': requestId,
        'freelancerUserId': '1',
        'status': 'approved',
        'submittedAt': '2026-12-01T10:00:00Z',
        'reviewedAt': '2026-12-02T10:00:00Z',
        'hasFrontImage': true,
        'hasBackImage': true,
      },
      'freelancer': {'id': '1', 'name': 'Synthetic A', 'accountId': 'QA1', 'isActive': true},
      'history': const [],
      'files': {'front': '/x', 'back': '/y'},
    },
  };

  @override
  Future<List<int>> fetchKycActivationFileBytes({required String requestId, required String side}) async => _fakeJpg;

  @override
  Future<ApprovedIdentityExportSummary> fetchApprovedIdentityExportSummary() async =>
      const ApprovedIdentityExportSummary(total: 3, exportable: 2, missingSides: 1);

  @override
  Future<String> createApprovedIdentityExportTicket(String password) async {
    ticketPassword = password;
    return 'synthetic-ticket';
  }

  @override
  Future<void> downloadApprovedIdentityExport({
    required String token,
    required String savePath,
    void Function(int received, int total)? onReceiveProgress,
  }) async {
    downloadedToken = token;
    await File(savePath).writeAsBytes(_fakeZip);
  }

  @override
  Future<Map<String, dynamic>> fetchApprovedIdentityExportProgress() async => {
    'running': false,
    'total': 3,
    'processed': 3,
    'exported': 2,
    'failed': 1,
    'failedRequests': [
      {'requestId': 242, 'reason': 'missing_document_side'},
    ],
    'finishedAt': '2026-12-21T12:00:00Z',
  };

  @override
  Future<List<int>> fetchApprovedIdentityImageBytes(String requestId) async {
    imageRequests.add(requestId);
    return _fakeJpg;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('file names use the request id only', () {
    expect(identityImageFileName('240'), 'Identity_000240.jpg');
    expect(identityImageFileName('7'), 'Identity_000007.jpg');
  });

  testWidgets('approved section: prominent ZIP export with count, password, save and temp cleanup', (tester) async {
    tester.view.physicalSize = const Size(420, 1800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _ExportFakeApi();
    final saved = <String, Uint8List>{};
    late Directory tmp;
    await tester.runAsync(() async => tmp = await Directory.systemTemp.createTemp('oh_export_test'));
    addTearDown(() => tmp.deleteSync(recursive: true));

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          superAdminApiProvider.overrideWithValue(api),
          identityFileSaverProvider.overrideWithValue((name, bytes) async {
            saved[name] = bytes;
            return '/saved/$name';
          }),
          identityExportTempDirProvider.overrideWithValue(() async => tmp),
        ],
        child: const MaterialApp(home: SuperAdminIdentityCenterScreen()),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sa-identity-export-all')), findsNothing, reason: 'only in the approved archive');

    await tester.tap(find.byKey(const Key('sa-identity-tab-approved')));
    await tester.pumpAndSettle();
    expect(api.statusCalls.last, 'approved');
    expect(find.byKey(const Key('sa-identity-export-all')), findsOneWidget);
    expect(find.text('تحميل جميع الهويات المعتمدة ZIP'), findsOneWidget);
    expect(find.byKey(const Key('sa-identity-download-240')), findsOneWidget, reason: 'per-identity download');

    await tester.tap(find.byKey(const Key('sa-identity-export-all')));
    await tester.pumpAndSettle();
    expect(find.textContaining('سيتم تصدير 3 هوية معتمدة'), findsOneWidget);
    expect(find.textContaining('1 سجل ينقصه'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('sa-identity-export-password')), 'synthetic-password');
    await tester.pump();
    await tester.runAsync(() async {
      await tester.tap(find.byKey(const Key('sa-identity-export-confirm')));
      for (var i = 0; i < 60 && find.byKey(const Key('sa-identity-export-result')).evaluate().isEmpty; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        await tester.pump();
      }
    });
    await tester.pump(const Duration(seconds: 1));

    expect(api.ticketPassword, 'synthetic-password');
    expect(api.downloadedToken, 'synthetic-ticket');
    expect(saved.keys, ['OrderzHouse_Approved_Identities.zip']);
    expect(saved.values.single, _fakeZip);
    expect(find.textContaining('#242'), findsOneWidget, reason: 'failed record reported explicitly');
    late List<FileSystemEntity> left;
    await tester.runAsync(() async {
      for (var i = 0; i < 40; i++) {
        left = await tmp.list().toList();
        if (left.isEmpty) break;
        await Future<void>.delayed(const Duration(milliseconds: 50));
        await tester.pump();
      }
    });
    expect(left, isEmpty, reason: 'temporary ZIP removed after saving');
  });

  testWidgets('per-identity download saves the combined JPG', (tester) async {
    final api = _ExportFakeApi();
    final saved = <String>[];
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          superAdminApiProvider.overrideWithValue(api),
          identityFileSaverProvider.overrideWithValue((name, bytes) async {
            saved.add(name);
            return '/saved/$name';
          }),
        ],
        child: const MaterialApp(home: Scaffold(body: DownloadIdentityImageButton(requestId: '240'))),
      ),
    );
    await tester.tap(find.byKey(const Key('sa-identity-download-240')));
    await tester.pumpAndSettle();
    expect(api.imageRequests, ['240']);
    expect(saved, ['Identity_000240.jpg']);
  });

  testWidgets('workspace shows archive navigation and the approved download', (tester) async {
    FlutterError.onError = (details) {
      if (details.library == 'image resource service') return; // synthetic non-image bytes
      FlutterError.presentError(details);
    };
    addTearDown(() => FlutterError.onError = FlutterError.presentError);
    tester.view.physicalSize = const Size(420, 2600);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _ExportFakeApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [superAdminApiProvider.overrideWithValue(api)],
        child: const MaterialApp(home: SuperAdminActivationKycDetailScreen(requestId: '240')),
      ),
    );
    await tester.pumpAndSettle();
    for (final s in identityCenterSections) {
      expect(find.byKey(Key('sa-identity-nav-$s')), findsOneWidget);
    }
    expect(find.textContaining('· 3'), findsWidgets, reason: 'approved counter from the database');
    expect(find.byKey(const Key('sa-identity-download-240')), findsOneWidget);
    expect(find.byKey(const Key('sa-print-kyc-240')), findsOneWidget, reason: 'print preserved');
  });
}
