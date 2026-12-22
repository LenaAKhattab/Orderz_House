import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/dio_provider.dart';

final superAdminApiProvider = Provider<SuperAdminApi>((ref) {
  return SuperAdminApi(ref.watch(dioProvider));
});

/// Super Admin Phase 1A reads + Phase 1B/1C-A/1C-B safe writes.
/// No disk cache. No pricing, payout, ledger, reject-application, or auto-assign.
class SuperAdminApi {
  SuperAdminApi(this._dio);

  final Dio _dio;

  Future<dynamic> fetchHomeFast() async {
    final response = await _dio.get<dynamic>('/superadmin/dashboard/home-fast');
    return response.data;
  }

  Future<dynamic> fetchActivationQueue({int page = 1, int limit = 20}) async {
    final response = await _dio.get<dynamic>(
      '/admin/subscriptions/activation-queue',
      queryParameters: {'page': page, 'limit': limit},
    );
    return response.data;
  }

  Future<dynamic> fetchPendingClaims() async {
    final response = await _dio.get<dynamic>(
      '/super-admin/financial-claims',
      queryParameters: {'status': 'pending'},
    );
    return response.data;
  }

  Future<dynamic> fetchPantryRequests() async {
    final response = await _dio.get<dynamic>('/admin/pantry/requests');
    return response.data;
  }

  Future<dynamic> fetchPantryDeliveries({String? status = 'submitted'}) async {
    final response = await _dio.get<dynamic>(
      '/admin/pantry/deliveries',
      queryParameters: {
        'status': ?status,
      },
    );
    return response.data;
  }

  Future<dynamic> fetchPantryRequestDetail(String requestId) async {
    final response = await _dio.get<dynamic>('/admin/pantry/requests/$requestId');
    return response.data;
  }

  Future<void> acceptPantryBid({
    required String requestId,
    required String bidId,
    String? overrideReason,
  }) async {
    final reason = overrideReason?.trim();
    await _dio.post<dynamic>(
      '/admin/pantry/requests/$requestId/bids/$bidId/accept',
      data: {
        if (reason != null && reason.isNotEmpty) 'overrideReason': reason,
      },
    );
  }

  Future<void> rejectPantryBid({
    required String requestId,
    required String bidId,
  }) async {
    await _dio.post<dynamic>('/admin/pantry/requests/$requestId/bids/$bidId/reject');
  }

  Future<void> approvePantryDelivery(String deliveryId) async {
    await _dio.post<dynamic>('/admin/pantry/deliveries/$deliveryId/approve', data: <String, dynamic>{});
  }

  Future<void> requestPantryDeliveryRevision({
    required String deliveryId,
    required String feedback,
  }) async {
    await _dio.post<dynamic>(
      '/admin/pantry/deliveries/$deliveryId/request-revision',
      data: {'feedback': feedback.trim()},
    );
  }

  Future<dynamic> fetchMarketplaceArticles({int limit = 50, int offset = 0}) async {
    final response = await _dio.get<dynamic>(
      '/super-admin/marketplace-articles',
      queryParameters: {'limit': limit, 'offset': offset, 'includeFake': 'true'},
    );
    return response.data;
  }

  Future<dynamic> fetchMarketplaceArticle(String articleId) async {
    final response = await _dio.get<dynamic>('/super-admin/marketplace-articles/$articleId');
    return response.data;
  }

  Future<dynamic> fetchArticleApplications(String articleId) async {
    final response = await _dio.get<dynamic>(
      '/super-admin/marketplace-articles/$articleId/applications',
    );
    return response.data;
  }

  /// Web: `POST /api/super-admin/article-applications/:applicationId/select`.
  Future<void> selectArticleApplication({
    required String applicationId,
    String? overrideReason,
  }) async {
    final reason = overrideReason?.trim();
    await _dio.post<dynamic>(
      '/super-admin/article-applications/$applicationId/select',
      data: {
        if (reason != null && reason.isNotEmpty) 'overrideReason': reason,
      },
    );
  }

