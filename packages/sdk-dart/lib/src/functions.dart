import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'errors.dart';
import 'http.dart';

/// The default wait for [FunctionsClient.invoke]: the longest wall clock of any Functions plan.
const defaultFunctionsTimeout = Duration(seconds: 150);

/// Which kind of failure a [FunctionsException] is.
enum FunctionsErrorKind {
  /// The platform answered, not the function (`x-bf-relay-error` or `x-relay-error` is `true`).
  relay,

  /// The function answered with a non-2xx status. Its status, headers and body are on the exception.
  http,

  /// No response arrived: a network failure, a timeout or a cancellation.
  transport,
}

/// A function's answer: status, headers (names lower-cased) and the raw body.
class FunctionResponse {
  FunctionResponse(this.status, Map<String, String> headers, this.bodyBytes)
      : headers = Map.unmodifiable(
            {for (final e in headers.entries) e.key.toLowerCase(): e.value});

  final int status;
  final Map<String, String> headers;
  final Uint8List bodyBytes;

  String? get contentType => headers['content-type'];

  /// The body as UTF-8 text (invalid bytes become U+FFFD).
  String get text => utf8.decode(bodyBytes, allowMalformed: true);

  /// The body decoded as JSON (null for an empty body). Throws [FormatException] on invalid JSON.
  Object? get json => bodyBytes.isEmpty ? null : jsonDecode(text);

  /// Decoded by content type: JSON for `application/json` (and `+json`), a string for `text/*`, the
  /// raw bytes ([Uint8List]) otherwise. An empty JSON body gives null.
  Object? get data {
    final type = (contentType ?? '').toLowerCase();
    final mime = type.split(';').first.trim();
    if (mime == 'application/json' || mime.endsWith('+json')) return json;
    if (mime.startsWith('text/')) return text;
    return bodyBytes;
  }
}

/// A streamed answer: available as soon as the headers arrive. Listen to [stream] once.
class FunctionStreamResponse {
  FunctionStreamResponse(this.status, Map<String, String> headers, this.stream)
      : headers = Map.unmodifiable(
            {for (final e in headers.entries) e.key.toLowerCase(): e.value});

  final int status;
  final Map<String, String> headers;
  final Stream<List<int>> stream;
}

/// A failed Functions call. It is a [BasefyioException], so existing handlers keep working; [kind]
/// tells a platform answer from the function's own answer from a missing answer. [status] is null
/// for [FunctionsErrorKind.transport]; [code] is the platform's opaque error code on a relay error.
class FunctionsException extends BasefyioException {
  FunctionsException(
    super.message, {
    required this.kind,
    super.status,
    super.code,
    super.details,
    this.response,
  });

  final FunctionsErrorKind kind;

  /// The full answer for [FunctionsErrorKind.relay] and [FunctionsErrorKind.http]; null for transport.
  final FunctionResponse? response;

  @override
  String toString() =>
      'FunctionsException(${kind.name}): $message${status != null ? ' (status $status)' : ''}';
}

/// Call a project's Functions at `{base}/functions/v1/{name}`. The call needs Functions to be enabled
/// for the project. The client never retries: a call is not assumed to be idempotent.
class FunctionsClient {
  FunctionsClient(this._http);
  final HttpLayer _http;

  static const _methods = {'GET', 'POST', 'PUT', 'PATCH', 'DELETE'};

  /// Call a function and read the whole answer.
  ///
  /// [name] may carry a sub-path (`hello/world`). [body]: null sends no body (and no `Content-Type`,
  /// even a client-wide one); typed byte data ([Uint8List] and other [TypedData], or a [ByteBuffer])
  /// is sent as `application/octet-stream`; a [String] as `text/plain; charset=utf-8`; anything else
  /// is JSON-encoded, including every other [List] (`[1, 2, 3]` is a JSON array, not bytes). A
  /// `Content-Type` in [headers] wins over the inferred one and is sent even without a body. An
  /// empty or blank `Authorization` in [headers] is ignored.
  ///
  /// [timeout] covers the whole call and defaults to 150 s. Limit: on a timeout the call fails with a
  /// transport [FunctionsException], but the underlying request keeps running until the server ends
  /// it, because the `package:http` range this package supports (`^1.2.0`) cannot abort a request
  /// (abortable requests need 1.5.0, which needs Dart 3.4). Throws [FunctionsException] on a non-2xx answer or no answer,
  /// and [ArgumentError] for a malformed [name] or an unsupported [method].
  Future<FunctionResponse> invoke(
    String name, {
    Object? body,
    Map<String, String>? headers,
    String method = 'POST',
    Map<String, String>? query,
    Duration? timeout,
  }) async {
    final limit = timeout ?? defaultFunctionsTimeout;
    final clock = Stopwatch()..start();
    final response = await _start(name, body, headers, method, query, limit);
    final Uint8List bytes;
    try {
      // One deadline for headers and body: the body gets what the headers left.
      final left = limit - clock.elapsed;
      if (left <= Duration.zero) throw TimeoutException(null, limit);
      bytes = await response.stream.toBytes().timeout(left);
    } catch (e) {
      throw _transport(e);
    }
    final answer =
        FunctionResponse(response.statusCode, response.headers, bytes);
    if (response.statusCode >= 200 && response.statusCode < 300) return answer;
    throw _errorFor(answer);
  }

