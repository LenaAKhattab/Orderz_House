import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/api_error_message.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/widgets/oh_widgets.dart';
import '../../client_orders/data/order_attachment_limits.dart';
import '../../client_orders/data/order_attachment_models.dart';
import '../data/freelancer_my_order_models.dart';
import 'freelancer_delivery_controller.dart';
import '../../../core/i18n/i18n.dart';

/// Opens the delivery sheet and uploads from inside it, so a failed upload keeps the selected files.
/// Resolves to true only after the server accepted the delivery.
Future<bool> showSubmitFreelancerDeliverySheet(
  BuildContext context, {
  required String orderId,
  required FreelancerMyOrder order,
}) async {
  final delivered = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    // Swipe-to-dismiss bypasses PopScope and would drop the files mid-upload.
    enableDrag: false,
    builder: (context) => _SubmitFreelancerDeliverySheet(orderId: orderId, order: order),
  );
  return delivered ?? false;
}

class _SubmitFreelancerDeliverySheet extends ConsumerStatefulWidget {
  const _SubmitFreelancerDeliverySheet({required this.orderId, required this.order});

  final String orderId;
  final FreelancerMyOrder order;

  @override
  ConsumerState<_SubmitFreelancerDeliverySheet> createState() => _SubmitFreelancerDeliverySheetState();
}

class _SubmitFreelancerDeliverySheetState extends ConsumerState<_SubmitFreelancerDeliverySheet> {
  final List<SelectedOrderAttachment> _attachments = [];
  String? _error;
  bool _picking = false;
  bool _submitting = false;

  Future<void> _pickFiles() async {
    if (_submitting || _picking) return;
    final remaining = maxOrderAttachmentCount - _attachments.length;
    if (remaining <= 0) {
      setState(() => _error = orderAttachmentCountMessageAr);
      return;
    }

    setState(() => _picking = true);
    FilePickerResult? result;
    try {
      result = await FilePicker.platform.pickFiles(
        allowMultiple: remaining > 1,
        type: FileType.custom,
        allowedExtensions: orderAttachmentAllowedExtensions.toList(),
        withData: true,
      );
    } catch (_) {
      if (mounted) {
        setState(() {
          _picking = false;
          _error = tr('تعذر قراءة الملفات المختارة.');
        });
      }
      return;
    }
    if (!mounted) return;
    setState(() => _picking = false);
    if (result == null || result.files.isEmpty) return;

    final added = <SelectedOrderAttachment>[];
    var idBase = DateTime.now().microsecondsSinceEpoch;
    for (final platformFile in result.files.take(remaining)) {
      final attachment = SelectedOrderAttachment.fromPlatformFile(
        platformFile,
        id: '${idBase++}',
      );
      if (attachment != null) added.add(attachment);
    }

    if (added.isEmpty) {
      setState(() => _error = tr('تعذر قراءة الملفات المختارة.'));
      return;
    }

    final skippedOverLimit = result.files.length > remaining;
    setState(() {
      _attachments.addAll(added);
      _error = _validate() ?? (skippedOverLimit ? orderAttachmentCountMessageAr : null);
    });
  }

  String? _validate() => validateDeliveryAttachments(_attachments.map((f) => f.draft).toList()).message;

  void _remove(String id) {
    if (_submitting) return;
    setState(() {
      _attachments.removeWhere((f) => f.id == id);
      _error = _validate();
    });
  }

  Future<void> _submit() async {
    if (_submitting) return;
    final invalid = _validate();
    if (invalid != null) {
      setState(() => _error = invalid);
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final updated = await ref
          .read(freelancerDeliveryControllerProvider(widget.orderId).notifier)
          .submitDelivery(List<SelectedOrderAttachment>.from(_attachments));
      if (!mounted) return;
      setState(() => _submitting = false);
      if (updated != null) Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = apiErrorMessage(e, fallback: tr('تعذر إرسال التسليم.'));
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final progress = ref.watch(freelancerDeliveryControllerProvider(widget.orderId)).uploadProgress;

    return PopScope(
      canPop: !_submitting,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Everything except the actions scrolls, so no title, file list, text scale or
              // screen height can push the picker or the buttons out of the sheet.
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        tr('تسليم العمل'),
                        style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 18, color: AppColors.textInk),
                        textAlign: TextAlign.start,
                      ),
                      const SizedBox(height: 6),
                      Text(
                        widget.order.title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: AppColors.textMuted, height: 1.4),
                        textAlign: TextAlign.start,
                      ),
                      const SizedBox(height: 12),
                      Text(
                        tr('ملفات التسليم'),
                        style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.textInk),
                        textAlign: TextAlign.start,
                      ),
                      const SizedBox(height: 8),
                      // On its own line, never in a Row: an unbounded-width button there blanked
                      // the sheet in releases up to 8.2.1.
                      OhButton(
                        key: const Key('delivery-add-files'),
                        label: tr('إضافة ملفات'),
                        outlined: true,
                        onPressed: _submitting || _picking ? null : _pickFiles,
                      ),
                      const SizedBox(height: 8),
                      Text(
                        deliveryAttachmentHelperAr,
                        style: const TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.45),
                        textAlign: TextAlign.start,
                      ),
                      if (_attachments.isNotEmpty) const SizedBox(height: 12),
                      for (final file in _attachments)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: _DeliveryAttachmentTile(
                            file: file,
                            onRemove: _submitting ? null : () => _remove(file.id),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(
                  _error!,
                  key: const Key('delivery-error'),
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: AppColors.error, fontWeight: FontWeight.w600),
                  textAlign: TextAlign.start,
                ),
              ],
              if (_submitting) ...[
                const SizedBox(height: 12),
                // Indeterminate once every byte is sent: the server is still storing the files.
                LinearProgressIndicator(value: progress != null && progress < 1 ? progress : null),
              ],
              const SizedBox(height: 12),
              OhButton(
                label: tr('إرسال التسليم'),
                isLoading: _submitting,
                onPressed: _attachments.isEmpty ? null : _submit,
              ),
              const SizedBox(height: 8),
              OhButton(
                label: tr('إلغاء'),
                outlined: true,
                onPressed: _submitting ? null : () => Navigator.of(context).pop(),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DeliveryAttachmentTile extends StatelessWidget {
  const _DeliveryAttachmentTile({
    required this.file,
    required this.onRemove,
  });

  final SelectedOrderAttachment file;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.iconChipBg,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppColors.cardBorder),
      ),
      child: Row(
        children: [
          const Icon(Icons.insert_drive_file_outlined, color: AppColors.primary, size: 22),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  file.name,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontWeight: FontWeight.w600, color: AppColors.textInk),
                  textAlign: TextAlign.start,
                ),
                const SizedBox(height: 2),
                Text(
                  formatAttachmentSize(file.size),
                  style: const TextStyle(color: AppColors.textMuted, fontSize: 12),
                  textAlign: TextAlign.start,
                ),
              ],
            ),
          ),
          IconButton(
            tooltip: tr('إزالة'),
            onPressed: onRemove,
            icon: const Icon(Icons.close, color: AppColors.textMuted),
          ),
        ],
      ),
    );
  }
}
