import 'package:http/http.dart' as http;

import 'auth.dart';
import 'errors.dart';
import 'functions.dart';
import 'http.dart';
import 'query.dart';
import 'storage.dart';

/// A client for one project.
///
/// ```dart
/// final bf = BasefyioClient(
///   url: 'https://api.basefyio.com',
///   key: '<anon or service key>',
///   projectId: '<project id>', // needed for storage and sql()
/// );
/// final todos = await bf.from('todos').select('*').eq('done', false).execute();
/// ```
///
/// `url` defaults to `https://api.basefyio.com`. The `rest/v1` routes identify the project from the
/// key, so `projectId` is only required for [storage] and [sql]. There is no environment lookup, so
/// the same client works in Flutter on every platform, the web included.
class BasefyioClient {
  BasefyioClient({
    String? url,
    String? key,
    this.projectId,
    Map<String, String>? headers,
    http.Client? httpClient,
    Duration timeout = const Duration(seconds: 30),
    bool autoRefresh = true,
  }) {
    final apiKey = key;
    if (apiKey == null || apiKey.isEmpty) {
      throw BasefyioException('Missing key. Pass the project key as key:.');
    }
    late final AuthClient authRef;
    _http = HttpLayer(
      baseUrl: url ?? defaultApiUrl,
      apiKey: apiKey,
      headers: headers,
      client: httpClient,
      timeout: timeout,
      tokenProvider: () => authRef.bearer(),
    );
    authRef = AuthClient(_http, autoRefresh: autoRefresh);
    auth = authRef;
  }

  late final HttpLayer _http;
  late final AuthClient auth;
  final String? projectId;

  /// The normalised base URL every request goes to.
  String get apiUrl => _http.baseUrl;

  /// Start a query on [table].
  QueryBuilder from(String table) => QueryBuilder(_http, table);

  /// Call a database function by name with named arguments.
  Future<List<Map<String, dynamic>>> rpc(String fn,
      [Map<String, Object?> args = const {}]) async {
    final data = await _http
        .json('POST', '/rest/v1/rpc/${Uri.encodeComponent(fn)}', json: args);
    return data is List
        ? data.whereType<Map>().map((m) => m.cast<String, dynamic>()).toList()
        : [];
  }

  /// Run a SQL statement with bound values (`$1`, `$2` …): pass values in [params], never inside the
  /// query string. Needs [projectId].
  Future<List<Map<String, dynamic>>> sql(String query,
      [List<Object?> params = const []]) async {
    final id = _requireProjectId('sql()');
    final data = await _http.json('POST', '/sql/execute', json: {
      'projectId': id,
      'query': query,
      if (params.isNotEmpty) 'params': params
    });
    final rows = (data is Map ? data['rows'] : null) as List?;
    return (rows ?? const [])
        .whereType<Map>()
        .map((m) => m.cast<String, dynamic>())
        .toList();
  }

  /// The project's buckets. Needs [projectId].
  StorageClient get storage =>
      StorageClient(_http, _requireProjectId('storage'));

  /// The project's Functions. Works without a [projectId]: the key identifies the project.
  late final FunctionsClient functions = FunctionsClient(_http);

  void close() => _http.client.close();

  String _requireProjectId(String what) {
    final id = projectId;
    if (id == null || id.isEmpty) {
      throw BasefyioException(
          'projectId is required for $what; pass projectId:.');
    }
    return id;
  }
}