  /// Call a function and return as soon as the headers arrive; the body comes as chunks.
  /// [timeout] (default 150 s) covers the wait for headers only. A non-2xx answer is read to the end
  /// and thrown as a [FunctionsException], exactly as [invoke] does.
  Future<FunctionStreamResponse> invokeStream(
    String name, {
    Object? body,
    Map<String, String>? headers,
    String method = 'POST',
    Map<String, String>? query,
    Duration? timeout,
  }) async {
    final response = await _start(
        name, body, headers, method, query, timeout ?? defaultFunctionsTimeout);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final Uint8List bytes;
      try {
        bytes = await response.stream.toBytes();
      } catch (e) {
        throw _transport(e);
      }
      throw _errorFor(
          FunctionResponse(response.statusCode, response.headers, bytes));
    }
    final chunks = response.stream.handleError(
        (Object e) => throw _transport(e),
        test: (e) => e is! FunctionsException);
    return FunctionStreamResponse(
        response.statusCode, response.headers, chunks);
  }

  Future<http.StreamedResponse> _start(
    String name,
    Object? body,
    Map<String, String>? headers,
    String method,
    Map<String, String>? query,
    Duration timeout,
  ) async {
    final path = _path(name);
    final verb = method.toUpperCase();
    if (!_methods.contains(verb)) {
      throw ArgumentError.value(
          method, 'method', 'must be one of ${_methods.join(', ')}');
    }
    List<int>? bytes;
    String? contentType;
    if (body is TypedData || body is ByteBuffer) {
      final view = body is ByteBuffer
          ? body.asUint8List()
          : (body as TypedData)
              .buffer
              .asUint8List(body.offsetInBytes, body.lengthInBytes);
      bytes = view;
      contentType = 'application/octet-stream';
    } else if (body is String) {
      bytes = utf8.encode(body);
      contentType = 'text/plain; charset=utf-8';
    } else if (body != null) {
      bytes = utf8.encode(jsonEncode(body));
      contentType = 'application/json';
    }
    try {
      return await _http.sendRaw(verb, path,
          query: query,
          bodyBytes: bytes,
          contentType: contentType,
          extraHeaders: headers,
          timeout: timeout);
    } catch (e) {
      throw _transport(e);
    }
  }

  static String _path(String name) {
    if (name.isEmpty)
      throw ArgumentError.value(name, 'name', 'must not be empty');
    if (name.contains('?') || name.contains('#')) {
      throw ArgumentError.value(name, 'name', 'must not contain ? or #');
    }
    final segments = name.split('/');
    for (final s in segments) {
      if (s.isEmpty || s == '.' || s == '..') {
        throw ArgumentError.value(name, 'name',
            'must not have an empty, "." or ".." segment (no leading or trailing slash)');
      }
    }
    return '/functions/v1/${segments.map(Uri.encodeComponent).join('/')}';
  }

  static FunctionsException _transport(Object e) {
    if (e is FunctionsException) return e;
    if (e is TimeoutException) {
      return FunctionsException('the request timed out',
          kind: FunctionsErrorKind.transport);
    }
    return FunctionsException(e.toString(), kind: FunctionsErrorKind.transport);
  }

  static FunctionsException _errorFor(FunctionResponse r) {
    final relay = r.headers['x-bf-relay-error']?.toLowerCase() == 'true' ||
        r.headers['x-relay-error']?.toLowerCase() == 'true';
    var message = 'Request failed with status ${r.status}';
    String? code;
    String? details;
    if (relay) {
      try {
        final body = jsonDecode(r.text);
        if (body is Map) {
          final m = body['message'] ?? body['error'];
          if (m != null && '$m'.isNotEmpty) message = '$m';
          final c = body['code']; // missing or null: no code (never "null")
          if (c != null && '$c'.isNotEmpty) code = '$c';
          if (body['details'] != null && '${body['details']}'.isNotEmpty) {
            details = '${body['details']}';
          }
        }
      } catch (_) {
        final t = r.text.trim();
        if (t.isNotEmpty) message = t.length > 500 ? t.substring(0, 500) : t;
      }
    }
    return FunctionsException(message,
        kind: relay ? FunctionsErrorKind.relay : FunctionsErrorKind.http,
        status: r.status,
        code: code,
        details: details,
        response: r);
  }
}
