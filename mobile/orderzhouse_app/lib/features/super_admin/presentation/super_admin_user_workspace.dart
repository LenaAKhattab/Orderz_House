// Super Admin User Control Center 3.0 — Android parity panel.
//
// Shown inside the existing user screen for Super Admin only (ordinary Admin keeps the
// narrower user-ops view). The profile + executive status load in one request; history
// sections load lazily, one server page at a time, when the section is expanded.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/i18n/i18n.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/widgets/oh_widgets.dart';
import '../data/super_admin_api.dart';
import '../data/super_admin_user_workspace_models.dart';
import 'super_admin_queue_screens.dart' show OhLikeLoading;

final saUserWorkspaceProvider = FutureProvider.autoDispose.family<SaUserWorkspace, String>((ref, userId) async {
  final raw = await ref.read(superAdminApiProvider).fetchUserWorkspace(userId);
  return SaUserWorkspace.fromResponse(raw);
});

typedef SaSectionKey = ({String userId, String section, int page});

final saUserSectionProvider = FutureProvider.autoDispose.family<SaSectionPage, SaSectionKey>((ref, key) async {
  final raw = await ref
      .read(superAdminApiProvider)
      .fetchUserWorkspaceSection(key.userId, key.section, page: key.page, pageSize: 10);
  return SaSectionPage.fromResponse(raw);
});

Color _toneColor(String tone) => switch (tone) {
      'success' => const Color(0xFF15803D),
      'danger' => const Color(0xFFB91C1C),
      'warning' => const Color(0xFFB45309),
      _ => AppColors.textMuted,
    };

class SuperAdminUserWorkspacePanel extends ConsumerWidget {
  const SuperAdminUserWorkspacePanel({super.key, required this.userId});

  final String userId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(saUserWorkspaceProvider(userId));
    return async.when(
      loading: () => const Padding(
        padding: EdgeInsets.symmetric(vertical: 24),
        child: Center(child: OhLikeLoading()),
      ),
      error: (e, _) => OhCard(
        key: const Key('sa-ucc-error'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(tr('تعذّر تحميل الملف الكامل للمستخدم.'), style: const TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            OhButton(
              label: tr('إعادة المحاولة'),
              outlined: true,
              onPressed: () => ref.invalidate(saUserWorkspaceProvider(userId)),
            ),
          ],
        ),
      ),
      data: (ws) => Column(
        key: const Key('sa-ucc-panel'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _ExecutiveCard(ws: ws),
          for (final g in ws.groups) ...[
            const SizedBox(height: 12),
            _GroupCard(group: g),
          ],
          if (ws.legacyRestricted.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              trf('حقول حساسة مسجّلة ومخفية عمداً: {0}.', [ws.legacyRestricted.join(' · ')]),
              key: const Key('sa-ucc-legacy-restricted'),
              style: const TextStyle(color: AppColors.textMuted, fontSize: 12),
            ),
          ],
          for (final s in ws.lazySections) ...[
            const SizedBox(height: 12),
            _LazySectionCard(userId: userId, section: s),
          ],
        ],
      ),
    );
  }
}

class _ExecutiveCard extends StatelessWidget {
  const _ExecutiveCard({required this.ws});

  final SaUserWorkspace ws;

  @override
  Widget build(BuildContext context) {
    return OhCard(
      key: const Key('sa-ucc-executive'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(tr('الملخص التنفيذي للحساب'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final tile in ws.executive)
                ConstrainedBox(
                  constraints: const BoxConstraints(minWidth: 140, maxWidth: 220),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: _toneColor(tile.tone).withValues(alpha: 0.35)),
                      color: _toneColor(tile.tone).withValues(alpha: 0.06),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(tile.label, style: const TextStyle(fontSize: 11, color: AppColors.textMuted)),
                        const SizedBox(height: 2),
                        Text(tile.value, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
                      ],
                    ),
                  ),
                ),
            ],
          ),
          if (ws.ineligibleReasons.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              tr('لماذا لا يستطيع هذا المستخدم استلام الطلبات'),
              style: const TextStyle(fontWeight: FontWeight.w700, color: Color(0xFFB91C1C)),
            ),
            for (final r in ws.ineligibleReasons)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text('• $r', style: const TextStyle(fontSize: 13)),
              ),
          ],
        ],
      ),
    );
  }
}

