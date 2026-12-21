// Smart ID capture — local, deterministic document frame analysis (no AI, no network).
//
// Dart port of frontend/src/lib/idCapture/detect.js (keep both in sync):
//  1. downscaled luma (+ blue/red opponent chroma) → Sobel gradients;
//  2. per side of the on-screen ID-1 guide, scan lines from OUTSIDE the card inwards and keep the
//     first strong local maximum (printed text/photo edges inside the card never win);
//  3. RANSAC + least squares line fit per side → intersections → 4 corners;
//  4. quality inside the quad: contrast-normalised Laplacian energy (blur), mean luma (exposure),
//     clipped highlights (glare), size vs guide, aspect vs ID-1 (85.6 × 54 mm).
// Stability across frames is tracked by [CaptureTracker]. Frames never leave the device.

import 'dart:math' as math;
import 'dart:typed_data';

const double kId1Aspect = 85.6 / 54;

enum CaptureGuidance {
  noDocument,
  moveCloser,
  moveFarther,
  cornersHidden,
  improveLighting,
  tooBright,
  avoidGlare,
  blurry,
  holdSteady,
  ready,
}

class IdPoint {
  const IdPoint(this.x, this.y);
  final double x;
  final double y;

  IdPoint scale(double s) => IdPoint(x * s, y * s);
  double distanceTo(IdPoint o) => math.sqrt((x - o.x) * (x - o.x) + (y - o.y) * (y - o.y));

  @override
  String toString() => '(${x.toStringAsFixed(1)}, ${y.toStringAsFixed(1)})';
}

class IdRect {
  const IdRect(this.x, this.y, this.w, this.h);
  final double x;
  final double y;
  final double w;
  final double h;
}

class AnalyzerThresholds {
  const AnalyzerThresholds({
    this.minEdge = 18,
    this.minInlierRatio = 0.45,
    this.minAreaRatio = 0.55,
    this.maxAreaRatio = 1.35,
    this.aspectTolerance = 0.22,
    this.minSharpness = 9,
    this.minMean = 55,
    this.maxMean = 215,
    this.maxGlare = 0.025,
    this.stableFrames = 6,
    this.stableMotion = 0.012,
  });

  final double minEdge;
  final double minInlierRatio;
  final double minAreaRatio;
  final double maxAreaRatio;
  final double aspectTolerance;
  final double minSharpness;
  final double minMean;
  final double maxMean;
  final double maxGlare;
  final int stableFrames;
  final double stableMotion;
}

class FrameQuality {
  const FrameQuality({
    required this.mean,
    required this.glare,
    required this.sharpness,
    required this.aspect,
    required this.areaRatio,
    required this.inlier,
  });
  final double mean;
  final double glare;
  final double sharpness;
  final double aspect;
  final double areaRatio;
  final double inlier;
}

class FrameAnalysis {
  const FrameAnalysis({
    required this.guidance,
    required this.guide,
    this.corners,
    this.quality,
    this.confidence = 0,
    this.stable = false,
    this.streak = 0,
  });

  final CaptureGuidance guidance;
  final IdRect guide;

  /// TL, TR, BR, BL in the analysed frame's coordinates.
  final List<IdPoint>? corners;
  final FrameQuality? quality;
  final double confidence;
  final bool stable;
  final int streak;

  FrameAnalysis copyWith({CaptureGuidance? guidance, bool? stable, int? streak}) => FrameAnalysis(
        guidance: guidance ?? this.guidance,
        guide: guide,
        corners: corners,
        quality: quality,
        confidence: confidence,
        stable: stable ?? this.stable,
        streak: streak ?? this.streak,
      );
}

/// Grayscale (+ optional chroma) analysis frame.
class AnalysisFrame {
  AnalysisFrame({required this.width, required this.height, required this.luma, this.chroma});
  final int width;
  final int height;
  final Float32List luma;
  final Float32List? chroma;

