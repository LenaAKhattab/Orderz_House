import '../../../core/network/json_helpers.dart';
import '../../../core/i18n/i18n.dart';

String get superAdminActivationApproveSuccessAr => tr('تم اعتماد الطلب بنجاح.');
String get superAdminActivationRejectSuccessAr => tr('تم رفض الطلب بنجاح.');
String get superAdminActivationConfirmApproveTitleAr => tr('تأكيد الاعتماد');
String get superAdminActivationConfirmApproveBodyAr => tr('هل أنت متأكد من اعتماد هذا الطلب؟');
String get superAdminActivationRejectTitleAr => tr('رفض الطلب');
String get superAdminActivationRejectReasonLabelAr => tr('سبب الرفض');
String get superAdminActivationRejectReasonRequiredAr => tr('يرجى كتابة سبب الرفض.');
String get superAdminActivationRejectButtonAr => tr('رفض الطلب');
String get superAdminActivationRejectSubmitAr => tr('إرسال سبب الرفض');
String get superAdminActivationAdminNotesLabelAr => tr('ملاحظات داخلية (اختياري)');
String get superAdminActivationKycSectionAr => tr('طلبات مراجعة الهوية');
String get superAdminActivationSubscriptionSectionAr => tr('تفعيل اشتراك');
String get superAdminActivationNoDocumentsAr => tr('لا توجد وثائق مرفقة');
String get superAdminActivationDocumentsAvailableAr => tr('الوثائق متاحة للمعاينة');
String get superAdminActivationOverrideReasonLabelAr => tr('سبب تجاوز مراجعة الهوية');
String get superAdminActivationOverrideHelperAr => tr('التفعيل المباشر يتطلب موافقة KYC أو تجاوز موثّق من مدير أعلى.');
String get superAdminActivationOverrideRequiredAr => tr('سبب التجاوز مطلوب.');
String get superAdminActivationRefreshLabelAr => tr('تحديث');
String get superAdminActivationDetailTitleAr => tr('تفاصيل طلب التفعيل');
String get superAdminActivationIdFrontLabelAr => tr('صورة الهوية الأمامية');
String get superAdminActivationIdBackLabelAr => tr('صورة الهوية الخلفية');
String get superAdminActivationImageLoadFailedAr => tr('تعذر تحميل الصورة.');

String kycStatusLabelAr(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'pending_review':
      return tr('قيد المراجعة');
    case 'approved':
      return tr('مقبول');
    case 'rejected':
      return tr('مرفوض');
    case 'draft':
      return tr('مسودة');
    case 'cancelled':
      return tr('ملغى');
    case 'recapture_required':
      return tr('بانتظار إعادة التصوير');
    case 'invalidated':
      return tr('اعتماد سابق مُستبدل');
    default:
      return status?.trim().isNotEmpty == true ? status!.trim() : '—';
  }
}

class SuperAdminKycActivationItem {
  const SuperAdminKycActivationItem({
    required this.id,
    required this.freelancerUserId,
    this.status,
    this.freelancerName,
    this.freelancerEmail,
    this.submittedAt,
    this.reviewedAt,
    this.rejectionReason,
    this.hasFrontImage = false,
    this.hasBackImage = false,
    this.resubmissionCount = 0,
    this.freelancerAccountId,
    this.reviewerName,
    this.invalidatedAt,
    this.recaptureOpen = false,
  });

  final String id;
  final String freelancerUserId;
  final String? status;
  final String? freelancerName;
  final String? freelancerEmail;
  final String? submittedAt;
  final String? reviewedAt;
  final String? rejectionReason;
  final bool hasFrontImage;
  final bool hasBackImage;
  final int resubmissionCount;
  final String? freelancerAccountId;
  final String? reviewerName;
  final String? invalidatedAt;
  final bool recaptureOpen;

  bool get isPendingReview => (status ?? '').trim().toLowerCase() == 'pending_review';

  /// Status shown to staff: an invalidated approval is never presented as approved.
  String? get effectiveStatus => kycEffectiveStatus(status, invalidatedAt, recaptureOpen);
  bool get isExportable => effectiveStatus == 'approved';