class _GroupCard extends StatelessWidget {
  const _GroupCard({required this.group});

  final SaWorkspaceGroup group;

  @override
  Widget build(BuildContext context) {
    return OhCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(group.title, style: const TextStyle(fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          for (final f in group.fields)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    flex: 2,
                    child: Text(f.label, style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    flex: 3,
                    child: Text(
                      f.value ?? tr('غير مسجّل'),
                      style: f.value == null
                          ? const TextStyle(color: AppColors.textMuted, fontStyle: FontStyle.italic, fontSize: 13)
                          : const TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _LazySectionCard extends StatefulWidget {
  const _LazySectionCard({required this.userId, required this.section});

  final String userId;
  final String section;

  @override
  State<_LazySectionCard> createState() => _LazySectionCardState();
}

class _LazySectionCardState extends State<_LazySectionCard> {
  bool _open = false;
  int _page = 1;

  @override
  Widget build(BuildContext context) {
    return OhCard(
      key: Key('sa-ucc-section-${widget.section}'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            onTap: () => setState(() => _open = !_open),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      saWorkspaceSectionTitle(widget.section),
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                  ),
                  Icon(_open ? Icons.expand_less : Icons.expand_more),
                ],
              ),
            ),
          ),
          if (_open)
            Consumer(
              builder: (context, ref, _) {
                final key = (userId: widget.userId, section: widget.section, page: _page);
                final async = ref.watch(saUserSectionProvider(key));
                return async.when(
                  loading: () => const Padding(
                    padding: EdgeInsets.symmetric(vertical: 16),
                    child: Center(child: OhLikeLoading()),
                  ),
                  error: (e, _) => Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            tr('تعذّر تحميل هذا القسم.'),
                            style: const TextStyle(color: Color(0xFFB91C1C), fontWeight: FontWeight.w700),
                          ),
                        ),
                        TextButton(
                          onPressed: () => ref.invalidate(saUserSectionProvider(key)),
                          child: Text(tr('إعادة المحاولة')),
                        ),
                      ],
                    ),
                  ),
                  data: (pg) {
                    if (pg.notApplicable) {
                      return Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Text(tr('لا ينطبق على نوع هذا الحساب.'),
                            style: const TextStyle(color: AppColors.textMuted)),
                      );
                    }
                    if (pg.items.isEmpty) {
                      return Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Text(tr('لا توجد سجلات بعد.'), style: const TextStyle(color: AppColors.textMuted)),
                      );
                    }
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (final r in pg.items)
                          Builder(builder: (context) {
                            final row = saSectionRow(widget.section, r);
                            return Container(
                              margin: const EdgeInsets.only(top: 8),
                              padding: const EdgeInsets.all(10),
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(color: const Color(0x1F5B6684)),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(row.title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
                                  if (row.subtitle.trim().isNotEmpty) ...[
                                    const SizedBox(height: 3),
                                    Text(row.subtitle,
                                        style: const TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.4)),
                                  ],
                                ],
                              ),
                            );
                          }),
                        if (pg.pages > 1)
                          Padding(
                            padding: const EdgeInsets.only(top: 8),
                            child: Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                TextButton(
                                  key: Key('sa-ucc-${widget.section}-prev'),
                                  onPressed: _page > 1 ? () => setState(() => _page--) : null,
                                  child: Text(tr('السابق')),
                                ),
                                Text(trf('صفحة {0} من {1} · {2} سجل', [pg.page, pg.pages, pg.total]),
                                    style: const TextStyle(fontSize: 12, color: AppColors.textMuted)),
                                TextButton(
                                  key: Key('sa-ucc-${widget.section}-next'),
                                  onPressed: _page < pg.pages ? () => setState(() => _page++) : null,
                                  child: Text(tr('التالي')),
                                ),
                              ],
                            ),
                          ),
                      ],
                    );
                  },
                );
              },
            ),
        ],
      ),
    );
  }
}
