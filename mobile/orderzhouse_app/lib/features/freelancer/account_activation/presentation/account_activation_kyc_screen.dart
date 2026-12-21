import 'dart:io';
import '../../../../core/i18n/server_text.dart';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/widgets/oh_widgets.dart';
import '../data/account_activation_kyc_models.dart';
import '../data/identity_image_picker.dart';
import 'account_activation_kyc_controller.dart';
import '../../../../core/i18n/i18n.dart';
import '../../../identity_capture/data/id_capture_processing.dart';
import '../../../identity_capture/presentation/guided_id_capture_screen.dart';

String _recaptureReasonAr(String? code) => switch (code) {
      'blurry' => tr('الصورة غير واضحة'),
      'cropped' => tr('الصورة مقصوصة أو غير مكتملة'),
      'glare' => tr('انعكاس ضوء أو إضاءة سيئة'),
      'incorrect_document' => tr('وثيقة غير صحيحة'),
      'approved_by_mistake' => tr('تم الاعتماد بالخطأ'),
      'expired' => tr('الوثيقة منتهية الصلاحية'),
      'other' => tr('سبب آخر'),
      _ => '',
    };

String _recaptureSidesAr(String sides) => switch (sides) {
      'front' => tr('الوجه الأمامي فقط'),
      'back' => tr('الوجه الخلفي فقط'),
      _ => tr('الوجهان معاً'),
    };

class AccountActivationKycScreen extends ConsumerStatefulWidget {
  const AccountActivationKycScreen({super.key});

  @override
  ConsumerState<AccountActivationKycScreen> createState() => _AccountActivationKycScreenState();
}

class _AccountActivationKycScreenState extends ConsumerState<AccountActivationKycScreen> {
  File? _front;
  File? _back;
  String? _frontName;
  String? _backName;
  bool _termsAccepted = false;
  String? _pickError;
  bool _picking = false;
  bool _composing = false;

  @override
  void initState() {
    super.initState();
    // Remove any processed capture left behind by an interrupted earlier session.
    IdCaptureTempStore.clearAll();
  }

  @override
  void dispose() {
    // Processed captures never outlive the identity screen.
    IdCaptureTempStore.clearAll();
    super.dispose();
  }

  Future<void> _capture(bool front, {bool chainBack = false}) async {
    if (_picking) return;
    final outcome = await GuidedIdCaptureScreen.open(context, front ? 'front' : 'back');
    if (!mounted || outcome == null) return;
    if (outcome.useUpload) {
      await _pick(front);
      return;
    }
    final file = outcome.file;
    if (file == null) return;
    setState(() {
      if (front) {
        IdCaptureTempStore.delete(_front);
        _front = file;
        _frontName = tr('صورة ملتقطة بالكاميرا');
      } else {
        IdCaptureTempStore.delete(_back);
        _back = file;
        _backName = tr('صورة ملتقطة بالكاميرا');
      }
      _pickError = null;
    });
    // Guided flow: front → confirm → back → confirm (never auto-submits).
    final status = ref.read(accountActivationKycControllerProvider).status;
    if (front && chainBack && (status?.needsBack ?? true) && _back == null && mounted) {
      await _capture(false);
    }
  }