  factory SuperAdminKycActivationItem.fromJson(Map<String, dynamic> json) {
    return SuperAdminKycActivationItem(
      id: readString(json, 'id', 'id'),
      freelancerUserId: readString(json, 'freelancerUserId', 'freelancer_user_id'),
      status: _nullIfEmpty(readString(json, 'status', 'status')),
      freelancerName: _nullIfEmpty(readString(json, 'freelancerName', 'freelancer_name')),
      freelancerEmail: _nullIfEmpty(readString(json, 'freelancerEmail', 'freelancer_email')),
      submittedAt: _nullIfEmpty(readString(json, 'submittedAt', 'submitted_at')),
      reviewedAt: _nullIfEmpty(readString(json, 'reviewedAt', 'reviewed_at')),
      rejectionReason: _nullIfEmpty(readString(json, 'rejectionReason', 'rejection_reason')),
      hasFrontImage: json['hasFrontImage'] == true || json['has_front_image'] == true,
      hasBackImage: json['hasBackImage'] == true || json['has_back_image'] == true,
      resubmissionCount: readInt(json, 'resubmissionCount', 'resubmission_count') ?? 0,
      freelancerAccountId: _nullIfEmpty(readString(json, 'freelancerAccountId', 'freelancer_account_id')),
      reviewerName: _nullIfEmpty(readString(json, 'reviewerName', 'reviewer_name')),
      invalidatedAt: _nullIfEmpty(readString(json, 'invalidatedAt', 'invalidated_at')),
      recaptureOpen: json['recaptureOpen'] == true || json['recapture_open'] == true,
    );
  }
}

/// Earlier submission of the same freelancer (metadata only, as retained by the server).
class SuperAdminKycHistoryEntry {
  const SuperAdminKycHistoryEntry({
    required this.id,
    this.status,
    this.submittedAt,
    this.reviewedAt,
    this.rejectionReason,
    this.reviewerName,
    this.invalidatedAt,
    this.recaptureOpen = false,
  });

  final String id;
  final String? status;
  final String? submittedAt;
  final String? reviewedAt;
  final String? rejectionReason;
  final String? reviewerName;
  final String? invalidatedAt;
  final bool recaptureOpen;

  String? get effectiveStatus => kycEffectiveStatus(status, invalidatedAt, recaptureOpen);

  factory SuperAdminKycHistoryEntry.fromJson(Map<String, dynamic> json) {
    return SuperAdminKycHistoryEntry(
      id: readString(json, 'id', 'id'),
      status: _nullIfEmpty(readString(json, 'status', 'status')),
      submittedAt: _nullIfEmpty(readString(json, 'submittedAt', 'submitted_at')),
      reviewedAt: _nullIfEmpty(readString(json, 'reviewedAt', 'reviewed_at')),
      rejectionReason: _nullIfEmpty(readString(json, 'rejectionReason', 'rejection_reason')),
      reviewerName: _nullIfEmpty(readString(json, 'reviewerName', 'reviewer_name')),
      invalidatedAt: _nullIfEmpty(readString(json, 'invalidatedAt', 'invalidated_at')),
      recaptureOpen: json['recaptureOpen'] == true,
    );
  }
}

class SuperAdminKycActivationDetail {
  const SuperAdminKycActivationDetail({
    required this.request,
    this.freelancer,
    this.hasFrontFile = false,
    this.hasBackFile = false,
    this.history = const [],
    this.nextPendingId,
    this.openRecapture,
    this.recaptures = const [],
  });

  final SuperAdminKycActivationRequest request;
  final SuperAdminKycFreelancerInfo? freelancer;
  final bool hasFrontFile;
  final bool hasBackFile;
  final List<SuperAdminKycHistoryEntry> history;
  final String? nextPendingId;
  final SuperAdminKycRecapture? openRecapture;
  final List<SuperAdminKycRecapture> recaptures;

  bool get hasBothSides =>
      (hasFrontFile || request.hasFrontImage) && (hasBackFile || request.hasBackImage);

