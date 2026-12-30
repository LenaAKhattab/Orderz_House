import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/branding/app_branding.dart';
import '../../../core/errors/api_error_message.dart';
import '../../../core/i18n/i18n.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/widgets/oh_widgets.dart';
import 'training_readiness.dart';

/// One sentence for where the freelancer stands.
String trainingStatusText(String status) {
  switch (status) {
    case 'not_linked':
      return tr('ابدأ التدريب المهني على منصة StudyzHouse.');
    case 'not_entitled':
      return tr('التدريب غير متاح لحسابك حالياً.');
    case 'link_pending':
      return tr('الربط لم يكتمل. وافق عليه في StudyzHouse ثم عد إلى هنا.');
    case 'link_confirm':
      return tr('وافقت في StudyzHouse. بقي إدخال الرمز هنا.');
    case 'link_expired':
      return tr('انتهت محاولة الربط. ابدأ من جديد.');
    case 'link_ending':
      return tr('يجري إنهاء الربط مع StudyzHouse.');
    case 'linked':
      return tr('حسابك مرتبط، ولم يبدأ المسار بعد.');
    case 'track_unavailable':
      return tr('المسار غير جاهز بعد في StudyzHouse.');
    case 'lessons_in_progress':
      return tr('أكمل الدروس المطلوبة للانتقال إلى المهام العملية.');
    case 'tasks_in_progress':
      return tr('اجتز المهام المطلوبة لفتح التقييم النهائي.');
    case 'tasks_revision':
      return tr('طُلب منك تعديل على المهام. الملاحظات في StudyzHouse.');
    case 'assessment_ready':
      return tr('أنت جاهز للتقييم النهائي.');
    case 'assessment_in_progress':
      return tr('التقييم النهائي قيد التنفيذ.');
    case 'assessment_failed':
      return tr('لم يُجتز التقييم النهائي. اطّلع على الملاحظات في StudyzHouse.');
    case 'assessment_cooldown':
      return tr('استنفدت محاولات التقييم. يظهر موعد المحاولة التالية في StudyzHouse.');
    case 'result_processing':
      return tr('ننتظر النتيجة النهائية من StudyzHouse.');
    case 'revoked':
      return tr('أُلغي تأهيلك التدريبي. تواصل مع الدعم.');
    case 'qualified':
      return tr('أكملت التدريب المهني.');
    default:
      return tr('التدريب عبر StudyzHouse غير متاح حالياً.');
  }
}

/// Home entry. Nothing is shown while the server has the feature off, or after qualification.
class TrainingHomeCard extends ConsumerWidget {
  const TrainingHomeCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final readiness = ref.watch(trainingReadinessProvider).valueOrNull;
    if (readiness == null || !readiness.enabled || readiness.qualified) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: OhCard(
        child: ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.school_rounded, color: AppColors.primary),
          title: Text(tr('التدريب المهني'), style: const TextStyle(fontWeight: FontWeight.w800)),
          subtitle: Text(trainingStatusText(readiness.status)),
          onTap: () => context.push(AppRoutes.freelancerTraining),
        ),
      ),
    );
  }
}

class TrainingScreen extends ConsumerStatefulWidget {
  const TrainingScreen({super.key});

  @override
  ConsumerState<TrainingScreen> createState() => _TrainingScreenState();
}

class _TrainingScreenState extends ConsumerState<TrainingScreen> with WidgetsBindingObserver {
  final _code = TextEditingController();
  final _password = TextEditingController();
  bool _agreed = false;
  bool _needsPassword = false;
  bool _restarting = false;
  bool _busy = false;
  String? _error;

