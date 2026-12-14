import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:basefyio/basefyio.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:test/test.dart';

import 'package:basefyio/src/functions.dart' show defaultFunctionsTimeout;
import 'package:basefyio/src/http.dart';

import 'helpers.dart';

http.Response ok([String body = '{}']) =>
    http.Response(body, 200, headers: {'content-type': 'application/json'});

Future<FunctionsException> failure(Future<Object?> call) async {
  try {
    await call;
  } on FunctionsException catch (e) {
    return e;
  }
  fail('expected a FunctionsException');
}

void main() {
  group('request building', () {
    test('builds the URL from the base, name and sub-path, no project id',
        () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok(), projectId: null);
      await bf.functions.invoke('hello/world sub');
      expect(seen.last.url.toString(),
          'https://example.test/api/functions/v1/hello/world%20sub');
      expect(seen.last.method, 'POST');
    });

    test('encodes the query', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('hello', query: {'a': 'x y', 'b': '&=?'});
      expect(seen.last.url.path, '/api/functions/v1/hello');
      expect(seen.last.url.queryParameters, {'a': 'x y', 'b': '&=?'});
      expect(seen.last.url.query, isNot(contains('&=?')));
    });

    test('rejects structurally unsafe names before any request', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      for (final bad in [
        '',
        '/hello',
        'hello/',
        'a//b',
        '.',
        '..',
        'a/../b',
        'a/./b',
        'a?x=1',
        'a#frag',
      ]) {
        await expectLater(bf.functions.invoke(bad), throwsArgumentError,
            reason: bad);
        await expectLater(bf.functions.invokeStream(bad), throwsArgumentError,
            reason: bad);
      }
      expect(seen.requests, isEmpty);
    });

    test('percent-encodes each segment', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('a%b/c d');
      expect(seen.last.url.path, '/api/functions/v1/a%25b/c%20d');
    });

    test('allowed methods are sent, others are rejected', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      for (final m in ['GET', 'PUT', 'PATCH', 'DELETE', 'POST']) {
        await bf.functions.invoke('f', method: m);
        expect(seen.last.method, m);
      }
      await bf.functions.invoke('f', method: 'get');
      expect(seen.last.method, 'GET');
      await expectLater(
          bf.functions.invoke('f', method: 'TRACE'), throwsArgumentError);
    });
  });

  group('headers', () {
    test('apikey is always sent and cannot be overridden', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f');
      expect(seen.last.headers['apikey'], 'anon-key');
      await bf.functions
          .invoke('f', headers: {'apikey': 'evil', 'ApiKey': 'evil2'});
      expect(seen.last.headers['apikey'], 'anon-key');
    });

    test('no Authorization without a session', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f');
      expect(seen.last.headers.containsKey('Authorization'), isFalse);
    });

    test('session bearer is sent when signed in', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      bf.auth.setAccessToken('user-token');
      await bf.functions.invoke('f');
      expect(seen.last.headers['Authorization'], 'Bearer user-token');
    });

    test('an explicit Authorization wins over the session', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      bf.auth.setAccessToken('user-token');
      await bf.functions.invoke('f', headers: {'authorization': 'Bearer mine'});
      expect(seen.last.headers['Authorization'], 'Bearer mine');
      expect(seen.last.headers['authorization'], 'Bearer mine');
    });

    test('per-call headers win over client-wide headers', () async {
      final seen = Seen();
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        headers: {'x-a': 'client', 'x-b': 'client'},
        httpClient: MockClient((req) async {
          seen.requests.add(req);
          return ok();
        }),
      );
      await bf.functions.invoke('f', headers: {'x-a': 'call'});
      expect(seen.last.headers['x-a'], 'call');
      expect(seen.last.headers['x-b'], 'client');
    });
  });

  group('request body', () {
    test('no body: no body and no Content-Type', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f');
      expect(seen.last.bodyBytes, isEmpty);
      expect(seen.last.headers.containsKey('Content-Type'), isFalse);
    });

    test('map and list are JSON', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f', body: {
        'a': 1,
        'b': [true]
      });
      expect(seen.last.headers['content-type'], startsWith('application/json'));
      expect(jsonDecode(seen.last.body), {
        'a': 1,
        'b': [true]
      });
      await bf.functions.invoke('f', body: <Object>['x', 2]);
      expect(seen.last.headers['content-type'], startsWith('application/json'));
      expect(jsonDecode(seen.last.body), ['x', 2]);
    });

    test('an encodable value is JSON', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f', body: _Point(1, 2));
      expect(jsonDecode(seen.last.body), {'x': 1, 'y': 2});
      expect(seen.last.headers['content-type'], startsWith('application/json'));
    });

    test('a string is text/plain utf-8', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f', body: 'héllo');
      expect(seen.last.headers['content-type'], 'text/plain; charset=utf-8');
      expect(seen.last.bodyBytes, utf8.encode('héllo'));
    });

    test('bytes are octet-stream', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f', body: Uint8List.fromList([1, 2, 3, 255]));
      expect(seen.last.headers['content-type'], 'application/octet-stream');
      expect(seen.last.bodyBytes, [1, 2, 3, 255]);
    });

    test('a caller Content-Type wins', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f',
          body: {'a': 1}, headers: {'content-type': 'application/vnd.x+json'});
      expect(seen.last.headers['content-type'], 'application/vnd.x+json');
      await bf.functions.invoke('f',
          body: Uint8List.fromList([9]),
          headers: {'Content-Type': 'image/png'});
      expect(seen.last.headers['Content-Type'], 'image/png');
      expect(seen.last.headers['content-type'], 'image/png');
    });
  });

  group('response decoding', () {
    test('json by content type', () async {
      final bf = client(Seen(), (_) async => ok('{"n":1}'));
      final r = await bf.functions.invoke('f');
      expect(r.status, 200);
      expect(r.data, {'n': 1});
      expect(r.json, {'n': 1});
      expect(r.text, '{"n":1}');
      expect(r.bodyBytes, utf8.encode('{"n":1}'));
    });

    test('json with charset and +json', () async {
      var type = 'application/json; charset=utf-8';
      final bf = client(
          Seen(),
          (_) async =>
              http.Response('[1]', 200, headers: {'content-type': type}));
      expect((await bf.functions.invoke('f')).data, [1]);
      type = 'application/problem+json';
      expect((await bf.functions.invoke('f')).data, [1]);
    });

    test('text by content type', () async {
      final bf = client(
          Seen(),
          (_) async => http.Response('hi', 200,
              headers: {'content-type': 'text/plain; charset=utf-8'}));
      expect((await bf.functions.invoke('f')).data, 'hi');
    });

    test('bytes otherwise, headers lower-cased', () async {
      final bf = client(
          Seen(),
          (_) async => http.Response.bytes([0, 1, 2], 200,
              headers: {
                'Content-Type': 'application/octet-stream',
                'X-Y': 'z'
              }));
      final r = await bf.functions.invoke('f');
      expect(r.data, isA<Uint8List>());
      expect(r.data, [0, 1, 2]);
      expect(r.headers['x-y'], 'z');
    });

    test('empty body decodes to null json', () async {
      final bf = client(Seen(), (_) async => http.Response('', 204));
      final r = await bf.functions.invoke('f');
      expect(r.status, 204);
      expect(r.json, isNull);
    });
  });

  group('errors', () {
    for (final header in [
      'x-bf-relay-error',
      'X-Relay-Error',
      'X-BF-Relay-Error'
    ]) {
      test('relay by $header', () async {
        final bf = client(
            Seen(),
            (_) async => http.Response(
                jsonEncode({
                  'code': 'function_not_found',
                  'message': 'no such function'
                }),
                404,
                headers: {'content-type': 'application/json', header: 'true'}));
        final e = await failure(bf.functions.invoke('f'));
        expect(e.kind, FunctionsErrorKind.relay);
        expect(e.status, 404);
        expect(e.code, 'function_not_found');
        expect(e.message, 'no such function');
        expect(e, isA<BasefyioException>());
        expect(e.response!.status, 404);
      });
    }

    test('relay with a non-JSON body is still relay', () async {
      final bf = client(
          Seen(),
          (_) async => http.Response('upstream exploded', 502, headers: {
                'x-bf-relay-error': 'true',
                'content-type': 'text/plain'
              }));
      final e = await failure(bf.functions.invoke('f'));
      expect(e.kind, FunctionsErrorKind.relay);
      expect(e.status, 502);
      expect(e.code, isNull);
      expect(e.message, 'upstream exploded');
      expect(e.response!.text, 'upstream exploded');
    });

    test('a relay header that is not true is not relay', () async {
      final bf = client(
          Seen(),
          (_) async =>
              http.Response('x', 500, headers: {'x-relay-error': 'false'}));
      expect((await failure(bf.functions.invoke('f'))).kind,
          FunctionsErrorKind.http);
    });

    test("a function's own 404 is http with the body intact", () async {
      final bf = client(
          Seen(),
          (_) async => http.Response('{"error":"no row"}', 404,
              headers: {'content-type': 'application/json', 'x-custom': 'v'}));
      final e = await failure(bf.functions.invoke('f'));
      expect(e.kind, FunctionsErrorKind.http);
      expect(e.status, 404);
      expect(e.response!.json, {'error': 'no row'});
      expect(e.response!.headers['x-custom'], 'v');
    });

    test("a function's own 500 is http with the body intact", () async {
      final bf = client(Seen(), (_) async => http.Response('boom', 500));
      final e = await failure(bf.functions.invoke('f'));
      expect(e.kind, FunctionsErrorKind.http);
      expect(e.status, 500);
      expect(e.response!.text, 'boom');
      expect(e.response!.bodyBytes, utf8.encode('boom'));
    });

    test('transport failure', () async {
      final bf =
          client(Seen(), (_) async => throw http.ClientException('offline'));
      final e = await failure(bf.functions.invoke('f'));
      expect(e.kind, FunctionsErrorKind.transport);
      expect(e.status, isNull);
      expect(e.response, isNull);
      expect(e.message, contains('offline'));
    });

    test('timeout is transport', () async {
      final bf = client(Seen(), (_) => Completer<http.Response>().future);
      final e = await failure(
          bf.functions.invoke('f', timeout: const Duration(milliseconds: 20)));
      expect(e.kind, FunctionsErrorKind.transport);
      expect(e.message, contains('timed out'));
    });

    test('timeout is one deadline for headers plus body', () async {
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        httpClient: MockClient.streaming((req, _) async {
          await Future<void>.delayed(const Duration(milliseconds: 300));
          return http.StreamedResponse(
              Stream<List<int>>.fromFuture(Future<List<int>>.delayed(
                  const Duration(milliseconds: 300), () => [1])),
              200);
        }),
      );
      final e = await failure(
          bf.functions.invoke('f', timeout: const Duration(milliseconds: 400)));
      expect(e.kind, FunctionsErrorKind.transport);
      expect(e.message, contains('timed out'));
    });

    test('no retries on failure', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => http.Response('x', 503));
      await failure(bf.functions.invoke('f'));
      expect(seen.requests, hasLength(1));
    });
  });

  group('timeout', () {
    test(
        'the default for invoke and invokeStream is 150 s, not the 30 s data default',
        () async {
      expect(defaultFunctionsTimeout, const Duration(seconds: 150));
      final spy = _Spy();
      final fns = FunctionsClient(spy);
      await fns.invoke('f');
      await fns.invokeStream('f');
      expect(spy.timeouts,
          [const Duration(seconds: 150), const Duration(seconds: 150)]);
      expect(spy.timeout, const Duration(seconds: 30));
      await fns.invoke('f', timeout: const Duration(seconds: 5));
      expect(spy.timeouts.last, const Duration(seconds: 5));
    });
  });

  group('streaming', () {
    http.StreamedResponse streamed(Stream<List<int>> body, int status,
            [Map<String, String> headers = const {}]) =>
        http.StreamedResponse(body, status, headers: headers);

    test('returns at headers and yields chunks one by one', () async {
      final controller = StreamController<List<int>>();
      Uri? seenUrl;
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        httpClient: MockClient.streaming((req, _) async {
          seenUrl = req.url;
          return streamed(
              controller.stream, 200, {'Content-Type': 'text/event-stream'});
        }),
      );
      final r = await bf.functions.invokeStream('f', body: {'q': 1});
      // The body is still open, yet the call already returned.
      expect(r.status, 200);
      expect(r.headers['content-type'], 'text/event-stream');
      expect(seenUrl!.path, '/api/functions/v1/f');
      final got = <String>[];
      final sub = r.stream.listen((c) => got.add(utf8.decode(c)));
      controller.add(utf8.encode('data: 1\n\n'));
      await Future<void>.delayed(Duration.zero);
      expect(got, ['data: 1\n\n']);
      controller.add(utf8.encode('data: 2\n\n'));
      await Future<void>.delayed(Duration.zero);
      expect(got, ['data: 1\n\n', 'data: 2\n\n']);
      final done = sub.asFuture<void>();
      await controller.close();
      await done;
    });

    test('a non-2xx streamed answer is raised as http', () async {
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        httpClient: MockClient.streaming((req, _) async => streamed(
            Stream.fromIterable([utf8.encode('{"e":'), utf8.encode('1}')]),
            418,
            {'content-type': 'application/json'})),
      );
      final e = await failure(bf.functions.invokeStream('f'));
      expect(e.kind, FunctionsErrorKind.http);
      expect(e.status, 418);
      expect(e.response!.json, {'e': 1});
    });

    test('a non-2xx streamed answer is raised as relay', () async {
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        httpClient: MockClient.streaming((req, _) async => streamed(
            Stream.value(
                utf8.encode('{"code":"rate_limited","message":"slow down"}')),
            429,
            {'x-relay-error': 'true'})),
      );
      final e = await failure(bf.functions.invokeStream('f'));
      expect(e.kind, FunctionsErrorKind.relay);
      expect(e.code, 'rate_limited');
      expect(e.message, 'slow down');
    });

    test('a failure before headers is transport', () async {
      final bf =
          client(Seen(), (_) async => throw http.ClientException('down'));
      final e = await failure(bf.functions.invokeStream('f'));
      expect(e.kind, FunctionsErrorKind.transport);
    });

    test('the timeout covers the wait for headers only', () async {
      final controller = StreamController<List<int>>();
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        httpClient: MockClient.streaming(
            (req, _) async => streamed(controller.stream, 200)),
      );
      final r = await bf.functions
          .invokeStream('f', timeout: const Duration(milliseconds: 20));
      await Future<void>.delayed(const Duration(milliseconds: 60));
      final first = r.stream.first;
      controller.add([1, 2]);
      expect(await first, [1, 2]);
      await controller.close();
    });
  });

  group('contract clarifications', () {
    test('only typed byte data is octet-stream; every other list is JSON',
        () async {
      final seen = Seen();
      final bf = client(seen, (_) async => ok());
      await bf.functions.invoke('f', body: [1, 2, 3]);
      expect(seen.last.headers['content-type'], startsWith('application/json'));
      expect(jsonDecode(seen.last.body), [1, 2, 3]);
      await bf.functions.invoke('f', body: <int>[]);
      expect(seen.last.headers['content-type'], startsWith('application/json'));
      expect(seen.last.body, '[]');
      await bf.functions.invoke('f', body: Uint8List.fromList([1, 2, 3]));
      expect(seen.last.headers['content-type'], 'application/octet-stream');
      expect(seen.last.bodyBytes, [1, 2, 3]);
      await bf.functions.invoke('f', body: Int32List.fromList([1, 2]));
      expect(seen.last.headers['content-type'], 'application/octet-stream');
      expect(seen.last.bodyBytes, [1, 0, 0, 0, 2, 0, 0, 0]);
      await bf.functions.invoke('f', body: Uint8List.fromList([9]).buffer);
      expect(seen.last.headers['content-type'], 'application/octet-stream');
      expect(seen.last.bodyBytes, [9]);
      // A view into a larger buffer sends only the view.
      final big = Uint8List.fromList([0, 1, 2, 3, 4]);
      await bf.functions.invoke('f', body: Uint8List.sublistView(big, 1, 4));
      expect(seen.last.bodyBytes, [1, 2, 3]);
    });

    BasefyioClient withClientContentType(Seen seen) => BasefyioClient(
          url: 'https://example.test',
          key: 'anon-key',
          headers: {'Content-Type': 'application/json'},
          httpClient: MockClient((req) async {
            seen.requests.add(req);
            return ok();
          }),
        );

    test('no body sends no Content-Type even with a client-wide one', () async {
      final seen = Seen();
      final bf = withClientContentType(seen);
      await bf.functions.invoke('f');
      expect(seen.last.headers.containsKey('content-type'), isFalse);
      await bf.functions.invoke('f', method: 'GET');
      expect(seen.last.headers.containsKey('content-type'), isFalse);
    });

    test('a Content-Type on the call is sent even without a body', () async {
      final seen = Seen();
      final bf = withClientContentType(seen);
      await bf.functions.invoke('f', headers: {'Content-Type': 'text/x-a'});
      expect(seen.last.headers['content-type'], 'text/x-a');
    });

    for (final blank in ['', '   ']) {
      test('a blank per-call Authorization ("$blank") is ignored, signed in',
          () async {
        final seen = Seen();
        final bf = client(seen, (_) async => ok());
        bf.auth.setAccessToken('user-token');
        await bf.functions.invoke('f', headers: {'Authorization': blank});
        expect(seen.last.headers['authorization'], 'Bearer user-token');
      });

      test('a blank per-call Authorization ("$blank") is ignored, signed out',
          () async {
        final seen = Seen();
        final bf = client(seen, (_) async => ok());
        await bf.functions.invoke('f', headers: {'authorization': blank});
        expect(seen.last.headers.containsKey('authorization'), isFalse);
      });
    }

    http.Response relay(String body) => http.Response(body, 400, headers: {
          'x-bf-relay-error': 'true',
          'content-type': 'application/json'
        });

    test('a missing or null relay code is null, never "null"', () async {
      for (final body in [
        '{"message":"m"}',
        '{"code":null,"message":"m"}',
      ]) {
        final bf = client(Seen(), (_) async => relay(body));
        final e = await failure(bf.functions.invoke('f'));
        expect(e.kind, FunctionsErrorKind.relay);
        expect(e.code, isNull);
        expect(e.message, 'm');
      }
    });

    test('a numeric relay code becomes its string form', () async {
      final bf =
          client(Seen(), (_) async => relay('{"code":4291,"message":"slow"}'));
      final e = await failure(bf.functions.invoke('f'));
      expect(e.code, '4291');
    });

    http.StreamedResponse sse(Stream<List<int>> body) =>
        http.StreamedResponse(body, 200,
            headers: {'content-type': 'text/event-stream'});

    test('chunks without a line feed arrive one by one', () async {
      final controller = StreamController<List<int>>();
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        httpClient:
            MockClient.streaming((req, _) async => sse(controller.stream)),
      );
      final r = await bf.functions.invokeStream('f');
      final got = <String>[];
      final sub = r.stream.listen((c) => got.add(utf8.decode(c)));
      for (final piece in ['Hel', 'lo', ' wor', 'ld']) {
        controller.add(utf8.encode(piece));
        await Future<void>.delayed(Duration.zero);
        expect(got.last, piece);
      }
      expect(got, ['Hel', 'lo', ' wor', 'ld']);
      final done = sub.asFuture<void>();
      await controller.close();
      await done;
    });

    test('a stream that fails mid-way raises a transport error, not an end',
        () async {
      final controller = StreamController<List<int>>();
      final bf = BasefyioClient(
        url: 'https://example.test',
        key: 'anon-key',
        httpClient:
            MockClient.streaming((req, _) async => sse(controller.stream)),
      );
      final r = await bf.functions.invokeStream('f');
      final got = <String>[];
      final errors = <Object>[];
      var ended = false;
      final finished = Completer<void>();
      r.stream.listen((c) => got.add(utf8.decode(c)), onError: errors.add,
          onDone: () {
        ended = true;
        finished.complete();
      });
      controller.add(utf8.encode('one'));
      await Future<void>.delayed(Duration.zero);
      controller.addError(http.ClientException('connection lost'));
      await Future<void>.delayed(Duration.zero);
      expect(got, ['one']);
      expect(errors, hasLength(1));
      expect(errors.single, isA<FunctionsException>());
      expect((errors.single as FunctionsException).kind,
          FunctionsErrorKind.transport);
      await controller.close();
      await finished.future;
      expect(ended, isTrue);
      // The error arrived before the end: the stream did not simply finish.
      expect(errors, isNotEmpty);
    });
  });
}

class _Point {
  _Point(this.x, this.y);
  final int x, y;
  Map<String, Object?> toJson() => {'x': x, 'y': y};
}

class _Spy extends HttpLayer {
  _Spy()
      : super(
            baseUrl: 'https://example.test',
            apiKey: 'k',
            tokenProvider: () async => null,
            client: MockClient((_) async => http.Response('{}', 200)));
  final timeouts = <Duration?>[];

  @override
  Future<http.StreamedResponse> sendRaw(String method, String path,
      {Map<String, String>? query,
      List<int>? bodyBytes,
      String? contentType,
      Map<String, String>? extraHeaders,
      Duration? timeout}) {
    timeouts.add(timeout);
    return super.sendRaw(method, path, timeout: timeout);
  }
}
