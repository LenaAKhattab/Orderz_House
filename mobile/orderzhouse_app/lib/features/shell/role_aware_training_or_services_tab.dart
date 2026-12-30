import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/presentation/auth_controller.dart';
import '../categories/presentation/services_screen.dart';
import '../freelancer/training/training_screen.dart';

/// Shell tab 4: StudyzHouse training for freelancers, services for everyone else.
class RoleAwareTrainingOrServicesTab extends ConsumerWidget {
  const RoleAwareTrainingOrServicesTab({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isFreelancer = ref.watch(authControllerProvider).user?.usesFreelancerExperience == true;
    return isFreelancer ? const TrainingScreen() : const ServicesScreen();
  }
}
