import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:orderzhouse_app/features/freelancer/account_activation/data/account_activation_kyc_models.dart';
import 'package:orderzhouse_app/features/identity_capture/domain/id_frame_analyzer.dart';
import 'package:orderzhouse_app/features/super_admin/data/super_admin_identity_center.dart';
import 'package:orderzhouse_app/features/super_admin/data/super_admin_kyc_models.dart';
import 'package:orderzhouse_app/features/super_admin/presentation/super_admin_identity_recapture.dart';

/// Synthetic SPECIMEN card (no real document): light card with dark bars over a textured background.
Uint8List renderSpecimen(int w, int h, {List<IdPoint>? corners, double brightness = 1, IdPoint? glare, double glareR = 0}) {
  final out = Uint8List(w * h * 4);
  List<double>? inv;
  if (corners != null) {
    final hm = homography(corners, const [IdPoint(0, 0), IdPoint(1, 0), IdPoint(1, 1), IdPoint(0, 1)])!;
    inv = [...hm.take(8), 1];
  }
  var seed = 7;
  double rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }

  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var v = 70 + (((x >> 4) + (y >> 4)) % 2) * 8 + (rnd() - 0.5) * 6;
      if (inv != null) {
        final den = inv[6] * x + inv[7] * y + inv[8];
        final u = (inv[0] * x + inv[1] * y + inv[2]) / den;
        final t = (inv[3] * x + inv[4] * y + inv[5]) / den;
        if (u >= 0 && u <= 1 && t >= 0 && t <= 1) {
          v = 215 + (rnd() - 0.5) * 6;
          if (u > 0.06 && u < 0.3 && t > 0.2 && t < 0.85) v = 120;
          final row = (t * 10).floor();
          if (u > 0.38 && u < 0.92 && row >= 2 && row <= 8 && row.isEven && (u * 60).floor() % 7 != 0) v = 40;
        }
      }
      if (glare != null && math.sqrt(math.pow(x - glare.x, 2) + math.pow(y - glare.y, 2)) < glareR) v = 255;
      final c = (v * brightness).clamp(0, 255).round();
      final o = (y * w + x) * 4;
      out[o] = c;
      out[o + 1] = c;
      out[o + 2] = c;
      out[o + 3] = 255;
    }
  }
  return out;
}

