import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/widgets/oh_widgets.dart';
import '../data/super_admin_actions.dart';
import '../data/super_admin_controllers.dart';
import '../data/super_admin_kyc_models.dart';
import '../data/super_admin_models.dart';
import '../data/super_admin_pantry_models.dart';
import '../../../core/router/routes.dart';
import 'super_admin_identity_center_screens.dart';
import 'super_admin_identity_export.dart';
import 'super_admin_identity_recapture.dart';
import 'super_admin_action_dialogs.dart';
import 'super_admin_queue_screens.dart';
import 'super_admin_ui.dart';
import '../../../core/i18n/i18n.dart';

class SuperAdminActivationKycDetailScreen extends ConsumerStatefulWidget {
  const SuperAdminActivationKycDetailScreen({super.key, required this.requestId});

  final String requestId;

  @override
  ConsumerState<SuperAdminActivationKycDetailScreen> createState() =>
      _SuperAdminActivationKycDetailScreenState();
}

class _SuperAdminActivationKycDetailScreenState extends ConsumerState<SuperAdminActivationKycDetailScreen> {
  bool _promptOpen = false;
  bool _printing = false;

  Future<void> _approve() async {
    if (_promptOpen || ref.read(superAdminActivationBusyIdProvider) != null) return;
    _promptOpen = true;
    final ok = await showSuperAdminKycApproveDialog(context);
    _promptOpen = false;
    if (!ok || !mounted) return;
    try {
      final started =
          await ref.read(superAdminKycActivationDetailProvider(widget.requestId).notifier).approve();
      if (!started || !mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(superAdminActivationApproveSuccessAr)),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(superAdminActionErrorMessage(error))),
      );
      unawaited(ref.read(superAdminKycActivationDetailProvider(widget.requestId).notifier).refreshQuietly());
    }
  }

  Future<void> _reject() async {
    if (_promptOpen || ref.read(superAdminActivationBusyIdProvider) != null) return;
    _promptOpen = true;
    final payload = await showSuperAdminKycRejectDialog(context);
    _promptOpen = false;
    if (payload == null || !mounted) return;
    try {
      final started = await ref
          .read(superAdminKycActivationDetailProvider(widget.requestId).notifier)
          .reject(
            rejectionReason: payload.rejectionReason,
            adminNotes: payload.adminNotes,
          );
      if (!started || !mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(superAdminActivationRejectSuccessAr)),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(superAdminActionErrorMessage(error))),
      );
      unawaited(ref.read(superAdminKycActivationDetailProvider(widget.requestId).notifier).refreshQuietly());
    }
  }

  Future<void> _requestRecapture() async {
    if (_promptOpen || ref.read(superAdminActivationBusyIdProvider) != null) return;
    _promptOpen = true;
    final payload = await showIdentityRecaptureDialog(context);
    _promptOpen = false;
    if (payload == null || !mounted) return;
    try {
      final started = await ref
          .read(superAdminKycActivationDetailProvider(widget.requestId).notifier)
          .requestRecapture(sides: payload.sides, reasonCode: payload.reasonCode, notes: payload.notes);
      if (!started || !mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(tr('تم طلب إعادة تصوير الهوية وإبلاغ المستقل.'))),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(superAdminActionErrorMessage(error))),
      );
      unawaited(ref.read(superAdminKycActivationDetailProvider(widget.requestId).notifier).refreshQuietly());
    }
  }

  Future<void> _print() async {
    if (_printing) return;
    setState(() => _printing = true);
    try {
      await printIdentityDocuments(context, ref, requestId: widget.requestId);
    } finally {
      if (mounted) setState(() => _printing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(superAdminKycActivationDetailProvider(widget.requestId));
    final busyId = ref.watch(superAdminActivationBusyIdProvider);
    final busy = busyId == 'kyc:${widget.requestId}';
    return SuperAdminQueueScaffold(
      title: superAdminActivationDetailTitleAr,
      onRefresh: () =>
          ref.read(superAdminKycActivationDetailProvider(widget.requestId).notifier).refreshQuietly(),
      body: async.when(
        loading: () => ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: const [SizedBox(height: 120), OhLikeLoading()],
        ),
        error: (error, _) => SuperAdminQueueErrorOrEmpty(
          isError: true,
          message: superAdminLoadErrorMessage(error),
          onRetry: () =>
              ref.read(superAdminKycActivationDetailProvider(widget.requestId).notifier).refreshQuietly(),
        ),
        data: (detail) {
          final request = detail.request;
          final freelancer = detail.freelancer;
          final pending = canApproveKycActivationRequest(request);
          final hasFront = detail.hasFrontFile || request.hasFrontImage;
          final hasBack = detail.hasBackFile || request.hasBackImage;
          final effective = request.effectiveStatus;
          final open = detail.openRecapture;
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.all(16),
            children: [
              IdentitySectionNavBar(active: effective),
              const SizedBox(height: 12),
              _WorkspaceCard(
                title: tr('مقدّم الطلب'),
                trailing: SuperAdminStatusChip(
                  label: kycStatusLabelAr(effective),
                  tone: effective == 'approved'
                      ? SuperAdminChipTone.success
                      : effective == 'rejected' || effective == 'invalidated'
                          ? SuperAdminChipTone.neutral
                          : SuperAdminChipTone.warning,
                ),
                children: [
                  _DetailRow(label: tr('المستقل'), value: freelancer?.name ?? '—'),
                  _DetailRow(label: tr('البريد'), value: freelancer?.email ?? '—'),
                  if (freelancer?.accountId != null) _DetailRow(label: tr('رقم العضوية'), value: freelancer!.accountId!),
                  _DetailRow(label: tr('مرجع الطلب'), value: '#${request.id}'),
                  _DetailRow(
                    label: tr('حالة الحساب'),
                    value: freelancer?.isActive == false ? tr('غير نشط') : tr('نشط'),
                  ),
                  _DetailRow(label: tr('الحالة'), value: kycStatusLabelAr(effective)),
                  if (request.recaptureRequestId != null)
                    _DetailRow(
                      label: tr('إرسال بعد إعادة التصوير'),
                      value: [
                        if (request.frontReusedFromRequestId != null)
                          trf('الوجه الأمامي محفوظ من #{0}', [request.frontReusedFromRequestId!]),
                        if (request.backReusedFromRequestId != null)
                          trf('الوجه الخلفي محفوظ من #{0}', [request.backReusedFromRequestId!]),
                        if (request.frontReusedFromRequestId == null && request.backReusedFromRequestId == null)
                          tr('الوجهان جديدان'),
                      ].join('\n'),
                    ),
                  _DetailRow(label: tr('الباقة الحالية'), value: freelancer?.planTitle ?? tr('لا توجد باقة')),
                  _DetailRow(label: tr('تاريخ الإرسال'), value: formatSuperAdminDate(request.submittedAt)),
                  if (request.resubmissionCount > 0)
                    _DetailRow(label: tr('الإرسالات السابقة'), value: trf('أُعيد الإرسال ×{0}', [request.resubmissionCount])),
                  if (request.reviewedAt != null)
                    _DetailRow(label: tr('تاريخ المراجعة'), value: formatSuperAdminDate(request.reviewedAt)),
                  if (request.reviewerName != null) _DetailRow(label: tr('راجعه'), value: request.reviewerName!),
                  if (request.rejectionReason != null)
                    _DetailRow(label: tr('سبب الرفض السابق'), value: request.rejectionReason!),
                  if (request.adminNotes != null) _DetailRow(label: tr('ملاحظات داخلية'), value: request.adminNotes!),
                ],
              ),
              const SizedBox(height: 12),
              _WorkspaceCard(
                title: tr('وثائق الهوية'),
                children: [
                  if (hasFront)
                    SuperAdminKycSecureImage(
                      requestId: widget.requestId,
                      side: 'front',
                      label: superAdminActivationIdFrontLabelAr,
                    ),
                  if (hasBack)
                    SuperAdminKycSecureImage(
                      requestId: widget.requestId,
                      side: 'back',
                      label: superAdminActivationIdBackLabelAr,
                    ),
                  if (!hasFront && !hasBack)
                    Text(
                      superAdminActivationNoDocumentsAr,
                      textAlign: TextAlign.start,
                      style: TextStyle(color: AppColors.textMuted),
                    ),
                  if (hasFront && hasBack)
                    OhButton(
                      key: Key('sa-print-kyc-${widget.requestId}'),
                      label: tr('طباعة الهوية'),
                      outlined: true,
                      isLoading: _printing,
                      onPressed: _printing ? null : _print,
                    ),
                  if (hasFront && hasBack && request.isExportable) ...[
                    const SizedBox(height: 10),
                    DownloadIdentityImageButton(requestId: widget.requestId),
                  ],
                ],
              ),
              if (pending) ...[
                const SizedBox(height: 16),
                OhButton(
                  key: Key('sa-approve-kyc-${widget.requestId}'),
                  label: superAdminApproveActivationLabelAr,
                  isLoading: busy,
                  onPressed: busyId != null ? null : _approve,
                ),
                const SizedBox(height: 10),
                OhButton(
                  key: Key('sa-reject-kyc-${widget.requestId}'),
                  label: superAdminActivationRejectButtonAr,
                  outlined: true,
                  isLoading: busy,
                  onPressed: busyId != null ? null : _reject,
                ),
              ],
              if (open != null) ...[
                const SizedBox(height: 12),
                IdentityOpenRecapturePanel(recapture: open),
              ],
              if (request.canRequestRecapture) ...[
                const SizedBox(height: 16),
                OhButton(
                  key: Key('sa-recapture-kyc-${widget.requestId}'),
                  label: tr('طلب إعادة تصوير الهوية'),
                  outlined: true,
                  isLoading: busy,
                  onPressed: busyId != null ? null : _requestRecapture,
                ),
              ],
              if (detail.recaptures.isNotEmpty) ...[
                const SizedBox(height: 12),
                _WorkspaceCard(
                  title: tr('سجل طلبات إعادة التصوير'),
                  children: [
                    for (final r in detail.recaptures)
                      ListTile(
                        key: Key('sa-kyc-recapture-${r.id}'),
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        title: Text(
                          '${identityRecaptureSideLabel(r.sides)} · ${identityRecaptureReasonLabel(r.reasonCode)}',
                        ),
                        subtitle: Text([
                          '${formatSuperAdminDate(r.createdAt)} · ${r.requestedByName ?? '—'}',
                          r.isOpen ? tr('مفتوح') : tr('مكتمل'),
                          if (r.notes != null) r.notes!,
                        ].join('\n')),
                      ),
                  ],
                ),
              ],
              if (detail.nextPendingId != null) ...[
                const SizedBox(height: 10),
                TextButton.icon(
                  key: const Key('sa-kyc-next-pending'),
                  onPressed: () =>
                      context.pushReplacement(AppRoutes.superAdminActivationKycPath(detail.nextPendingId!)),
                  icon: const Icon(Icons.skip_next),
                  label: Text(tr('الطلب التالي بانتظار المراجعة')),
                ),
              ],
              const SizedBox(height: 12),
              _WorkspaceCard(
                title: tr('الإرسالات السابقة'),
                children: [
                  if (detail.history.isEmpty)
                    Text(tr('هذا أول إرسال.'), style: const TextStyle(color: AppColors.textMuted)),
                  for (final h in detail.history)
                    ListTile(
                      key: Key('sa-kyc-history-${h.id}'),
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      title: Text('#${h.id} · ${kycStatusLabelAr(h.effectiveStatus)}'),
                      subtitle: Text([
                        formatSuperAdminDate(h.submittedAt),
                        if (h.reviewerName != null) '${tr('راجعه')}: ${h.reviewerName}',
                        if (h.rejectionReason != null) h.rejectionReason!,
                      ].join('\n')),
                      onTap: () => context.push(AppRoutes.superAdminActivationKycPath(h.id)),
                    ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }
}

class _WorkspaceCard extends StatelessWidget {
  const _WorkspaceCard({required this.title, required this.children, this.trailing});

  final String title;
  final List<Widget> children;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: AppColors.cardBorder),
      ),
      child: Padding(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
              ),
              ?trailing,
            ],
          ),
          const SizedBox(height: 10),
          ...children,
        ],
      ),
      ),
    );
  }
}

