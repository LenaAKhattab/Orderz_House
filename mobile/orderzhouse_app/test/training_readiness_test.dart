import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:orderzhouse_app/core/i18n/i18n.dart';
import 'package:orderzhouse_app/features/freelancer/training/training_readiness.dart';
import 'package:orderzhouse_app/features/freelancer/training/training_screen.dart';

Map<String, dynamic> body(Map<String, dynamic> training, {bool entitled = true, int version = 1}) => {
      'data': {
        'version': version,
        'training': training,
        'trainingEntitlement': {'entitled': entitled},
        'features': {'training': true},
      },
    };

TrainingReadiness parse(Map<String, dynamic> training, {bool entitled = true}) =>
    TrainingReadiness.fromResponse(body(training, entitled: entitled))!;

class _Adapter implements HttpClientAdapter {
  _Adapter(this.answer);

  final (int, Map<String, dynamic>) Function(RequestOptions) answer;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? stream, Future<void>? cancel) async {
    final (status, json) = answer(options);
    return ResponseBody.fromString(jsonEncode(json), status, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    });
  }

  @override
  void close({bool force = false}) {}
}

TrainingApi api((int, Map<String, dynamic>) Function(RequestOptions) answer) =>
    TrainingApi(Dio(BaseOptions(baseUrl: 'https://example.test'))..httpClientAdapter = _Adapter(answer));