  /// Web: `POST /api/super-admin/marketplace-articles/:articleId/relist-bid-collection`.
  Future<void> relistArticleBidCollection(String articleId) async {
    await _dio.post<dynamic>(
      '/super-admin/marketplace-articles/$articleId/relist-bid-collection',
      data: <String, dynamic>{},
    );
  }

  /// Web: `PATCH /api/admin/subscriptions/:id/company-activate`.
  Future<void> approveCompanyActivation(
    String subscriptionId, {
    String? overrideReason,
  }) async {
    final reason = overrideReason?.trim();
    await _dio.patch<dynamic>(
      '/admin/subscriptions/$subscriptionId/company-activate',
      data: {
        if (reason != null && reason.isNotEmpty) 'overrideReason': reason,
      },
    );
  }

  Future<dynamic> fetchKycActivationRequests({
    String? status = 'pending_review',
    int page = 1,
    int limit = 20,
    String? search,
    String? sort,
  }) async {
    final q = search?.trim();
    final response = await _dio.get<dynamic>(
      '/super-admin/freelancer-activation-requests',
      queryParameters: {
        if (status != null && status.isNotEmpty) 'status': status,
        if (q != null && q.isNotEmpty) 'search': q,
        if (sort != null && sort.isNotEmpty) 'sort': sort,
        'page': page,
        'limit': limit,
      },
    );
    return response.data;
  }

  Future<dynamic> fetchKycActivationRequestDetail(String requestId) async {
    final response = await _dio.get<dynamic>(
      '/super-admin/freelancer-activation-requests/$requestId',
    );
    return response.data;
  }

  Future<void> approveKycActivationRequest(String requestId, {String? adminNotes}) async {
    final note = adminNotes?.trim();
    await _dio.post<dynamic>(
      '/super-admin/freelancer-activation-requests/$requestId/approve',
      data: {if (note != null && note.isNotEmpty) 'adminNotes': note},
    );
  }

  /// Invalidates the current approval and asks the freelancer to recapture [sides].
  Future<dynamic> requestIdentityRecapture(
    String requestId, {
    required String sides,
    required String reasonCode,
    String? notes,
  }) async {
    final note = notes?.trim();
    final response = await _dio.post<dynamic>(
      '/super-admin/freelancer-activation-requests/$requestId/recapture',
      data: {
        'sides': sides,
        'reasonCode': reasonCode,
        if (note != null && note.isNotEmpty) 'notes': note,
        'confirm': true,
        'channel': 'android',
      },
    );
    return response.data;
  }

  /// Audit-only: records that staff opened the native print dialog. No document content is sent.
  Future<void> recordKycPrintInitiated(String requestId) async {
    await _dio.post<dynamic>(
      '/super-admin/freelancer-activation-requests/$requestId/print-audit',
      data: const {'channel': 'android'},
    );
  }

  /// Approved identities archive: counts for the bulk export confirmation.
  Future<ApprovedIdentityExportSummary> fetchApprovedIdentityExportSummary() async {
    final response = await _dio.get<dynamic>(
      '/super-admin/freelancer-activation-requests/approved-export/summary',
    );
    final data = (response.data is Map ? response.data['data'] : null) ?? const {};
    return ApprovedIdentityExportSummary.fromJson(Map<String, dynamic>.from(data as Map));
  }

  /// Password re-authentication → single-use, 5-minute download ticket.
  Future<String> createApprovedIdentityExportTicket(String password) async {
    final response = await _dio.post<dynamic>(
      '/super-admin/freelancer-activation-requests/approved-export/tickets',
      data: {'password': password, 'channel': 'android'},
    );
    final data = response.data is Map ? response.data['data'] : null;
    final token = data is Map ? data['token']?.toString() : null;
    if (token == null || token.isEmpty) throw StateError('missing ticket');
    return token;
  }

  /// Streams the ZIP into an app-private file (no identity bytes held in memory).
  Future<void> downloadApprovedIdentityExport({
    required String token,
    required String savePath,
    void Function(int received, int total)? onReceiveProgress,
  }) async {
    await _dio.download(
      '/super-admin/freelancer-activation-requests/approved-export/download/${Uri.encodeComponent(token)}',
      savePath,
      onReceiveProgress: onReceiveProgress,
      options: Options(receiveTimeout: const Duration(minutes: 15)),
    );
  }

