import 'dart:async';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:camera/camera.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '../../../core/i18n/i18n.dart';
import '../data/id_capture_processing.dart';
import '../domain/id_frame_analyzer.dart';

/// Result of the guided capture: a processed JPEG in app-private temp storage, or a request to use
/// the regular upload instead (unsupported device, denied permission, user preference).
class IdCaptureOutcome {
  const IdCaptureOutcome.file(this.file) : useUpload = false;
  const IdCaptureOutcome.upload()
      : file = null,
        useUpload = true;
  final File? file;
  final bool useUpload;
}

String idCaptureGuidanceText(CaptureGuidance g) => switch (g) {
      CaptureGuidance.noDocument => tr('ضع الهوية داخل الإطار'),
      CaptureGuidance.moveCloser => tr('قرّب الهاتف من الهوية'),
      CaptureGuidance.moveFarther => tr('أبعد الهاتف قليلاً'),
      CaptureGuidance.cornersHidden => tr('اجعل الزوايا الأربع ظاهرة'),
      CaptureGuidance.improveLighting => tr('حسّن الإضاءة'),
      CaptureGuidance.tooBright => tr('الإضاءة قوية جداً'),
      CaptureGuidance.avoidGlare => tr('تجنّب انعكاس الضوء'),
      CaptureGuidance.blurry => tr('الصورة غير واضحة — ثبّت الهاتف'),
      CaptureGuidance.holdSteady => tr('ثبّت الهاتف'),
      CaptureGuidance.ready => tr('جاهز — جارٍ الالتقاط'),
    };

enum _Phase { starting, live, processing, review, error }

/// Banking-style guided capture for one identity side. Camera only (no microphone); frames are
/// analysed locally in a background isolate and never leave the device.
class GuidedIdCaptureScreen extends StatefulWidget {
  const GuidedIdCaptureScreen({super.key, required this.side});

  /// 'front' | 'back'
  final String side;

  static Future<IdCaptureOutcome?> open(BuildContext context, String side) {
    return Navigator.of(context, rootNavigator: true).push<IdCaptureOutcome>(
      MaterialPageRoute(fullscreenDialog: true, builder: (_) => GuidedIdCaptureScreen(side: side)),
    );
  }

  @override
  State<GuidedIdCaptureScreen> createState() => _GuidedIdCaptureScreenState();
}

class _GuidedIdCaptureScreenState extends State<GuidedIdCaptureScreen> with WidgetsBindingObserver {
  CameraController? _ctrl;
  _Phase _phase = _Phase.starting;
  String? _error; // denied | nocamera | failed | process
  FrameAnalysis? _analysis;
  int _frameW = 1;
  final CaptureTracker _tracker = CaptureTracker();
  bool _analyzing = false;
  DateTime _lastFrame = DateTime.fromMillisecondsSinceEpoch(0);
  bool _autoCapture = true;
  bool _torch = false;
  bool _torchSupported = true;
  bool _capturing = false;

  PreparedStill? _still;
  List<IdPoint>? _corners;
  int _turns = 0;
  Uint8List? _processed;
  Timer? _debounce;
  bool _confirming = false;