  /// Box-downscale an RGBA buffer to [targetWidth].
  factory AnalysisFrame.fromRgba(Uint8List rgba, int width, int height, {int targetWidth = 360}) {
    final scale = math.min(1.0, targetWidth / width);
    final w = math.max(8, (width * scale).round());
    final h = math.max(8, (height * scale).round());
    final luma = Float32List(w * h);
    final chroma = Float32List(w * h);
    final sx = width / w;
    final sy = height / h;
    for (var y = 0; y < h; y++) {
      final y0 = (y * sy).floor();
      final y1 = math.max(y0 + 1, ((y + 1) * sy).floor());
      for (var x = 0; x < w; x++) {
        final x0 = (x * sx).floor();
        final x1 = math.max(x0 + 1, ((x + 1) * sx).floor());
        var sum = 0.0;
        var csum = 0.0;
        var n = 0;
        for (var yy = y0; yy < y1; yy++) {
          var p = (yy * width + x0) * 4;
          for (var xx = x0; xx < x1; xx++, p += 4) {
            sum += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
            csum += rgba[p + 2] - rgba[p];
            n++;
          }
        }
        luma[y * w + x] = sum / n;
        chroma[y * w + x] = csum / n;
      }
    }
    return AnalysisFrame(width: w, height: h, luma: luma, chroma: chroma);
  }

  /// From a YUV420 camera image: Y plane (+ U/V planes for chroma), box-downscaled.
  /// [vPlane]−[uPlane] approximates the red/blue opponent channel; sign is irrelevant for edges.
  factory AnalysisFrame.fromYuv420({
    required int width,
    required int height,
    required Uint8List yPlane,
    required int yRowStride,
    Uint8List? uPlane,
    Uint8List? vPlane,
    int uvRowStride = 0,
    int uvPixelStride = 1,
    int targetWidth = 360,
  }) {
    final scale = math.min(1.0, targetWidth / width);
    final w = math.max(8, (width * scale).round());
    final h = math.max(8, (height * scale).round());
    final luma = Float32List(w * h);
    final hasChroma = uPlane != null && vPlane != null && uvRowStride > 0;
    final chroma = hasChroma ? Float32List(w * h) : null;
    final sx = width / w;
    final sy = height / h;
    for (var y = 0; y < h; y++) {
      final y0 = (y * sy).floor();
      final y1 = math.max(y0 + 1, ((y + 1) * sy).floor());
      for (var x = 0; x < w; x++) {
        final x0 = (x * sx).floor();
        final x1 = math.max(x0 + 1, ((x + 1) * sx).floor());
        var sum = 0.0;
        var n = 0;
        for (var yy = y0; yy < y1; yy += 1) {
          final row = yy * yRowStride;
          for (var xx = x0; xx < x1; xx += 1) {
            sum += yPlane[row + xx];
            n++;
          }
        }
        luma[y * w + x] = sum / n;
        final up = uPlane;
        final vp = vPlane;
        if (chroma != null && up != null && vp != null) {
          final cy = ((y0 + y1) >> 1) >> 1;
          final cx = ((x0 + x1) >> 1) >> 1;
          final i = cy * uvRowStride + cx * uvPixelStride;
          if (i < up.length && i < vp.length) {
            chroma[y * w + x] = (up[i] - vp[i]).toDouble();
          }
        }
      }
    }
    return AnalysisFrame(width: w, height: h, luma: luma, chroma: chroma);
  }

  /// Rotate the frame by 90° steps (camera sensor orientation → portrait UI).
  AnalysisFrame rotated(int quarterTurns) {
    final q = ((quarterTurns % 4) + 4) % 4;
    if (q == 0) return this;
    final ow = q.isOdd ? height : width;
    final oh = q.isOdd ? width : height;
    Float32List rot(Float32List src) {
      final out = Float32List(ow * oh);
      for (var y = 0; y < height; y++) {
        for (var x = 0; x < width; x++) {
          int nx;
          int ny;
          if (q == 1) {
            nx = height - 1 - y;
            ny = x;
          } else if (q == 2) {
            nx = width - 1 - x;
            ny = height - 1 - y;
          } else {
            nx = y;
            ny = width - 1 - x;
          }
          out[ny * ow + nx] = src[y * width + x];
        }
      }
      return out;
    }

    return AnalysisFrame(width: ow, height: oh, luma: rot(luma), chroma: chroma == null ? null : rot(chroma!));
  }
}

/// ID-1 landscape guide centred in a frame.
IdRect guideRect(num width, num height, {double fill = 0.82}) {
  var w = width * fill;
  var h = w / kId1Aspect;
  if (h > height * fill) {
    h = height * fill;
    w = h * kId1Aspect;
  }
  return IdRect((width - w) / 2, (height - h) / 2, w.toDouble(), h.toDouble());
}