  Future<Map<String, dynamic>> fetchApprovedIdentityExportProgress() async {
    final response = await _dio.get<dynamic>(
      '/super-admin/freelancer-activation-requests/approved-export/progress',
    );
    final data = response.data is Map ? response.data['data'] : null;
    return data is Map ? Map<String, dynamic>.from(data) : const {};
  }

  /// Combined front/back A4 JPG of one approved request (authenticated, in memory).
  Future<List<int>> fetchApprovedIdentityImageBytes(String requestId) async {
    final response = await _dio.get<List<int>>(
      '/super-admin/freelancer-activation-requests/$requestId/combined-image',
      queryParameters: const {'channel': 'android'},
      options: Options(responseType: ResponseType.bytes, receiveTimeout: const Duration(seconds: 90)),
    );
    return response.data ?? const [];
  }

  Future<void> rejectKycActivationRequest({
    required String requestId,
    required String rejectionReason,
    String? adminNotes,
  }) async {
    final note = adminNotes?.trim();
    await _dio.post<dynamic>(
      '/super-admin/freelancer-activation-requests/$requestId/reject',
      data: {
        'rejectionReason': rejectionReason.trim(),
        if (note != null && note.isNotEmpty) 'adminNotes': note,
      },
    );
  }

  /// Authenticated binary fetch — never expose public URLs.
  Future<List<int>> fetchKycActivationFileBytes({
    required String requestId,
    required String side,
  }) async {
    final response = await _dio.get<List<int>>(
      '/super-admin/freelancer-activation-requests/$requestId/files/$side',
      queryParameters: {'disposition': 'inline'},
      options: Options(responseType: ResponseType.bytes),
    );
    return response.data ?? const [];
  }

  /// Web: `PATCH /api/super-admin/financial-claims/:id/status`.
  /// Body is `status` + optional `adminNote` only.
  Future<void> updateFinancialClaimStatus({
    required String claimId,
    required String status,
    String? adminNote,
  }) async {
    final note = adminNote?.trim();
    await _dio.patch<dynamic>(
      '/super-admin/financial-claims/$claimId/status',
      data: {
        'status': status,
        if (note != null && note.isNotEmpty) 'adminNote': note,
      },
    );
  }

  Future<dynamic> searchFreelancers({String? q, int limit = 50}) async {
    final response = await _dio.get<dynamic>(
      '/admin/freelancers',
      queryParameters: {
        if (q != null && q.trim().isNotEmpty) 'q': q.trim(),
        'limit': limit.clamp(1, 100),
      },
    );
    return response.data;
  }

  /// UCC 3.0 (Super Admin only): full user workspace payload — profile, executive status,
  /// legacy record and resolved restriction state. Heavy history is fetched per section.
  Future<dynamic> fetchUserWorkspace(String userId) async {
    final response = await _dio.get<dynamic>('/super-admin/users/$userId');
    return response.data;
  }

  /// UCC 3.0 (Super Admin only): one lazily loaded, server-paginated workspace section.
  Future<dynamic> fetchUserWorkspaceSection(
    String userId,
    String section, {
    int page = 1,
    int pageSize = 10,
    String? scope,
  }) async {
    final response = await _dio.get<dynamic>(
      '/super-admin/users/$userId/workspace/$section',
      queryParameters: {'page': page, 'pageSize': pageSize, 'scope': ?scope},
    );
    return response.data;
  }

  /// Staff user operations (admin + super_admin): search by name, email, phone or account ID.
  Future<dynamic> searchUserOps({String? q, int limit = 30}) async {
    final response = await _dio.get<dynamic>(
      '/admin/user-ops/users',
      queryParameters: {if (q != null && q.trim().isNotEmpty) 'q': q.trim(), 'limit': limit.clamp(1, 50)},
    );
    return response.data;
  }

  Future<dynamic> fetchUserOpsDetail(String userId) async {
    final response = await _dio.get<dynamic>('/admin/user-ops/users/$userId');
    return response.data;
  }

