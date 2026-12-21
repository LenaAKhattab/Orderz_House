import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import '../../../core/i18n/i18n.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/widgets/oh_widgets.dart';
import '../data/super_admin_api.dart';
import '../data/super_admin_identity_center.dart';
import '../data/super_admin_kyc_models.dart';
import '../data/super_admin_models.dart';
import '../data/super_admin_pantry_models.dart';
import 'super_admin_identity_export.dart';
import 'super_admin_queue_screens.dart';
import 'super_admin_ui.dart';

String identityCenterSectionLabel(String section) {
  switch (section) {
    case 'approved':
      return tr('الهويات المقبولة');
    case 'rejected':
      return tr('الهويات المرفوضة');
    case 'recapture_required':
      return tr('بانتظار إعادة التصوير');
    case 'all':
      return tr('كل الطلبات');
    default:
      return tr('بانتظار المراجعة');
  }
}

String _emptyLabel(String section, bool filtered) {
  if (filtered) return tr('لا توجد طلبات مطابقة لهذا البحث.');
  switch (section) {
    case 'approved':
      return tr('لا توجد هويات مقبولة بعد.');
    case 'rejected':
      return tr('لا توجد هويات مرفوضة.');
    case 'recapture_required':
      return tr('لا توجد هويات بانتظار إعادة التصوير.');
    case 'all':
      return tr('لا توجد طلبات توثيق بعد.');
    default:
      return tr('لا توجد هويات بانتظار المراجعة.');
  }
}

/// Waiting time since submission, e.g. "3 يوم" / "5 ساعة".
String identityPendingAge(String? submittedAt, {DateTime? now}) {
  final at = DateTime.tryParse(submittedAt ?? '');
  if (at == null) return '—';
  final diff = (now ?? DateTime.now()).toUtc().difference(at.toUtc());
  if (diff.isNegative) return '—';
  if (diff.inHours < 1) return tr('أقل من ساعة');
  if (diff.inHours < 48) return trf('{0} ساعة', [diff.inHours]);
  return trf('{0} يوم', [diff.inDays]);
}

SuperAdminChipTone _toneFor(String? status) {
  switch ((status ?? '').toLowerCase()) {
    case 'approved':
      return SuperAdminChipTone.success;
    case 'rejected':
    case 'invalidated':
      return SuperAdminChipTone.neutral;
    default:
      return SuperAdminChipTone.warning;
  }
}

class SuperAdminIdentityCenterScreen extends ConsumerStatefulWidget {
  const SuperAdminIdentityCenterScreen({super.key});

  @override
  ConsumerState<SuperAdminIdentityCenterScreen> createState() => _SuperAdminIdentityCenterScreenState();
}

