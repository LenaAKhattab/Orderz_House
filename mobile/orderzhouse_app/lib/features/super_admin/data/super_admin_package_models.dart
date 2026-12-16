import '../../../core/network/json_helpers.dart';
import '../../../core/i18n/i18n.dart';

String get superAdminPackageLegacySectionAr => tr('باقات قديمة / مؤرشفة');
String get superAdminPackageChangeConfirmAr => tr('هل أنت متأكد من تغيير الباقة؟');
String get superAdminPackageAssignSuccessAr => tr('تم تغيير الباقة بنجاح.');
String get superAdminPackageTrainingUnavailableAr => tr('إكمال التدريب يتم عبر مسار المتدرب — لا يتوفر تعديل يدوي من التطبيق.');
String get superAdminPackageVerifyUnavailableAr => tr('توثيق الحساب يتم من صفحة طلبات توثيق الهوية عند وجود طلب معلّق.');
String get superAdminPackageFilterAllAr => tr('الكل');
String get superAdminPackageFilterPackageAr => tr('الباقة');
String get superAdminPackageFilterIdentityAr => tr('حالة التوثيق');
String get superAdminPackageFilterTrainingAr => tr('حالة التدريب');
String get superAdminPackageIdentityVerifiedAr => tr('موثق');
String get superAdminPackageIdentityUnverifiedAr => tr('غير موثق');
String get superAdminPackageIdentityPendingAr => tr('قيد المراجعة');
String get superAdminPackageTrainingDoneAr => tr('مكتمل');
String get superAdminPackageTrainingIncompleteAr => tr('غير مكتمل');

enum PackageIdentityFilter { all, verified, unverified, pending }

enum PackageTrainingFilter { all, completed, incomplete }

class SuperAdminPackageListFilters {
  const SuperAdminPackageListFilters({
    this.packageLabel,
    this.identity = PackageIdentityFilter.all,
    this.training = PackageTrainingFilter.all,
  });

  final String? packageLabel;
  final PackageIdentityFilter identity;
  final PackageTrainingFilter training;

  bool get isDefault =>
      (packageLabel == null || packageLabel!.isEmpty) &&
      identity == PackageIdentityFilter.all &&
      training == PackageTrainingFilter.all;

  SuperAdminPackageListFilters copyWith({
    String? packageLabel,
    PackageIdentityFilter? identity,
    PackageTrainingFilter? training,
    bool clearPackage = false,
  }) {
    return SuperAdminPackageListFilters(
      packageLabel: clearPackage ? null : (packageLabel ?? this.packageLabel),
      identity: identity ?? this.identity,
      training: training ?? this.training,
    );
  }
}

bool matchesPackageListFilters(SuperAdminFreelancerListItem item, SuperAdminPackageListFilters filters) {
  if (filters.packageLabel != null && filters.packageLabel!.trim().isNotEmpty) {
    if (item.planLabel != filters.packageLabel) return false;
  }
  switch (filters.identity) {
    case PackageIdentityFilter.all:
      break;
    case PackageIdentityFilter.verified:
      if (item.identityStatusLabel != superAdminPackageIdentityVerifiedAr) return false;
    case PackageIdentityFilter.unverified:
      if (item.identityStatusLabel != superAdminPackageIdentityUnverifiedAr) return false;
    case PackageIdentityFilter.pending:
      if (item.identityStatusLabel != superAdminPackageIdentityPendingAr) return false;
  }
  switch (filters.training) {
    case PackageTrainingFilter.all:
      break;
    case PackageTrainingFilter.completed:
      if (item.trainingStatusLabel != superAdminPackageTrainingDoneAr) return false;
    case PackageTrainingFilter.incomplete:
      if (item.trainingStatusLabel != superAdminPackageTrainingIncompleteAr) return false;
  }
  return true;
}

List<SuperAdminFreelancerListItem> applyPackageListFilters(
  List<SuperAdminFreelancerListItem> items,
  SuperAdminPackageListFilters filters,
) {
  if (filters.isDefault) return items;
  return items.where((e) => matchesPackageListFilters(e, filters)).toList();
}

