import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/i18n/i18n.dart';
import '../../../core/network/dio_provider.dart';
import '../../auth/presentation/auth_controller.dart';

/// The training part of GET /freelancer/readiness. The server decides every status; this only reads it.
class TrainingReadiness {
  const TrainingReadiness({
    required this.enabled,
    required this.status,
    required this.required,
    required this.entitled,
    this.candidateId,
    this.candidateExpiresAt,
    this.continueUrl,
    this.lessons,
    this.tasks,
    this.finalAssessment,
    this.syncDelayed = false,
    this.lastSyncedAt,
  });

  final bool enabled;
  final String status;
  final bool required;
  final bool entitled;
  final String? candidateId;
  final DateTime? candidateExpiresAt;
  final Uri? continueUrl;

  /// (done, total). Null until StudyzHouse sent a real state.
  final (int, int)? lessons;
  final (int, int)? tasks;
  final String? finalAssessment;
  final bool syncDelayed;
  final DateTime? lastSyncedAt;

  bool get qualified => status == 'qualified';
  bool get linkingUnfinished => status == 'link_pending' || status == 'link_confirm';

  /// Null for an unknown version, so an older app hides the feature instead of guessing.
  static TrainingReadiness? fromResponse(dynamic body) {
    final data = body is Map ? body['data'] : null;
    if (data is! Map || data['version'] != 1 || data['training'] is! Map) return null;
    final training = data['training'] as Map;
    final features = data['features'] is Map ? data['features'] as Map : const {};
    final entitlement = data['trainingEntitlement'];
    final progress = training['progress'];
    (int, int)? count(String done, String total) {
      if (progress is! Map || progress[done] is! int || progress[total] is! int) return null;
      return (progress[done] as int, progress[total] as int);
    }

    final candidate = training['candidate'];
    return TrainingReadiness(
      enabled: features['training'] == true,
      status: '${training['status'] ?? 'unavailable'}',
      required: training['required'] == true,
      entitled: entitlement is Map && entitlement['entitled'] == true,
      candidateId: candidate is Map ? candidate['id'] as String? : null,
      candidateExpiresAt: candidate is Map ? DateTime.tryParse('${candidate['expiresAt'] ?? ''}') : null,
      continueUrl: httpsUri(training['continueUrl']),
      lessons: count('completedRequiredLessons', 'requiredLessons'),
      tasks: count('passedRequiredTasks', 'requiredTasks'),
      finalAssessment: training['finalAssessment'] as String?,
      syncDelayed: training['syncDelayed'] == true,
      lastSyncedAt: DateTime.tryParse('${training['lastSyncedAt'] ?? ''}')?.toLocal(),
    );
  }

  static Uri? httpsUri(dynamic raw) {
    final uri = raw is String ? Uri.tryParse(raw) : null;
    return uri != null && uri.isScheme('https') && uri.host.isNotEmpty ? uri : null;
  }
}

enum TrainingAction { none, link, restart, awaitCode, confirm, open, refresh, support }

/// What the main button does. An unknown status gets no button.
TrainingAction trainingActionFor(TrainingReadiness r) {
  switch (r.status) {
    case 'link_pending':
      return TrainingAction.awaitCode;
    case 'not_linked':
      return r.entitled ? TrainingAction.link : TrainingAction.none;
    case 'link_expired':
      return r.entitled ? TrainingAction.restart : TrainingAction.none;
    case 'link_confirm':
      return r.candidateId == null ? TrainingAction.none : TrainingAction.confirm;
    case 'linked':
    case 'lessons_in_progress':
    case 'tasks_in_progress':
    case 'tasks_revision':
    case 'assessment_ready':
    case 'assessment_in_progress':
    case 'assessment_failed':
      return r.continueUrl == null ? TrainingAction.none : TrainingAction.open;
    case 'result_processing':
      return TrainingAction.refresh;
    case 'revoked':
      return TrainingAction.support;
    default:
      return TrainingAction.none;
  }
}

typedef TrainingRefresh = ({bool synced, String? trainingStatus});

class TrainingApi {
  TrainingApi(this._dio);

  final Dio _dio;
  static final _slow = Options(receiveTimeout: const Duration(seconds: 40));

  /// Null while the server has the feature off (404), as on every server today.
  Future<TrainingReadiness?> fetch() async {
    try {
      final response = await _dio.get<dynamic>('/freelancer/readiness');
      return TrainingReadiness.fromResponse(response.data);
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      rethrow;
    }
  }

  Future<Uri?> startLink({required bool restart}) async {
    final response = await _dio.post<dynamic>(
      '/freelancer/training/link',
      data: {'consent': true, 'restart': restart},
      options: _slow,
    );
    final data = response.data is Map ? (response.data as Map)['data'] : null;
    return data is Map ? TrainingReadiness.httpsUri(data['activationUrl']) : null;
  }

  /// Asks StudyzHouse again. The training status is null on servers that do not send it.
  Future<TrainingRefresh> refresh() async {
    final response = await _dio.post<dynamic>('/freelancer/training/link/refresh', options: _slow);
    final data = response.data is Map ? (response.data as Map)['data'] : null;
    return data is Map
        ? (synced: data['synced'] != false, trainingStatus: data['trainingStatus'] as String?)
        : (synced: true, trainingStatus: null);
  }

  Future<void> confirm({required String candidateId, required String code, String? password}) => _dio.post<dynamic>(
        '/freelancer/training/link/confirm',
        data: {
          'candidateId': candidateId,
          'confirmationCode': code,
          'consent': true,
          if (password != null && password.isNotEmpty) 'currentPassword': password,
        },
        options: _slow,
      );
}

final trainingApiProvider = Provider<TrainingApi>((ref) => TrainingApi(ref.watch(dioProvider)));

final trainingReadinessProvider = FutureProvider.autoDispose<TrainingReadiness?>((ref) async {
  final auth = ref.watch(authControllerProvider);
  if (!auth.isAuthenticated || auth.user?.usesFreelancerExperience != true) return null;
  return ref.read(trainingApiProvider).fetch();
});

String get trainingRequiredMessage => tr('أكمل التدريب المهني أولاً لتتمكن من استلام الطلبات.');

bool isTrainingRequiredCode(String? code) =>
    const {'TRAINING_REQUIRED', 'MEMBERSHIP_TRAINING_REQUIRED'}.contains(code?.trim().toUpperCase());

bool isTrainingRequiredError(Object error) {
  final data = error is DioException ? error.response?.data : null;
  return data is Map && isTrainingRequiredCode('${data['code'] ?? data['publicCode'] ?? ''}');
}

/// Mandatory training that is not finished. Unknown is not a block here: the server decides.
bool trainingBlocksWork(TrainingReadiness? r) => r != null && r.required && !r.qualified;
