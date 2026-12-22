// Super Admin User Control Center 3.0 — Android parity models.
//
// Parses GET /super-admin/users/:id (profile + executive status) and
// GET /super-admin/users/:id/workspace/:section (lazy, server-paginated history).
// Values are shown as recorded: missing data becomes an explicit "غير مسجّل"
// row, never an invented value.
import '../../../core/i18n/i18n.dart';
import 'super_admin_pantry_models.dart' show formatSuperAdminDate;

Map<String, dynamic> _map(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};

String? _str(dynamic v) {
  if (v == null) return null;
  if (v is List) {
    final parts = v.map((e) => e?.toString().trim() ?? '').where((e) => e.isNotEmpty).toList();
    return parts.isEmpty ? null : parts.join(' · ');
  }
  final s = v.toString().trim();
  return s.isEmpty ? null : s;
}

String? _yesNo(dynamic v) => v == null ? null : (v == true ? tr('نعم') : tr('لا'));

String? _date(dynamic v) {
  final s = _str(v);
  return s == null ? null : formatSuperAdminDate(s);
}

/// One labelled value; [value] null means "not recorded".
class SaWorkspaceField {
  const SaWorkspaceField(this.label, this.value);
  final String label;
  final String? value;
}

class SaWorkspaceGroup {
  const SaWorkspaceGroup(this.title, this.fields);
  final String title;
  final List<SaWorkspaceField> fields;
}

/// Executive tile: [tone] is one of success | danger | warning | neutral.
class SaExecutiveTile {
  const SaExecutiveTile(this.label, this.value, this.tone);
  final String label;
  final String value;
  final String tone;
}

String saLegacyFieldLabel(String key) => switch (key) {
    'birth_date' => tr('تاريخ الميلاد'),
    'birth_place' => tr('مكان الميلاد'),
    'nationality' => tr('الجنسية'),
    'marital_status' => tr('الحالة الاجتماعية'),
    'children_count' => tr('عدد الأولاد'),
    'city' => tr('المدينة'),
    'residence_area' => tr('منطقة السكن'),
    'education_level' => tr('المؤهل العلمي'),
    'specialization' => tr('التخصص'),
    'university_institute' => tr('المعهد / الجامعة'),
    'current_university' => tr('الجامعة الحالية'),
    'graduation_year' => tr('سنة التخرج'),
    'academic_average' => tr('المعدل'),
    'skills_programs' => tr('المهارات والبرامج'),
    'freelance_joining_skills' => tr('مهارات الانضمام'),
    'is_currently_employed' => tr('على رأس عمله'),
    'current_employer' => tr('جهة العمل الحالية'),
    'is_university_student' => tr('طالب جامعي'),
    'how_heard_about_freelance' => tr('كيف سمع عن العمل الحر'),
    'national_id' => tr('الرقم الوطني'),
    'social_security_number' => tr('رقم الضمان الاجتماعي'),
    'reference_1_phone' => tr('هاتف المعرّف الأول'),
    'reference_2_phone' => tr('هاتف المعرّف الثاني'),
    _ => key,
  };