class SuperAdminActivationSubscriptionDetailScreen extends ConsumerStatefulWidget {
  const SuperAdminActivationSubscriptionDetailScreen({super.key, required this.subscriptionId});

  final String subscriptionId;

  @override
  ConsumerState<SuperAdminActivationSubscriptionDetailScreen> createState() =>
      _SuperAdminActivationSubscriptionDetailScreenState();
}

class _SuperAdminActivationSubscriptionDetailScreenState
    extends ConsumerState<SuperAdminActivationSubscriptionDetailScreen> {
  bool _promptOpen = false;

  SuperAdminActivationItem? _findItem(SuperAdminActivationQueueSnapshot snapshot) {
    for (final item in snapshot.subscriptionItems) {
      if (item.id == widget.subscriptionId) return item;
    }
    return null;
  }

  Future<void> _approve(SuperAdminActivationItem item) async {
    if (_promptOpen || ref.read(superAdminActivationBusyIdProvider) != null) return;
    _promptOpen = true;
    final overrideReason = await showSuperAdminNoteDialog(
      context: context,
      title: superAdminApproveActivationLabelAr,
      label: superAdminActivationOverrideReasonLabelAr,
      helper: superAdminActivationOverrideHelperAr,
      confirmLabel: superAdminApproveActivationLabelAr,
      minChars: 1,
      fieldKey: const Key('sa-activation-override-reason'),
      confirmKey: const Key('sa-confirm-subscription-activation'),
    );
    _promptOpen = false;
    if (overrideReason == null || !mounted) return;
    try {
      final started = await ref.read(superAdminActivationQueueProvider.notifier).approveSubscription(
            subscriptionId: item.id,
            overrideReason: overrideReason,
          );
      if (!started || !mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(superAdminActivationApproveSuccessAr)),
      );
      if (mounted) context.pop();
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(superAdminActionErrorMessage(error))),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(superAdminActivationQueueProvider);
    final busyId = ref.watch(superAdminActivationBusyIdProvider);
    final busy = busyId == 'sub:${widget.subscriptionId}';
    return SuperAdminQueueScaffold(
      title: superAdminActivationDetailTitleAr,
      onRefresh: () => ref.read(superAdminActivationQueueProvider.notifier).refreshQuietly(),
      body: async.when(
        loading: () => ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: const [SizedBox(height: 120), OhLikeLoading()],
        ),
        error: (error, _) => SuperAdminQueueErrorOrEmpty(
          isError: true,
          message: superAdminLoadErrorMessage(error),
          onRetry: () => ref.read(superAdminActivationQueueProvider.notifier).refresh(),
        ),
        data: (snapshot) {
          final item = _findItem(snapshot);
          if (item == null) {
            return SuperAdminQueueErrorOrEmpty(
              isError: false,
              message: tr('الاشتراك غير موجود في قائمة التفعيل.'),
              onRetry: () => ref.read(superAdminActivationQueueProvider.notifier).refresh(),
            );
          }
          final canApprove = canApproveActivation(item);
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.all(16),
            children: [
              _DetailRow(label: tr('المستقل'), value: item.freelancerName ?? '—'),
              _DetailRow(label: tr('البريد'), value: item.freelancerEmail ?? '—'),
              _DetailRow(label: tr('الخطة'), value: item.planTitle ?? '—'),
              _DetailRow(label: tr('المبلغ'), value: formatSuperAdminJod(item.priceJod)),
              _DetailRow(label: tr('حالة الدفع'), value: item.paymentStatus ?? '—'),
              _DetailRow(label: tr('حالة التفعيل'), value: _activationStatusAr(item.activationStatus)),
              if (item.queueKind != null) _DetailRow(label: tr('نوع الطلب'), value: item.queueKind!),
              const SizedBox(height: 8),
              Text(
                superAdminActivationOverrideHelperAr,
                textAlign: TextAlign.start,
                style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4),
              ),
              if (canApprove) ...[
                const SizedBox(height: 20),
                OhButton(
                  key: Key('sa-approve-subscription-${item.id}'),
                  label: superAdminApproveActivationLabelAr,
                  isLoading: busy,
                  onPressed: busyId != null ? null : () => _approve(item),
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}

class SuperAdminKycSecureImage extends ConsumerWidget {
  const SuperAdminKycSecureImage({
    super.key,
    required this.requestId,
    required this.side,
    required this.label,
  });

  final String requestId;
  final String side;
  final String label;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final key = (requestId: requestId, side: side);
    final async = ref.watch(superAdminKycFileBytesProvider(key));
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            label,
            textAlign: TextAlign.start,
            style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14),
          ),
          const SizedBox(height: 8),
          async.when(
            loading: () => const Padding(
              padding: EdgeInsets.symmetric(vertical: 24),
              child: Center(child: CircularProgressIndicator()),
            ),
            error: (_, _) => Row(
              children: [
                Expanded(
                  child: Text(
                    superAdminActivationImageLoadFailedAr,
                    key: Key('sa-kyc-image-error-$side-$requestId'),
                    textAlign: TextAlign.start,
                    style: const TextStyle(color: AppColors.error),
                  ),
                ),
                TextButton(
                  key: Key('sa-kyc-image-retry-$side-$requestId'),
                  onPressed: () => ref.invalidate(superAdminKycFileBytesProvider(key)),
                  child: Text(tr('إعادة المحاولة')),
                ),
              ],
            ),
            data: (bytes) => Semantics(
              button: true,
              label: label,
              child: InkWell(
                borderRadius: BorderRadius.circular(12),
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => KycDocumentViewerScreen(bytes: bytes, label: label),
                  ),
                ),
                child: Stack(
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxHeight: 280),
                        child: Center(
                          child: Image.memory(
                            bytes,
                            key: Key('sa-kyc-image-$side-$requestId'),
                            fit: BoxFit.contain,
                            gaplessPlayback: true,
                          ),
                        ),
                      ),
                    ),
                    PositionedDirectional(
                      end: 8,
                      bottom: 8,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                        decoration: BoxDecoration(
                          color: Colors.black54,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(Icons.zoom_in, color: Colors.white, size: 16),
                            const SizedBox(width: 4),
                            Text(tr('عرض بملء الشاشة'), style: const TextStyle(color: Colors.white, fontSize: 11)),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Text(
        '$label: $value',
        key: Key('sa-detail-$label'),
        textAlign: TextAlign.start,
        style: const TextStyle(color: AppColors.textInk, height: 1.45, fontSize: 14),
      ),
    );
  }
}

String _activationStatusAr(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'company_pending':
      return tr('بانتظار تفعيل الشركة');
    case 'company_approved':
      return tr('تم التفعيل');
    case 'company_rejected':
      return tr('مرفوض');
    default:
      return status?.trim().isNotEmpty == true ? status!.trim() : tr('بانتظار المراجعة');
  }
}
