import 'dart:io';
import 'dart:isolate';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:image/image.dart' as img;
import 'package:path_provider/path_provider.dart';

import '../domain/id_frame_analyzer.dart';

/// A captured still prepared for the review step (all heavy work runs in a background isolate).
class PreparedStill {
  const PreparedStill({
    required this.width,
    required this.height,
    required this.previewJpeg,
    required this.corners,
    required this.detected,
    required this.rgba,
  });

  /// Upright (EXIF-applied) still dimensions; [corners] are in this space.
  final int width;
  final int height;

  /// Downscaled JPEG shown behind the corner handles (memory only).
  final Uint8List previewJpeg;
  final List<IdPoint> corners;

  /// True when the four corners came from edge detection, false when they are the guide frame.
  final bool detected;

  /// Upright full-resolution RGBA (kept in memory only for the crop).
  final Uint8List rgba;
}

/// Decode the camera JPEG, apply orientation, detect the card on the still and build a preview.
Future<PreparedStill> prepareStill(Uint8List jpeg) => Isolate.run(() => _prepareStill(jpeg));

PreparedStill _prepareStill(Uint8List jpeg) {
  final decoded = img.decodeImage(jpeg);
  if (decoded == null) throw const FormatException('decode_failed');
  final upright = img.bakeOrientation(decoded);
  final rgba = upright.convert(numChannels: 4).getBytes(order: img.ChannelOrder.rgba);
  final w = upright.width;
  final h = upright.height;

  final frame = AnalysisFrame.fromRgba(rgba, w, h, targetWidth: 480);
  final scale = w / frame.width;
  final a = analyzeFrame(frame);
  final g = guideRect(w, h);
  final detected = a.corners != null && a.confidence >= 0.5;
  final corners = detected
      ? a.corners!.map((p) => p.scale(scale)).toList()
      : [IdPoint(g.x, g.y), IdPoint(g.x + g.w, g.y), IdPoint(g.x + g.w, g.y + g.h), IdPoint(g.x, g.y + g.h)];

  final previewW = math.min(1100, w);
  final preview = img.copyResize(upright, width: previewW, interpolation: img.Interpolation.average);
  return PreparedStill(
    width: w,
    height: h,
    previewJpeg: Uint8List.fromList(img.encodeJpg(preview, quality: 80)),
    corners: corners,
    detected: detected,
    rgba: rgba,
  );
}

/// Perspective-correct the selected quad → JPEG (portrait quads rotated to landscape, plus
/// optional extra 90° turns chosen by the user). Pure resampling; no content changes.
Future<Uint8List> cropToJpeg({
  required Uint8List rgba,
  required int width,
  required int height,
  required List<IdPoint> corners,
  int longEdge = 1800,
  int extraTurns = 0,
  int quality = 92,
}) {
  final c = corners.map((p) => [p.x, p.y]).toList();
  return Isolate.run(() {
    final pts = c.map((e) => IdPoint(e[0], e[1])).toList();
    final size = outputSizeFor(pts, longEdge: longEdge);
    final out = warpPerspectiveRgba(rgba, width, height, pts, size.width, size.height);
    if (out == null) throw const FormatException('crop_failed');
    var image = img.Image.fromBytes(
      width: size.width,
      height: size.height,
      bytes: out.buffer,
      numChannels: 4,
      order: img.ChannelOrder.rgba,
    );
    final turns = ((size.portrait ? 3 : 0) + extraTurns) % 4;
    if (turns != 0) image = img.copyRotate(image, angle: 90 * turns);
    // encodeJpg writes no EXIF/GPS metadata.
    return Uint8List.fromList(img.encodeJpg(image, quality: quality));
  });
}

/// On-demand A4 (2480×3508) combined preview: front on top, back below, aspect preserved.
/// Returned as bytes for display only — never written to disk.
Future<Uint8List> composeA4Preview({Uint8List? front, Uint8List? back}) {
  return Isolate.run(() {
    const a4w = 2480;
    const a4h = 3508;
    const margin = 160;
    final canvas = img.Image(width: a4w, height: a4h, numChannels: 3);
    img.fill(canvas, color: img.ColorRgb8(255, 255, 255));
    final slotW = a4w - margin * 2;
    final slotH = (a4h - margin * 3) ~/ 2;
    void place(Uint8List? bytes, int top) {
      img.drawRect(canvas,
          x1: margin, y1: top, x2: margin + slotW, y2: top + slotH, color: img.ColorRgb8(209, 213, 219), thickness: 4);
      if (bytes == null) return;
      final src = img.decodeImage(bytes);
      if (src == null) return;
      final s = math.min((slotW - 40) / src.width, (slotH - 40) / src.height);
      final r = img.copyResize(src, width: (src.width * s).round(), height: (src.height * s).round());
      img.compositeImage(canvas, r, dstX: margin + (slotW - r.width) ~/ 2, dstY: top + (slotH - r.height) ~/ 2);
    }

    place(front, margin);
    place(back, margin * 2 + slotH);
    final small = img.copyResize(canvas, width: 1240, interpolation: img.Interpolation.average);
    return Uint8List.fromList(img.encodeJpg(small, quality: 82));
  });
}

/// App-private temporary storage for processed captures. Files live only until submit, cancel or
/// leaving the identity screen; nothing is written to shared storage or the gallery.
class IdCaptureTempStore {
  static const _dirName = 'oh_idcapture';

  static Future<Directory> _dir() async {
    final base = await getTemporaryDirectory();
    final d = Directory('${base.path}${Platform.pathSeparator}$_dirName');
    if (!await d.exists()) await d.create(recursive: true);
    return d;
  }

  static Future<File> write(String side, Uint8List jpeg) async {
    final d = await _dir();
    final f = File('${d.path}${Platform.pathSeparator}identity_${side}_${DateTime.now().microsecondsSinceEpoch}.jpg');
    await f.writeAsBytes(jpeg, flush: true);
    return f;
  }

  /// Deletes [f] only if it is one of our own processed captures — never a user-picked file.
  static Future<void> delete(File? f) async {
    if (f == null) return;
    final sep = Platform.pathSeparator;
    if (!f.path.contains('$sep$_dirName$sep')) return;
    try {
      if (await f.exists()) await f.delete();
    } catch (_) {
      /* best effort */
    }
  }

  static Future<void> clearAll() async {
    try {
      final base = await getTemporaryDirectory();
      final d = Directory('${base.path}${Platform.pathSeparator}$_dirName');
      if (await d.exists()) await d.delete(recursive: true);
    } catch (_) {
      /* best effort */
    }
  }
}
