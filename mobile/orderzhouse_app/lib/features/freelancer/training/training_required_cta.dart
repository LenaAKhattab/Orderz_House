import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/i18n/i18n.dart';
import '../../../core/router/routes.dart';
import '../../../core/widgets/oh_widgets.dart';
import 'training_readiness.dart';

String get openTrainingLabel => tr('فتح التدريب المهني');

/// Button to the training screen. Shown when mandatory training is unfinished, or when [forced].
class TrainingRequiredCta extends ConsumerWidget {
  const TrainingRequiredCta({super.key, this.forced = false});

  final bool forced;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!forced && !trainingBlocksWork(ref.watch(trainingReadinessProvider).valueOrNull)) {
      return const SizedBox.shrink();
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: OhButton(label: openTrainingLabel, onPressed: () => context.push(AppRoutes.freelancerTraining)),
    );
  }
}