  /// Canonical assign/change plan with a mandatory, audited reason.
  Future<dynamic> changeUserPlan({required String userId, required String planId, required String reason}) async {
    final response = await _dio.post<dynamic>(
      '/admin/user-ops/users/$userId/plan',
      data: {'planId': int.parse(planId), 'reason': reason.trim()},
    );
    return response.data;
  }

  /// Identity-gated account activation (company approval) with a mandatory, audited reason.
  Future<dynamic> activateUserAccount({required String userId, required String reason}) async {
    final response = await _dio.post<dynamic>(
      '/admin/user-ops/users/$userId/activate',
      data: {'reason': reason.trim()},
    );
    return response.data;
  }

  Future<dynamic> fetchFreelancerSubscription(String freelancerUserId) async {
    final response = await _dio.get<dynamic>('/admin/freelancers/$freelancerUserId/subscription');
    return response.data;
  }

  Future<dynamic> fetchFreelancerEligibility(String freelancerUserId) async {
    final response = await _dio.get<dynamic>('/admin/freelancers/$freelancerUserId/eligibility');
    return response.data;
  }

  Future<dynamic> fetchAssignablePlans() async {
    final response = await _dio.get<dynamic>('/admin/subscriptions/assignable-plans');
    return response.data;
  }

  Future<void> assignSubscriptionPlan({
    required String freelancerUserId,
    required String planId,
    String? notes,
  }) async {
    final note = notes?.trim();
    await _dio.post<dynamic>(
      '/admin/subscriptions/assign',
      data: {
        'freelancerUserId': int.parse(freelancerUserId),
        'planId': int.parse(planId),
        if (note != null && note.isNotEmpty) 'notes': note,
      },
    );
  }

  Future<dynamic> fetchSuperAdminFeedback({String? status, int limit = 50, int offset = 0}) async {
    final response = await _dio.get<dynamic>(
      '/super-admin/feedback',
      queryParameters: {
        if (status != null && status.isNotEmpty) 'status': status,
        'limit': limit.clamp(1, 100),
        'offset': offset.clamp(0, 10000),
      },
    );
    return response.data;
  }

  Future<dynamic> fetchSuperAdminFeedbackDetail(String feedbackId) async {
    final response = await _dio.get<dynamic>('/super-admin/feedback/$feedbackId');
    return response.data;
  }

  Future<void> updateSuperAdminFeedbackStatus({
    required String feedbackId,
    required String status,
    String? adminNote,
  }) async {
    final note = adminNote?.trim();
    await _dio.patch<dynamic>(
      '/super-admin/feedback/$feedbackId',
      data: {
        'status': status,
        if (note != null && note.isNotEmpty) 'adminNote': note,
      },
    );
  }

  Future<void> rejectArticleApplication(String applicationId) async {
    await _dio.post<dynamic>('/super-admin/article-applications/$applicationId/reject');
  }

  Future<void> requestArticleApplicationRevision({
    required String applicationId,
    required String reviewerNotes,
  }) async {
    await _dio.post<dynamic>(
      '/super-admin/article-applications/$applicationId/request-revision',
      data: {'reviewerNotes': reviewerNotes.trim()},
    );
  }

  Future<void> finalizeArticleApplicationApproval(String applicationId) async {
    await _dio.post<dynamic>(
      '/super-admin/article-applications/$applicationId/finalize-approval',
    );
  }
}

class SuperAdminEndpointUnavailable implements Exception {
  SuperAdminEndpointUnavailable(this.message);
  final String message;

  @override
  String toString() => message;
}


class ApprovedIdentityExportSummary {
  const ApprovedIdentityExportSummary({required this.total, required this.exportable, required this.missingSides});

  factory ApprovedIdentityExportSummary.fromJson(Map<String, dynamic> json) {
    int n(Object? v) => v is num ? v.toInt() : int.tryParse('${v ?? ''}') ?? 0;
    return ApprovedIdentityExportSummary(
      total: n(json['total']),
      exportable: n(json['exportable']),
      missingSides: n(json['missingSides']),
    );
  }

  final int total;
  final int exportable;
  final int missingSides;
}
