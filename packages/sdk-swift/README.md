# basefyio for Swift

A client for one basefyio project: table queries, end-user sign-in and file storage. Foundation only (no dependencies), `async/await`, for iOS 15+, macOS 12+, tvOS 15+ and watchOS 8+.

## Installation

Swift Package Manager needs `Package.swift` at the root of a repository, so the package is published from a mirror: <https://github.com/talyaglobal/basefyio-swift>.

```swift
// Package.swift
dependencies: [
    .package(url: "https://github.com/talyaglobal/basefyio-swift", branch: "main"),
],
targets: [
    .target(name: "MyApp", dependencies: [
        .product(name: "Basefyio", package: "basefyio-swift"),
    ]),
]
```

In Xcode: File, Add Package Dependencies, paste `https://github.com/talyaglobal/basefyio-swift`, then add the `Basefyio` library to your target.

Versioned releases (`from: "x.y.z"`) start with the first tag; until then, track `main`.

The source of truth is `packages/sdk-swift` in <https://github.com/talyaglobal/basefyio>. The mirror is a read-only split of that directory: file issues and pull requests in the main repository, not in the mirror.

## Usage

```swift
import Basefyio

let bf = try BasefyioClient(
    url: "https://api.basefyio.com",
    key: "<anon key>",
    projectId: "<project id>"   // needed for storage() and sql()
)

// Read
let res = try await bf.from("todos").select("id,title").eq("done", false).order("id", descending: true).limit(20).execute()
print(res.rows.count, "of", res.count ?? 0)

// Write
try await bf.from("todos").insert(["title": "write docs"]).execute()
try await bf.from("todos").update(["done": true]).eq("id", 7).execute()
try await bf.from("todos").delete().eq("id", 7).execute()

// Sign a user in: later calls run as that user, and the token is refreshed before it expires
try await bf.auth.signIn(email: "ada@example.com", password: "a long password")

// Storage
try await bf.storage().from("avatars").upload(path: "me/photo.png", data: pngData, contentType: "image/png")
```

## Functions

Call a project's Functions at `/functions/v1/{name}`. No project id is needed, the key identifies the project. **Functions is not available on projects yet: this client API ships ahead of it, and until the gateway is live a call fails with the API's ordinary 404 (`kind` `.http`).**

```swift
struct Order: Encodable, Sendable { let id: Int }
struct Receipt: Decodable { let url: String }

do {
    let receipt: Receipt = try await bf.functions.invoke("make-receipt", as: Receipt.self, body: .json(Order(id: 7)))
    print(receipt.url)
} catch let e as FunctionsError {
    switch e.kind {
    case .relay:     print("platform said", e.code ?? "?", e.message)      // e.g. function_not_found, rate_limited
    case .http:      print("function answered", e.response!.status, e.response!.text ?? "")   // the function's own error
    case .transport: print("no answer:", e.message, e.isCancellation ? "(cancelled)" : "")
    }
}

// Read a streamed answer (server-sent events pass through unparsed)
for try await chunk in try await bf.functions.stream("chat", body: .text("hello")) {
    print(String(decoding: chunk, as: UTF8.self), terminator: "")
}
```

- `invoke` returns a `FunctionResponse` (`status`, `headers` with `header(_:)` for a case-insensitive lookup, `data`, `text`, `decode`, and `value`, which is parsed JSON for `application/json`, a string for `text/*` and bytes otherwise). The generic `invoke(_:as:decoder:)` decodes the 2xx body for you. A mistyped name (empty, `.`/`..` segment, `?` or `#`) throws a `BasefyioError` before any request is sent.
- Bodies: `.json(Encodable)`, `.text(String)`, `.data(Data, contentType:)`. A `Content-Type` in `headers` wins. `apikey` is always sent and cannot be overridden; the signed-in user's token is sent as `Authorization` unless you pass your own.
- `method` defaults to `POST`; `GET`, `PUT`, `PATCH` and `DELETE` work too. `query` adds query parameters.
- Errors are `FunctionsError` with `kind` `.relay` (the platform answered, `x-bf-relay-error` or `x-relay-error` is set), `.http` (the function's own non-2xx answer, `response` is intact) or `.transport` (no answer). `error.basefyioError` converts to the package's usual error. Cancelling the task cancels the request and throws `.transport` with `isCancellation == true`.
- `invoke` times out after 150 s (override with `timeout:`). There are no automatic retries.
- `stream` returns a `FunctionStream` (an `AsyncSequence` of `Data`) once the headers arrive; `timeout` covers that wait only. Breaking out of the loop, cancelling the task or dropping the stream cancels the request. Each chunk is a piece of data exactly as URLSession delivers it, so a token stream without line feeds arrives piece by piece; macOS, iOS and Linux use the same path. A stream cut short (cancellation, lost connection) throws a `.transport` `FunctionsError` and never ends as if complete. The stream runs on a private `URLSession` built from a copy of your session's configuration, so a session you pass in lends its configuration (protocol classes, proxies, cookies, cache) but not its own delegate. A blank `Authorization` in `headers` is ignored, and a call with no body sends no `Content-Type`.

## Errors

Every failure is a `BasefyioError` with `message`, `status` (nil for a network failure), `code` and `details`. Mistakes in a query chain (an unknown operator, a negative limit) are kept and thrown by `execute()`, before any request is sent.

## What it covers

Auth (`signUp`, `signIn` with a `captchaToken`, `signOut`, `getUser`, `refresh`, `setAccessToken`), table queries (filters, `inList`, `or`, text search, `order`, `limit`, `range`, `single`), `rpc`, `sql` with bound values, Functions (`invoke`, `stream`), and storage (buckets, upload, download, list, remove, signed and public URLs). Realtime and passkeys are not in this client yet.

## Maintainers: the mirror

`scripts/ops/sync-swift-mirror.sh` (in the main repository) publishes this directory to the mirror: a subtree split of `packages/sdk-swift` pushed as a fast-forward of `main`, never forced. Nobody commits to the mirror directly. Files the mirror needs, such as `.github/workflows/ci.yml` here, live in this directory. A release tag (`x.y.z`, no leading `v`) is created with `--tag` only after the mirror's CI has passed for that exact commit. Use `--dry-run` first.

## Tests

```sh
swift test
```

The tests answer every request from a `URLProtocol` stub; nothing touches a real project.
