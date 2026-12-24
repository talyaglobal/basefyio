# Client libraries

Every client talks to the same project API: sign users in with `rest/v1/auth/*`, read and write tables with `rest/v1/<table>`, run SQL with bound values and manage storage buckets. Pick the one for your platform; they share the same shape (`from(table)` queries, an `auth` object that keeps the session and refreshes the token, and a `storage` object).

| Language | Package | Status |
|---|---|---|
| TypeScript / JavaScript | [`basefyio-js`](./js-sdk.md) | Full: auth, tables, storage, functions, realtime, passkeys, bot protection |
| Python | `packages/sdk-python` | Auth, tables, SQL, storage |
| Go | `packages/sdk-go` (`go get github.com/talyaglobal/basefyio/packages/sdk-go`) | Auth, tables, SQL, storage |
| Dart / Flutter | `packages/sdk-dart` (`dart pub add basefyio`, [pub.dev](https://pub.dev/packages/basefyio)) | Auth, tables, SQL, storage, functions; works on every Flutter platform, the web included |
| Swift (iOS, macOS, tvOS, watchOS) | `packages/sdk-swift` (Swift Package, product `Basefyio`) | Auth, tables, SQL, storage, functions |
| Kotlin (JVM, Android) | `packages/sdk-kotlin` (Gradle, `com.basefyio:basefyio-kotlin:0.1.0` on Maven Central) | Auth, tables, SQL, storage, functions |

The Go, Dart, Swift and Kotlin clients are new and do not cover realtime or passkeys yet; use the TypeScript client, or the HTTP routes in the [REST API](./rest-api.md) and [auth API](./auth-api.md) references, for those.

## Common behaviour

- **Base URL.** `https://api.basefyio.com` and `https://api.basefyio.com/api/` both become `https://api.basefyio.com/api`.
- **Keys.** The project key travels in the `apikey` header on every request. After sign-in the user's token is added as `Authorization: Bearer …`, so the data API runs as that user; the key itself is never copied into that header.
- **Token refresh.** A token about to expire is refreshed right before it is used. A refresh token the server refuses (400 or 401) ends the session; any other failure (no connection, 429, 5xx) keeps it so you can retry. A token you set yourself is never refreshed.
- **Errors.** A failed request becomes the language's error type with the HTTP `status` (absent for a network failure), the API's `message`, `code` and `details`. A list of validation messages is joined with `"; "`.
- **Mistakes in a query** (an unknown filter operator, a negative limit) are reported before any request is sent.
- **SQL values** go in the parameters (`$1`, `$2` …), never inside the query text.
- **Writes return the rows they changed.** `select(columns)` after an insert, update or delete names the columns to return. `limit`, `offset` and `range` do not apply to an update or delete, and the Python, Dart, Go, Swift and Kotlin libraries refuse them there: the write changes every row its filters match.
- **Limits.** A read returns at most 1000 rows per request; page with a range or offset. One storage upload is capped by the platform's single-request ceiling (500 MB by default, `STORAGE_MAX_UPLOAD_MB`); a bucket's own file size limit lowers it for that bucket.

## Quick start

```go
// Go
bf, _ := basefyio.NewClient(basefyio.Options{Key: os.Getenv("BASEFYIO_ANON_KEY"), ProjectID: "<project id>"})
res, _ := bf.From("todos").Select("*").Eq("done", false).Execute()
```

```dart
// Dart / Flutter
final bf = BasefyioClient(key: '<anon key>', projectId: '<project id>');
final res = await bf.from('todos').select('*').eq('done', false).execute();
```

```swift
// Swift
let bf = try BasefyioClient(key: "<anon key>", projectId: "<project id>")
let res = try await bf.from("todos").select().eq("done", false).execute()
```

```kotlin
// Kotlin (JVM, Android)
val bf = BasefyioClient(key = "<anon key>", projectId = "<project id>")
val res = bf.from("todos").select().eq("done", false).execute()
```

## Functions

The JavaScript, Dart, Swift and Kotlin clients call a project's Functions (`/functions/v1/<name>`, contract in [functions-api.md](./functions-api.md)) with the same rules: the project key is sent as `apikey` and the signed-in user's token as `Authorization`; a body is JSON unless it is a string or bytes; there are no retries; the default timeout is 150 s; and a failure is one of three kinds, told apart so a platform answer is never mistaken for your function's own.

| Kind | Meaning | JavaScript | Dart | Swift | Kotlin |
|---|---|---|---|---|---|
| relay | the platform answered (`x-bf-relay-error` or `x-relay-error` is `true`); has a `code` | `FunctionsRelayError` | `FunctionsException`, `kind == relay` | `FunctionsError`, `kind == .relay` | `FunctionsRelayException` (`kind == RELAY`; codes in `RelayErrorCode`) |
| http | the function answered with a non-2xx status; status, headers and body intact | `FunctionsHttpError` | `FunctionsException`, `kind == http` | `FunctionsError`, `kind == .http` | `FunctionsHttpException` (`kind == HTTP`) |
| transport | no answer: network failure, timeout or cancellation | `FunctionsTransportError` | `FunctionsException`, `kind == transport` | `FunctionsError`, `kind == .transport` | `FunctionsTransportException` (`kind == TRANSPORT`) |

| | JavaScript | Dart | Swift | Kotlin |
|---|---|---|---|---|
| Call | `bf.functions.invoke(name, options)` returns `{ data, error, response }` and never throws for a failed call | `bf.functions.invoke(name, body: ...)` throws `FunctionsException` | `try await bf.functions.invoke(name, body: .json(...))` throws `FunctionsError` | `bf.functions.invoke(name, body = FunctionBody.json(...))` (or `invokeAs<T>`) throws a `FunctionsException` subclass |
| Stream | `bf.functions.stream(name, options)` | `bf.functions.invokeStream(name, ...)` | `try await bf.functions.stream(name, body: ...)` | `bf.functions.stream(name, ...)`, then collect `chunks` (a `Flow<ByteArray>`) |

In Kotlin, cancelling the calling coroutine throws `CancellationException` (the coroutine rule) rather than a transport error; a stream cancelled underneath or cut short still ends with `FunctionsTransportException`.

Guides with working functions and client code for each platform are on the public docs: [Functions quickstart](https://docs.basefyio.com/functions-quickstart).

Each package has its own README with the full surface and how to run its tests.
