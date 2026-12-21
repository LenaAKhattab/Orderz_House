import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:path_provider/path_provider.dart';

import '../../../core/i18n/i18n.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/widgets/oh_widgets.dart';
import '../data/super_admin_api.dart';
import '../data/super_admin_identity_center.dart';
import 'super_admin_identity_center_screens.dart';

/// Hands a finished file to Android's system "save to" picker (Storage Access Framework).
/// Returns the chosen location, or null when the user cancelled. Overridable in tests.
typedef IdentityFileSaver =
    Future<String?> Function(String fileName, Uint8List bytes);

final identityFileSaverProvider = Provider<IdentityFileSaver>((ref) {
  return (fileName, bytes) => FilePicker.platform.saveFile(
    dialogTitle: fileName,
    fileName: fileName,
    bytes: bytes,
  );
});

/// App-private scratch directory for the streamed ZIP (deleted right after saving).
final identityExportTempDirProvider = Provider<Future<Directory> Function()>(
  (ref) => getTemporaryDirectory,
);

String identityImageFileName(String requestId) =>
    'Identity_${(int.tryParse(requestId) ?? 0).toString().padLeft(6, '0')}.jpg';

String? _apiCode(Object error) {
  if (error is DioException) {
    final data = error.response?.data;
    if (data is Map && data['code'] != null) return data['code'].toString();
  }
  return null;
}

void _snack(BuildContext context, String message) {
  ScaffoldMessenger.maybeOf(
    context,
  )?.showSnackBar(SnackBar(content: Text(message)));
}

/// Always-visible archive navigation (pending / approved / rejected / all) with live counters.
class IdentitySectionNavBar extends ConsumerWidget {
  const IdentitySectionNavBar({super.key, this.active});

  final String? active;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(superAdminIdentityCenterProvider).valueOrNull;
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (final s in identityCenterSections)
          ChoiceChip(
            key: Key('sa-identity-nav-$s'),
            selected: active == s,
            label: Text(
              state == null
                  ? identityCenterSectionLabel(s)
                  : '${identityCenterSectionLabel(s)} · ${state.counts.forSection(s)}',
            ),
            onSelected: (_) {
              ref.read(superAdminIdentityCenterProvider.notifier).setSection(s);
              context.go(AppRoutes.superAdminIdentityRequests);
            },
          ),
      ],
    );
  }
}

/// Download the combined front/back A4 JPG of one approved request.
class DownloadIdentityImageButton extends ConsumerStatefulWidget {
  const DownloadIdentityImageButton({
    super.key,
    required this.requestId,
    this.compact = false,
  });

  final String requestId;
  final bool compact;

  @override
  ConsumerState<DownloadIdentityImageButton> createState() =>
      _DownloadIdentityImageButtonState();
}