String saStatusLabel(String? raw) {
  final s = _str(raw);
  if (s == null) return tr('غير مسجّل');
  return switch (s) {
  // orders
    'draft' => tr('مسودة'),
    'pending_payment' => tr('بانتظار الدفع'),
    'published' => tr('منشور'),
    'open_for_bids' => tr('مفتوح للعروض'),
    'assigned' => tr('مُسند'),
    'in_progress' => tr('قيد التنفيذ'),
    'completed' => tr('مكتمل'),
    'awaiting_payment_after_bid_selection' => tr('بانتظار الدفع بعد اختيار العرض'),
    'cancelled' => tr('ملغى'),
  // generic
    'pending' => tr('معلّق'),
    'accepted' => tr('مقبول'),
    'rejected' => tr('مرفوض'),
    'expired' => tr('منتهي'),
    'active' => tr('نشط'),
    'inactive' => tr('غير نشط'),
    'paid' => tr('مدفوع'),
    'unpaid' => tr('غير مدفوع'),
    'not_required' => tr('غير مطلوب'),
    'revoked' => tr('ملغى'),
    'scheduled' => tr('مجدول'),
    'open' => tr('مفتوح'),
    'selected_pending_payment' => tr('مختار — بانتظار الدفع'),
    'revision_requested' => tr('مطلوب تعديل'),
    'superseded' => tr('مُستبدل'),
    'assigned_not_started' => tr('مُسند ولم يبدأ'),
    'pending_review' => tr('قيد المراجعة'),
    'approved' => tr('مقبول'),
    'invalidated' => tr('اعتماد سابق مُستبدل'),
    'company_pending' => tr('بانتظار تفعيل الشركة'),
    'company_approved' => tr('مفعّل من الشركة'),
    'company_rejected' => tr('مرفوض من الشركة'),
  // audit actions
    'patch_account' => tr('تعديل الحساب'),
    'company_activate' => tr('تفعيل من الشركة'),
    'change_plan' => tr('تغيير الباقة'),
    'assign_plan' => tr('إسناد باقة'),
    'activate_plan' => tr('تفعيل الباقة'),
    'cancel_plan' => tr('إلغاء الباقة'),
    'identity_recapture_requested' => tr('طلب إعادة تصوير الهوية'),
    'manual_identity_approved' => tr('اعتماد يدوي للهوية'),
    'manual_identity_revoked' => tr('سحب الاعتماد اليدوي للهوية'),
    'approve_identity' => tr('اعتماد الهوية'),
    'reject_identity' => tr('رفض الهوية'),
    'kyc_identity_image_downloaded' => tr('تنزيل صورة الهوية'),
    'kyc_identity_print_initiated' => tr('طباعة الهوية'),
    'kyc_approved_identities_exported' => tr('ضمن تصدير الهويات المقبولة'),
    _ => s,
  };
}

/// Sections offered by the server for this account type (role-aware).
const saWorkspaceSectionKeys = <String>{'identity', 'subscriptions', 'orders', 'financial', 'restrictions', 'audit'};

String saWorkspaceSectionTitle(String key) => switch (key) {
    'identity' => tr('سجل توثيق الهوية'),
    'subscriptions' => tr('سجل الاشتراكات'),
    'orders' => tr('الطلبات'),
    'financial' => tr('المالية'),
    'restrictions' => tr('القيود'),
    'audit' => tr('سجل التدقيق الإداري'),
    _ => key,
  };

class SaUserWorkspace {
  SaUserWorkspace({
    required this.userId,
    required this.role,
    required this.groups,
    required this.executive,
    required this.ineligibleReasons,
    required this.lazySections,
    required this.legacyRestricted,
    required this.restrictionStatus,
  });

  final String userId;
  final String? role;
  final List<SaWorkspaceGroup> groups;
  final List<SaExecutiveTile> executive;
  final List<String> ineligibleReasons;
  final List<String> lazySections;
  final List<String> legacyRestricted;

  /// ready | not_applicable | unavailable — never an unresolved loading state.
  final String restrictionStatus;