class _SuperAdminIdentityCenterScreenState extends ConsumerState<SuperAdminIdentityCenterScreen> {
  late final TextEditingController _search;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _search = TextEditingController(text: ref.read(superAdminIdentityCenterProvider).valueOrNull?.query ?? '');
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  void _onSearch(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 400), () {
      ref.read(superAdminIdentityCenterProvider.notifier).setQuery(value);
    });
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(superAdminIdentityCenterProvider);
    final notifier = ref.read(superAdminIdentityCenterProvider.notifier);
    final current = async.valueOrNull ?? const IdentityCenterState();

    Widget header() => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _SectionCounters(state: current, loaded: async.hasValue, onSelect: notifier.setSection),
        if (current.section == 'approved') ...[
          const SizedBox(height: 12),
          const ApprovedIdentitiesExportCard(),
        ],
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: TextField(
                key: const Key('sa-identity-search'),
                controller: _search,
                onChanged: _onSearch,
                textInputAction: TextInputAction.search,
                onSubmitted: notifier.setQuery,
                decoration: InputDecoration(
                  isDense: true,
                  prefixIcon: const Icon(Icons.search),
                  hintText: tr('ابحث بالاسم أو رقم العضوية أو رقم الطلب'),
                  filled: true,
                  fillColor: AppColors.surface,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                    borderSide: const BorderSide(color: AppColors.cardBorder),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            PopupMenuButton<String>(
              key: const Key('sa-identity-sort'),
              tooltip: tr('الترتيب'),
              initialValue: current.sort,
              onSelected: notifier.setSort,
              itemBuilder: (_) => [
                PopupMenuItem(value: 'newest', child: Text(tr('الأحدث أولاً'))),
                PopupMenuItem(value: 'oldest', child: Text(tr('الأقدم أولاً'))),
              ],
              child: Container(
                height: 48,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: AppColors.cardBorder),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.sort, size: 20),
                    const SizedBox(width: 4),
                    Text(
                      current.sort == 'oldest' ? tr('الأقدم أولاً') : tr('الأحدث أولاً'),
                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 12),
      ],
    );

    Widget body;
    if (async.isLoading && !async.hasValue) {
      body = ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [header(), const SizedBox(height: 60), const OhLikeLoading()],
      );
    } else if (async.hasError && !async.hasValue) {
      body = SuperAdminQueueErrorOrEmpty(
        isError: true,
        message: tr('تعذّر تحميل طلبات التوثيق. حاول مرة أخرى.'),
        onRetry: notifier.refresh,
      );
    } else {
      final state = current;
      final items = state.items;
      final refreshing = async.isLoading;
      body = NotificationListener<ScrollNotification>(
        onNotification: (n) {
          if (n.metrics.pixels >= n.metrics.maxScrollExtent - 300) notifier.loadMore();
          return false;
        },
        child: ListView.separated(
          key: const PageStorageKey('sa-identity-center-list'),
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          itemCount: items.length + 2,
          separatorBuilder: (_, i) => SizedBox(height: i == 0 ? 0 : 10),
          itemBuilder: (context, index) {
            if (index == 0) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  header(),
                  if (refreshing) const LinearProgressIndicator(minHeight: 2),
                  if (items.isEmpty && !refreshing)
                    SizedBox(
                      height: 220,
                      child: OhEmptyBody(
                        message: _emptyLabel(state.section, state.query.isNotEmpty),
                        icon: Icons.inbox_outlined,
                      ),
                    ),
                  if (items.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Text(
                        trf('{0} طلب', [state.total]),
                        style: const TextStyle(color: AppColors.textMuted, fontSize: 12),
                      ),
                    ),
                ],
              );
            }
            if (index == items.length + 1) {
              if (state.loadingMore) {
                return const Padding(
                  padding: EdgeInsets.symmetric(vertical: 16),
                  child: Center(child: CircularProgressIndicator()),
                );
              }
              if (state.loadFailed && state.hasMore) {
                return TextButton(onPressed: notifier.loadMore, child: Text(tr('إعادة المحاولة')));
              }
              return const SizedBox(height: 24);
            }
            return IdentityRequestCard(item: items[index - 1]);
          },
        ),
      );
    }

    return SuperAdminQueueScaffold(title: superAdminIdentityQueueTitleAr, onRefresh: notifier.refresh, body: body);
  }
}

class _SectionCounters extends StatelessWidget {
  const _SectionCounters({required this.state, required this.loaded, required this.onSelect});

  final IdentityCenterState state;
  final bool loaded;
  final Future<void> Function(String) onSelect;

  Color _accent(String s) {
    switch (s) {
      case 'approved':
        return AppColors.success;
      case 'rejected':
        return AppColors.error;
      case 'recapture_required':
        return const Color(0xFF7C3AED);
      case 'all':
        return AppColors.primary;
      default:
        return const Color(0xFFD97706);
    }
  }

