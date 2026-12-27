import 'package:dio/dio.dart';

import '../constants/api_constants.dart';
import '../i18n/i18n.dart';
import '../storage/secure_token_storage.dart';

class MobileClientInterceptor extends Interceptor {
  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    options.headers[ApiConstants.mobileClientTypeHeader] =
        ApiConstants.mobileClientTypeValue;
    // Opt-in server-side localization of system messages (web is unaffected by this header).
    options.headers['X-Client-Language'] = AppI18n.language.code;
    handler.next(options);
  }
}

class AuthInterceptor extends Interceptor {
  AuthInterceptor({
    required SecureTokenStorage tokenStorage,
    required void Function() onUnauthorized,
  })  : _tokenStorage = tokenStorage,
        _onUnauthorized = onUnauthorized;

  final SecureTokenStorage _tokenStorage;
  final void Function() _onUnauthorized;

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    final token = await _tokenStorage.readAccessToken();
    if (token != null && token.isNotEmpty) {
      options.headers['Authorization'] = 'Bearer $token';
    }
    handler.next(options);
  }

  /// A password change ends every earlier session; the server hands this device its new token.
  @override
  Future<void> onResponse(
    Response<dynamic> response,
    ResponseInterceptorHandler handler,
  ) async {
    if (response.requestOptions.path.endsWith('/profile/password')) {
      final body = response.data;
      final data = body is Map ? body['data'] : null;
      final token = data is Map ? data['accessToken'] : null;
      if (token is String && token.isNotEmpty) {
        await _tokenStorage.writeAccessToken(token);
      }
    }
    handler.next(response);
  }

  @override
  Future<void> onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    final status = err.response?.statusCode;
    final path = err.requestOptions.path;
    final isAuthEndpoint = path.contains('/auth/login') ||
        path.contains('/auth/register') ||
        path.contains('/auth/verify-register-otp') ||
        path.contains('/auth/forgot-password') ||
        path.contains('/auth/verify-forgot-password-otp') ||
        path.contains('/auth/reset-password');

    if (status == 401 && !isAuthEndpoint) {
      await _tokenStorage.clearAccessToken();
      _onUnauthorized();
    }
    handler.next(err);
  }
}
