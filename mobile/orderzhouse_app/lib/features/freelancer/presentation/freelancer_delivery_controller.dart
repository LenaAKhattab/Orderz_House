import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/api_error_message.dart';
import '../../client_orders/data/order_attachment_limits.dart';
import '../../client_orders/data/order_attachment_models.dart';
import '../data/freelancer_delivery_repository.dart';
import '../data/freelancer_my_order_models.dart';
import '../../../core/i18n/i18n.dart';

class FreelancerDeliveryState {
  const FreelancerDeliveryState({
    this.isSubmitting = false,
    this.error,
    this.uploadProgress,
  });

  final bool isSubmitting;
  final String? error;

  /// Upload fraction (0–1) while files are being sent; null when idle or unknown.
  final double? uploadProgress;

  FreelancerDeliveryState copyWith({
    bool? isSubmitting,
    String? error,
    double? uploadProgress,
    bool clearError = false,
  }) {
    return FreelancerDeliveryState(
      isSubmitting: isSubmitting ?? this.isSubmitting,
      error: clearError ? null : (error ?? this.error),
      uploadProgress: uploadProgress,
    );
  }
}

class FreelancerDeliveryController extends AutoDisposeFamilyNotifier<FreelancerDeliveryState, String> {
  @override
  FreelancerDeliveryState build(String orderId) => const FreelancerDeliveryState();

  Future<FreelancerMyOrder?> submitDelivery(List<SelectedOrderAttachment> attachments) async {
    if (state.isSubmitting) return null;

    final validation = validateDeliveryAttachments(attachments.map((f) => f.draft).toList());
    if (!validation.isValid) {
      state = state.copyWith(error: validation.message);
      throw StateError(validation.message ?? deliveryAttachmentRequiredMessageAr);
    }

    state = state.copyWith(isSubmitting: true, clearError: true);
    try {
      final updated = await ref.read(freelancerDeliveryRepositoryProvider).submitDelivery(
            arg,
            attachments,
            onSendProgress: (sent, total) {
              if (!state.isSubmitting || total <= 0) return;
              state = state.copyWith(uploadProgress: (sent / total).clamp(0.0, 1.0));
            },
          );
      state = state.copyWith(isSubmitting: false);
      return updated;
    } catch (e) {
      state = state.copyWith(
        isSubmitting: false,
        error: apiErrorMessage(e, fallback: tr('تعذر إرسال التسليم.')),
      );
      rethrow;
    }
  }
}

final freelancerDeliveryControllerProvider = NotifierProvider.autoDispose
    .family<FreelancerDeliveryController, FreelancerDeliveryState, String>(
  FreelancerDeliveryController.new,
);
