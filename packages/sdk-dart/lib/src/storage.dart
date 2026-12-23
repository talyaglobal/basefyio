import 'dart:convert';
import 'dart:math';

import 'http.dart';

/// Buckets of one project. What a key may do depends on its authority: with the anon key alone only
/// download is open; a signed-in user may list, upload, remove and sign URLs; bucket management needs
/// the service key.
class StorageClient {
  StorageClient(this._http, this._projectId);
  final HttpLayer _http;
  final String _projectId;

  String get _base => '/projects/${Uri.encodeComponent(_projectId)}/storage';

  Future<List<Map<String, dynamic>>> listBuckets() async =>
      _list(await _http.json('GET', '$_base/buckets'));

  Future<Map<String, dynamic>> createBucket(String name,
          {bool public = false}) async =>
      ((await _http.json('POST', '$_base/buckets',
              json: {'name': name, 'public': public})) as Map)
          .cast();

  Future<void> deleteBucket(String name) =>
      _http.json('DELETE', '$_base/buckets/${Uri.encodeComponent(name)}');

  Future<Map<String, dynamic>> updateBucket(String name,
          {required bool public}) async =>
      ((await _http.json('PATCH', '$_base/buckets/${Uri.encodeComponent(name)}',
              json: {'public': public})) as Map)
          .cast();

  BucketApi from(String bucket) => BucketApi(_http, _projectId, bucket);
}

/// Object operations of one bucket.
class BucketApi {
  BucketApi(this._http, this._projectId, this._bucket);
  final HttpLayer _http;
  final String _projectId;
  final String _bucket;

  String get _base =>
      '/projects/${Uri.encodeComponent(_projectId)}/storage/buckets/${Uri.encodeComponent(_bucket)}';

  Future<List<Map<String, dynamic>>> list([String prefix = '']) async =>
      _list(await _http.json('GET', '$_base/objects',
          query: prefix.isEmpty ? null : {'prefix': prefix}));

  /// Upload [data] as [path]. A single upload is capped by the platform (500 MB by default) and by the bucket's file size limit.
  Future<Map<String, dynamic>> upload(String path, List<int> data,
      {String contentType = 'application/octet-stream'}) async {
    final filename =
        path.split('/').last.isEmpty ? 'file' : path.split('/').last;
    final boundary = _newBoundary();
    final head = utf8.encode('--$boundary\r\n'
        'Content-Disposition: form-data; name="file"; filename="${filename.replaceAll(RegExp('["\r\n]'), '')}"\r\n'
        'Content-Type: $contentType\r\n\r\n');
    final tail = utf8.encode('\r\n--$boundary--\r\n');
    final response = await _http.send(
      'POST',
      '$_base/objects',
      query: {'path': path},
      bodyBytes: [...head, ...data, ...tail],
      contentType: 'multipart/form-data; boundary=$boundary',
    );
    return (jsonDecode(utf8.decode(response.bodyBytes)) as Map).cast();
  }

  Future<List<int>> download(String path) async => (await _http
          .send('GET', '$_base/objects/download', query: {'path': path}))
      .bodyBytes;

  Future<void> remove(List<String> paths) =>
      _http.json('DELETE', '$_base/objects', json: {'paths': paths});

  /// A time-limited URL for one object; [expiresIn] is in seconds.
  Future<String> createSignedUrl(String path, {int expiresIn = 3600}) async {
    final data = await _http.json('GET', '$_base/objects/url',
        query: {'path': path, 'expiry': '$expiresIn'});
    return '${(data as Map)['url']}';
  }

  /// The permanent URL of an object in a public bucket, or null when the bucket is private.
  Future<String?> getPublicUrl(String path) async {
    final data = await _http
        .json('GET', '$_base/public-url', query: {'path': path}) as Map;
    return data['public'] == true ? data['url'] as String? : null;
  }
}

/// Different for every upload, so the file's own bytes cannot contain it.
String _newBoundary() {
  final random = Random.secure();
  return 'basefyio-${List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}';
}

List<Map<String, dynamic>> _list(Object? raw) => raw is List
    ? raw.whereType<Map>().map((m) => m.cast<String, dynamic>()).toList()
    : <Map<String, dynamic>>[];
