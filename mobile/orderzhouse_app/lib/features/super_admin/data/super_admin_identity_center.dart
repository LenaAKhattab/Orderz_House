import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'super_admin_api.dart';
import 'super_admin_kyc_models.dart';

/// Identity Verification Center sections (same canonical statuses as the Web center).
const identityCenterSections = <String>['pending_review', 'approved', 'rejected', 'recapture_required', 'all'];

class IdentityCenterState {
  const IdentityCenterState({
    this.section = 'pending_review',
    this.query = '',
    this.sort = 'newest',
    this.items = const [],
    this.total = 0,
    this.page = 1,
    this.counts = const SuperAdminKycCounts(),
    this.loadingMore = false,
    this.loadFailed = false,
    this.schemaReady = true,
  });

  final String section;
  final String query;
  final String sort;
  final List<SuperAdminKycActivationItem> items;
  final int total;
  final int page;
  final SuperAdminKycCounts counts;
  final bool loadingMore;
  final bool loadFailed;
  final bool schemaReady;

  bool get hasMore => items.length < total;

  IdentityCenterState copyWith({
    String? section,
    String? query,
    String? sort,
    List<SuperAdminKycActivationItem>? items,
    int? total,
    int? page,
    SuperAdminKycCounts? counts,
    bool? loadingMore,
    bool? loadFailed,
    bool? schemaReady,
  }) {
    return IdentityCenterState(
      section: section ?? this.section,
      query: query ?? this.query,
      sort: sort ?? this.sort,
      items: items ?? this.items,
      total: total ?? this.total,
      page: page ?? this.page,
      counts: counts ?? this.counts,
      loadingMore: loadingMore ?? this.loadingMore,
      loadFailed: loadFailed ?? this.loadFailed,
      schemaReady: schemaReady ?? this.schemaReady,
    );
  }
}

/// Kept alive (not autoDispose) so section, search, sort and loaded pages survive opening a
/// request and coming back. Server-side paging; never loads documents for list items.
final superAdminIdentityCenterProvider = AsyncNotifierProvider<SuperAdminIdentityCenterNotifier, IdentityCenterState>(
  SuperAdminIdentityCenterNotifier.new,
);

class SuperAdminIdentityCenterNotifier extends AsyncNotifier<IdentityCenterState> {
  static const pageSize = 20;
  static const _timeout = Duration(seconds: 15);

  @override
  Future<IdentityCenterState> build() => _fetch(const IdentityCenterState());

  Future<IdentityCenterState> _fetch(IdentityCenterState base, {int page = 1}) async {
    final raw = await ref
        .read(superAdminApiProvider)
        .fetchKycActivationRequests(
          status: base.section == 'all' ? null : base.section,
          search: base.query,
          sort: base.sort,
          page: page,
          limit: pageSize,
        )
        .timeout(_timeout);
    final parsed = parseKycActivationList(raw);
    return base.copyWith(
      items: page == 1 ? parsed.items : [...base.items, ...parsed.items],
      total: parsed.total,
      page: page,
      counts: parsed.counts,
      loadingMore: false,
      loadFailed: false,
      schemaReady: parsed.schemaReady,
    );
  }

  IdentityCenterState get _current => state.valueOrNull ?? const IdentityCenterState();

  Future<void> _reload(IdentityCenterState base, {bool showLoading = true}) async {
    if (showLoading) state = const AsyncLoading<IdentityCenterState>().copyWithPrevious(state);
    state = await AsyncValue.guard(() => _fetch(base.copyWith(items: const [], total: 0)));
  }

  Future<void> setSection(String section) async {
    if (!identityCenterSections.contains(section) || section == _current.section) return;
    await _reload(_current.copyWith(section: section));
  }

  Future<void> setQuery(String query) async {
    final q = query.trim();
    if (q == _current.query) return;
    await _reload(_current.copyWith(query: q));
  }

  Future<void> setSort(String sort) async {
    final s = sort == 'oldest' ? 'oldest' : 'newest';
    if (s == _current.sort) return;
    await _reload(_current.copyWith(sort: s));
  }

  Future<void> refresh() => _reload(_current);

  /// Refresh counters + first page silently (after approve / reject / push).
  Future<void> refreshQuietly() => _reload(_current, showLoading: false);

  Future<void> loadMore() async {
    final cur = _current;
    if (cur.loadingMore || !cur.hasMore) return;
    state = AsyncData(cur.copyWith(loadingMore: true));
    try {
      state = AsyncData(await _fetch(cur, page: cur.page + 1));
    } catch (_) {
      state = AsyncData(cur.copyWith(loadingMore: false, loadFailed: true));
    }
  }
}