  factory SuperAdminKycActivationDetail.fromJson(Map<String, dynamic> json) {
    final requestRaw = json['request'];
    final freelancerRaw = json['freelancer'];
    final filesRaw = json['files'];
    Map<String, dynamic>? files;
    if (filesRaw is Map) files = Map<String, dynamic>.from(filesRaw);

    return SuperAdminKycActivationDetail(
      request: SuperAdminKycActivationRequest.fromJson(
        requestRaw is Map ? Map<String, dynamic>.from(requestRaw) : const {},
      ),
      freelancer: freelancerRaw is Map
          ? SuperAdminKycFreelancerInfo.fromJson(Map<String, dynamic>.from(freelancerRaw))
          : null,
      hasFrontFile: files?['front'] != null,
      hasBackFile: files?['back'] != null,
      history: (json['history'] is List)
          ? (json['history'] as List)
              .whereType<Map>()
              .map((e) => SuperAdminKycHistoryEntry.fromJson(Map<String, dynamic>.from(e)))
              .toList()
          : const [],
      nextPendingId: _nullIfEmpty(readString(json, 'nextPendingId', 'next_pending_id')),
      openRecapture: json['openRecapture'] is Map
          ? SuperAdminKycRecapture.fromJson(Map<String, dynamic>.from(json['openRecapture'] as Map))
          : null,
      recaptures: (json['recaptures'] is List)
          ? (json['recaptures'] as List)
              .whereType<Map>()
              .map((e) => SuperAdminKycRecapture.fromJson(Map<String, dynamic>.from(e)))
              .toList()
          : const [],
    );
  }
}

class SuperAdminKycActivationRequest {
  const SuperAdminKycActivationRequest({
    required this.id,
    required this.freelancerUserId,
    this.status,
    this.termsAcceptedAt,
    this.termsVersion,
    this.submittedAt,
    this.reviewedAt,
    this.rejectionReason,
    this.adminNotes,
    this.hasFrontImage = false,
    this.hasBackImage = false,
    this.resubmissionCount = 0,
    this.reviewerName,
    this.invalidatedAt,
    this.recaptureOpen = false,
    this.canRequestRecapture = false,
    this.recaptureRequestId,
    this.frontReusedFromRequestId,
    this.backReusedFromRequestId,
  });

  final String id;
  final String freelancerUserId;
  final String? status;
  final String? termsAcceptedAt;
  final String? termsVersion;
  final String? submittedAt;
  final String? reviewedAt;
  final String? rejectionReason;
  final String? adminNotes;
  final bool hasFrontImage;
  final bool hasBackImage;
  final int resubmissionCount;
  final String? reviewerName;
  final String? invalidatedAt;
  final bool recaptureOpen;
  final bool canRequestRecapture;
  final String? recaptureRequestId;
  final String? frontReusedFromRequestId;
  final String? backReusedFromRequestId;

  bool get isPendingReview => (status ?? '').trim().toLowerCase() == 'pending_review';
  String? get effectiveStatus => kycEffectiveStatus(status, invalidatedAt, recaptureOpen);
  bool get isExportable => effectiveStatus == 'approved';

  factory SuperAdminKycActivationRequest.fromJson(Map<String, dynamic> json) {
    return SuperAdminKycActivationRequest(
      id: readString(json, 'id', 'id'),
      freelancerUserId: readString(json, 'freelancerUserId', 'freelancer_user_id'),
      status: _nullIfEmpty(readString(json, 'status', 'status')),
      termsAcceptedAt: _nullIfEmpty(readString(json, 'termsAcceptedAt', 'terms_accepted_at')),
      termsVersion: _nullIfEmpty(readString(json, 'termsVersion', 'terms_version')),
      submittedAt: _nullIfEmpty(readString(json, 'submittedAt', 'submitted_at')),
      reviewedAt: _nullIfEmpty(readString(json, 'reviewedAt', 'reviewed_at')),
      rejectionReason: _nullIfEmpty(readString(json, 'rejectionReason', 'rejection_reason')),
      adminNotes: _nullIfEmpty(readString(json, 'adminNotes', 'admin_notes')),
      hasFrontImage: json['hasFrontImage'] == true || json['has_front_image'] == true,
      hasBackImage: json['hasBackImage'] == true || json['has_back_image'] == true,
      resubmissionCount: readInt(json, 'resubmissionCount', 'resubmission_count') ?? 0,
      reviewerName: _nullIfEmpty(readString(json, 'reviewerName', 'reviewer_name')),
      invalidatedAt: _nullIfEmpty(readString(json, 'invalidatedAt', 'invalidated_at')),
      recaptureOpen: json['recaptureOpen'] == true,
      canRequestRecapture: json['canRequestRecapture'] == true,
      recaptureRequestId: _nullIfEmpty(readString(json, 'recaptureRequestId', 'recapture_request_id')),
      frontReusedFromRequestId:
          _nullIfEmpty(readString(json, 'frontReusedFromRequestId', 'front_reused_from_request_id')),
      backReusedFromRequestId:
          _nullIfEmpty(readString(json, 'backReusedFromRequestId', 'back_reused_from_request_id')),
    );
  }
}