Float32List _blur3(Float32List g, int w, int h) {
  final out = Float32List(g.length);
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var s = 0.0;
      var n = 0;
      for (var dy = -1; dy <= 1; dy++) {
        final yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (var dx = -1; dx <= 1; dx++) {
          final xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          final k = (dx == 0 ? 2 : 1) * (dy == 0 ? 2 : 1);
          s += g[yy * w + xx] * k;
          n += k;
        }
      }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

class _Grad {
  _Grad(this.gx, this.gy);
  final Float32List gx;
  final Float32List gy;
}

_Grad _sobel(Float32List g, int w, int h) {
  final gx = Float32List(g.length);
  final gy = Float32List(g.length);
  for (var y = 1; y < h - 1; y++) {
    for (var x = 1; x < w - 1; x++) {
      final i = y * w + x;
      final a = g[i - w - 1], b = g[i - w], c = g[i - w + 1];
      final d = g[i - 1], f = g[i + 1];
      final gg = g[i + w - 1], hh = g[i + w], k = g[i + w + 1];
      gx[i] = (c + 2 * f + k - a - 2 * d - gg) / 4;
      gy[i] = (gg + 2 * hh + k - a - 2 * b - c) / 4;
    }
  }
  return _Grad(gx, gy);
}

class FittedLine {
  const FittedLine(this.horizontal, this.m, this.c, this.inlierRatio);
  final bool horizontal; // y = m·x + c  (else x = m·y + c)
  final double m;
  final double c;
  final double inlierRatio;
}

FittedLine? fitLine(List<IdPoint> pts, bool horizontal, {int iterations = 60, double tolerance = 2, math.Random? rng}) {
  if (pts.length < 4) return null;
  final r = rng ?? math.Random(17);
  double u(IdPoint p) => horizontal ? p.x : p.y;
  double v(IdPoint p) => horizontal ? p.y : p.x;
  double? bm;
  double? bc;
  var bestCount = 0;
  for (var it = 0; it < iterations; it++) {
    final p1 = pts[r.nextInt(pts.length)];
    final p2 = pts[r.nextInt(pts.length)];
    if (identical(p1, p2) || (u(p2) - u(p1)).abs() < 1e-6) continue;
    final m = (v(p2) - v(p1)) / (u(p2) - u(p1));
    final c = v(p1) - m * u(p1);
    var count = 0;
    for (final p in pts) {
      if ((v(p) - (m * u(p) + c)).abs() <= tolerance) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      bm = m;
      bc = c;
    }
  }
  if (bm == null || bc == null) return null;
  final inl = pts.where((p) => (v(p) - (bm! * u(p) + bc!)).abs() <= tolerance).toList();
  var su = 0.0, sv = 0.0, suu = 0.0, suv = 0.0;
  for (final p in inl) {
    su += u(p);
    sv += v(p);
    suu += u(p) * u(p);
    suv += u(p) * v(p);
  }
  final n = inl.length;
  final den = n * suu - su * su;
  final m = den.abs() > 1e-9 ? (n * suv - su * sv) / den : bm;
  final c = (sv - m * su) / n;
  return FittedLine(horizontal, m, c, n / pts.length);
}

IdPoint? _intersect(FittedLine hl, FittedLine vl) {
  final den = 1 - vl.m * hl.m;
  if (den.abs() < 1e-9) return null;
  final x = (vl.m * hl.c + vl.c) / den;
  return IdPoint(x, hl.m * x + hl.c);
}

double _area(List<IdPoint> q) {
  var a = 0.0;
  for (var i = 0; i < q.length; i++) {
    final p = q[i];
    final n = q[(i + 1) % q.length];
    a += p.x * n.y - n.x * p.y;
  }
  return a.abs() / 2;
}

bool _convex(List<IdPoint> q) {
  var sign = 0;
  for (var i = 0; i < 4; i++) {
    final a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    final cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross.abs() < 1e-6) return false;
    final s = cross > 0 ? 1 : -1;
    if (sign == 0) {
      sign = s;
    } else if (s != sign) {
      return false;
    }
  }
  return true;
}

