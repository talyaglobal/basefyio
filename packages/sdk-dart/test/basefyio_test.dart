import 'dart:convert';

import 'package:basefyio/basefyio.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:test/test.dart';

class Seen {
  final List<http.Request> requests = [];
  http.Request get last => requests.last;
}

BasefyioClient client(
    Seen seen, Future<http.Response> Function(http.Request) handler,
    {String? projectId = 'p1'}) {
  return BasefyioClient(
    url: 'https://example.test',
    key: 'anon-key',
    projectId: projectId,
    httpClient: MockClient((req) {
      seen.requests.add(req);
      return handler(req);
    }),
  );
}

http.Response jsonResponse(Object body, [int status = 200]) =>
    http.Response(jsonEncode(body), status,
        headers: {'content-type': 'application/json'});

void main() {
  group('client', () {
    test('adds the /api prefix to the base url', () {
      expect(BasefyioClient(url: 'https://a.test', key: 'k').apiUrl,
          'https://a.test/api');
      expect(BasefyioClient(url: 'https://a.test/api/', key: 'k').apiUrl,
          'https://a.test/api');
    });

    test('refuses to start without a key', () {
      expect(() => BasefyioClient(url: 'https://a.test'),
          throwsA(isA<BasefyioException>()));
    });

    test('storage and sql need a project id', () {
      final c = BasefyioClient(url: 'https://a.test', key: 'k');
      expect(() => c.storage, throwsA(isA<BasefyioException>()));
      expect(() => c.sql('select 1'), throwsA(isA<BasefyioException>()));
    });
  });

  group('queries', () {
    test('select builds the query string and reads rows and count', () async {
      final seen = Seen();
      final bf = client(
          seen,
          (_) async => jsonResponse({
                'data': [
                  {'id': 1},
                  {'id': 2}
                ],
                'count': 42
              }));
      final res = await bf
          .from('todos')
          .select('id,title')
          .eq('done', false)
          .gte('id', 1)
          .order('id', descending: true)
          .limit(2)
          .offset(4)
          .execute();
      final r = seen.last;
      expect(r.method, 'GET');
      expect(r.url.path, '/api/rest/v1/todos');
      expect(r.url.queryParameters, {
        'select': 'id,title',
        'done': 'eq.false',
        'id': 'gte.1',
        'order': 'id.desc',
        'limit': '2',
        'offset': '4',
      });
      expect(r.headers['apikey'], 'anon-key');
      expect(r.headers.containsKey('Authorization'), isFalse);
      expect(res.rows.length, 2);
      expect(res.count, 42);
    });

    test('filters render the way the data API reads them', () {
      final seen = Seen();
      final bf = client(seen, (_) async => jsonResponse([]));
      final params = {
        for (final e in bf
            .from('t')
            .inList('status', ['open', 'in progress', 'a,b'])
            .isValue('deleted_at', null)
            .not('role', 'eq', 'admin')
            .or('a.eq.1,b.eq.2')
            .toParams())
          e.key: e.value
      };
      expect(params['status'], 'in.(open,"in progress","a,b")');
      expect(params['deleted_at'], 'is.null');
      expect(params['role'], 'not.eq.admin');
      expect(params['or'], '(a.eq.1,b.eq.2)');
    });

    test('mistakes in a query are reported before any request', () {
      final bf = client(Seen(), (_) async => jsonResponse([]));
      expect(() => bf.from('t').filter('a', 'bogus', 1), throwsArgumentError);
      expect(() => bf.from('t').limit(-1), throwsArgumentError);
      expect(() => bf.from(''), throwsArgumentError);
      expect(() => bf.from('t').inList('a', ['both\'"']),
          throwsA(isA<BasefyioException>()));
    });

    test(
        'insert, update and delete use the right verbs, filters and Prefer header',
        () async {
      final seen = Seen();
      final bf = client(
          seen,
          (_) async => jsonResponse([
                {'id': 7}
              ]));
      await bf.from('todos').insert({'title': 'x'}).execute();
      await bf.from('todos').update({'done': true}).eq('id', 7).execute();
      await bf.from('todos').delete(returning: false).eq('id', 7).execute();
      expect(
          seen.requests.map((r) => '${r.method} ${r.url.path}?${r.url.query}'),
          [
            'POST /api/rest/v1/todos?',
            'PATCH /api/rest/v1/todos?id=eq.7',
            'DELETE /api/rest/v1/todos?id=eq.7',
          ]);
      expect(jsonDecode(seen.requests[0].body), {'title': 'x'});
      expect(seen.requests[0].headers['Prefer'], 'return=representation');
      expect(seen.requests[2].headers.containsKey('Prefer'), isFalse);
    });

    test('API errors carry the status, code and joined messages', () async {
      final bf = client(
          Seen(),
          (_) async => jsonResponse({
                'message': ['a is required', 'b is invalid'],
                'code': 'PGRST100',
                'details': 'near x'
              }, 400));
      await expectLater(
        bf.from('t').execute(),
        throwsA(isA<BasefyioException>()
            .having((e) => e.status, 'status', 400)
            .having((e) => e.code, 'code', 'PGRST100')
            .having(
                (e) => e.message, 'message', 'a is required; b is invalid')),
      );
    });

    test('an error without a body falls back to the status', () async {
      final bf = client(Seen(), (_) async => http.Response('', 503));
      await expectLater(
          bf.from('t').execute(),
          throwsA(isA<BasefyioException>()
              .having((e) => e.message, 'message', contains('503'))));
    });

    test('rpc and sql', () async {
      final seen = Seen();
      final bf = client(
          seen,
          (req) async => req.url.path.endsWith('/sql/execute')
              ? jsonResponse({
                  'rows': [
                    {'n': 1}
                  ]
                })
              : jsonResponse([
                  {'ok': true}
                ]));
      expect((await bf.rpc('my fn', {'a': 1})).single['ok'], true);
      expect(seen.last.url.path, '/api/rest/v1/rpc/my%20fn');
      expect((await bf.sql(r'select $1::int as n', [1])).single['n'], 1);
      expect(jsonDecode(seen.last.body), {
        'projectId': 'p1',
        'query': r'select $1::int as n',
        'params': [1]
      });
    });
  });

  group('auth', () {
    test('sign in keeps the session and later calls carry the bearer',
        () async {
      final seen = Seen();
      final bf = client(seen, (req) async {
        if (req.url.path.endsWith('/auth/signin')) {
          return jsonResponse({
            'accessToken': 'at1',
            'refreshToken': 'rt1',
            'expiresIn': 3600,
            'userId': 'u1'
          });
        }
        if (req.url.path.endsWith('/auth/me'))
          return jsonResponse({'id': 'u1'});
        return jsonResponse([]);
      });
      await bf.auth.signIn('a@b.co', 'pw', captchaToken: 'cap');
      expect(jsonDecode(seen.requests[0].body),
          {'email': 'a@b.co', 'password': 'pw', 'captchaToken': 'cap'});
      expect(seen.requests[0].headers.containsKey('Authorization'), isFalse);
      expect((await bf.auth.getUser())['id'], 'u1');
      expect(seen.last.headers['Authorization'], 'Bearer at1');
      expect(bf.auth.session?.userId, 'u1');
      bf.auth.signOut();
      expect(bf.auth.session, isNull);
      await expectLater(bf.auth.getUser(), throwsA(isA<BasefyioException>()));
    });

    test('sign up sends only the optional fields that were given', () async {
      final seen = Seen();
      final bf = client(
          seen,
          (_) async => jsonResponse(
              {'accessToken': 'a', 'refreshToken': 'r', 'expiresIn': 60}));
      await bf.auth.signUp('a@b.co', 'pw', firstName: 'Ada');
      expect(jsonDecode(seen.last.body),
          {'email': 'a@b.co', 'password': 'pw', 'firstName': 'Ada'});
    });

    test('a token about to expire is refreshed before it is used', () async {
      final seen = Seen();
      final bf = client(seen, (req) async {
        if (req.url.path.endsWith('/auth/signin'))
          return jsonResponse(
              {'accessToken': 'at1', 'refreshToken': 'rt1', 'expiresIn': 10});
        if (req.url.path.endsWith('/auth/refresh'))
          return jsonResponse(
              {'accessToken': 'at2', 'refreshToken': 'rt2', 'expiresIn': 3600});
        return jsonResponse([]);
      });
      await bf.auth.signIn('a@b.co', 'pw');
      await bf.from('t').execute();
      expect(seen.requests.map((r) => r.url.path.split('/').last),
          ['signin', 'refresh', 't']);
      expect(seen.last.headers['Authorization'], 'Bearer at2');
    });

    test('a refused refresh ends the session', () async {
      final bf = client(Seen(), (req) async {
        if (req.url.path.endsWith('/auth/signin'))
          return jsonResponse(
              {'accessToken': 'a', 'refreshToken': 'r', 'expiresIn': 3600});
        return jsonResponse({'message': 'invalid'}, 401);
      });
      await bf.auth.signIn('a@b.co', 'pw');
      await expectLater(bf.auth.refresh(), throwsA(isA<BasefyioException>()));
      expect(bf.auth.session, isNull);
    });

    test('a token set from outside is never refreshed', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => jsonResponse([]));
      bf.auth.setAccessToken('ext');
      await bf.from('t').execute();
      expect(seen.last.headers['Authorization'], 'Bearer ext');
      expect(seen.requests.length, 1);
    });
  });

  group('storage', () {
    test('upload sends a multipart file with the path in the query', () async {
      final seen = Seen();
      final bf =
          client(seen, (_) async => jsonResponse({'path': 'me/photo.png'}));
      final res = await bf.storage.from('avatars').upload(
          'me/photo.png', utf8.encode('PNGDATA'),
          contentType: 'image/png');
      final r = seen.last;
      expect(r.method, 'POST');
      expect(r.url.path, '/api/projects/p1/storage/buckets/avatars/objects');
      expect(r.url.queryParameters['path'], 'me/photo.png');
      expect(r.headers['Content-Type'],
          startsWith('multipart/form-data; boundary='));
      expect(r.body, contains('filename="photo.png"'));
      expect(r.body, contains('PNGDATA'));
      expect(res['path'], 'me/photo.png');
    });

    test('list, download, remove and signed url call the documented routes',
        () async {
      final seen = Seen();
      final bf = client(seen, (req) async {
        if (req.url.path.endsWith('/objects/download'))
          return http.Response('raw bytes', 200);
        if (req.url.path.endsWith('/objects/url'))
          return jsonResponse({'url': 'https://signed'});
        if (req.url.path.endsWith('/public-url'))
          return jsonResponse({'public': false});
        if (req.method == 'DELETE') return http.Response('', 204);
        return jsonResponse([
          {'name': 'a.txt'}
        ]);
      });
      final b = bf.storage.from('docs');
      expect((await b.list('reports/')).single['name'], 'a.txt');
      expect(utf8.decode(await b.download('a.txt')), 'raw bytes');
      expect(
          await b.createSignedUrl('a.txt', expiresIn: 600), 'https://signed');
      await b.remove(['a.txt', 'b.txt']);
      expect(await b.getPublicUrl('a.txt'), isNull);
      expect(
          seen.requests.map((r) =>
              '${r.method} ${r.url.path.split('/buckets/').last}?${r.url.query}'),
          [
            'GET docs/objects?prefix=reports%2F',
            'GET docs/objects/download?path=a.txt',
            'GET docs/objects/url?path=a.txt&expiry=600',
            'DELETE docs/objects?',
            'GET docs/public-url?path=a.txt',
          ]);
    });

    test('bucket management', () async {
      final seen = Seen();
      final bf = client(
          seen, (_) async => jsonResponse({'name': 'x', 'public': true}));
      await bf.storage.createBucket('x', public: true);
      await bf.storage.updateBucket('x', public: false);
      await bf.storage.deleteBucket('x');
      expect(seen.requests.map((r) => '${r.method} ${r.url.path}'), [
        'POST /api/projects/p1/storage/buckets',
        'PATCH /api/projects/p1/storage/buckets/x',
        'DELETE /api/projects/p1/storage/buckets/x',
      ]);
    });
  });

  test('formatValue renders nulls, bools and dates', () {
    expect(formatValue(null), 'null');
    expect(formatValue(true), 'true');
    expect(formatValue(DateTime.utc(2026, 12, 1, 10)),
        startsWith('2026-12-01T10:00:00'));
  });
}
