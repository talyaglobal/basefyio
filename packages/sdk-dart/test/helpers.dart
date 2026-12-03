import 'dart:convert';

import 'package:basefyio/basefyio.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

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