class _DownloadIdentityImageButtonState
    extends ConsumerState<DownloadIdentityImageButton> {
  bool _busy = false;

  Future<void> _download() async {
    setState(() => _busy = true);
    final saver = ref.read(identityFileSaverProvider);
    try {
      final raw = await ref
          .read(superAdminApiProvider)
          .fetchApprovedIdentityImageBytes(widget.requestId);
      if (raw.isEmpty) throw StateError('empty');
      final saved = await saver(
        identityImageFileName(widget.requestId),
        Uint8List.fromList(raw),
      );
      if (!mounted) return;
      if (saved != null) _snack(context, tr('تم حفظ صورة الهوية.'));
    } catch (_) {
      if (mounted) _snack(context, tr('تعذر تحميل صورة الهوية.'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final label = _busy ? tr('جارٍ التجهيز…') : tr('تحميل الهوية JPG');
    if (widget.compact) {
      return TextButton.icon(
        key: Key('sa-identity-download-${widget.requestId}'),
        onPressed: _busy ? null : _download,
        icon: const Icon(Icons.download_outlined, size: 20),
        label: Text(label),
      );
    }
    return OhButton(
      key: Key('sa-identity-download-${widget.requestId}'),
      label: label,
      outlined: true,
      isLoading: _busy,
      onPressed: _busy ? null : _download,
    );
  }
}

/// Bulk ZIP export of every approved identity (all pages) with confirmation + re-authentication.
class ApprovedIdentitiesExportCard extends ConsumerStatefulWidget {
  const ApprovedIdentitiesExportCard({super.key});

  @override
  ConsumerState<ApprovedIdentitiesExportCard> createState() =>
      _ApprovedIdentitiesExportCardState();
}

class _ApprovedIdentitiesExportCardState
    extends ConsumerState<ApprovedIdentitiesExportCard> {
  bool _running = false;
  int _processed = 0;
  int _total = 0;
  String? _result;
  bool _resultIsError = false;
  Timer? _poll;

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _start() async {
    final api = ref.read(superAdminApiProvider);
    ApprovedIdentityExportSummary summary;
    try {
      summary = await api.fetchApprovedIdentityExportSummary();
    } catch (_) {
      if (mounted) _snack(context, tr('تعذر حساب عدد السجلات.'));
      return;
    }
    if (!mounted) return;
    final password = await showDialog<String>(
      context: context,
      builder: (_) => _ExportConfirmDialog(summary: summary),
    );
    if (password == null || password.isEmpty || !mounted) return;
    await _runExport(password, summary.total);
  }

  Future<void> _runExport(String password, int total) async {
    final api = ref.read(superAdminApiProvider);
    final saver = ref.read(identityFileSaverProvider);
    final tempDir = ref.read(identityExportTempDirProvider);
    setState(() {
      _running = true;
      _processed = 0;
      _total = total;
      _result = null;
    });
    File? temp;
    try {
      final token = await api.createApprovedIdentityExportTicket(password);
      final dir = await tempDir();
      temp = File(
        '${dir.path}${Platform.pathSeparator}oh_identity_export_${DateTime.now().millisecondsSinceEpoch}.zip',
      );
      _poll = Timer.periodic(const Duration(milliseconds: 1500), (_) async {
        try {
          final p = await api.fetchApprovedIdentityExportProgress();
          if (!mounted) return;
          if (p['running'] == true && p['otherActor'] != true) {
            setState(() {
              _processed = (p['processed'] as num?)?.toInt() ?? _processed;
              _total = (p['total'] as num?)?.toInt() ?? _total;
            });
          }
        } catch (_) {}
      });
      await api.downloadApprovedIdentityExport(
        token: token,
        savePath: temp.path,
      );
      _poll?.cancel();
      final progress = await api
          .fetchApprovedIdentityExportProgress()
          .catchError((_) => <String, dynamic>{});
      final bytes = await temp.readAsBytes();
      final saved = await saver('OrderzHouse_Approved_Identities.zip', bytes);
      final exported = (progress['exported'] as num?)?.toInt();
      final failed = (progress['failed'] as num?)?.toInt() ?? 0;
      final failedIds = (progress['failedRequests'] is List)
          ? (progress['failedRequests'] as List)
                .map((f) => f is Map ? '#${f['requestId']}' : '')
                .where((s) => s.isNotEmpty)
                .join(', ')
          : '';
      if (!mounted) return;
      setState(() {
        if (saved == null) {
          _result = tr('تم إلغاء الحفظ. لم يُحفظ أي ملف.');
          _resultIsError = true;
        } else if (failed > 0) {
          _result =
              '${trf('اكتمل التصدير جزئياً: {0} صورة، و{1} سجل فشل (مذكور في EXPORT_REPORT.txt):', [exported ?? 0, failed])} $failedIds';
          _resultIsError = true;
        } else {
          _result = trf('اكتمل التصدير: {0} صورة.', [exported ?? total]);
          _resultIsError = false;
        }
      });
    } catch (error) {
      final code = _apiCode(error);
      if (!mounted) return;
      setState(() {
        _resultIsError = true;
        _result = switch (code) {
          'KYC_EXPORT_REAUTH_FAILED' => tr('كلمة المرور غير صحيحة.'),
          'KYC_EXPORT_IN_PROGRESS' => tr(
            'يوجد تصدير قيد التنفيذ حالياً. انتظر حتى ينتهي.',
          ),
          _ => tr('تعذر إكمال التصدير. حاول مرة أخرى.'),
        };
      });
    } finally {
      _poll?.cancel();
      // The ZIP is never kept on the device beyond the save step.
      try {
        if (temp != null && await temp.exists()) await temp.delete();
      } catch (_) {}
      if (mounted) setState(() => _running = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pct = _total > 0 ? (_processed / _total).clamp(0.0, 1.0) : null;
    return Material(
      color: const Color(0xFFF6FEF9),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: Color(0xFFA6F4C5)),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              tr('أرشيف الهويات المعتمدة'),
              style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
            ),
            const SizedBox(height: 4),
            Text(
              tr(
                'صورة JPG واحدة لكل هوية معتمدة (الوجهان على صفحة A4) داخل ملف ZIP.',
              ),
              style: const TextStyle(color: AppColors.textMuted),
            ),
            const SizedBox(height: 10),
            OhButton(
              key: const Key('sa-identity-export-all'),
              label: tr('تحميل جميع الهويات المعتمدة ZIP'),
              isLoading: _running,
              onPressed: _running ? null : _start,
            ),
            if (_running) ...[
              const SizedBox(height: 10),
              LinearProgressIndicator(value: pct),
              const SizedBox(height: 6),
              Text(
                trf('جارٍ التجهيز: {0} من {1}', [_processed, _total]),
                key: const Key('sa-identity-export-progress'),
              ),
            ],
            if (_result != null) ...[
              const SizedBox(height: 10),
              Text(
                _result!,
                key: const Key('sa-identity-export-result'),
                style: TextStyle(
                  color: _resultIsError
                      ? const Color(0xFFB42318)
                      : const Color(0xFF067647),
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _ExportConfirmDialog extends StatefulWidget {
  const _ExportConfirmDialog({required this.summary});

  final ApprovedIdentityExportSummary summary;

  @override
  State<_ExportConfirmDialog> createState() => _ExportConfirmDialogState();
}

class _ExportConfirmDialogState extends State<_ExportConfirmDialog> {
  final _password = TextEditingController();

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.summary;
    return AlertDialog(
      title: Text(tr('تأكيد تحميل الهويات المعتمدة')),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              trf('سيتم تصدير {0} هوية معتمدة (كل الصفحات) في ملف ZIP واحد.', [
                s.total,
              ]),
              key: const Key('sa-identity-export-count'),
            ),
            if (s.missingSides > 0) ...[
              const SizedBox(height: 8),
              Text(
                trf(
                  '{0} سجل ينقصه أحد وجهي الهوية وسيُذكر في تقرير التصدير كسجل فاشل.',
                  [s.missingSides],
                ),
                style: const TextStyle(color: Color(0xFFB42318)),
              ),
            ],
            const SizedBox(height: 8),
            Text(
              tr(
                'لأمان البيانات: أدخل كلمة مرورك لتأكيد هويتك. رابط التحميل صالح لمرة واحدة ولمدة 5 دقائق، ويُسجَّل التصدير في سجل التدقيق.',
              ),
              style: const TextStyle(color: AppColors.textMuted, fontSize: 13),
            ),
            const SizedBox(height: 10),
            TextField(
              key: const Key('sa-identity-export-password'),
              controller: _password,
              obscureText: true,
              autofillHints: const [AutofillHints.password],
              decoration: InputDecoration(
                labelText: tr('كلمة المرور'),
                border: const OutlineInputBorder(),
              ),
              onChanged: (_) => setState(() {}),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(tr('إلغاء')),
        ),
        FilledButton(
          key: const Key('sa-identity-export-confirm'),
          onPressed: s.total == 0 || _password.text.isEmpty
              ? null
              : () => Navigator.of(context).pop(_password.text),
          child: Text(tr('تأكيد وبدء التحميل')),
        ),
      ],
    );
  }
}
