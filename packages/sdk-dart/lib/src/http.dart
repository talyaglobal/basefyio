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

  /// [query] values are a string, or a list of strings for a key that is sent more than once.
  Future<http.Response> send(
    String method,
    String path, {
    Map<String, dynamic>? query,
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

  /// A raw send path for modules that need the answer as it is (Functions): any body, no throw on a
  /// non-2xx status, the body not read yet. It returns when the response headers arrive; [timeout]
  /// covers that wait only. `apikey` is always the project key and cannot be overridden; an explicit
  /// non-blank `Authorization` in [extraHeaders] wins over the session token (a blank one is ignored). A transport failure or a timeout
  /// is thrown as the original error ([TimeoutException] included) for the caller to classify.
  Future<http.StreamedResponse> sendRaw(
    String method,
    String path, {
    Map<String, String>? query,
    List<int>? bodyBytes,
    String? contentType,
    Map<String, String>? extraHeaders,
    Duration? timeout,
  }) async {
    var uri = Uri.parse('$baseUrl$path');
    if (query != null && query.isNotEmpty) {
      uri = uri.replace(queryParameters: query);
    }
    final request = http.Request(method, uri);
    request.headers.addAll(headers);
    if (bodyBytes != null) {
      if (contentType != null) request.headers['Content-Type'] = contentType;
      request.bodyBytes = bodyBytes;
    } else {
      // No body, no Content-Type, even a client-wide one. One set on the call itself is sent below.
      request.headers.remove('content-type');
    }
    var callerAuth = false;
    extraHeaders?.forEach((name, value) {
      final lower = name.toLowerCase();
      if (lower == 'apikey') return;
      if (lower == 'authorization') {
        // An empty or blank value is ignored: the session token is sent as usual.
        if (value.trim().isEmpty) return;
        callerAuth = true;
      }
      request.headers[name] = value;
    });
    request.headers['apikey'] = apiKey;
    if (!callerAuth) {
      final token = await tokenProvider();
      if (token != null && token.isNotEmpty) {
        request.headers['Authorization'] = 'Bearer $token';
      }
    }
    return client.send(request).timeout(timeout ?? this.timeout);
  }

  /// Send a request and decode the JSON body (null when there is none).
  Future<Object?> json(String method, String path,
      {Map<String, dynamic>? query,
      Object? json,
      Map<String, String>? extraHeaders,
      bool auth = true}) async {
    final response = await send(method, path,
        query: query, json: json, extraHeaders: extraHeaders, auth: auth);
    if (response.statusCode == 204 || response.bodyBytes.isEmpty) return null;
    if (!(response.headers['content-type'] ?? '').contains('application/json'))
      return null;
    try {
      return jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      throw BasefyioException('cannot decode the response');
    }
  }

  static BasefyioException errorFromResponse(http.Response response) {
    var message = 'Request failed with status ${response.statusCode}';
    String? code;
    String? details;
    try {
      final body = jsonDecode(utf8.decode(response.bodyBytes));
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
