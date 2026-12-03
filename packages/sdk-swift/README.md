# basefyio for Swift

A client for one basefyio project: table queries, end-user sign-in and file storage. Foundation only (no dependencies), `async/await`, for iOS 15+, macOS 12+, tvOS 15+ and watchOS 8+.

```swift
// Package.swift
.package(url: "https://github.com/talyaglobal/basefyio", branch: "main")   // product "Basefyio" lives in packages/sdk-swift
```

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

## Errors

Every failure is a `BasefyioError` with `message`, `status` (nil for a network failure), `code` and `details`. Mistakes in a query chain (an unknown operator, a negative limit) are kept and thrown by `execute()`, before any request is sent.

## What it covers

Auth (`signUp`, `signIn` with a `captchaToken`, `signOut`, `getUser`, `refresh`, `setAccessToken`), table queries (filters, `inList`, `or`, text search, `order`, `limit`, `range`, `single`), `rpc`, `sql` with bound values, and storage (buckets, upload, download, list, remove, signed and public URLs). Realtime and passkeys are not in this client yet.

## Tests

```sh
swift test
```

The tests answer every request from a `URLProtocol` stub; nothing touches a real project.
