import '../../../core/network/json_helpers.dart';

class OrderFileDescriptor {
  const OrderFileDescriptor({
    required this.id,
    required this.displayName,
    this.purpose,
    this.unavailable = false,
  });

  final String id;
  final String displayName;
  final String? purpose;

  /// The original of an old attachment no longer exists in storage.
  final bool unavailable;

  bool get isBrief => purpose == null || purpose == 'brief' || purpose!.isEmpty;

  bool get isDelivery => purpose == 'delivery';

  factory OrderFileDescriptor.fromJson(Map<String, dynamic> json) {
    final id = readString(json, 'id', 'id');
    final rawName = readMapField<String>(json, 'originalName', 'original_name')?.trim();
    final displayName = rawName != null && rawName.isNotEmpty ? rawName : 'order-file-$id';
    return OrderFileDescriptor(
      id: id,
      displayName: displayName,
      purpose: readMapField<String>(json, 'purpose', 'purpose'),
      unavailable: json['unavailable'] == true,
    );
  }
}

List<OrderFileDescriptor> parseOrderFilesList(dynamic raw) {
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((e) => OrderFileDescriptor.fromJson(Map<String, dynamic>.from(e)))
      .where((f) => f.id.isNotEmpty)
      .toList();
}

List<OrderFileDescriptor> parseOrderFilesFromSubmissionJson(Map<String, dynamic> json) {
  return parseOrderFilesList(json['files']);
}