  factory SaUserWorkspace.fromResponse(dynamic raw) {
    final root = _map(raw);
    final data = root['data'] is Map ? _map(root['data']) : root;
    final p = _map(data['profile']);
    final legacy = _map(data['legacyProfile']);
    final lf = _map(legacy['fields']);
    final links = _map(p['links']);
    final role = _str(p['role']);
    final isFreelancer = role == 'freelancer';

    final groups = <SaWorkspaceGroup>[
      SaWorkspaceGroup(tr('الهوية والحساب'), [
        SaWorkspaceField(tr('المعرّف الداخلي'), _str(p['id'])),
        SaWorkspaceField(tr('رقم الحساب'), _str(p['accountId'])),
        SaWorkspaceField(tr('رقم العضوية'), _str(p['memberId'])),
        SaWorkspaceField(tr('الاسم الأول'), _str(p['firstName'])),
        SaWorkspaceField(tr('اسم الأب'), _str(p['fatherName'])),
        SaWorkspaceField(tr('اسم العائلة'), _str(p['familyName'])),
        SaWorkspaceField(tr('الجنس'), _str(p['gender'])),
        SaWorkspaceField(tr('تاريخ الميلاد'), _str(lf['birth_date'])),
        SaWorkspaceField(tr('الجنسية'), _str(lf['nationality'])),
      ]),
      SaWorkspaceGroup(tr('التواصل والموقع'), [
        SaWorkspaceField(tr('البريد الإلكتروني'), _str(p['email'])),
        SaWorkspaceField(tr('البريد موثّق'), _yesNo(p['emailVerified'])),
        SaWorkspaceField(tr('الهاتف'), _str(p['phone'])),
        SaWorkspaceField(tr('واتساب'), _str(p['whatsapp'])),
        SaWorkspaceField(tr('الدولة'), _str(p['country'])),
        SaWorkspaceField(tr('المدينة'), _str(lf['city']) ?? _str(p['billingCity'])),
        SaWorkspaceField(tr('العنوان / منطقة السكن'), _str(lf['residence_area'])),
        if (!isFreelancer) SaWorkspaceField(tr('الشركة'), _str(p['companyName'])),
      ]),
      if (isFreelancer)
        SaWorkspaceGroup(tr('الملف المهني'), [
          SaWorkspaceField(tr('المسمى المهني'), _str(p['professionalTitle'])),
          SaWorkspaceField(tr('التخصصات'), _str(p['freelancerCategories']) ?? _str(lf['specialization'])),
          SaWorkspaceField(tr('المهارات'), _str(p['skills'])),
          SaWorkspaceField(tr('المؤهل العلمي'), _str(lf['education_level'])),
          SaWorkspaceField(tr('النبذة'), _str(p['bio'])),
          SaWorkspaceField(
            tr('روابط'),
            _str(links.values.where((v) => _str(v) != null).toList()),
          ),
        ]),
      SaWorkspaceGroup(tr('التسجيل والنشاط'), [
        SaWorkspaceField(tr('تاريخ التسجيل'), _date(p['createdAt'])),
        SaWorkspaceField(
          tr('مصدر التسجيل'),
          _str(p['onboardingSource']) == 'LEGACY_INVITE'
              ? tr('دعوة المستقلين القدامى')
              : _str(p['onboardingSource']) ?? (_str(p['legacyEntryMethod']) != null ? tr('استيراد مستقل قديم') : null),
        ),
        SaWorkspaceField(tr('آخر تحديث'), _date(p['updatedAt'])),
        SaWorkspaceField(tr('آخر تسجيل دخول'), tr('لا تسجّله المنصة')),
        SaWorkspaceField(tr('آخر نشاط'), _date(p['lastSeenAt'])),
        SaWorkspaceField(tr('حالة الاتصال'), p['isOnline'] == true ? tr('متصل') : tr('غير متصل')),
        SaWorkspaceField(tr('قبول الشروط'), _yesNo(p['termsAccepted'])),
        SaWorkspaceField(tr('تاريخ قبول الشروط'), _date(p['termsAcceptedAt'])),
        SaWorkspaceField(tr('قبول سياسة الخصوصية'), _yesNo(p['privacyAccepted'])),
      ]),
      if (isFreelancer && (legacy['recorded'] == true || _str(p['legacyEntryMethod']) != null))
        SaWorkspaceGroup(tr('سجل المستقل القديم'), [
          SaWorkspaceField(tr('حملة الدعوة'), _str(legacy['campaignName'])),
          SaWorkspaceField(tr('تاريخ استخدام الدعوة'), _date(legacy['redeemedAt'])),
          for (final e in lf.entries)
            if (!const {'birth_date', 'nationality', 'city', 'residence_area'}.contains(e.key))
              SaWorkspaceField(
                saLegacyFieldLabel(e.key),
                e.value is bool ? _yesNo(e.value) : _str(e.value),
              ),
        ]),
    ];

    final identity = _map(data['identity']);
    final sub = data['subscription'] == null ? null : _map(data['subscription']);
    final readiness = data['orderReadiness'] == null ? null : _map(data['orderReadiness']);
    final restr = _map(data['restrictions']);
    final restrStatus = _str(restr['status']) ?? 'unavailable';
    final summary = _map(restr['summary']);
    final activeCount = ((summary['activeRestrictions'] as List?)?.length ?? 0) +
        ((summary['inheritedPlanRestrictions'] as List?)?.length ?? 0);

    final executive = <SaExecutiveTile>[
      SaExecutiveTile(
        tr('حالة الحساب'),
        _str(p['accountStatus']) == 'active' ? tr('نشط') : tr('معطّل'),
        _str(p['accountStatus']) == 'active' ? 'success' : 'danger',
      ),
      if (isFreelancer) ...[
        SaExecutiveTile(
          tr('الهوية الفعلية'),
          identity['recaptureRequired'] == true ? tr('بانتظار إعادة تصوير الهوية') : saStatusLabel(_str(identity['status']) ?? 'none'),
          _str(identity['status']) == 'approved' ? 'success' : (identity['recaptureRequired'] == true ? 'warning' : 'neutral'),
        ),
        SaExecutiveTile(tr('حالة الدفع'), sub == null ? tr('لا يوجد اشتراك') : saStatusLabel(_str(sub['paymentStatus'])), 'neutral'),
        SaExecutiveTile(tr('تفعيل الشركة'), sub == null ? tr('لا يوجد اشتراك') : saStatusLabel(_str(sub['activationStatus'])), 'neutral'),
        SaExecutiveTile(
          tr('عدّاد العضوية'),
          sub == null
              ? tr('لا يوجد اشتراك')
              : (sub['hasFirstOrder'] == true ? tr('بدأ مع أول طلب مؤهل') : tr('بانتظار أول طلب فعلي مؤهل')),
          sub?['hasFirstOrder'] == true ? 'success' : 'neutral',
        ),
        SaExecutiveTile(
          tr('أهلية استلام الطلبات'),
          readiness == null ? tr('غير متاح مؤقتاً') : (readiness['eligible'] == true ? tr('مؤهل') : tr('غير مؤهل')),
          readiness?['eligible'] == true ? 'success' : 'danger',
        ),
      ],
      SaExecutiveTile(
        tr('القيود الفعّالة'),
        switch (restrStatus) {
          'not_applicable' => tr('لا ينطبق'),
          'unavailable' => tr('غير متاح مؤقتاً'),
          _ => activeCount > 0 ? trf('{0} قيد فعّال', [activeCount]) : tr('لا توجد قيود فعّالة'),
        },
        restrStatus == 'unavailable' ? 'warning' : (activeCount > 0 ? 'danger' : (restrStatus == 'ready' ? 'success' : 'neutral')),
      ),
    ];

    final reasons = <String>[];
    if (readiness != null && readiness['eligible'] != true) {
      for (final g in (readiness['gates'] as List? ?? const [])) {
        final gm = _map(g);
        if (gm['state'] == 'failed') reasons.add(saGateLabel(_str(gm['code']) ?? ''));
      }
    }

    final sections = ((data['workspaceSections'] as List?) ?? const [])
        .map((e) => e.toString())
        .where(saWorkspaceSectionKeys.contains)
        .toList();

    return SaUserWorkspace(
      userId: _str(p['id']) ?? '',
      role: role,
      groups: groups,
      executive: executive,
      ineligibleReasons: reasons,
      lazySections: sections,
      legacyRestricted: ((legacy['restrictedFields'] as List?) ?? const []).map((e) => saLegacyFieldLabel('$e')).toList(),
      restrictionStatus: restrStatus,
    );
  }
}