class SuperAdminFreelancerListItem {
  const SuperAdminFreelancerListItem({
    required this.id,
    this.displayName,
    this.email,
    this.accountStatus,
    this.emailVerified = false,
    this.activationStatus,
    this.paymentStatus,
    this.subscriptionStatus,
    this.assignable = false,
    this.ineligibleReason,
    this.identityStatus,
    this.planTitle,
  });

  final String id;
  final String? displayName;
  final String? email;
  final String? accountStatus;
  final bool emailVerified;
  final String? activationStatus;
  final String? paymentStatus;
  final String? subscriptionStatus;
  final bool assignable;
  final String? ineligibleReason;

  /// KYC status from the staff user-ops search (approved / pending_review / rejected / none).
  final String? identityStatus;
  final String? planTitle;

  String get identityStatusLabel => identityStatus != null
      ? identityStatusLabelFromKyc(identityStatus)
      : identityStatusLabelFromActivation(activationStatus);

  String get trainingStatusLabel => packageTrainingStatusLabel(
        eligible: assignable,
        ineligibleReason: ineligibleReason,
      );

  String get planLabel => packagePlanLabel(
        activationStatus: activationStatus,
        subscriptionStatus: subscriptionStatus,
      );

  factory SuperAdminFreelancerListItem.fromJson(Map<String, dynamic> json) {
    final sub = json['subscription'];
    Map<String, dynamic>? s;
    if (sub is Map) s = Map<String, dynamic>.from(sub);
    return SuperAdminFreelancerListItem(
      id: readString(json, 'id', 'id'),
      displayName: _nullIfEmpty(readString(json, 'displayName', 'display_name')) ??
          _nullIfEmpty(readString(json, 'fullName', 'full_name')) ??
          _nullIfEmpty(readString(json, 'name', 'name')),
      email: _nullIfEmpty(readString(json, 'email', 'email')),
      accountStatus:
          _nullIfEmpty(readString(json, 'accountStatus', 'account_status')) ??
          _nullIfEmpty(readString(json, 'status', 'status')),
      emailVerified: readBool(json, 'emailVerified', 'email_verified'),
      activationStatus: s == null
          ? _nullIfEmpty(readString(json, 'activationStatus', 'activation_status'))
          : _nullIfEmpty(readString(s, 'activationStatus', 'activation_status')),
      paymentStatus: s == null ? null : _nullIfEmpty(readString(s, 'paymentStatus', 'payment_status')),
      subscriptionStatus: s == null ? null : _nullIfEmpty(readString(s, 'status', 'status')),
      assignable: readBool(json, 'assignable', 'assignable'),
      ineligibleReason: _nullIfEmpty(readString(json, 'ineligibleReason', 'ineligible_reason')),
      identityStatus: _nullIfEmpty(readString(json, 'identityStatus', 'identity_status')),
      planTitle: _nullIfEmpty(readString(json, 'planTitle', 'plan_title')),
    );
  }
}

class SuperAdminAssignablePlan {
  const SuperAdminAssignablePlan({
    required this.id,
    this.name,
    this.title,
    this.priceJod,
    this.isActive = true,
    this.marketplaceTier,
    this.isLegacy = false,
  });

  final String id;
  final String? name;
  final String? title;
  final double? priceJod;
  final bool isActive;
  final String? marketplaceTier;
  final bool isLegacy;

  String get displayTitle => (title ?? name ?? id).trim();

  factory SuperAdminAssignablePlan.fromJson(Map<String, dynamic> json) {
    final name = _nullIfEmpty(readString(json, 'name', 'name')) ?? '';
    final title = _nullIfEmpty(readString(json, 'title', 'title'));
    final tier = detectMarketplaceTier(name: name, title: title);
    final legacy = tier == null && !_isCanonicalActiveTier(name, title);
    return SuperAdminAssignablePlan(
      id: readString(json, 'id', 'id'),
      name: name.isEmpty ? null : name,
      title: title,
      priceJod: readDouble(json, 'priceJod', 'price_jod'),
      isActive: readBool(json, 'isActive', 'is_active', fallback: true),
      marketplaceTier: tier,
      isLegacy: legacy,
    );
  }
}