  @override
  Widget build(BuildContext context) {
    return GridView(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 2,
        mainAxisSpacing: 8,
        crossAxisSpacing: 8,
        mainAxisExtent: 74,
      ),
      children: [
        for (final s in identityCenterSections)
          Semantics(
            selected: state.section == s,
            button: true,
            child: Material(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(14),
              child: InkWell(
                key: Key('sa-identity-tab-$s'),
                borderRadius: BorderRadius.circular(14),
                onTap: () => onSelect(s),
                child: Container(
                  padding: const EdgeInsetsDirectional.fromSTEB(12, 6, 12, 6),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(
                      color: state.section == s ? _accent(s) : AppColors.cardBorder,
                      width: state.section == s ? 2 : 1,
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Text(
                        identityCenterSectionLabel(s),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 12, color: AppColors.textMuted, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        loaded ? '${state.counts.forSection(s)}' : '…',
                        key: Key('sa-identity-count-$s'),
                        style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: _accent(s)),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class IdentityRequestCard extends StatelessWidget {
  const IdentityRequestCard({super.key, required this.item});

  final SuperAdminKycActivationItem item;

  @override
  Widget build(BuildContext context) {
    final pending = item.isPendingReview;
    final lines = <String>[
      if (item.freelancerEmail != null) item.freelancerEmail!,
      ['#${item.id}', if (item.freelancerAccountId != null) item.freelancerAccountId!].join(' · '),
      if (item.submittedAt != null) '${tr('تاريخ الإرسال')}: ${formatSuperAdminDate(item.submittedAt)}',
      if (pending) '${tr('مدة الانتظار')}: ${identityPendingAge(item.submittedAt)}',
      if (!pending && item.reviewedAt != null)
        '${tr('راجعه')}: ${item.reviewerName ?? '—'} · ${formatSuperAdminDate(item.reviewedAt)}',
      if (item.resubmissionCount > 0) trf('أُعيد الإرسال ×{0}', [item.resubmissionCount]),
    ];
    final card = SuperAdminQueueCard(
      key: Key('sa-kyc-queue-${item.id}'),
      title: item.freelancerName ?? item.freelancerEmail ?? tr('مستقل'),
      subtitle: lines.join('\n'),
      chip: SuperAdminStatusChip(
        label: kycStatusLabelAr(item.effectiveStatus),
        tone: _toneFor(item.effectiveStatus),
      ),
      onTap: () => context.push(AppRoutes.superAdminActivationKycPath(item.id)),
    );
    if (!item.isExportable) return card;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        card,
        Align(
          alignment: AlignmentDirectional.centerEnd,
          child: DownloadIdentityImageButton(requestId: item.id, compact: true),
        ),
      ],
    );
  }
}

/// Authenticated in-memory bytes for one ID side (shared by the inline preview, the full-screen
/// viewer and printing). Never written to disk; disposed with the screen.
final superAdminKycFileBytesProvider = FutureProvider.autoDispose.family<Uint8List, ({String requestId, String side})>((
  ref,
  key,
) async {
  final raw = await ref
      .read(superAdminApiProvider)
      .fetchKycActivationFileBytes(requestId: key.requestId, side: key.side);
  if (raw.isEmpty) throw StateError('empty');
  return Uint8List.fromList(raw);
});

/// Full-screen, view-only document viewer: pinch-to-zoom, rotate left/right, fit to screen.
class KycDocumentViewerScreen extends StatefulWidget {
  const KycDocumentViewerScreen({super.key, required this.bytes, required this.label});

  final Uint8List bytes;
  final String label;

  @override
  State<KycDocumentViewerScreen> createState() => _KycDocumentViewerScreenState();
}

class _KycDocumentViewerScreenState extends State<KycDocumentViewerScreen> {
  final _controller = TransformationController();
  int _quarterTurns = 0;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _zoom(double factor) {
    final current = _controller.value.getMaxScaleOnAxis();
    final next = (current * factor).clamp(1.0, 6.0);
    _controller.value = Matrix4.diagonal3Values(next, next, 1);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white, title: Text(widget.label)),
      body: InteractiveViewer(
        key: const Key('sa-kyc-viewer'),
        transformationController: _controller,
        minScale: 1,
        maxScale: 6,
        child: Center(
          child: RotatedBox(
            quarterTurns: _quarterTurns,
            child: Image.memory(widget.bytes, fit: BoxFit.contain, gaplessPlayback: true),
          ),
        ),
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceEvenly,
            children: [
              _ViewerButton(icon: Icons.zoom_out, label: tr('تصغير'), onTap: () => _zoom(1 / 1.5)),
              _ViewerButton(icon: Icons.zoom_in, label: tr('تكبير'), onTap: () => _zoom(1.5)),
              _ViewerButton(
                key: const Key('sa-kyc-rotate-left'),
                icon: Icons.rotate_left,
                label: tr('تدوير لليسار'),
                onTap: () => setState(() => _quarterTurns = (_quarterTurns + 3) % 4),
              ),
              _ViewerButton(
                key: const Key('sa-kyc-rotate-right'),
                icon: Icons.rotate_right,
                label: tr('تدوير لليمين'),
                onTap: () => setState(() => _quarterTurns = (_quarterTurns + 1) % 4),
              ),
              _ViewerButton(
                icon: Icons.fit_screen,
                label: tr('ملاءمة الشاشة'),
                onTap: () => setState(() {
                  _controller.value = Matrix4.identity();
                  _quarterTurns = 0;
                }),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ViewerButton extends StatelessWidget {
  const _ViewerButton({super.key, required this.icon, required this.label, required this.onTap});

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: label,
      child: IconButton(
        onPressed: onTap,
        icon: Icon(icon, color: Colors.white),
        iconSize: 28,
        constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
        tooltip: label,
      ),
    );
  }
}

/// One-page A4 portrait PDF with both ID sides, built in memory and handed to the Android print
/// framework (print preview → printer or "Save as PDF"). Nothing is uploaded or stored.
Future<Uint8List> buildIdentityPrintPdf({
  required Uint8List front,
  required Uint8List back,
  required String requestId,
  required DateTime printedAt,
  Uint8List? logo,
  pw.Font? font,
  bool rtl = true,
}) async {
  // Without an Arabic-capable font, use plain English labels so nothing renders as boxes.
  final useLocalized = font != null;
  String label(String localized, String en) => useLocalized ? localized : en;
  if (!useLocalized) rtl = false;
  final doc = pw.Document(title: 'OrderzHouse identity #$requestId', author: 'OrderzHouse');
  final theme = font != null ? pw.ThemeData.withFont(base: font, bold: font) : pw.ThemeData();
  final dir = rtl ? pw.TextDirection.rtl : pw.TextDirection.ltr;
  const navy = PdfColor.fromInt(0xFF1E2A5A);
  final date =
      '${printedAt.year}-${printedAt.month.toString().padLeft(2, '0')}-${printedAt.day.toString().padLeft(2, '0')} '
      '${printedAt.hour.toString().padLeft(2, '0')}:${printedAt.minute.toString().padLeft(2, '0')}';

  pw.Widget side(String title, Uint8List bytes) => pw.Expanded(
    child: pw.Container(
      margin: const pw.EdgeInsets.symmetric(vertical: 4),
      padding: const pw.EdgeInsets.all(8),
      decoration: pw.BoxDecoration(
        border: pw.Border.all(color: PdfColors.grey400, width: 0.8),
        borderRadius: pw.BorderRadius.circular(6),
      ),
      child: pw.Column(
        crossAxisAlignment: pw.CrossAxisAlignment.start,
        children: [
          pw.Text(
            title,
            textDirection: dir,
            style: pw.TextStyle(fontSize: 11, color: navy, fontWeight: pw.FontWeight.bold),
          ),
          pw.SizedBox(height: 4),
          pw.Expanded(
            child: pw.Center(child: pw.Image(pw.MemoryImage(bytes), fit: pw.BoxFit.contain)),
          ),
        ],
      ),
    ),
  );

  doc.addPage(
    pw.Page(
      pageFormat: PdfPageFormat.a4,
      margin: const pw.EdgeInsets.all(12 * PdfPageFormat.mm),
      theme: theme,
      textDirection: dir,
      build: (_) => pw.Column(
        crossAxisAlignment: pw.CrossAxisAlignment.stretch,
        children: [
          pw.Row(
            mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
            children: [
              pw.Row(
                children: [
                  if (logo != null) pw.Image(pw.MemoryImage(logo), height: 26),
                  if (logo != null) pw.SizedBox(width: 6),
                  pw.Text(
                    'OrderzHouse',
                    style: pw.TextStyle(fontSize: 16, color: navy, fontWeight: pw.FontWeight.bold),
                  ),
                ],
              ),
              pw.Column(
                crossAxisAlignment: pw.CrossAxisAlignment.end,
                children: [
                  pw.Text(
                    label(tr('وثيقة الهوية'), 'Identity document'),
                    textDirection: dir,
                    style: const pw.TextStyle(fontSize: 9),
                  ),
                  pw.Text(
                    '${label(tr('الطلب'), 'Request')}: #$requestId',
                    textDirection: dir,
                    style: const pw.TextStyle(fontSize: 9),
                  ),
                  pw.Text(
                    '${label(tr('تاريخ الطباعة'), 'Printed')}: $date',
                    textDirection: dir,
                    style: const pw.TextStyle(fontSize: 9),
                  ),
                ],
              ),
            ],
          ),
          pw.Divider(color: navy, thickness: 1.2),
          side(label(tr('الوجه الأمامي'), 'Front side'), front),
          side(label(tr('الوجه الخلفي'), 'Back side'), back),
          pw.Divider(color: PdfColors.grey400),
          pw.Center(
            child: pw.Text(
              label(
                tr('سري — للاستخدام الداخلي في أوردرز هاوس فقط. يُمنع النسخ أو المشاركة.'),
                'Confidential — for internal OrderzHouse use only. Do not copy or share.',
              ),
              textDirection: dir,
              style: const pw.TextStyle(fontSize: 8.5, color: PdfColors.red800),
            ),
          ),
        ],
      ),
    ),
  );
  return doc.save();
}

/// Records the print initiation (audit, metadata only), then opens the native print preview.
Future<void> printIdentityDocuments(BuildContext context, WidgetRef ref, {required String requestId}) async {
  final messenger = ScaffoldMessenger.of(context);
  final rtl = Directionality.of(context) == TextDirection.rtl;
  final assets = DefaultAssetBundle.of(context);
  Uint8List front;
  Uint8List back;
  try {
    front = await ref.read(superAdminKycFileBytesProvider((requestId: requestId, side: 'front')).future);
    back = await ref.read(superAdminKycFileBytesProvider((requestId: requestId, side: 'back')).future);
  } catch (_) {
    messenger.showSnackBar(SnackBar(content: Text(tr('يجب تحميل وجهي الهوية قبل الطباعة.'))));
    return;
  }
  try {
    await ref.read(superAdminApiProvider).recordKycPrintInitiated(requestId);
    pw.Font? font;
    Uint8List? logo;
    try {
      font = await PdfGoogleFonts.cairoRegular();
    } catch (_) {
      font = null;
    }
    try {
      final data = await assets.load('assets/branding/full_logo.png');
      logo = data.buffer.asUint8List();
    } catch (_) {
      logo = null;
    }
    final bytes = await buildIdentityPrintPdf(
      front: front,
      back: back,
      requestId: requestId,
      printedAt: DateTime.now(),
      logo: logo,
      font: font,
      rtl: rtl,
    );
    await Printing.layoutPdf(
      name: 'OrderzHouse-identity-$requestId',
      format: PdfPageFormat.a4,
      onLayout: (_) async => bytes,
    );
  } catch (_) {
    messenger.showSnackBar(SnackBar(content: Text(tr('تعذّر فتح نافذة الطباعة. حاول مرة أخرى.'))));
  }
}