  static const _pollEvery = Duration(seconds: 5);
  static const _pollLimit = Duration(minutes: 15);
  Timer? _poll;
  Timer? _candidateExpiry;
  String? _expiryFor;
  DateTime? _pollingSince;
  Duration _pollDelay = _pollEvery;
  int _pollFailures = 0;
  bool _pollBusy = false;
  bool _pollPaused = false;
  bool _resumed = true;
  bool _onTop = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _poll?.cancel();
    _candidateExpiry?.cancel();
    _code.dispose();
    _password.dispose();
    super.dispose();
  }

  /// Coming back from the browser, where the freelancer may have just agreed.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _resumed = state == AppLifecycleState.resumed;
    if (!_resumed) {
      _stopPolling();
      return;
    }
    _restartPolling();
    if (!_busy && ref.read(trainingReadinessProvider).valueOrNull?.linkingUnfinished == true) _pollNow();
  }

  /// Pressed by the freelancer: shows its result, and automatic checking starts over.
  Future<void> _refresh() async {
    _restartPolling();
    final result = await ref.read(trainingApiProvider).refresh();
    if (!result.synced) _error = tr('StudyzHouse لا يستجيب الآن. حاول بعد قليل.');
  }

  void _stopPolling() {
    _poll?.cancel();
    _poll = null;
  }

  void _restartPolling() {
    _stopPolling();
    _pollingSince = null;
    _pollPaused = false;
    _pollFailures = 0;
    _pollDelay = _pollEvery;
  }

  /// Called after every build: checks run only while a link waits for StudyzHouse and this screen is in view.
  void _arrangeChecks() {
    if (!mounted) return;
    final readiness = ref.read(trainingReadinessProvider).valueOrNull;
    final waiting = readiness?.status == 'link_pending' && !_restarting && _resumed && _onTop && !_busy && !_pollPaused;
    if (!waiting) {
      _stopPolling();
    } else if (_poll == null && !_pollBusy) {
      _pollingSince ??= DateTime.now();
      if (DateTime.now().difference(_pollingSince!) > _pollLimit) {
        setState(() => _pollPaused = true);
      } else {
        _poll = Timer(_pollDelay, _pollNow);
      }
    }
    _watchCandidateExpiry(readiness);
  }

  void _watchCandidateExpiry(TrainingReadiness? readiness) {
    final candidate = readiness?.status == 'link_confirm' ? readiness?.candidateId : null;
    if (candidate == _expiryFor) return;
    _candidateExpiry?.cancel();
    _expiryFor = candidate;
    final expiresAt = readiness?.candidateExpiresAt;
    if (candidate == null || expiresAt == null) return;
    final left = expiresAt.difference(DateTime.now()) + const Duration(seconds: 1);
    _candidateExpiry = Timer(left.isNegative ? Duration.zero : left, _pollNow);
  }

  /// Silent check: the page changes only when the training status did.
  Future<void> _pollNow() async {
    _stopPolling();
    if (!mounted || _pollBusy || _busy) return;
    _pollBusy = true;
    var failed = false;
    try {
      final result = await ref.read(trainingApiProvider).refresh();
      if (!mounted) return;
      failed = !result.synced;
      final current = ref.read(trainingReadinessProvider).valueOrNull?.status;
      if (result.trainingStatus == null || result.trainingStatus != current) {
        ref.invalidate(trainingReadinessProvider);
        await ref.read(trainingReadinessProvider.future);
      }
      _pollDelay = _pollEvery;
    } catch (e) {
      failed = true;
      final tooMany = e is DioException && e.response?.statusCode == 429;
      _pollDelay = tooMany ? const Duration(seconds: 30) : _pollEvery * (_pollFailures + 1).clamp(1, 6);
    } finally {
      _pollBusy = false;
    }
    if (!mounted) return;
    final hadNotice = _pollFailures >= 3;
    _pollFailures = failed ? _pollFailures + 1 : 0;
    if (hadNotice != (_pollFailures >= 3)) setState(() {});
    _arrangeChecks();
  }

  Future<void> _run(Future<void> Function() work) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work();
      ref.invalidate(trainingReadinessProvider);
      await ref.read(trainingReadinessProvider.future);
    } catch (e) {
      final data = e is DioException ? e.response?.data : null;
      final code = data is Map ? data['code'] : null;
      if (code == 'STUDYZHOUSE_REAUTH_REQUIRED') _needsPassword = true;
      if (code == 'STUDYZHOUSE_CONFIRMATION_EXPIRED') ref.invalidate(trainingReadinessProvider);
      _error = apiErrorMessage(e);
    } finally {
      _password.clear();
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _open(Uri uri) async {
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      throw StateError('launch failed');
    }
  }

  Future<void> _link({required bool restart}) => _run(() async {
        final url = await ref.read(trainingApiProvider).startLink(restart: restart);
        _restartPolling();
        if (restart) _code.clear();
        if (mounted) {
          setState(() {
            _agreed = false;
            _restarting = false;
          });
        }
        if (url != null) await _open(url);
      });

  Future<void> _confirm(String candidateId) => _run(() async {
        await ref
            .read(trainingApiProvider)
            .confirm(candidateId: candidateId, code: _code.text.trim(), password: _password.text);
        _code.clear();
      });

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(trainingReadinessProvider);
    // The shell keeps hidden tabs alive with their tickers off; a page above this one also covers it.
    _onTop = TickerMode.valuesOf(context).enabled && (ModalRoute.of(context)?.isCurrent ?? true);
    WidgetsBinding.instance.addPostFrameCallback((_) => _arrangeChecks());
    return Scaffold(
      backgroundColor: AppColors.homeMobileBg,
      appBar: AppBar(title: Text(tr('التدريب المهني'))),
      body: async.when(
        skipLoadingOnRefresh: true,
        // A failed refresh keeps what is on screen, including a code being typed.
        skipError: true,
        loading: () => const OhLoadingBody(),
        error: (e, _) => OhErrorBody(
          message: apiErrorMessage(e),
          onRetry: () => ref.invalidate(trainingReadinessProvider),
        ),
        data: (readiness) => readiness == null || !readiness.enabled
            ? OhEmptyBody(message: trainingStatusText('unavailable'), icon: Icons.school_outlined)
            : ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  OhCard(child: _status(readiness)),
                  if (_error != null) ...[const SizedBox(height: 12), OhErrorBanner(message: _error!)],
                  const SizedBox(height: 12),
                  ..._actions(readiness),
                ],
              ),
      ),
    );
  }

  Widget _status(TrainingReadiness r) {
    final assessment = _assessmentText(r.finalAssessment);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(trainingStatusText(r.status), style: const TextStyle(fontWeight: FontWeight.w700, height: 1.5)),
        if (r.lessons != null) _meter(tr('الدروس المطلوبة'), r.lessons!),
        if (r.tasks != null) _meter(tr('المهام العملية'), r.tasks!),
        if (assessment != null) ...[
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(child: Text(tr('التقييم النهائي'))),
              Text(assessment, style: const TextStyle(fontWeight: FontWeight.w700)),
            ],
          ),
        ],
        if (r.syncDelayed) ...[
          const SizedBox(height: 14),
          Text(
            tr('نعرض آخر نتيجة وصلتنا. تأخر التحديث لا يؤثر على ما أنجزته.'),
            style: const TextStyle(color: AppColors.textMuted, height: 1.5),
          ),
        ],
      ],
    );
  }

  Widget _meter(String label, (int, int) count) {
    final (done, total) = count;
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Text(label)),
              Text('$done / $total', textDirection: TextDirection.ltr),
            ],
          ),
          const SizedBox(height: 6),
          LinearProgressIndicator(value: total > 0 ? (done / total).clamp(0, 1).toDouble() : 0, minHeight: 7),
        ],
      ),
    );
  }

  String? _assessmentText(String? status) {
    switch (status) {
      case 'NOT_CONFIGURED':
        return tr('غير متاح بعد');
      case 'LOCKED':
        return tr('يُفتح بعد الدروس والمهام');
      case 'AVAILABLE':
        return tr('جاهز للبدء');
      case 'IN_PROGRESS':
        return tr('قيد التنفيذ');
      case 'FAILED':
        return tr('لم يُجتز');
      case 'ATTEMPTS_EXHAUSTED':
        return tr('انتهت المحاولات');
      case 'PASSED':
        return tr('تم الاجتياز');
      default:
        return null;
    }
  }

  Widget _agree(String label) => CheckboxListTile(
        contentPadding: EdgeInsets.zero,
        controlAffinity: ListTileControlAffinity.leading,
        value: _agreed,
        onChanged: _busy ? null : (v) => setState(() => _agreed = v == true),
        title: Text(label),
      );

  List<Widget> _actions(TrainingReadiness r) {
    const gap = SizedBox(height: 10);
    final action = _restarting ? TrainingAction.restart : trainingActionFor(r);
    switch (action) {
      case TrainingAction.none:
        return const [];
      case TrainingAction.link:
      case TrainingAction.restart:
        return [
          _separateAccountNotice(),
          gap,
          Text(
            tr('نشارك مع StudyzHouse معرّفاً خاصاً بالربط فقط، ولا نشارك بريدك أو وثائقك أو بيانات الدفع.'),
            style: const TextStyle(height: 1.6, color: AppColors.textMuted),
          ),
          _agree(tr('أوافق على ربط الحسابين')),
          OhButton(
            label: tr('فتح StudyzHouse وبدء الربط'),
            isLoading: _busy,
            onPressed: _agreed ? () => _link(restart: action == TrainingAction.restart) : null,
          ),
        ];
      case TrainingAction.awaitCode:
      case TrainingAction.confirm:
        return _codeSection(r);
      case TrainingAction.open:
        return [
          OhButton(label: tr('متابعة التدريب'), isLoading: _busy, onPressed: () => _run(() => _open(r.continueUrl!))),
        ];
      case TrainingAction.refresh:
        return [OhButton(label: tr('تحديث الحالة'), isLoading: _busy, onPressed: () => _run(_refresh))];
      case TrainingAction.support:
        return [
          OhButton(
            label: tr('تواصل مع الدعم'),
            outlined: true,
            onPressed: () => _run(() => _open(Uri.parse(AppBranding.whatsappContactUrl))),
          ),
        ];
    }
  }

  Widget _separateAccountNotice() => OhCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(tr('StudyzHouse منصة مستقلة'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
            const SizedBox(height: 8),
            Text(
              tr('إذا كان لديك حساب في StudyzHouse فسجّل الدخول به. وإن لم يكن لديك حساب فأنشئ حساباً جديداً هناك أولاً.'),
              style: const TextStyle(height: 1.6),
            ),
            const SizedBox(height: 6),
            Text(
              tr('بريدك وكلمة مرورك في OrderzHouse لا يعملان هناك تلقائياً.'),
              style: const TextStyle(height: 1.6, fontWeight: FontWeight.w700),
            ),
          ],
        ),
      );

  /// Shown from the moment linking starts. The code can be typed early; confirming needs the approval over there.
  List<Widget> _codeSection(TrainingReadiness r) {
    const gap = SizedBox(height: 10);
    final ready = r.candidateId != null;
    final steps = [
      tr('في StudyzHouse سجّل الدخول بحسابك هناك، أو أنشئ حساباً جديداً أولاً.'),
      tr('وافق على ربط حسابك مع OrderzHouse، فيظهر لك رمز الربط.'),
      tr('عد إلى هنا وأدخل الرمز ثم أكّد الربط.'),
    ];
    return [
      OhCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(tr('أدخل رمز الربط'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
            for (final (i, step) in steps.indexed)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('${i + 1}. $step', style: const TextStyle(height: 1.5)),
              ),
            gap,
            Text(
              tr('رمز الربط يظهر في StudyzHouse بعد موافقتك، وهو يختلف عن رمز تفعيل الدورات.'),
              style: const TextStyle(height: 1.5, color: AppColors.textMuted),
            ),
          ],
        ),
      ),
      gap,
      _waitingLine(ready),
      gap,
      OhTextField(controller: _code, label: tr('رمز الربط'), onChanged: (_) => setState(() {})),
      if (_needsPassword) ...[
        gap,
        OhTextField(controller: _password, label: tr('كلمة مرورك في OrderzHouse'), obscureText: true),
      ],
      _agree(tr('هذا حسابي في StudyzHouse وأوافق على الربط')),
      OhButton(
        label: tr('تأكيد الربط'),
        isLoading: _busy,
        onPressed: ready && _agreed && _code.text.trim().isNotEmpty ? () => _confirm(r.candidateId!) : null,
      ),
      if (!ready) ...[
        gap,
        if (r.entitled) ...[
          OhButton(
            label: tr('فتح StudyzHouse مرة أخرى'),
            outlined: true,
            onPressed: _busy ? null : () => _link(restart: false),
          ),
          gap,
        ],
        OhButton(label: tr('وافقت هناك، تحقق الآن'), outlined: true, onPressed: _busy ? null : () => _run(_refresh)),
      ],
      if (r.entitled)
        TextButton(
          onPressed: _busy
              ? null
              : () => setState(() {
                    _restarting = true;
                    _agreed = false;
                    _error = null;
                  }),
          child: Text(ready ? tr('ليس حسابي، ابدأ من جديد') : tr('البدء من جديد')),
        ),
    ];
  }

  Widget _waitingLine(bool ready) {
    final text = ready
        ? tr('وصلت موافقتك من StudyzHouse. أدخل الرمز الآن.')
        : _pollPaused
            ? tr('توقف التحقق التلقائي. اضغط «وافقت هناك، تحقق الآن» بعد موافقتك.')
            : _pollFailures >= 3
                ? tr('تعذّر التحقق الآن. سنحاول من جديد تلقائياً.')
                : tr('بانتظار موافقتك في StudyzHouse. نتحقق تلقائياً.');
    return Row(
      children: [
        if (ready)
          const Icon(Icons.check_circle_rounded, color: AppColors.success, size: 20)
        else if (_pollPaused)
          const Icon(Icons.pause_circle_outline_rounded, color: AppColors.textMuted, size: 20)
        else
          const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
        const SizedBox(width: 10),
        Expanded(child: Text(text, style: const TextStyle(height: 1.5, fontWeight: FontWeight.w600))),
      ],
    );
  }
}