class SuperAdminFreelancerPackageDetail {
  const SuperAdminFreelancerPackageDetail({
    required this.userId,
    this.displayName,
    this.email,
    this.phone,
    this.accountStatus,
    this.planTitle,
    this.planName,
    this.subscriptionStatus,
    this.activationStatus,
    this.paymentStatus,
    this.expiresAt,
    this.eligible = false,
    this.eligibilityReason,
    this.assignablePlans = const [],
    this.identityStatus,
    this.identityRequestId,
    this.identityRejectionReason,
    this.planId,
    this.subscriptionSource,
    this.hasFirstOrder = false,
    this.canActivate = false,
    this.accountId,
    this.auditEvents = const [],
  });

  final String userId;
  final String? displayName;
  final String? email;
  final String? phone;
  final String? accountStatus;
  final String? planTitle;
  final String? planName;
  final String? subscriptionStatus;
  final String? activationStatus;
  final String? paymentStatus;
  final String? expiresAt;
  final bool eligible;
  final String? eligibilityReason;
  final List<SuperAdminAssignablePlan> assignablePlans;
  final String? identityStatus;
  final String? identityRequestId;
  final String? identityRejectionReason;
  final String? planId;
  final String? subscriptionSource;
  final bool hasFirstOrder;
  final bool canActivate;
  final String? accountId;
  final List<SuperAdminUserAuditEvent> auditEvents;

  String get identityStatusLabel => identityStatus != null
      ? identityStatusLabelFromKyc(identityStatus)
      : identityStatusLabelFromActivation(activationStatus);

  String get activationStatusLabel => accountActivationStatusLabel(activationStatus);

  String get paymentStatusLabel => subscriptionPaymentStatusLabel(paymentStatus);

  String get currentPlanLabel => planTitle ?? planName ?? tr('لا توجد باقة');

  String get trainingStatusLabel => packageTrainingStatusLabel(
        eligible: eligible,
        ineligibleReason: eligibilityReason,
      );

  String get planLabel => packagePlanLabel(
        activationStatus: activationStatus,
        subscriptionStatus: subscriptionStatus,
      );

  String get accountStatusLabel =>
      accountStatus == 'active' ? tr('نشط') : tr('غير نشط');
}

String packagePlanLabel({String? activationStatus, String? subscriptionStatus}) {
  final activation = (activationStatus ?? '').trim().toLowerCase();
  if (activation.isEmpty && subscriptionStatus == null) return '—';
  if (activation == 'company_approved') return tr('اشتراك مفعّل');
  if (activation == 'company_pending') return tr('بانتظار تفعيل');
  return subscriptionStatusLabelAr(subscriptionStatus);
}

String packageTrainingStatusLabel({
  required bool eligible,
  String? ineligibleReason,
}) {
  final reason = (ineligibleReason ?? '').trim();
  if (reason.contains('تدريب') || reason.toLowerCase().contains('training')) {
    return superAdminPackageTrainingIncompleteAr;
  }
  if (eligible) return superAdminPackageTrainingDoneAr;
  return superAdminPackageTrainingIncompleteAr;
}

SuperAdminFreelancerListItem? findPackageListItem(
  List<SuperAdminFreelancerListItem> items,
  String userId,
) {
  for (final item in items) {
    if (item.id == userId) return item;
  }
  return null;
}

/// One audited staff action on the user (actor, action, reason, time).
class SuperAdminUserAuditEvent {
  const SuperAdminUserAuditEvent({required this.action, this.reason, this.actorName, this.createdAt});

  final String action;
  final String? reason;
  final String? actorName;
  final String? createdAt;

  String get actionLabel {
    switch (action) {
      case 'assign_plan':
        return tr('تعيين باقة');
      case 'change_plan':
        return tr('تغيير الباقة');
      case 'company_activate':
        return tr('تفعيل الحساب');
      case 'activate_plan':
        return tr('تفعيل الباقة');
      case 'cancel_plan':
        return tr('إلغاء الباقة');
      case 'approve_identity':
        return tr('اعتماد الهوية');
      case 'reject_identity':
        return tr('رفض الهوية');
      default:
        return action;
    }
  }
}

String identityStatusLabelFromKyc(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'approved':
      return superAdminPackageIdentityVerifiedAr;
    case 'pending_review':
      return superAdminPackageIdentityPendingAr;
    case 'rejected':
      return tr('مرفوض');
    default:
      return superAdminPackageIdentityUnverifiedAr;
  }
}