bool _inQuad(double px, double py, List<IdPoint> q) {
  var inside = false;
  for (var i = 0, j = 3; i < 4; j = i, i++) {
    final xi = q[i].x, yi = q[i].y, xj = q[j].x, yj = q[j].y;
    if ((yi > py) != (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

List<IdPoint> _sampleSide(String side, IdRect g, _Grad grad, int w, int h, double minEdge) {
  final pts = <IdPoint>[];
  final horizontal = side == 'top' || side == 'bottom';
  final span = horizontal ? g.w : g.h;
  final band = (horizontal ? g.h : g.w) * 0.3;
  const steps = 36;
  final outsideFirst = (side == 'top' || side == 'left') ? 1 : -1;
  for (var k = 0; k < steps; k++) {
    final t = 0.12 + 0.76 * k / (steps - 1);
    final mags = <double>[];
    int a;
    int b;
    int fixed;
    if (horizontal) {
      fixed = (g.x + t * span).round().clamp(0, w - 1);
      final edge = side == 'top' ? g.y : g.y + g.h;
      a = math.max(1, (edge - band).round());
      b = math.min(h - 2, (edge + band).round());
      for (var y = a; y <= b; y++) {
        mags.add(grad.gy[y * w + fixed].abs());
      }
    } else {
      fixed = (g.y + t * span).round().clamp(0, h - 1);
      final edge = side == 'left' ? g.x : g.x + g.w;
      a = math.max(1, (edge - band).round());
      b = math.min(w - 2, (edge + band).round());
      for (var x = a; x <= b; x++) {
        mags.add(grad.gx[fixed * w + x].abs());
      }
    }
    if (mags.isEmpty) continue;
    final peak = mags.reduce(math.max);
    if (peak < minEdge) continue;
    final thr = math.max(minEdge, peak * 0.45);
    final n = mags.length;
    var pos = -1;
    for (var j = 0; j < n; j++) {
      final i = outsideFirst > 0 ? j : n - 1 - j;
      if (mags[i] < thr) continue;
      var best = i;
      var next = i + outsideFirst;
      while (next >= 0 && next < n && mags[next] >= mags[best]) {
        best = next;
        next += outsideFirst;
      }
      pos = best;
      break;
    }
    if (pos < 0) continue;
    pts.add(horizontal ? IdPoint(fixed.toDouble(), (a + pos).toDouble()) : IdPoint((a + pos).toDouble(), fixed.toDouble()));
  }
  return pts;
}

({double mean, double glare, double sharpness}) _quality(Float32List g, int w, int h, List<IdPoint> q) {
  final xs = q.map((p) => p.x);
  final ys = q.map((p) => p.y);
  final x0 = math.max(1, xs.reduce(math.min).floor());
  final x1 = math.min(w - 2, xs.reduce(math.max).ceil());
  final y0 = math.max(1, ys.reduce(math.min).floor());
  final y1 = math.min(h - 2, ys.reduce(math.max).ceil());
  var n = 0;
  var sum = 0.0, sq = 0.0, clipped = 0, lapSum = 0.0, lapSq = 0.0;
  for (var y = y0; y <= y1; y++) {
    for (var x = x0; x <= x1; x++) {
      if (!_inQuad(x + 0.5, y + 0.5, q)) continue;
      final i = y * w + x;
      final v = g[i];
      sum += v;
      sq += v * v;
      if (v >= 248) clipped++;
      final lap = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * v;
      lapSum += lap;
      lapSq += lap * lap;
      n++;
    }
  }
  if (n == 0) return (mean: 0, glare: 0, sharpness: 0);
  final mean = sum / n;
  final variance = math.max(1e-6, sq / n - mean * mean);
  final lapMean = lapSum / n;
  final lapVar = lapSq / n - lapMean * lapMean;
  return (mean: mean, glare: clipped / n, sharpness: lapVar / variance * 100);
}

/// Analyse one (already downscaled) frame. Corners are in the frame's coordinates.
FrameAnalysis analyzeFrame(AnalysisFrame f, {AnalyzerThresholds t = const AnalyzerThresholds(), IdRect? guide, math.Random? rng}) {
  final w = f.width;
  final h = f.height;
  final g = guide ?? guideRect(w, h);
  final grad = _sobel(_blur3(f.luma, w, h), w, h);
  final ch = f.chroma;
  if (ch != null) {
    final cg = _sobel(_blur3(ch, w, h), w, h);
    for (var i = 0; i < grad.gx.length; i++) {
      if (cg.gx[i].abs() > grad.gx[i].abs()) grad.gx[i] = cg.gx[i];
      if (cg.gy[i].abs() > grad.gy[i].abs()) grad.gy[i] = cg.gy[i];
    }
  }
  final random = rng ?? math.Random(17);
  final tol = math.max(1.5, w / 220);
  final lines = <String, FittedLine?>{
    for (final s in const ['top', 'bottom', 'left', 'right'])
      s: fitLine(_sampleSide(s, g, grad, w, h, t.minEdge), s == 'top' || s == 'bottom', tolerance: tol, rng: random),
  };
  final missing = lines.values.where((l) => l == null || l.inlierRatio < t.minInlierRatio).length;
  if (missing >= 3) return FrameAnalysis(guidance: CaptureGuidance.noDocument, guide: g);
  if (missing > 0) return FrameAnalysis(guidance: CaptureGuidance.cornersHidden, guide: g);
  final q = [
    _intersect(lines['top']!, lines['left']!),
    _intersect(lines['top']!, lines['right']!),
    _intersect(lines['bottom']!, lines['right']!),
    _intersect(lines['bottom']!, lines['left']!),
  ];
  if (q.any((p) => p == null)) return FrameAnalysis(guidance: CaptureGuidance.noDocument, guide: g);
  final quad = q.cast<IdPoint>();
  if (!_convex(quad)) return FrameAnalysis(guidance: CaptureGuidance.noDocument, guide: g);
  final outside = quad.any((p) => p.x < 1 || p.y < 1 || p.x > w - 2 || p.y > h - 2);
  final topW = quad[0].distanceTo(quad[1]);
  final botW = quad[3].distanceTo(quad[2]);
  final leftH = quad[0].distanceTo(quad[3]);
  final rightH = quad[1].distanceTo(quad[2]);
  final aspect = (topW + botW) / math.max(1e-6, leftH + rightH);
  final areaRatio = _area(quad) / (g.w * g.h);
  final inlier = lines.values.map((l) => l!.inlierRatio).reduce(math.min);
  final aspectScore = math.max(0.0, 1 - (aspect - kId1Aspect).abs() / kId1Aspect / t.aspectTolerance);
  final confidence = (inlier * 0.6 + aspectScore * 0.4).clamp(0.0, 1.0);
  final qm = _quality(f.luma, w, h, quad);
  final quality = FrameQuality(
    mean: qm.mean,
    glare: qm.glare,
    sharpness: qm.sharpness,
    aspect: aspect,
    areaRatio: areaRatio,
    inlier: inlier,
  );
  FrameAnalysis r(CaptureGuidance gd) =>
      FrameAnalysis(guidance: gd, guide: g, corners: quad, quality: quality, confidence: confidence);
  if (outside) return r(CaptureGuidance.moveFarther);
  if (aspectScore <= 0) return r(CaptureGuidance.noDocument);
  if (areaRatio < t.minAreaRatio) return r(CaptureGuidance.moveCloser);
  if (areaRatio > t.maxAreaRatio) return r(CaptureGuidance.moveFarther);
  if (qm.mean < t.minMean) return r(CaptureGuidance.improveLighting);
  if (qm.glare > t.maxGlare) return r(CaptureGuidance.avoidGlare);
  if (qm.mean > t.maxMean) return r(CaptureGuidance.tooBright);
  if (qm.sharpness < t.minSharpness) return r(CaptureGuidance.blurry);
  return r(CaptureGuidance.ready);
}

/// READY only after consecutive steady good frames; otherwise HOLD_STEADY.
class CaptureTracker {
  CaptureTracker({this.thresholds = const AnalyzerThresholds()});
  final AnalyzerThresholds thresholds;
  List<IdPoint>? _prev;
  int _streak = 0;

  void reset() {
    _prev = null;
    _streak = 0;
  }

  FrameAnalysis update(FrameAnalysis a, int frameWidth) {
    final corners = a.corners;
    if (a.guidance != CaptureGuidance.ready || corners == null) {
      _prev = corners;
      _streak = 0;
      return a.copyWith(stable: false, streak: 0);
    }
    final prev = _prev;
    var motion = 1.0;
    if (prev != null) {
      var s = 0.0;
      for (var i = 0; i < 4; i++) {
        s += corners[i].distanceTo(prev[i]);
      }
      motion = s / 4 / math.max(1, frameWidth);
    }
    _prev = corners;
    _streak = motion <= thresholds.stableMotion ? _streak + 1 : 0;
    final stable = _streak >= thresholds.stableFrames;
    return a.copyWith(guidance: stable ? CaptureGuidance.ready : CaptureGuidance.holdSteady, stable: stable, streak: _streak);
  }
}

/* ------------------------------------------------------------------------------------------- */
/* Perspective correction                                                                       */
/* ------------------------------------------------------------------------------------------- */

/// Homography mapping 4 src points → 4 dst points (8×8 Gaussian elimination).
List<double>? homography(List<IdPoint> src, List<IdPoint> dst) {
  final a = List.generate(8, (_) => List<double>.filled(8, 0));
  final b = List<double>.filled(8, 0);
  for (var i = 0; i < 4; i++) {
    final x = src[i].x, y = src[i].y, u = dst[i].x, v = dst[i].y;
    a[2 * i] = [x, y, 1, 0, 0, 0, -u * x, -u * y];
    b[2 * i] = u;
    a[2 * i + 1] = [0, 0, 0, x, y, 1, -v * x, -v * y];
    b[2 * i + 1] = v;
  }
  for (var c = 0; c < 8; c++) {
    var piv = c;
    for (var r = c + 1; r < 8; r++) {
      if (a[r][c].abs() > a[piv][c].abs()) piv = r;
    }
    final tmp = a[c];
    a[c] = a[piv];
    a[piv] = tmp;
    final tb = b[c];
    b[c] = b[piv];
    b[piv] = tb;
    if (a[c][c].abs() < 1e-12) return null;
    for (var r = c + 1; r < 8; r++) {
      final f = a[r][c] / a[c][c];
      for (var k = c; k < 8; k++) {
        a[r][k] -= f * a[c][k];
      }
      b[r] -= f * b[c];
    }
  }
  final hv = List<double>.filled(8, 0);
  for (var r = 7; r >= 0; r--) {
    var s = b[r];
    for (var k = r + 1; k < 8; k++) {
      s -= a[r][k] * hv[k];
    }
    hv[r] = s / a[r][r];
  }
  return [...hv, 1];
}

/// Output size for a quad: ID-1 landscape (or portrait when the quad is taller).
({int width, int height, bool portrait}) outputSizeFor(List<IdPoint> c, {int longEdge = 1600}) {
  final wq = (c[0].distanceTo(c[1]) + c[3].distanceTo(c[2])) / 2;
  final hq = (c[0].distanceTo(c[3]) + c[1].distanceTo(c[2])) / 2;
  if (hq > wq) return (width: (longEdge / kId1Aspect).round(), height: longEdge, portrait: true);
  return (width: longEdge, height: (longEdge / kId1Aspect).round(), portrait: false);
}

/// Perspective-correct a quad from an RGBA buffer (bilinear resampling only — document content is
/// never synthesised, altered or "enhanced").
Uint8List? warpPerspectiveRgba(Uint8List src, int sw, int sh, List<IdPoint> corners, int outW, int outH) {
  final hm = homography(
    [IdPoint(0, 0), IdPoint(outW - 1.0, 0), IdPoint(outW - 1.0, outH - 1.0), IdPoint(0, outH - 1.0)],
    corners,
  );
  if (hm == null) return null;
  final out = Uint8List(outW * outH * 4);
  for (var y = 0; y < outH; y++) {
    for (var x = 0; x < outW; x++) {
      final den = hm[6] * x + hm[7] * y + hm[8];
      final sx = (hm[0] * x + hm[1] * y + hm[2]) / den;
      final sy = (hm[3] * x + hm[4] * y + hm[5]) / den;
      final o = (y * outW + x) * 4;
      out[o + 3] = 255;
      if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) continue;
      final x0 = sx.floor(), y0 = sy.floor();
      final x1 = math.min(sw - 1, x0 + 1), y1 = math.min(sh - 1, y0 + 1);
      final fx = sx - x0, fy = sy - y0;
      final i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
      final i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      for (var c = 0; c < 3; c++) {
        final top = src[i00 + c] * (1 - fx) + src[i10 + c] * fx;
        final bot = src[i01 + c] * (1 - fx) + src[i11 + c] * fx;
        out[o + c] = (top * (1 - fy) + bot * fy).round().clamp(0, 255);
      }
    }
  }
  return out;
}