String saGateLabel(String code) => switch (code) {
      'account_active' => tr('الحساب غير نشط'),
      'identity' => tr('الهوية غير معتمدة'),
      'package' => tr('الباقة غير صالحة'),
      'training' => tr('التدريب غير مكتمل'),
      'final_exam' => tr('الاختبار النهائي غير مجتاز'),
      _ => code,
    };

/// One page of a lazily loaded workspace section.
class SaSectionPage {
  SaSectionPage({
    required this.items,
    required this.page,
    required this.pages,
    required this.total,
    required this.available,
    required this.notApplicable,
    required this.extra,
  });

  final List<Map<String, dynamic>> items;
  final int page;
  final int pages;
  final int total;
  final bool available;
  final bool notApplicable;
  final Map<String, dynamic> extra;

  factory SaSectionPage.fromResponse(dynamic raw) {
    final root = _map(raw);
    final data = root['data'] is Map ? _map(root['data']) : root;
    final pg = _map(data['pagination']);
    return SaSectionPage(
      items: ((data['items'] as List?) ?? const []).map(_map).toList(),
      page: (pg['page'] as num?)?.toInt() ?? 1,
      pages: (pg['pages'] as num?)?.toInt() ?? 1,
      total: (pg['total'] as num?)?.toInt() ?? 0,
      available: data['available'] != false,
      notApplicable: data['notApplicable'] == true,
      extra: data,
    );
  }
}

