import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:orderzhouse_app/core/theme/app_theme.dart';
import 'package:orderzhouse_app/features/client_orders/data/order_attachment_models.dart';
import 'package:orderzhouse_app/features/freelancer/data/freelancer_delivery_api.dart';
import 'package:orderzhouse_app/features/freelancer/data/freelancer_delivery_repository.dart';
import 'package:orderzhouse_app/features/freelancer/data/freelancer_my_order_models.dart';
import 'package:orderzhouse_app/features/freelancer/presentation/submit_freelancer_delivery_sheet.dart';

class _FakePicker extends FilePicker {
  _FakePicker(this.files);

  final List<PlatformFile> files;

  @override
  Future<FilePickerResult?> pickFiles({
    String? dialogTitle,
    String? initialDirectory,
    FileType type = FileType.any,
    List<String>? allowedExtensions,
    Function(FilePickerStatus)? onFileLoading,
    bool allowCompression = true,
    int compressionQuality = 30,
    bool allowMultiple = false,
    bool withData = false,
    bool withReadStream = false,
    bool lockParentWindow = false,
    bool readSequential = false,
  }) async => FilePickerResult(files);
}

class _FakeRepository extends FreelancerDeliveryRepository {
  _FakeRepository() : super(FreelancerDeliveryApi(Dio()));

  int calls = 0;
  late Completer<FreelancerMyOrder> pending;

  @override
  Future<FreelancerMyOrder> submitDelivery(
    String orderId,
    List<SelectedOrderAttachment> attachments, {
    void Function(int sent, int total)? onSendProgress,
  }) {
    calls++;
    onSendProgress?.call(1, 2);
    return (pending = Completer<FreelancerMyOrder>()).future;
  }
}

PlatformFile _file(String name, int size) => PlatformFile(name: name, size: size, bytes: Uint8List(1));

// External (WhatsApp) order titles are free text and can be very long.
final _order = FreelancerMyOrder(id: '1', title: 'طلب واتساب خارجي طويل جداً ' * 40, orderStatus: 'in_progress');

void main() {
  bool? result;

  Future<_FakeRepository> open(
    WidgetTester tester, {
    Size size = const Size(390, 844),
    TextDirection direction = TextDirection.rtl,
    double textScale = 1,
    EdgeInsets safeArea = const EdgeInsets.only(top: 47, bottom: 34),
  }) async {
    result = null;
    final repo = _FakeRepository();
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    tester.view.padding = FakeViewPadding(top: safeArea.top, bottom: safeArea.bottom);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [freelancerDeliveryRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp(
          theme: AppTheme.light(),
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
            child: Directionality(textDirection: direction, child: child!),
          ),
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () async =>
                    result = await showSubmitFreelancerDeliverySheet(context, orderId: '1', order: _order),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    return repo;
  }

  final addFiles = find.byKey(const Key('delivery-add-files'));

  for (final size in const [Size(320, 568), Size(390, 844), Size(844, 390), Size(1024, 1366)]) {
    for (final direction in TextDirection.values) {
      for (final scale in const [1.0, 2.0]) {
        testWidgets('picker and actions stay usable: $size $direction x$scale', (tester) async {
          FilePicker.platform = _FakePicker([for (var i = 0; i < 5; i++) _file('delivery-$i.pdf', 2048)]);
          await open(tester, size: size, direction: direction, textScale: scale);
          expect(tester.takeException(), isNull);

          await tester.ensureVisible(addFiles);
          await tester.pumpAndSettle();
          expect(addFiles.hitTestable(), findsOneWidget);
          await tester.tap(addFiles);
          await tester.pumpAndSettle();

          expect(tester.takeException(), isNull);
          expect(find.text('delivery-4.pdf'), findsOneWidget);
          expect(find.text('إرسال التسليم').hitTestable(), findsOneWidget);
          expect(find.text('إلغاء').hitTestable(), findsOneWidget);
          // Clear of the home indicator.
          expect(tester.getBottomLeft(find.text('إلغاء')).dy, lessThan(size.height - 34));
        });
      }
    }
  }

  testWidgets('failed upload keeps files, retry succeeds, no duplicate or dismissal mid-upload', (tester) async {
    FilePicker.platform = _FakePicker([_file('work.pdf', 2048)]);
    final repo = await open(tester);
    await tester.tap(addFiles);
    await tester.pumpAndSettle();

    await tester.tap(find.text('إرسال التسليم'));
    await tester.pump();
    expect(tester.widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).value, 0.5);
    await tester.tap(find.byType(FilledButton), warnIfMissed: false);
    await tester.tapAt(const Offset(10, 10)); // barrier
    await tester.pump(const Duration(milliseconds: 400));
    expect(repo.calls, 1);
    expect(find.text('work.pdf'), findsOneWidget);

    repo.pending.completeError(
      DioException(requestOptions: RequestOptions(), type: DioExceptionType.connectionError),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('delivery-error')), findsOneWidget);
    expect(find.text('work.pdf'), findsOneWidget);

    await tester.tap(find.text('إرسال التسليم'));
    await tester.pump();
    repo.pending.complete(_order);
    await tester.pumpAndSettle();
    expect(repo.calls, 2);
    expect(result, isTrue);
    expect(addFiles, findsNothing);
  });

  testWidgets('oversized selection is rejected and can be removed', (tester) async {
    FilePicker.platform = _FakePicker([_file('big.zip', 6 * 1024 * 1024)]);
    final repo = await open(tester);
    await tester.tap(addFiles);
    await tester.pumpAndSettle();
    expect(find.text('حجم الملفات يجب ألا يتجاوز 5 ميجابايت إجمالاً'), findsOneWidget);
    await tester.tap(find.text('إرسال التسليم'));
    await tester.pump();
    expect(repo.calls, 0);
    await tester.tap(find.byIcon(Icons.close));
    await tester.pumpAndSettle();
    expect(find.text('big.zip'), findsNothing);
  });
}