String accountActivationStatusLabel(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'company_approved':
      return tr('مفعّل');
    case 'company_pending':
      return tr('بانتظار التفعيل');
    case 'company_rejected':
      return tr('مرفوض');
    default:
      return '—';
  }
}

String subscriptionPaymentStatusLabel(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'paid':
      return tr('مدفوع');
    case 'pending':
      return tr('قيد الانتظار');
    case 'failed':
      return tr('فشل الدفع');
    case 'not_required':
      return tr('غير مطلوب');
    case 'cancelled':
      return tr('ملغى');
    default:
      return '—';
  }
}

/// Parses `GET /api/admin/user-ops/users/:id` (staff user operations view).
SuperAdminFreelancerPackageDetail parseUserOpsDetail({required String userId, required dynamic body}) {
  final data = _unwrap(body) ?? const <String, dynamic>{};
  Map<String, dynamic> m(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
  final profile = m(data['profile']);
  final identity = m(data['identity']);
  final subRaw = data['subscription'];
  final sub = subRaw is Map ? Map<String, dynamic>.from(subRaw) : null;
  final elig = m(data['eligibility']);
  final plansRaw = data['assignablePlans'];
  final plans = <SuperAdminAssignablePlan>[];
  if (plansRaw is List) {
    for (final p in plansRaw) {
      if (p is Map) plans.add(SuperAdminAssignablePlan.fromJson(Map<String, dynamic>.from(p)));
    }
  }
  final audits = <SuperAdminUserAuditEvent>[];
  final auditRaw = data['auditEvents'];
  if (auditRaw is List) {
    for (final e in auditRaw) {
      if (e is! Map) continue;
      final ev = Map<String, dynamic>.from(e);
      audits.add(
        SuperAdminUserAuditEvent(
          action: readString(ev, 'action', 'action'),
          reason: _nullIfEmpty(readString(ev, 'reason', 'reason')),
          actorName: _nullIfEmpty(readString(ev, 'actorName', 'actor_name')),
          createdAt: _nullIfEmpty(readString(ev, 'createdAt', 'created_at')),
        ),
      );
    }
  }
  String? s(Map<String, dynamic>? src, String k) => src == null ? null : _nullIfEmpty(readString(src, k, k));
  return SuperAdminFreelancerPackageDetail(
    userId: userId,
    displayName: s(profile, 'fullName'),
    email: s(profile, 'email'),
    phone: s(profile, 'phone'),
    accountId: s(profile, 'accountId'),
    accountStatus: s(profile, 'accountStatus'),
    planTitle: s(sub, 'planTitle'),
    planId: s(sub, 'planId'),
    subscriptionStatus: s(sub, 'status'),
    activationStatus: s(sub, 'activationStatus'),
    paymentStatus: s(sub, 'paymentStatus'),
    subscriptionSource: s(sub, 'source'),
    hasFirstOrder: sub != null && readBool(sub, 'hasFirstOrder', 'has_first_order'),
    expiresAt: s(sub, 'expiryDate'),
    eligible: readBool(elig, 'eligible', 'eligible'),
    eligibilityReason: s(elig, 'reason'),
    assignablePlans: plans,
    identityStatus: s(identity, 'status') ?? 'none',
    identityRequestId: s(identity, 'requestId'),
    identityRejectionReason: s(identity, 'rejectionReason'),
    canActivate: readBool(data, 'canActivate', 'can_activate'),
    auditEvents: audits,
  );
}

String identityStatusLabelFromActivation(String? activationStatus) {
  switch ((activationStatus ?? '').trim().toLowerCase()) {
    case 'company_approved':
      return superAdminPackageIdentityVerifiedAr;
    case 'company_pending':
      return superAdminPackageIdentityPendingAr;
    default:
      return superAdminPackageIdentityUnverifiedAr;
  }
}

String subscriptionStatusLabelAr(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'active':
      return tr('نشط');
    case 'assigned_not_started':
      return tr('معيّن — لم يبدأ');
    case 'inactive':
      return tr('غير نشط');
    case 'cancelled':
      return tr('ملغى');
    case 'expired':
      return tr('منتهٍ');
    default:
      return status?.trim().isNotEmpty == true ? status!.trim() : '—';
  }
}

