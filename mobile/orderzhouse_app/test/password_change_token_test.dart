import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orderzhouse_app/core/network/api_client.dart';
import 'package:orderzhouse_app/core/storage/secure_token_storage.dart';

class _MemoryTokenStorage extends SecureTokenStorage {
  String? token = 'old';

  @override
  Future<String?> readAccessToken() async => token;

  @override
  Future<void> writeAccessToken(String value) async => token = value;
}

class _FixedAdapter implements HttpClientAdapter {
  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async => ResponseBody.fromString(
    jsonEncode({
      'success': true,
      'data': {'accessToken': 'new'},
    }),
    200,
    headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    },
  );

  @override
  void close({bool force = false}) {}
}

void main() {
  test('only a password change replaces the stored token', () async {
    final storage = _MemoryTokenStorage();
    final dio = Dio(BaseOptions(baseUrl: 'https://example.test/api'))
      ..httpClientAdapter = _FixedAdapter()
      ..interceptors.add(
        AuthInterceptor(tokenStorage: storage, onUnauthorized: () {}),
      );
    await dio.get<dynamic>('/profile/me');
    expect(storage.token, 'old');
    await dio.patch<dynamic>('/profile/password', data: {});
    expect(storage.token, 'new');
  });
}
