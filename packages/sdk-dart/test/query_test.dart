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

    test('two filters on one column are both sent, on reads and on writes',
        () async {
      final seen = Seen();
      final bf = client(seen, (_) async => jsonResponse([]));
      await bf.from('t').select().gte('id', 1).lt('id', 5).execute();
      await bf.from('t').delete().gte('id', 1).lt('id', 5).execute();
      await bf
          .from('t')
          .update({'a': 1})
          .or('a.eq.1,b.eq.2')
          .or('c.eq.3,d.eq.4')
          .execute();
      expect(seen.requests[0].url.queryParametersAll['id'], ['gte.1', 'lt.5']);
      expect(seen.requests[1].url.queryParametersAll, {
        'id': ['gte.1', 'lt.5']
      });
      expect(seen.requests[2].url.queryParametersAll['or'],
          ['(a.eq.1,b.eq.2)', '(c.eq.3,d.eq.4)']);
    });

    test('select after a write names the columns it returns', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => jsonResponse([]));
      await bf
          .from('t')
          .insert({'a': 1}, returning: false)
          .select('id')
          .execute();
      await bf.from('t').update({'a': 1}).eq('id', 7).select('id').execute();
      await bf.from('t').delete().eq('id', 7).select().execute();
      expect(seen.requests.map((r) => '${r.method} ${r.url.query}'), [
        'POST select=id',
        'PATCH select=id&id=eq.7',
        'DELETE id=eq.7',
      ]);
      expect(seen.requests.map((r) => r.headers['Prefer']).toSet(),
          {'return=representation'});
    });

    test('a limit on an update or delete is refused before any request',
        () async {
      final seen = Seen();
      final bf = client(seen, (_) async => jsonResponse([]));
      await expectLater(bf.from('t').delete().eq('a', 1).limit(1).execute(),
          throwsA(isA<BasefyioException>()));
      await expectLater(
          bf.from('t').update({'a': 1}).eq('a', 1).range(0, 1).execute(),
          throwsA(isA<BasefyioException>()));
      expect(seen.requests, isEmpty);
      await bf.from('t').update({'a': 1}).eq('id', 1).single().execute();
      expect(seen.requests.length, 1);
    });

    test('a local time is sent with its offset, a UTC one with Z', () {
      final local = DateTime(2026, 7, 1, 12, 30);
      final sent = formatValue(local);
      expect(sent, matches(r'^2026-07-01T12:30:00\.000[+-]\d\d:\d\d$'));
      expect(DateTime.parse(sent).isAtSameMomentAs(local), isTrue);
      expect(formatValue(DateTime.utc(2026, 7, 1)), '2026-07-01T00:00:00.000Z');
    });

    test('an answer without a charset is read as UTF-8', () async {
      final bf = client(
          Seen(),
          (_) async => http.Response.bytes(utf8.encode('[{"a":"é✓"}]'), 200,
              headers: {'content-type': 'application/json'}));
      expect((await bf.from('t').execute()).rows.single['a'], 'é✓');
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