  String get _sideLabel => widget.side == 'front' ? tr('الوجه الأمامي للهوية') : tr('الوجه الخلفي للهوية');

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _start();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _debounce?.cancel();
    _releaseCamera();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Release the camera whenever the app leaves the foreground; restart on return.
    if (state == AppLifecycleState.inactive || state == AppLifecycleState.paused) {
      if (_phase == _Phase.live || _phase == _Phase.starting) {
        _releaseCamera();
        if (mounted) setState(() => _phase = _Phase.starting);
      }
    } else if (state == AppLifecycleState.resumed) {
      if (_phase == _Phase.starting && _ctrl == null) _start();
    }
  }

  Future<void> _releaseCamera() async {
    final c = _ctrl;
    _ctrl = null;
    if (c == null) return;
    try {
      if (c.value.isStreamingImages) await c.stopImageStream();
    } catch (_) {}
    try {
      await c.dispose();
    } catch (_) {}
  }

  Future<void> _start() async {
    setState(() {
      _phase = _Phase.starting;
      _error = null;
      _analysis = null;
      _capturing = false;
    });
    _tracker.reset();
    try {
      final cams = await availableCameras();
      if (cams.isEmpty) {
        _fail('nocamera');
        return;
      }
      final cam = cams.firstWhere((c) => c.lensDirection == CameraLensDirection.back, orElse: () => cams.first);
      final ctrl = CameraController(
        cam,
        ResolutionPreset.veryHigh,
        enableAudio: false,
        imageFormatGroup: ImageFormatGroup.yuv420,
      );
      await ctrl.initialize();
      if (!mounted) {
        await ctrl.dispose();
        return;
      }
      _ctrl = ctrl;
      try {
        await ctrl.setFlashMode(FlashMode.off);
      } catch (_) {
        _torchSupported = false;
      }
      await ctrl.startImageStream(_onFrame);
      setState(() => _phase = _Phase.live);
    } on CameraException catch (e) {
      final code = e.code.toLowerCase();
      _fail(code.contains('denied') || code.contains('permission') ? 'denied' : 'failed');
    } catch (_) {
      _fail('failed');
    }
  }

  void _fail(String code) {
    _releaseCamera();
    if (!mounted) return;
    setState(() {
      _phase = _Phase.error;
      _error = code;
    });
  }

  void _onFrame(CameraImage image) {
    if (_analyzing || _capturing || _phase != _Phase.live) return;
    final now = DateTime.now();
    if (now.difference(_lastFrame).inMilliseconds < 110) return;
    _lastFrame = now;
    _analyzing = true;
    final sensor = _ctrl?.description.sensorOrientation ?? 90;
    final planes = image.planes;
    final y = Uint8List.fromList(planes[0].bytes);
    final yStride = planes[0].bytesPerRow;
    final u = planes.length > 2 ? Uint8List.fromList(planes[1].bytes) : null;
    final v = planes.length > 2 ? Uint8List.fromList(planes[2].bytes) : null;
    final uvStride = planes.length > 2 ? planes[1].bytesPerRow : 0;
    final uvPixel = planes.length > 2 ? (planes[1].bytesPerPixel ?? 1) : 1;
    final w = image.width;
    final h = image.height;
    Isolate.run(() {
      final f = AnalysisFrame.fromYuv420(
        width: w,
        height: h,
        yPlane: y,
        yRowStride: yStride,
        uPlane: u,
        vPlane: v,
        uvRowStride: uvStride,
        uvPixelStride: uvPixel,
      ).rotated(sensor ~/ 90);
      final a = analyzeFrame(f);
      return (a, f.width);
    }).then((r) {
      _analyzing = false;
      if (!mounted || _phase != _Phase.live) return;
      final tracked = _tracker.update(r.$1, r.$2);
      setState(() {
        _analysis = tracked;
        _frameW = r.$2;
      });
      if (_autoCapture && tracked.stable) _capture();
    }).catchError((_) {
      _analyzing = false;
    });
  }

  Future<void> _capture() async {
    final ctrl = _ctrl;
    if (ctrl == null || _capturing) return;
    _capturing = true;
    setState(() => _phase = _Phase.processing);
    try {
      if (ctrl.value.isStreamingImages) await ctrl.stopImageStream();
      final shot = await ctrl.takePicture();
      final bytes = await shot.readAsBytes();
      // The plugin writes the raw shot into the cache; remove it immediately.
      try {
        await File(shot.path).delete();
      } catch (_) {}
      await _releaseCamera();
      final still = await prepareStill(bytes);
      if (!mounted) return;
      setState(() {
        _still = still;
        _corners = still.corners;
        _turns = 0;
        _processed = null;
        _phase = _Phase.review;
      });
      _scheduleProcessed();
    } catch (_) {
      _fail('process');
    }
  }

  void _scheduleProcessed() {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 180), () async {
      final s = _still;
      final c = _corners;
      if (s == null || c == null) return;
      try {
        final jpg = await cropToJpeg(
          rgba: s.rgba,
          width: s.width,
          height: s.height,
          corners: c,
          longEdge: 720,
          extraTurns: _turns,
          quality: 80,
        );
        if (mounted && identical(_corners, c)) setState(() => _processed = jpg);
      } catch (_) {}
    });
  }

  Future<void> _confirm() async {
    final s = _still;
    final c = _corners;
    if (s == null || c == null || _confirming) return;
    setState(() => _confirming = true);
    try {
      final jpg = await cropToJpeg(rgba: s.rgba, width: s.width, height: s.height, corners: c, extraTurns: _turns);
      final file = await IdCaptureTempStore.write(widget.side, jpg);
      if (!mounted) return;
      Navigator.of(context).pop(IdCaptureOutcome.file(file));
    } catch (_) {
      if (mounted) setState(() => _error = 'process');
    } finally {
      if (mounted) setState(() => _confirming = false);
    }
  }

  Future<void> _toggleTorch() async {
    final c = _ctrl;
    if (c == null) return;
    try {
      await c.setFlashMode(_torch ? FlashMode.off : FlashMode.torch);
      setState(() => _torch = !_torch);
    } catch (_) {
      setState(() => _torchSupported = false);
    }
  }

  String _errorText(String? code) => switch (code) {
        'denied' => tr('تم رفض إذن الكاميرا. اسمح بالكاميرا من إعدادات الجهاز أو ارفع صورة.'),
        'nocamera' => tr('لم يتم العثور على كاميرا. يمكنك رفع صورة بدلاً من ذلك.'),
        'process' => tr('تعذرت معالجة الصورة. أعد التصوير.'),
        _ => tr('تعذر تشغيل الكاميرا.'),
      };

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0B1220),
      appBar: AppBar(
        backgroundColor: const Color(0xFF0B1220),
        foregroundColor: Colors.white,
        title: Text(trf('تصوير {0}', [_sideLabel]), style: const TextStyle(fontSize: 16, color: Colors.white)),
        leading: IconButton(
          tooltip: tr('إلغاء'),
          icon: const Icon(Icons.close),
          onPressed: () => Navigator.of(context).pop(),
        ),
        actions: [
          if (_phase == _Phase.live && _torchSupported)
            IconButton(
              tooltip: _torch ? tr('إيقاف الإضاءة') : tr('تشغيل الإضاءة'),
              icon: Icon(_torch ? Icons.flash_on : Icons.flash_off),
              onPressed: _toggleTorch,
            ),
        ],
      ),
      body: SafeArea(child: _body()),
    );
  }

  Widget _body() {
    switch (_phase) {
      case _Phase.error:
        return _errorView();
      case _Phase.review:
        return _reviewView();
      case _Phase.processing:
        return Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const CircularProgressIndicator(color: Colors.white),
            const SizedBox(height: 12),
            Text(tr('جارٍ معالجة الصورة…'), style: const TextStyle(color: Colors.white)),
          ]),
        );
      case _Phase.starting:
      case _Phase.live:
        return _liveView();
    }
  }

  Widget _errorView() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.no_photography_outlined, color: Colors.white70, size: 48),
          const SizedBox(height: 12),
          Text(_errorText(_error), textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, height: 1.5)),
          const SizedBox(height: 18),
          Wrap(spacing: 10, runSpacing: 10, alignment: WrapAlignment.center, children: [
            if (_error != 'nocamera')
              FilledButton(onPressed: _start, child: Text(tr('إعادة المحاولة'))),
            OutlinedButton(
              style: OutlinedButton.styleFrom(foregroundColor: Colors.white),
              onPressed: () => Navigator.of(context).pop(const IdCaptureOutcome.upload()),
              child: Text(tr('رفع صورة بدلاً من ذلك')),
            ),
          ]),
        ]),
      ),
    );
  }

  Widget _liveView() {
    final ctrl = _ctrl;
    final a = _analysis;
    final ready = a?.stable == true || a?.guidance == CaptureGuidance.ready;
    final text = _phase == _Phase.starting || ctrl == null
        ? tr('جارٍ تشغيل الكاميرا…')
        : idCaptureGuidanceText(ready ? CaptureGuidance.ready : (a?.guidance ?? CaptureGuidance.noDocument));
    return Column(children: [
      Expanded(
        child: Center(
          child: ctrl == null || !ctrl.value.isInitialized
              ? const CircularProgressIndicator(color: Colors.white)
              : AspectRatio(
                  aspectRatio: 1 / ctrl.value.aspectRatio,
                  child: Stack(fit: StackFit.expand, children: [
                    CameraPreview(ctrl),
                    CustomPaint(painter: _GuidePainter(analysis: a, frameWidth: _frameW, ready: ready)),
                  ]),
                ),
        ),
      ),
      Semantics(
        liveRegion: true,
        child: Container(
          key: const ValueKey('idcap-guidance'),
          margin: const EdgeInsets.only(top: 10),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          decoration: BoxDecoration(
            color: ready ? const Color(0xFF15803D) : const Color(0xE0111827),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: ready ? const Color(0xFF22C55E) : const Color(0xFFFBBF24), width: 2),
          ),
          child: Text(
            ready ? '✓ $text' : text,
            style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
          ),
        ),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 16),
        child: Row(children: [
          Expanded(
            child: Row(children: [
              Switch(value: _autoCapture, onChanged: (v) => setState(() => _autoCapture = v)),
              Flexible(child: Text(tr('التقاط تلقائي'), style: const TextStyle(color: Colors.white, fontSize: 13))),
            ]),
          ),
          Semantics(
            button: true,
            label: tr('التقاط الآن'),
            child: GestureDetector(
              key: const ValueKey('idcap-shutter'),
              onTap: _phase == _Phase.live ? _capture : null,
              child: Container(
                width: 72,
                height: 72,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(color: ready ? const Color(0xFF22C55E) : Colors.white, width: 4),
                ),
                child: Center(
                  child: Container(width: 54, height: 54, decoration: const BoxDecoration(shape: BoxShape.circle, color: Colors.white)),
                ),
              ),
            ),
          ),
          Expanded(
            child: Text(
              tr('يمكنك الالتقاط يدوياً في أي وقت'),
              textAlign: TextAlign.end,
              style: const TextStyle(color: Color(0xFFCBD5E1), fontSize: 12),
            ),
          ),
        ]),
      ),
    ]);
  }

  void _moveCorner(int i, Offset delta, double k, int w, int h) {
    final current = _corners;
    if (current == null || !mounted) return;
    final p = current[i];
    final nx = (p.x + delta.dx / k).clamp(0.0, w - 1.0);
    final ny = (p.y + delta.dy / k).clamp(0.0, h - 1.0);
    setState(() => _corners = [...current]..[i] = IdPoint(nx, ny));
    _scheduleProcessed();
  }

  Widget _reviewView() {
    final s = _still!;
    final corners = _corners!;
    return ListView(padding: const EdgeInsets.fromLTRB(14, 8, 14, 20), children: [
      Text(
        s.detected
            ? tr('تم تحديد حواف الهوية تلقائياً. تحقق من الزوايا ثم أكّد.')
            : tr('لم يتم تحديد الحواف بدقة. اسحب الزوايا الأربع إلى أطراف الهوية.'),
        textAlign: TextAlign.center,
        style: const TextStyle(color: Colors.white, height: 1.5),
      ),
      const SizedBox(height: 8),
      Text(tr('ضبط الزوايا'), style: const TextStyle(color: Color(0xFFCBD5E1), fontSize: 13)),
      const SizedBox(height: 6),
      AspectRatio(
        aspectRatio: s.width / s.height,
        child: LayoutBuilder(builder: (context, box) {
          final k = box.maxWidth / s.width;
          return Stack(clipBehavior: Clip.none, children: [
            Positioned.fill(child: Image.memory(s.previewJpeg, fit: BoxFit.fill, gaplessPlayback: true)),
            Positioned.fill(child: CustomPaint(painter: _QuadPainter(corners.map((p) => p.scale(k)).toList()))),
            for (var i = 0; i < 4; i++)
              Positioned(
                left: corners[i].x * k - 22,
                top: corners[i].y * k - 22,
                child: Semantics(
                  label: trf('الزاوية {0}', [i + 1]),
                  // Claims the pointer on touch-down so the surrounding list never steals the drag.
                  child: RawGestureDetector(
                    key: ValueKey('idcap-corner-$i'),
                    gestures: {
                      ImmediateMultiDragGestureRecognizer:
                          GestureRecognizerFactoryWithHandlers<ImmediateMultiDragGestureRecognizer>(
                        ImmediateMultiDragGestureRecognizer.new,
                        (r) => r.onStart = (_) => _CornerDrag((delta) => _moveCorner(i, delta, k, s.width, s.height)),
                      ),
                    },
                    child: Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: const Color(0x5922C55E),
                        border: Border.all(color: Colors.white, width: 3),
                      ),
                    ),
                  ),
                ),
              ),
          ]);
        }),
      ),
      const SizedBox(height: 14),
      Text(tr('المعاينة بعد القص والتصحيح'), style: const TextStyle(color: Color(0xFFCBD5E1), fontSize: 13)),
      const SizedBox(height: 6),
      ClipRRect(
        borderRadius: BorderRadius.circular(10),
        child: _processed == null
            ? const AspectRatio(aspectRatio: kId1Aspect, child: ColoredBox(color: Color(0x22FFFFFF)))
            : Image.memory(_processed!, key: const ValueKey('idcap-processed'), gaplessPlayback: true),
      ),
      if (_error == 'process') ...[
        const SizedBox(height: 8),
        Text(_errorText('process'), style: const TextStyle(color: Color(0xFFFCA5A5))),
      ],
      const SizedBox(height: 16),
      Wrap(alignment: WrapAlignment.center, spacing: 10, runSpacing: 10, children: [
        OutlinedButton.icon(
          style: OutlinedButton.styleFrom(foregroundColor: Colors.white, minimumSize: const Size(0, 48)),
          onPressed: _confirming
              ? null
              : () {
                  setState(() {
                    _still = null;
                    _corners = null;
                    _processed = null;
                  });
                  _start();
                },
          icon: const Icon(Icons.replay),
          label: Text(tr('إعادة التصوير')),
        ),
        OutlinedButton.icon(
          style: OutlinedButton.styleFrom(foregroundColor: Colors.white, minimumSize: const Size(0, 48)),
          onPressed: _confirming
              ? null
              : () {
                  setState(() => _turns = (_turns + 1) % 4);
                  _scheduleProcessed();
                },
          icon: const Icon(Icons.rotate_90_degrees_cw_outlined),
          label: Text(tr('تدوير')),
        ),
        FilledButton.icon(
          key: const ValueKey('idcap-confirm'),
          style: FilledButton.styleFrom(backgroundColor: const Color(0xFF22C55E), foregroundColor: const Color(0xFF052E16), minimumSize: const Size(0, 48)),
          onPressed: _confirming ? null : _confirm,
          icon: _confirming
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
              : const Icon(Icons.check),
          label: Text(tr('تأكيد الصورة')),
        ),
      ]),
    ]);
  }
}

