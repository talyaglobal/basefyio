import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'errors.dart';

const defaultApiUrl = 'https://api.basefyio.com';

/// Strip trailing slashes and add the `/api` prefix when it is missing:
/// `https://api.basefyio.com` and `https://api.basefyio.com/api/` both become `https://api.basefyio.com/api`.
String normalizeBaseUrl(String url) {
  var base = url.trim().replaceAll(RegExp(r'/+$'), '');
  if (base.isEmpty) throw BasefyioException('url must not be empty');
  if (!base.endsWith('/api')) base = '$base/api';
  return base;
}

typedef TokenProvider = Future<String?> Function();

/// The layer every module shares: base URL, headers and how a failure is reported.
class HttpLayer {
  HttpLayer({
    required String baseUrl,
    required this.apiKey,
    required this.tokenProvider,
    Map<String, String>? headers,
    http.Client? client,
    this.timeout = const Duration(seconds: 30),
  })  : baseUrl = normalizeBaseUrl(baseUrl),
        headers = headers ?? const {},
        client = client ?? http.Client();

  final String baseUrl;
  final String apiKey;
  final Map<String, String> headers;
  final TokenProvider tokenProvider;
  final http.Client client;
  final Duration timeout;

  Future<http.Response> send(
    String method,
    String path, {
    Map<String, String>? query,
    Object? json,
    List<int>? bodyBytes,
    String? contentType,
    Map<String, String>? extraHeaders,
    bool auth = true,
  }) async {
    var uri = Uri.parse('$baseUrl$path');
    if (query != null && query.isNotEmpty)
      uri = uri.replace(queryParameters: query);
    final request = http.Request(method, uri);
    request.headers['apikey'] = apiKey;
    request.headers.addAll(headers);
    if (json != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(json);
    } else if (bodyBytes != null) {
      if (contentType != null) request.headers['Content-Type'] = contentType;
      request.bodyBytes = bodyBytes;
    }
    if (extraHeaders != null) request.headers.addAll(extraHeaders);
    if (auth) {
      final token = await tokenProvider();
      if (token != null && token.isNotEmpty)
        request.headers['Authorization'] = 'Bearer $token';
    }
    http.Response response;
    try {
      response = await http.Response.fromStream(
          await client.send(request).timeout(timeout));
    } on TimeoutException {
      throw BasefyioException('the request timed out');
    } catch (e) {
      throw BasefyioException(e.toString());
    }
    if (response.statusCode >= 200 && response.statusCode < 300)
      return response;
    throw errorFromResponse(response);
  }

  /// Send a request and decode the JSON body (null when there is none).
  Future<Object?> json(String method, String path,
      {Map<String, String>? query,
      Object? json,
      Map<String, String>? extraHeaders,
      bool auth = true}) async {
    final response = await send(method, path,
        query: query, json: json, extraHeaders: extraHeaders, auth: auth);
    if (response.statusCode == 204 || response.body.isEmpty) return null;
    if (!(response.headers['content-type'] ?? '').contains('application/json'))
      return null;
    try {
      return jsonDecode(response.body);
    } on FormatException {
      throw BasefyioException('cannot decode the response');
    }
  }

  static BasefyioException errorFromResponse(http.Response response) {
    var message = 'Request failed with status ${response.statusCode}';
    String? code;
    String? details;
    try {
      final body = jsonDecode(response.body);
      if (body is Map) {
        final raw = body['message'] ?? body['error'];
        if (raw is List) {
          final joined = raw.map((m) => '$m').join('; ');
          if (joined.isNotEmpty) message = joined;
        } else if (raw != null && '$raw'.isNotEmpty) {
          message = '$raw';
        }
        if (body['code'] != null && '${body['code']}'.isNotEmpty)
          code = '${body['code']}';
        if (body['details'] != null && '${body['details']}'.isNotEmpty)
          details = '${body['details']}';
      }
    } catch (_) {
      // not JSON: keep the status message
    }
    return BasefyioException(message,
        status: response.statusCode, code: code, details: details);
  }
}