void main() {
  tearDown(() => AppI18n.setLanguage(AppLanguage.ar));

  test('servers without the feature leave the app as it is', () async {
    expect(await api((_) => (404, {'success': false})).fetch(), isNull);
    expect(TrainingReadiness.fromResponse(body({'status': 'linked'}, version: 2)), isNull);
    expect(TrainingReadiness.fromResponse(null), isNull);
  });

  test('progress is shown only when StudyzHouse sent it', () {
    expect(parse({'status': 'linked', 'progress': null}).lessons, isNull);
    final r = parse({
      'status': 'lessons_in_progress',
      'progress': {
        'requiredLessons': 12,
        'completedRequiredLessons': 5,
        'requiredTasks': 3,
        'passedRequiredTasks': 0,
      },
    });
    expect((r.lessons, r.tasks), ((5, 12), (0, 3)));
  });

  test('a button appears only when it leads somewhere', () {
    expect(trainingActionFor(parse({'status': 'not_linked'}, entitled: false)), TrainingAction.none);
    expect(trainingActionFor(parse({'status': 'not_linked'})), TrainingAction.link);
    expect(trainingActionFor(parse({'status': 'link_expired'})), TrainingAction.restart);
    expect(trainingActionFor(parse({'status': 'link_pending'})), TrainingAction.awaitCode);
    expect(trainingActionFor(parse({'status': 'link_confirm'})), TrainingAction.none);
    expect(trainingActionFor(parse({'status': 'link_confirm', 'candidate': {'id': 'c'}})), TrainingAction.confirm);
    expect(trainingActionFor(parse({'status': 'lessons_in_progress', 'continueUrl': 'http://x.test'})), TrainingAction.none);
    expect(trainingActionFor(parse({'status': 'lessons_in_progress', 'continueUrl': 'https://x.test/l'})), TrainingAction.open);
    expect(trainingActionFor(parse({'status': 'something_new'})), TrainingAction.none);
  });

  test('only an unfinished mandatory training blocks work', () {
    expect(trainingBlocksWork(null), isFalse);
    expect(trainingBlocksWork(parse({'status': 'not_linked', 'required': false})), isFalse);
    expect(trainingBlocksWork(parse({'status': 'lessons_in_progress', 'required': true})), isTrue);
    expect(trainingBlocksWork(parse({'status': 'qualified', 'required': true})), isFalse);
  });

  for (final language in AppLanguage.values) {
    testWidgets('waiting for StudyzHouse: code section, silent checks, typed code kept (${language.code})', (tester) async {
      AppI18n.setLanguage(language);
      var status = 'link_pending';
      var checks = 0, reads = 0;
      final fake = api((options) {
        if (options.path.endsWith('/refresh')) {
          checks++;
          return (200, {'success': true, 'data': {'status': 'PENDING', 'synced': true, 'trainingStatus': status}});
        }
        reads++;
        return (200, body({'status': status, if (status == 'link_confirm') 'candidate': {'id': 'cand'}}));
      });
      await tester.pumpWidget(ProviderScope(
        overrides: [
          trainingApiProvider.overrideWithValue(fake),
          trainingReadinessProvider.overrideWith((ref) => fake.fetch()),
        ],
        child: const MaterialApp(home: TrainingScreen()),
      ));
      Future<void> settle() async {
        for (var i = 0; i < 6; i++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
      }

      await settle();
      OutlinedButton? again() => tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, tr('فتح StudyzHouse مرة أخرى')));
      FilledButton confirm() => tester.widget<FilledButton>(find.widgetWithText(FilledButton, tr('تأكيد الربط')));
      await tester.scrollUntilVisible(find.byType(TextFormField), 100, scrollable: find.byType(Scrollable).first);
      await tester.enterText(find.byType(TextFormField), 'ABCDE12345');
      await tester.scrollUntilVisible(find.widgetWithText(OutlinedButton, tr('فتح StudyzHouse مرة أخرى')), 100,
          scrollable: find.byType(Scrollable).first);
      expect(again()!.onPressed, isNotNull);
      await tester.ensureVisible(find.byType(CheckboxListTile));
      await tester.pump();
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pump();
      expect(confirm().onPressed, isNull);

      await tester.pump(const Duration(seconds: 5));
      await settle();
      expect((checks, reads), (1, 1), reason: 'an unchanged status does not reload the page');

      status = 'link_confirm';
      await tester.pump(const Duration(seconds: 5));
      await settle();
      expect((checks, reads), (2, 2));
      expect(find.text('ABCDE12345'), findsOneWidget);
      expect(confirm().onPressed, isNotNull);
      await tester.pump(const Duration(seconds: 30));
      expect(checks, 2, reason: 'checking stops once the code can be confirmed');
      if (language == AppLanguage.en) expect(find.textContaining(RegExp('[\u0600-\u06FF]')), findsNothing);
    });

    testWidgets('checks stop in the background and run at once on return (${language.code})', (tester) async {
      AppI18n.setLanguage(language);
      var checks = 0;
      final fake = api((options) {
        if (options.path.endsWith('/refresh')) {
          checks++;
          return (200, {'data': {'synced': true, 'trainingStatus': 'link_pending'}});
        }
        return (200, body({'status': 'link_pending'}));
      });
      await tester.pumpWidget(ProviderScope(
        overrides: [
          trainingApiProvider.overrideWithValue(fake),
          trainingReadinessProvider.overrideWith((ref) => fake.fetch()),
        ],
        child: const MaterialApp(home: TrainingScreen()),
      ));
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
      for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await tester.pump(const Duration(minutes: 1));
      expect(checks, 0);
      for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await tester.pump(const Duration(milliseconds: 100));
      expect(checks, 1);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(minutes: 1));
      expect(checks, 1);
    });

    testWidgets('code entry asks for the password when the sign-in is old (${language.code})', (tester) async {
      tester.view.physicalSize = const Size(1200, 4500);
      addTearDown(tester.view.reset);
      AppI18n.setLanguage(language);
      var confirmed = false;
      final sent = <Map<String, dynamic>>[];
      final fake = api((options) {
        if (options.path.endsWith('/confirm')) {
          sent.add(Map<String, dynamic>.from(options.data as Map));
          if (options.data['currentPassword'] == null) {
            return (403, {'code': 'STUDYZHOUSE_REAUTH_REQUIRED', 'message': 'أدخل كلمة المرور لتأكيد أنك صاحب الحساب.'});
          }
          confirmed = true;
          return (200, {'success': true, 'data': {'status': 'ACTIVE'}});
        }
        return (200, body(confirmed ? {'status': 'linked'} : {'status': 'link_confirm', 'candidate': {'id': 'cand'}}));
      });
      await tester.pumpWidget(ProviderScope(
        overrides: [
          trainingApiProvider.overrideWithValue(fake),
          trainingReadinessProvider.overrideWith((ref) => fake.fetch()),
        ],
        child: const MaterialApp(home: TrainingScreen()),
      ));
      await tester.pumpAndSettle();
      expect(find.byType(TextFormField), findsOneWidget);
      await tester.enterText(find.byType(TextFormField), 'ABCDE12345');
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pump();
      await tester.tap(find.text(tr('تأكيد الربط')));
      await tester.pumpAndSettle();
      expect(find.text(tr('كلمة مرورك في OrderzHouse')), findsOneWidget);

      await tester.enterText(find.byType(TextFormField).last, 'qa-only');
      await tester.tap(find.text(tr('تأكيد الربط')));
      await tester.pumpAndSettle();
      expect(sent.last, {
        'candidateId': 'cand',
        'confirmationCode': 'ABCDE12345',
        'consent': true,
        'currentPassword': 'qa-only',
      });
      expect(find.text(trainingStatusText('linked')), findsOneWidget);
      if (language == AppLanguage.en) expect(find.textContaining(RegExp('[\u0600-\u06FF]')), findsNothing);
    });
  }
}