  Future<void> _showA4Preview(bool needsFront, bool needsBack) async {
    if (_composing) return;
    setState(() => _composing = true);
    try {
      final bytes = await composeA4Preview(
        front: needsFront && _front != null ? await _front!.readAsBytes() : null,
        back: needsBack && _back != null ? await _back!.readAsBytes() : null,
      );
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(tr('معاينة الوجهين معاً (A4)')),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Image.memory(bytes, key: const ValueKey('kyc-a4-image')),
              const SizedBox(height: 8),
              Text(tr('معاينة مؤقتة على جهازك فقط — لا يتم حفظها.'),
                  style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
            ]),
          ),
          actions: [TextButton(onPressed: () => Navigator.of(ctx).pop(), child: Text(tr('إغلاق')))],
        ),
      );
    } catch (_) {
      if (mounted) setState(() => _pickError = tr('تعذر إنشاء المعاينة.'));
    } finally {
      if (mounted) setState(() => _composing = false);
    }
  }

  Future<void> _pick(bool front) async {
    if (_picking) return;
    setState(() {
      _picking = true;
      _pickError = null;
    });
    try {
      final picked = await pickIdentityImageFile();
      if (!mounted) return;
      if (picked.cancelled) return;
      if (!picked.isSuccess) {
        setState(() => _pickError = picked.errorMessageAr ?? identityImagePickFailedAr);
        return;
      }
      setState(() {
        if (front) {
          _front = picked.file;
          _frontName = picked.fileName;
        } else {
          _back = picked.file;
          _backName = picked.fileName;
        }
      });
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Future<void> _submit() async {
    final ok = await ref.read(accountActivationKycControllerProvider.notifier).submit(
          idFront: _front,
          idBack: _back,
          termsAccepted: _termsAccepted,
        );
    if (!mounted) return;
    if (ok) {
      await IdCaptureTempStore.clearAll();
      if (!mounted) return;
      setState(() {
        _front = null;
        _back = null;
        _frontName = null;
        _backName = null;
        _termsAccepted = false;
        _pickError = null;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(accountActivationKycSubmitSuccessAr)),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final ui = ref.watch(accountActivationKycControllerProvider);
    final status = ui.status;
    final pickBusy = _picking || ui.submitting;

    return Scaffold(
      backgroundColor: AppColors.homeMobileBg,
      appBar: AppBar(title: Text(accountActivationKycPageTitleAr)),
      body: RefreshIndicator(
        onRefresh: () => ref.read(accountActivationKycControllerProvider.notifier).refresh(),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
          children: [
            Text(
              accountActivationKycPageSubtitleAr,
              textAlign: TextAlign.start,
              style: const TextStyle(color: AppColors.textMuted, height: 1.5),
            ),
            const SizedBox(height: 14),
            if (ui.loading && status == null)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 48),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (ui.error != null && status == null)
              OhErrorBanner(message: ui.error!)
            else if (status != null) ...[
              if (status.isIdentityVerified) _StatusCard(
                tone: _Tone.success,
                title: status.verifiedTitleAr,
                body: status.membershipBodyAr,
              ) else if (status.isPending) _StatusCard(
                tone: _Tone.warning,
                title: accountActivationKycPendingAr,
                body: status.messageAr == null
                    ? tr('طلبك قيد المراجعة من قبل الإدارة.')
                    : localizeServerText(status.messageAr!, fallback: tr('طلبك قيد المراجعة من قبل الإدارة.')),
              ) else if (status.isRecapture) _StatusCard(
                tone: _Tone.warning,
                title: tr('مطلوب إعادة تصوير الهوية'),
                body: [
                  tr('طلبت الإدارة إعادة تصوير الهوية. التقط الصورة المطلوبة من جديد وأرسلها للمراجعة. لن يتأثر اشتراكك أو رصيدك أو طلباتك.'),
                  '${tr('المطلوب:')} ${_recaptureSidesAr(status.recaptureSides)}',
                  if (_recaptureReasonAr(status.identity.recaptureReasonCode).isNotEmpty)
                    '${tr('السبب:')} ${_recaptureReasonAr(status.identity.recaptureReasonCode)}',
                  if (status.recaptureSides == 'front')
                    tr('سيتم الاحتفاظ بصورة الوجه الخلفي السابقة تلقائياً — لا حاجة لرفعها مجدداً.'),
                  if (status.recaptureSides == 'back')
                    tr('سيتم الاحتفاظ بصورة الوجه الأمامي السابقة تلقائياً — لا حاجة لرفعها مجدداً.'),
                ].join('\n'),
              ) else if (status.isRejected) _StatusCard(
                tone: _Tone.error,
                title: accountActivationKycRejectedHeadlineAr,
                body: status.request?.rejectionReason?.trim().isNotEmpty == true
                    ? status.request!.rejectionReason
                    : (status.messageAr == null ? null : localizeServerText(status.messageAr!, fallback: accountActivationKycRejectedHeadlineAr)),
              ) else
                _StatusCard(
                  tone: _Tone.neutral,
                  title: tr('تفعيل الحساب مطلوب'),
                  body: status.messageAr == null
                      ? tr('ارفع صورة الهوية من الأمام والخلف لإرسال طلب التفعيل.')
                      : localizeServerText(status.messageAr!,
                          fallback: tr('ارفع صورة الهوية من الأمام والخلف لإرسال طلب التفعيل.')),
                ),
              if (ui.error != null) ...[
                const SizedBox(height: 12),
                OhErrorBanner(message: ui.error!),
              ],
              if (status.showSubmitForm) ...[
                const SizedBox(height: 16),
                OhCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (status.needsFront)
                        _FilePickerRow(
                          key: const ValueKey('kyc-front-row'),
                          label: tr('صورة الهوية — الأمام'),
                          fileName: _frontName,
                          preview: _front,
                          onCapture: pickBusy ? null : () => _capture(true, chainBack: true),
                          onPick: pickBusy ? null : () => _pick(true),
                        ),
                      if (status.needsFront && status.needsBack) const SizedBox(height: 12),
                      if (status.needsBack)
                        _FilePickerRow(
                          key: const ValueKey('kyc-back-row'),
                          label: tr('صورة الهوية — الخلف'),
                          fileName: _backName,
                          preview: _back,
                          onCapture: pickBusy ? null : () => _capture(false),
                          onPick: pickBusy ? null : () => _pick(false),
                        ),
                      const SizedBox(height: 8),
                      Text(
                        tr('تتم معالجة الصورة على جهازك فقط، ولا تُرسل إلا عند الضغط على إرسال.'),
                        style: const TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.4),
                      ),
                      // Only when both sides are on this device: a preserved server-side image is never shown blank.
                      if (_front != null && _back != null) ...[
                        const SizedBox(height: 8),
                        OutlinedButton.icon(
                          key: const ValueKey('kyc-a4-preview'),
                          onPressed: _composing ? null : () => _showA4Preview(status.needsFront, status.needsBack),
                          icon: const Icon(Icons.description_outlined),
                          label: Text(_composing ? tr('جارٍ إنشاء المعاينة…') : tr('معاينة الوجهين معاً (A4)')),
                        ),
                      ],
                      const SizedBox(height: 14),
                      Text(
                        accountActivationKycTermsSnapshotAr,
                        textAlign: TextAlign.start,
                        style: const TextStyle(
                          color: AppColors.textInk,
                          height: 1.55,
                          fontSize: 13,
                        ),
                      ),
                      const SizedBox(height: 8),
                      CheckboxListTile(
                        value: _termsAccepted,
                        onChanged: ui.submitting
                            ? null
                            : (v) => setState(() => _termsAccepted = v ?? false),
                        contentPadding: EdgeInsets.zero,
                        controlAffinity: ListTileControlAffinity.leading,
                        title: Text(
                          tr('أوافق على الشروط أعلاه'),
                          textAlign: TextAlign.start,
                          style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                        ),
                      ),
                      if (_pickError != null) ...[
                        const SizedBox(height: 8),
                        OhErrorBanner(message: _pickError!),
                      ],
                      if (ui.localValidationError != null) ...[
                        const SizedBox(height: 8),
                        OhErrorBanner(message: ui.localValidationError!),
                      ],
                      const SizedBox(height: 12),
                      OhButton(
                        label: status.isRecapture
                            ? tr('إرسال الصورة المحدّثة')
                            : status.isRejected
                            ? accountActivationKycResubmitCtaAr
                            : tr('إرسال طلب التفعيل'),
                        isLoading: ui.submitting,
                        onPressed: pickBusy ? null : _submit,
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

enum _Tone { success, warning, error, neutral }

class _StatusCard extends StatelessWidget {
  const _StatusCard({required this.tone, required this.title, this.body});

  final _Tone tone;
  final String title;
  final String? body;

  @override
  Widget build(BuildContext context) {
    final colors = switch (tone) {
      _Tone.success => (AppColors.success.withValues(alpha: 0.1), AppColors.success),
      _Tone.warning => (const Color(0xFFFFFBEB), const Color(0xFFB45309)),
      _Tone.error => (AppColors.error.withValues(alpha: 0.08), AppColors.error),
      _Tone.neutral => (AppColors.primary.withValues(alpha: 0.06), AppColors.primary),
    };
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: colors.$1,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: colors.$2.withValues(alpha: 0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            title,
            textAlign: TextAlign.start,
            style: TextStyle(
              color: colors.$2,
              fontWeight: FontWeight.w800,
              fontSize: 16,
            ),
          ),
          if (body != null && body!.trim().isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              body!,
              textAlign: TextAlign.start,
              style: const TextStyle(color: AppColors.textInk, height: 1.5),
            ),
          ],
        ],
      ),
    );
  }
}

class _FilePickerRow extends StatelessWidget {
  const _FilePickerRow({
    super.key,
    required this.label,
    required this.fileName,
    required this.onPick,
    this.onCapture,
    this.preview,
  });

  final String label;
  final String? fileName;
  final VoidCallback? onPick;
  final VoidCallback? onCapture;
  final File? preview;

  @override
  Widget build(BuildContext context) {
    final filled = fileName?.trim().isNotEmpty == true;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          label,
          textAlign: TextAlign.start,
          style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.textInk),
        ),
        const SizedBox(height: 6),
        if (preview != null) ...[
          ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: Image.file(preview!, height: 150, fit: BoxFit.contain, cacheWidth: 900, gaplessPlayback: true),
          ),
          const SizedBox(height: 6),
        ],
        if (onCapture != null || preview == null)
          FilledButton.icon(
            onPressed: onCapture,
            icon: const Icon(Icons.photo_camera_outlined),
            label: Text(filled ? tr('إعادة التصوير') : tr('التقاط بالكاميرا')),
          ),
        const SizedBox(height: 6),
        OutlinedButton.icon(
          onPressed: onPick,
          icon: const Icon(Icons.image_outlined),
          label: Text(
            filled ? fileName! : tr('أو رفع صورة من الجهاز'),
            overflow: TextOverflow.ellipsis,
          ),
        ),
      ],
    );
  }
}
