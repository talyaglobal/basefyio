# basefyio for Dart and Flutter

A client for one basefyio project: table queries, end-user sign-in and file storage and Functions. Works in Dart and in Flutter on every platform, the web included (it uses `package:http` and no `dart:io`).

The package is on [pub.dev](https://pub.dev/packages/basefyio):

```sh
dart pub add basefyio      # or, in a Flutter app: flutter pub add basefyio
```

or add it to `pubspec.yaml`:

```yaml
dependencies:
  basefyio: ^0.2.2
```

To use the code in this repository instead, point a git dependency at it:

```yaml
dependencies:
  basefyio:
    git:
      url: https://github.com/talyaglobal/basefyio
      path: packages/sdk-dart
```

```dart
import 'package:basefyio/basefyio.dart';

final bf = BasefyioClient(
  url: 'https://api.basefyio.com',
  key: '<anon key>',
  projectId: '<project id>', // needed for storage and sql()
);

// Read
final res = await bf.from('todos').select('id,title').eq('done', false).order('id', descending: true).limit(20).execute();
print('${res.rows.length} of ${res.count}');

// Write
await bf.from('todos').insert({'title': 'write docs'}).execute();
await bf.from('todos').update({'done': true}).eq('id', 7).execute();
await bf.from('todos').delete().eq('id', 7).execute();

// Sign a user in: later calls run as that user, and the token is refreshed before it expires
await bf.auth.signIn('ada@example.com', 'a long password');

// Storage
await bf.storage.from('avatars').upload('me/photo.png', bytes, contentType: 'image/png');
```

## Functions

Call a project's Functions with `bf.functions`. It needs no `projectId`, and Functions is not available on projects yet; this client API ships ahead of it. Until the gateway is live, a call fails with the API's ordinary 404 (kind `http`).

```dart
try {
  final res = await bf.functions.invoke('send-welcome', body: {'userId': 'u1'});
  print(res.status);
  print(res.data); // decoded JSON for application/json, a String for text/*, bytes otherwise
} on FunctionsException catch (e) {
  switch (e.kind) {
    case FunctionsErrorKind.relay: // the platform answered, not the function
      print('platform error ${e.code}: ${e.message}');
    case FunctionsErrorKind.http: // the function's own non-2xx answer, body intact
      print('function said ${e.status}: ${e.response!.text}');
    case FunctionsErrorKind.transport: // no answer: network failure or timeout
      print('no answer: ${e.message}');
  }
}

// Read a streamed answer (for example server-sent events) as it arrives
final stream = await bf.functions.invokeStream('chat', body: {'prompt': 'hi'});
await for (final chunk in stream.stream) {
  print(utf8.decode(chunk));
}
```

`body` is sent as JSON for a map, a list or an encodable value, as `text/plain` for a `String`, and as `application/octet-stream` for typed byte data (`Uint8List` and other `TypedData`); any other list, `[1, 2, 3]` included, is JSON; no body means no `Content-Type`. Pass `method:`, `query:`, `headers:` and `timeout:` (default 150 s) as needed. A `Content-Type` or `Authorization` you pass wins over the inferred one; `apikey` cannot be overridden. Calls are never retried.

## Errors

Every failure is a `BasefyioException` with `message`, `status` (null for a network failure), `code` and `details`. Mistakes in a query chain (an unknown operator, a negative limit) throw an `ArgumentError` before any request is sent.

## What it covers

Auth (`signUp`, `signIn` with a `captchaToken`, `signOut`, `getUser`, `refresh`, `setAccessToken`), table queries (filters, `inList`, `or`, text search, `order`, `limit`, `range`, `single`), `rpc`, `sql` with bound values, and storage (buckets, upload, download, list, remove, signed and public URLs). Realtime and passkeys are not in this client yet.

## Tests

```sh
dart pub get
dart test
```

The tests use `package:http/testing`'s mock client; nothing touches a real project.