/// Recapture requested by staff for a previously approved identity.
class SuperAdminKycRecapture {
  const SuperAdminKycRecapture({
    required this.id,
    this.sides = 'both',
    this.reasonCode,
    this.notes,
    this.status,
    this.requestedByName,
    this.createdAt,
    this.completedAt,
    this.sourceRequestId,
    this.submittedRequestId,
  });

  final String id;
  final String sides;
  final String? reasonCode;
  final String? notes;
  final String? status;
  final String? requestedByName;
  final String? createdAt;
  final String? completedAt;
  final String? sourceRequestId;
  final String? submittedRequestId;

  bool get isOpen => (status ?? '') == 'open';

  factory SuperAdminKycRecapture.fromJson(Map<String, dynamic> json) {
    return SuperAdminKycRecapture(
      id: readString(json, 'id', 'id'),
      sides: _nullIfEmpty(readString(json, 'sides', 'requested_sides')) ?? 'both',
      reasonCode: _nullIfEmpty(readString(json, 'reasonCode', 'reason_code')),
      notes: _nullIfEmpty(readString(json, 'notes', 'notes')),
      status: _nullIfEmpty(readString(json, 'status', 'status')),
      requestedByName: _nullIfEmpty(readString(json, 'requestedByName', 'actor_name')),
      createdAt: _nullIfEmpty(readString(json, 'createdAt', 'created_at')),
      completedAt: _nullIfEmpty(readString(json, 'completedAt', 'completed_at')),
      sourceRequestId: _nullIfEmpty(readString(json, 'sourceRequestId', 'source_request_id')),
      submittedRequestId: _nullIfEmpty(readString(json, 'submittedRequestId', 'submitted_request_id')),
    );
  }
}

/// Mirrors the Web center: invalidated approvals are shown as awaiting recapture (or superseded).
String? kycEffectiveStatus(String? status, String? invalidatedAt, bool recaptureOpen) {
  final s = (status ?? '').trim().toLowerCase();
  if (s == 'approved' && (invalidatedAt ?? '').isNotEmpty) {
    return recaptureOpen ? 'recapture_required' : 'invalidated';
  }
  return status;
}

const identityRecaptureSides = <String>['front', 'back', 'both'];
const identityRecaptureReasons = <String>[
  'blurry',
  'cropped',
  'glare',
  'incorrect_document',
  'approved_by_mistake',
  'expired',
  'other',
];

String identityRecaptureSideLabel(String side) {
  switch (side) {
    case 'front':
      return tr('الوجه الأمامي فقط');
    case 'back':
      return tr('الوجه الخلفي فقط');
    default:
      return tr('الوجهان معًا');
  }
}

String identityRecaptureReasonLabel(String? code) {
  switch (code) {
    case 'blurry':
      return tr('الصورة غير واضحة');
    case 'cropped':
      return tr('الوثيقة مقصوصة أو غير كاملة');
    case 'glare':
      return tr('انعكاس ضوء يخفي البيانات');
    case 'incorrect_document':
      return tr('وثيقة غير صحيحة');
    case 'approved_by_mistake':
      return tr('اعتُمدت بالخطأ');
    case 'expired':
      return tr('الوثيقة منتهية الصلاحية');
    case 'other':
      return tr('سبب آخر');
    default:
      return code ?? '—';
  }
}

/// Returns an error message, or null when the recapture form is valid.
String? validateIdentityRecaptureInput({
  required String? sides,
  required String? reasonCode,
  required String notes,
  required bool acknowledged,
}) {
  if (sides == null || !identityRecaptureSides.contains(sides)) return tr('اختر الوجه المطلوب إعادة تصويره.');
  if (reasonCode == null || !identityRecaptureReasons.contains(reasonCode)) return tr('اختر سبب إعادة التصوير.');
  if (reasonCode == 'other' && notes.trim().isEmpty) return tr('اكتب توضيحًا عند اختيار «سبب آخر».');
  if (!acknowledged) return tr('يرجى تأكيد فهم نتائج هذا الإجراء.');
  return null;
}

class SuperAdminKycFreelancerInfo {
  const SuperAdminKycFreelancerInfo({
    required this.id,
    this.email,
    this.name,
    this.phone,
    this.accountId,
    this.isActive = true,
    this.planTitle,
  });