String? detectMarketplaceTier({required String name, String? title}) {
  final hay = '${name.toLowerCase()} ${(title ?? '').toLowerCase()}';
  if (hay.contains('elite')) return 'ELITE';
  if (hay.contains('pro')) return 'PRO';
  if (hay.contains('silver')) return 'SILVER';
  if (hay.contains('starter') || hay.contains('start')) return 'STARTER';
  return null;
}

bool _isCanonicalActiveTier(String name, String? title) {
  return detectMarketplaceTier(name: name, title: title) != null;
}

List<SuperAdminFreelancerListItem> parseFreelancerSearchList(dynamic body) {
  final data = _unwrap(body);
  if (data == null) return const [];
  final raw = data['freelancers'] ?? data['items'] ?? data['results'];
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((e) => SuperAdminFreelancerListItem.fromJson(Map<String, dynamic>.from(e)))
      .toList();
}

List<SuperAdminAssignablePlan> parseAssignablePlans(dynamic body) {
  final data = _unwrap(body);
  if (data == null) return const [];
  final raw = data['plans'];
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((e) => SuperAdminAssignablePlan.fromJson(Map<String, dynamic>.from(e)))
      .where((p) => p.isActive)
      .toList();
}

SuperAdminFreelancerPackageDetail parseFreelancerPackageDetail({
  required String userId,
  required dynamic subscriptionBody,
  required dynamic eligibilityBody,
  required dynamic plansBody,
  SuperAdminFreelancerListItem? listItem,
}) {
  final subData = _unwrap(subscriptionBody);
  Map<String, dynamic>? sub;
  final subRaw = subData?['subscription'];
  if (subRaw is Map) {
    sub = Map<String, dynamic>.from(subRaw);
  } else if (subData != null && subData['id'] != null) {
    sub = subData;
  }

  final planRaw = sub?['plan'];
  Map<String, dynamic>? plan;
  if (planRaw is Map) plan = Map<String, dynamic>.from(planRaw);

  final eligData = _unwrap(eligibilityBody);
  final eligible = eligData == null ? false : readBool(eligData, 'eligible', 'eligible');
  final reason = eligData == null
      ? null
      : _nullIfEmpty(readString(eligData, 'reason', 'reason'));

  final activationStatus = sub == null
      ? listItem?.activationStatus
      : (_nullIfEmpty(readString(sub, 'activationStatus', 'activation_status')) ??
          listItem?.activationStatus);
  final subscriptionStatus = sub == null
      ? listItem?.subscriptionStatus
      : (_nullIfEmpty(readString(sub, 'status', 'status')) ?? listItem?.subscriptionStatus);

  return SuperAdminFreelancerPackageDetail(
    userId: userId,
    displayName: listItem?.displayName,
    email: listItem?.email,
    accountStatus: listItem?.accountStatus,
    planTitle: plan == null
        ? null
        : (_nullIfEmpty(readString(plan, 'title', 'title')) ??
            _nullIfEmpty(readString(plan, 'name', 'name'))),
    planName: plan == null ? null : _nullIfEmpty(readString(plan, 'name', 'name')),
    subscriptionStatus: subscriptionStatus,
    activationStatus: activationStatus,
    paymentStatus: sub == null ? listItem?.paymentStatus : _nullIfEmpty(readString(sub, 'paymentStatus', 'payment_status')),
    expiresAt: sub == null
        ? null
        : (_nullIfEmpty(readString(sub, 'expiresAt', 'expires_at')) ??
            _nullIfEmpty(readString(sub, 'endAt', 'end_at'))),
    eligible: eligible,
    eligibilityReason: reason ?? listItem?.ineligibleReason,
    assignablePlans: parseAssignablePlans(plansBody),
  );
}

Map<String, dynamic>? _unwrap(dynamic body) {
  if (body is! Map) return null;
  final map = Map<String, dynamic>.from(body);
  final data = map['data'];
  if (data is Map) return Map<String, dynamic>.from(data);
  return map;
}

String? _nullIfEmpty(String value) {
  final t = value.trim();
  return t.isEmpty ? null : t;
}