class _GuidePainter extends CustomPainter {
  _GuidePainter({required this.analysis, required this.frameWidth, required this.ready});
  final FrameAnalysis? analysis;
  final int frameWidth;
  final bool ready;

  @override
  void paint(Canvas canvas, Size size) {
    final g = guideRect(size.width, size.height);
    final rect = RRect.fromRectAndRadius(Rect.fromLTWH(g.x, g.y, g.w, g.h), Radius.circular(g.h * 0.06));
    final shade = Path()
      ..fillType = PathFillType.evenOdd
      ..addRect(Offset.zero & size)
      ..addRRect(rect);
    canvas.drawPath(shade, Paint()..color = const Color(0x8C000000));
    final accent = ready ? const Color(0xFF22C55E) : const Color(0xFFFBBF24);
    canvas.drawRRect(
      rect,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..color = ready ? accent : Colors.white70,
    );
    final b = (g.w < g.h ? g.w : g.h) * 0.16;
    final corner = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 6
      ..strokeCap = StrokeCap.round
      ..color = accent;
    for (final c in [
      (g.x, g.y, 1.0, 1.0),
      (g.x + g.w, g.y, -1.0, 1.0),
      (g.x + g.w, g.y + g.h, -1.0, -1.0),
      (g.x, g.y + g.h, 1.0, -1.0),
    ]) {
      canvas.drawPath(
        Path()
          ..moveTo(c.$1, c.$2 + c.$4 * b)
          ..lineTo(c.$1, c.$2)
          ..lineTo(c.$1 + c.$3 * b, c.$2),
        corner,
      );
    }
    final q = analysis?.corners;
    if (q != null && frameWidth > 0) {
      final k = size.width / frameWidth;
      final path = Path()..moveTo(q[0].x * k, q[0].y * k);
      for (var i = 1; i < 4; i++) {
        path.lineTo(q[i].x * k, q[i].y * k);
      }
      path.close();
      canvas.drawPath(path, Paint()..color = accent.withValues(alpha: 0.12));
      canvas.drawPath(
        path,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.5
          ..color = accent,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _GuidePainter old) =>
      old.analysis != analysis || old.ready != ready || old.frameWidth != frameWidth;
}

class _QuadPainter extends CustomPainter {
  _QuadPainter(this.q);
  final List<IdPoint> q;

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()..moveTo(q[0].x, q[0].y);
    for (var i = 1; i < 4; i++) {
      path.lineTo(q[i].x, q[i].y);
    }
    path.close();
    canvas.drawPath(path, Paint()..color = const Color(0x1A22C55E));
    canvas.drawPath(
      path,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.5
        ..color = const Color(0xFF22C55E),
    );
  }

  @override
  bool shouldRepaint(covariant _QuadPainter old) => true;
}

class _CornerDrag extends Drag {
  _CornerDrag(this.onDelta);
  final void Function(Offset delta) onDelta;

  @override
  void update(DragUpdateDetails details) => onDelta(details.delta);
}
