import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:test/test.dart';

import 'helpers.dart';

void main() {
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

    test('every upload has its own boundary and a clean file name', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => jsonResponse({'path': 'x'}));
      for (var i = 0; i < 2; i++) {
        await bf.storage.from('b').upload('a\r\nX: "1".txt', [1]);
      }
      expect(seen.requests[0].headers['Content-Type'],
          isNot(seen.requests[1].headers['Content-Type']));
      expect(seen.last.body, contains('filename="aX: 1.txt"\r\n'));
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
}
