import 'package:flutter/material.dart';

import '../../../core/i18n/i18n.dart';
import '../../../core/theme/app_colors.dart';
import '../data/super_admin_kyc_models.dart';
import '../data/super_admin_pantry_models.dart';

class IdentityRecapturePayload {
  const IdentityRecapturePayload({required this.sides, required this.reasonCode, this.notes});

  final String sides;
  final String reasonCode;
  final String? notes;
}

/// Explicit confirmation for «طلب إعادة تصوير الهوية». Never bulk: one approved request at a time.
Future<IdentityRecapturePayload?> showIdentityRecaptureDialog(BuildContext context) {
  return showDialog<IdentityRecapturePayload>(
    context: context,
    barrierDismissible: false,
    builder: (_) => const IdentityRecaptureDialog(),
  );
}

class IdentityRecaptureDialog extends StatefulWidget {
  const IdentityRecaptureDialog({super.key});

  @override
  State<IdentityRecaptureDialog> createState() => _IdentityRecaptureDialogState();
}

class _IdentityRecaptureDialogState extends State<IdentityRecaptureDialog> {
  final _notes = TextEditingController();
  String _sides = 'both';
  String? _reason;
  bool _ack = false;
  bool _submitted = false;

  @override
  void initState() {
    super.initState();
    _notes.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _notes.dispose();
    super.dispose();
  }

  String? get _error =>
      validateIdentityRecaptureInput(sides: _sides, reasonCode: _reason, notes: _notes.text, acknowledged: _ack);

  void _submit() {
    if (_submitted || _error != null) return;
    _submitted = true;
    final notes = _notes.text.trim();
    Navigator.of(context).pop(
      IdentityRecapturePayload(sides: _sides, reasonCode: _reason!, notes: notes.isEmpty ? null : notes),
    );
  }

  @override
  Widget build(BuildContext context) {
    final error = _error;
    return AlertDialog(
      title: Text(tr('طلب إعادة تصوير الهوية')),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(tr('الوجه المطلوب'), style: const TextStyle(fontWeight: FontWeight.w700)),
            RadioGroup<String>(
              groupValue: _sides,
              onChanged: (v) => setState(() => _sides = v ?? _sides),
              child: Column(
                children: [
                  for (final s in identityRecaptureSides)
                    RadioListTile<String>(
                      key: Key('sa-recapture-side-$s'),
                      value: s,
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text(identityRecaptureSideLabel(s)),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            DropdownButtonFormField<String>(
              key: const Key('sa-recapture-reason'),
              initialValue: _reason,
              isExpanded: true,
              decoration: InputDecoration(labelText: tr('سبب إعادة التصوير')),
              items: [
                for (final r in identityRecaptureReasons)
                  DropdownMenuItem(value: r, child: Text(identityRecaptureReasonLabel(r))),
              ],
              onChanged: (v) => setState(() => _reason = v),
            ),
            const SizedBox(height: 8),
            TextField(
              key: const Key('sa-recapture-notes'),
              controller: _notes,
              minLines: 2,
              maxLines: 4,
              maxLength: 1000,
              decoration: InputDecoration(
                labelText: _reason == 'other' ? tr('توضيح (مطلوب)') : tr('ملاحظات (اختياري)'),
              ),
            ),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFFFFF7ED),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: const Color(0xFFFDBA74)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(tr('ما الذي سيحدث:'), style: const TextStyle(fontWeight: FontWeight.w700)),
                  const SizedBox(height: 4),
                  for (final line in [
                    tr('يتوقف اعتبار الهوية معتمدة حاليًا حتى تُراجع الصور الجديدة.'),
                    tr('تُستبعد الهوية من أرشيف الهويات المقبولة ومن التنزيلات الجديدة.'),
                    tr('لا يمكن سحب ملفات ZIP أو صور تم تنزيلها سابقًا.'),
                    tr('يُرسل إشعار للمستقل لفتح شاشة التصوير.'),
                    tr('يبقى سجل الاعتماد السابق محفوظًا، ولا تتغير العضوية أو المدفوعات.'),
                  ])
                    Text('• $line', style: const TextStyle(fontSize: 13, height: 1.4)),
                ],
              ),
            ),
            CheckboxListTile(
              key: const Key('sa-recapture-ack'),
              value: _ack,
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              onChanged: (v) => setState(() => _ack = v == true),
              title: Text(tr('أفهم نتائج هذا الإجراء وأؤكد طلب إعادة التصوير.')),
            ),
            if (error != null && (_reason != null || _ack))
              Text(error, style: const TextStyle(color: AppColors.error, fontSize: 12)),
          ],
        ),
      ),
      actions: [
        TextButton(
          key: const Key('sa-recapture-cancel'),
          onPressed: () => Navigator.of(context).pop(),
          child: Text(tr('إلغاء')),
        ),
        FilledButton(
          key: const Key('sa-recapture-submit'),
          onPressed: error == null && !_submitted ? _submit : null,
          child: Text(tr('تأكيد طلب إعادة التصوير')),
        ),
      ],
    );
  }
}

/// Open recapture shown on the request workspace.
class IdentityOpenRecapturePanel extends StatelessWidget {
  const IdentityOpenRecapturePanel({super.key, required this.recapture});

  final SuperAdminKycRecapture recapture;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('sa-kyc-open-recapture'),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xFFF5F3FF),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: const Color(0xFFC4B5FD)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(tr('بانتظار إعادة التصوير'), style: const TextStyle(fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          Text('${tr('الوجه المطلوب')}: ${identityRecaptureSideLabel(recapture.sides)}'),
          Text('${tr('السبب')}: ${identityRecaptureReasonLabel(recapture.reasonCode)}'),
          if (recapture.notes != null) Text('${tr('ملاحظات')}: ${recapture.notes}'),
          Text('${tr('طلبه')}: ${recapture.requestedByName ?? '—'} · ${formatSuperAdminDate(recapture.createdAt)}'),
        ],
      ),
    );
  }
}