void main() {
  const w = 960, h = 540;
  final g = guideRect(w, h);
  final tilted = [
    IdPoint(g.x + 14, g.y + 10),
    IdPoint(g.x + g.w - 8, g.y + 22),
    IdPoint(g.x + g.w - 20, g.y + g.h - 6),
    IdPoint(g.x + 6, g.y + g.h - 18),
  ];
  FrameAnalysis run(Uint8List rgba) =>
      analyzeFrame(AnalysisFrame.fromRgba(rgba, w, h, targetWidth: w), rng: math.Random(1));

  group('ID frame analyzer (synthetic SPECIMEN frames)', () {
    test('detects the 4 corners of a tilted card and reports ready', () {
      final r = run(renderSpecimen(w, h, corners: tilted));
      expect(r.guidance, CaptureGuidance.ready);
      for (var i = 0; i < 4; i++) {
        expect(r.corners![i].distanceTo(tilted[i]), lessThan(10), reason: 'corner $i');
      }
    });

    test('empty scene is never reported as a document', () {
      expect(run(renderSpecimen(w, h)).guidance, isNot(CaptureGuidance.ready));
    });

    test('dark scene and glare are not ready', () {
      expect(run(renderSpecimen(w, h, corners: tilted, brightness: 0.22)).guidance, isNot(CaptureGuidance.ready));
      expect(
        run(renderSpecimen(w, h, corners: tilted, glare: IdPoint(w / 2 + 40, h / 2), glareR: 55)).guidance,
        isNot(CaptureGuidance.ready),
      );
    });

    test('tracker requires consecutive stable frames before auto-capture', () {
      final frame = run(renderSpecimen(w, h, corners: tilted));
      final tracker = CaptureTracker();
      final first = tracker.update(frame, w);
      expect(first.stable, isFalse);
      FrameAnalysis last = first;
      for (var i = 0; i < 10; i++) {
        last = tracker.update(frame, w);
      }
      expect(last.stable, isTrue);
      tracker.reset();
      expect(tracker.update(frame, w).stable, isFalse);
    });

    test('perspective warp produces an ID-1 shaped crop', () {
      final size = outputSizeFor(tilted);
      expect(size.portrait, isFalse);
      expect(size.width / size.height, closeTo(1.585, 0.12));
    });
  });

  group('Recapture models', () {
    test('invalidated approval is shown as awaiting recapture and is not exportable', () {
      final item = SuperAdminKycActivationItem.fromJson({
        'id': '19',
        'freelancerUserId': '8255',
        'status': 'approved',
        'invalidatedAt': '2026-12-21T10:00:00Z',
        'recaptureOpen': true,
      });
      expect(item.effectiveStatus, 'recapture_required');
      expect(item.isExportable, isFalse);
      final superseded = SuperAdminKycHistoryEntry.fromJson({
        'id': '19',
        'status': 'approved',
        'invalidatedAt': '2026-12-21T10:00:00Z',
      });
      expect(superseded.effectiveStatus, 'invalidated');
      expect(kycStatusLabelAr('recapture_required'), isNotEmpty);
    });

    test('fifth section and its counter', () {
      expect(identityCenterSections, contains('recapture_required'));
      expect(identityCenterSections.last, 'all');
      final counts = SuperAdminKycCounts.fromJson({'recapture_required': 3, 'approved': 5});
      expect(counts.forSection('recapture_required'), 3);
      expect(counts.forSection('approved'), 5);
    });

    test('detail parses open recapture and permission flag', () {
      final d = SuperAdminKycActivationDetail.fromJson({
        'request': {'id': '23', 'freelancerUserId': '8257', 'status': 'approved', 'canRequestRecapture': true},
        'openRecapture': {'id': '4', 'sides': 'back', 'reasonCode': 'glare', 'status': 'open'},
        'recaptures': [
          {'id': '4', 'sides': 'back', 'reasonCode': 'glare', 'status': 'open'},
        ],
      });
      expect(d.request.canRequestRecapture, isTrue);
      expect(d.openRecapture!.sides, 'back');
      expect(d.recaptures.single.isOpen, isTrue);
    });

    test('recapture validation requires reason, notes for other, and acknowledgement', () {
      String? v(String? s, String? r, String n, bool a) =>
          validateIdentityRecaptureInput(sides: s, reasonCode: r, notes: n, acknowledged: a);
      expect(v('both', null, '', true), isNotNull);
      expect(v('back', 'other', ' ', true), isNotNull);
      expect(v('back', 'glare', '', false), isNotNull);
      expect(v('nope', 'glare', '', true), isNotNull);
      expect(v('back', 'glare', '', true), isNull);
      expect(v('front', 'other', 'reason', true), isNull);
    });

    test('freelancer status needs only the requested side', () {
      final status = AccountActivationKycStatus.fromJson({
        'identity': {
          'status': 'rejected',
          'canResubmit': true,
          'recaptureRequired': true,
          'recapture': {'sides': 'back', 'reasonCode': 'glare'},
        },
      });
      expect(status.isRecapture, isTrue);
      expect(status.needsFront, isFalse);
      expect(status.needsBack, isTrue);
    });
  });

  testWidgets('recapture dialog keeps confirm disabled until reason and acknowledgement', (tester) async {
    IdentityRecapturePayload? result;
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (ctx) => TextButton(
          onPressed: () async => result = await showIdentityRecaptureDialog(ctx),
          child: const Text('open'),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    FilledButton submit() => tester.widget<FilledButton>(find.byKey(const Key('sa-recapture-submit')));
    expect(submit().onPressed, isNull);

    await tester.tap(find.byKey(const Key('sa-recapture-side-back')));
    await tester.tap(find.byKey(const Key('sa-recapture-reason')));
    await tester.pumpAndSettle();
    await tester.tap(find.text(identityRecaptureReasonLabel('glare')).last);
    await tester.pumpAndSettle();
    expect(submit().onPressed, isNull);

    await tester.ensureVisible(find.byKey(const Key('sa-recapture-ack')));
    await tester.tap(find.byKey(const Key('sa-recapture-ack')));
    await tester.pumpAndSettle();
    expect(submit().onPressed, isNotNull);

    await tester.tap(find.byKey(const Key('sa-recapture-submit')));
    await tester.pumpAndSettle();
    expect(result?.sides, 'back');
    expect(result?.reasonCode, 'glare');
    expect(result?.notes, isNull);
  });
}
