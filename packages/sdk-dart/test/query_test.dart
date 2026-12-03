import 'dart:convert';

import 'package:basefyio/basefyio.dart';
import 'package:http/http.dart' as http;
import 'package:test/test.dart';

import 'helpers.dart';

void main() {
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
}
