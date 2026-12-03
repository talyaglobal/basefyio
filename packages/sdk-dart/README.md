# basefyio for Dart and Flutter

A client for one basefyio project: table queries, end-user sign-in and file storage. Works in Dart and in Flutter on every platform, the web included (it uses `package:http` and no `dart:io`).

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
