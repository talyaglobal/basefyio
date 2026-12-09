# Client libraries

Every client talks to the same project API: sign users in with `rest/v1/auth/*`, read and write tables with `rest/v1/<table>`, run SQL with bound values and manage storage buckets. Pick the one for your platform; they share the same shape (`from(table)` queries, an `auth` object that keeps the session and refreshes the token, and a `storage` object).

| Language | Package | Status |
|---|---|---|
| TypeScript / JavaScript | [`basefyio-js`](./js-sdk.md) | Full: auth, tables, storage, realtime, passkeys, bot protection |
| Python | `packages/sdk-python` | Auth, tables, SQL, storage |
| Go | `packages/sdk-go` (`go get github.com/talyaglobal/basefyio/packages/sdk-go`) | Auth, tables, SQL, storage |
| Dart / Flutter | `packages/sdk-dart` | Auth, tables, SQL, storage; works on every Flutter platform, the web included |
| Swift (iOS, macOS, tvOS, watchOS) | `packages/sdk-swift` (Swift Package, product `Basefyio`) | Auth, tables, SQL, storage |

The Go, Dart and Swift clients are new and do not cover realtime or passkeys yet; use the TypeScript client, or the HTTP routes in the [REST API](./rest-api.md) and [auth API](./auth-api.md) references, for those.

## Common behaviour

- **Base URL.** `https://api.basefyio.com` and `https://api.basefyio.com/api/` both become `https://api.basefyio.com/api`.
- **Keys.** The project key travels in the `apikey` header on every request. After sign-in the user's token is added as `Authorization: Bearer …`, so the data API runs as that user; the key itself is never copied into that header.
- **Token refresh.** A token about to expire is refreshed right before it is used. A refresh the server refuses (4xx) ends the session; a network failure keeps it so you can retry. A token you set yourself is never refreshed.
- **Errors.** A failed request becomes the language's error type with the HTTP `status` (absent for a network failure), the API's `message`, `code` and `details`. A list of validation messages is joined with `"; "`.
- **Mistakes in a query** (an unknown filter operator, a negative limit) are reported before any request is sent.
- **SQL values** go in the parameters (`$1`, `$2` …), never inside the query text.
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

Each package has its own README with the full surface and how to run its tests.