/// Compact one-line summary per section row (title + subtitle).
({String title, String subtitle}) saSectionRow(String section, Map<String, dynamic> r) {
  String d(dynamic v) => _date(v) ?? tr('غير مسجّل');
  switch (section) {
    case 'orders':
      return (
        title: '${_str(r['code']) ?? '#${r['id']}'} · ${_str(r['title']) ?? ''}'.trim(),
        subtitle: '${saStatusLabel(_str(r['status']))} · ${saStatusLabel(_str(r['paymentStatus']))} · ${d(r['createdAt'])}',
      );
    case 'subscriptions':
      return (
        title: '${_str(r['planTitle']) ?? '#${r['planId']}'}${r['isCurrent'] == true ? ' · ${tr('الحالية')}' : ''}',
        subtitle: '${saStatusLabel(_str(r['status']))} · ${saStatusLabel(_str(r['paymentStatus']))} · ${tr('الانتهاء')}: ${d(r['expiryDate'])}',
      );
    case 'identity':
      return (
        title: '#${r['id']} · ${saStatusLabel(_str(r['effectiveStatus']))}',
        subtitle: '${tr('تاريخ الإرسال')}: ${d(r['submittedAt'])} · ${tr('قرار المراجعة')}: ${d(r['reviewedAt'])}',
      );
    case 'financial':
      final minor = (r['amountMinor'] as num?) ?? (r['amount'] as num?);
      final dir = (r['direction'] as num?) ?? 1;
      return (
        title: _str(r['description']) ?? _str(r['eventType']) ?? _str(r['orderCode']) ?? '#${r['id']}',
        subtitle: '${minor == null ? '—' : '${dir < 0 ? '−' : '+'}${r['amountMinor'] != null ? (minor / 100).toStringAsFixed(2) : minor} ${_str(r['currency']) ?? ''}'} · ${d(r['createdAt'])}',
      );
    case 'restrictions':
      return (
        title: '${saStatusLabel(_str(r['status']))} · ${_str(r['scopes']) ?? ''}',
        subtitle: '${_str(r['reason']) ?? tr('غير مسجّل')} · ${d(r['startsAt'] ?? r['createdAt'])}',
      );
    case 'audit':
      return (
        title: saStatusLabel(_str(r['action'])),
        subtitle: '${_str(r['actorName']) ?? '—'} · ${d(r['createdAt'])}\n${_str(r['reason']) ?? ''}',
      );
    default:
      return (title: '#${r['id']}', subtitle: '');
  }
}