  final String id;
  final String? email;
  final String? name;
  final String? phone;
  final String? accountId;
  final bool isActive;
  final String? planTitle;

  factory SuperAdminKycFreelancerInfo.fromJson(Map<String, dynamic> json) {
    final plan = json['plan'];
    return SuperAdminKycFreelancerInfo(
      id: readString(json, 'id', 'id'),
      email: _nullIfEmpty(readString(json, 'email', 'email')),
      name: _nullIfEmpty(readString(json, 'name', 'name')),
      phone: _nullIfEmpty(readString(json, 'phone', 'phone')),
      accountId: _nullIfEmpty(readString(json, 'accountId', 'account_id')),
      isActive: json['isActive'] != false && json['is_active'] != false,
      planTitle: plan is Map ? _nullIfEmpty(plan['title']?.toString()) : null,
    );
  }
}

SuperAdminKycActivationDetail parseKycActivationDetail(dynamic body) {
  final data = _unwrapData(body);
  if (data == null) {
    return SuperAdminKycActivationDetail(
      request: SuperAdminKycActivationRequest.fromJson(const {}),
    );
  }
  return SuperAdminKycActivationDetail.fromJson(data);
}

class SuperAdminKycListResult {
  const SuperAdminKycListResult({
    required this.schemaReady,
    required this.items,
    this.total = 0,
    this.counts = const SuperAdminKycCounts(),
  });

  final bool schemaReady;
  final List<SuperAdminKycActivationItem> items;
  final int total;
  final SuperAdminKycCounts counts;
}

/// Real per-status counters from the server (unfiltered inventory).
class SuperAdminKycCounts {
  const SuperAdminKycCounts({
    this.pending = 0,
    this.approved = 0,
    this.rejected = 0,
    this.recaptureRequired = 0,
    this.all = 0,
  });

  final int pending;
  final int recaptureRequired;
  final int approved;
  final int rejected;
  final int all;

  int forSection(String section) {
    switch (section) {
      case 'approved':
        return approved;
      case 'rejected':
        return rejected;
      case 'recapture_required':
        return recaptureRequired;
      case 'all':
        return all;
      default:
        return pending;
    }
  }

  factory SuperAdminKycCounts.fromJson(Map<String, dynamic> json) {
    int n(String k) => readInt(json, k, k) ?? 0;
    return SuperAdminKycCounts(
      pending: n('pending_review'),
      approved: n('approved'),
      rejected: n('rejected'),
      recaptureRequired: n('recapture_required'),
      all: n('all'),
    );
  }
}

/// Identity queue screen state — KYC only (does not wait for subscription API).
class SuperAdminIdentityQueueSnapshot {
  const SuperAdminIdentityQueueSnapshot({
    required this.items,
    this.schemaReady = true,
    this.loadFailed = false,
  });

  final List<SuperAdminKycActivationItem> items;
  final bool schemaReady;
  final bool loadFailed;

  List<SuperAdminKycActivationItem> get pendingItems =>
      items.where((e) => e.isPendingReview).toList();
}

SuperAdminKycListResult parseKycActivationList(dynamic body) {
  final data = _unwrapData(body);
  if (data == null) {
    return const SuperAdminKycListResult(schemaReady: false, items: []);
  }
  final schemaReady = data['schemaReady'] != false && data['schema_ready'] != false;
  final list = extractList(data, nestedKey: 'items');
  final items = list.map(SuperAdminKycActivationItem.fromJson).toList();
  final total = readInt(data, 'total', 'total') ?? items.length;
  final countsRaw = data['counts'];
  return SuperAdminKycListResult(
    schemaReady: schemaReady,
    items: items,
    total: total,
    counts: countsRaw is Map
        ? SuperAdminKycCounts.fromJson(Map<String, dynamic>.from(countsRaw))
        : const SuperAdminKycCounts(),
  );
}

Map<String, dynamic>? _unwrapData(dynamic body) {
  if (body is Map && body['data'] is Map) {
    return Map<String, dynamic>.from(body['data'] as Map);
  }
  if (body is Map) return Map<String, dynamic>.from(body);
  return null;
}

String? _nullIfEmpty(String? value) {
  if (value == null) return null;
  final t = value.trim();
  return t.isEmpty ? null : t;
}
