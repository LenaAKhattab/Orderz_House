import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/dio_provider.dart';
import '../../auth/presentation/auth_controller.dart';

/// The training part of GET /freelancer/readiness. The server decides every status; this only reads it.
class TrainingReadiness {
  const TrainingReadiness({
    required this.enabled,
    required this.legacyCoursesRetired,
    required this.status,
    required this.required,
    required this.entitled,
    this.candidateId,
    this.continueUrl,
    this.lessons,
    this.tasks,
    this.finalAssessment,
    this.syncDelayed = false,
    this.lastSyncedAt,
  });

  final bool enabled;
  final bool legacyCoursesRetired;
  final String status;
  final bool required;
  final bool entitled;
  final String? candidateId;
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
      legacyCoursesRetired: features['legacyCoursesRetired'] == true,
      status: '${training['status'] ?? 'unavailable'}',
      required: training['required'] == true,
      entitled: entitlement is Map && entitlement['entitled'] == true,
      candidateId: candidate is Map ? candidate['id'] as String? : null,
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

enum TrainingAction { none, link, restart, confirm, open, refresh, support }

/// What the main button does. An unknown status gets no button.
TrainingAction trainingActionFor(TrainingReadiness r) {
  switch (r.status) {
    case 'not_linked':
    case 'link_pending':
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

  Future<void> refresh() => _dio.post<dynamic>('/freelancer/training/link/refresh', options: _slow);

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

/// The old courses are replaced by training only when the server says so.
bool coursesRetired(AsyncValue<TrainingReadiness?> value) => value.valueOrNull?.legacyCoursesRetired == true;
