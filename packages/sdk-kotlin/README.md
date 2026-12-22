# basefyio for Kotlin

A client for one basefyio project: table queries, end-user sign-in, file storage and Functions. Coroutines
(`suspend` functions and `Flow`), Ktor client and kotlinx.serialization. It runs on the JVM (Java 8 and later) and on
Android; the code is Kotlin Multiplatform common code, published with a JVM target for now.

## Installation

The package is on Maven Central. Add `mavenCentral()` to your repositories (Gradle's default for new projects) and the dependency in the module's `build.gradle.kts`:

```kotlin
dependencies {
    implementation("com.basefyio:basefyio-kotlin:0.1.0")
}
```

To build it from this repository instead, use one of two ways.

**As a source dependency** (Gradle composite build). In your app's `settings.gradle.kts`:

```kotlin
includeBuild("../basefyio/packages/sdk-kotlin")
```

and in the module's `build.gradle.kts`:

```kotlin
dependencies {
    implementation("com.basefyio:basefyio-kotlin:0.1.0")
}
```

**From your local Maven repository:**

```sh
cd packages/sdk-kotlin
./gradlew publishToMavenLocal
```

then add `mavenLocal()` to your repositories and the same dependency as above.

Decoding your own classes needs the kotlinx.serialization compiler plugin in your module:
`plugins { kotlin("plugin.serialization") version "<your Kotlin version>" }`.

On Android, add `<uses-permission android:name="android.permission.INTERNET" />` to the manifest, and call the client
from a coroutine (`lifecycleScope`, `viewModelScope`).

## Usage

```kotlin
import com.basefyio.BasefyioClient

val bf = BasefyioClient(
    url = "https://api.basefyio.com",
    key = "<anon key>",
    projectId = "<project id>",   // needed for storage() and sql()
)

// Read
val res = bf.from("todos").select("id,title").eq("done", false).order("id", descending = true).limit(20).execute()
println("${res.rows.size} of ${res.count}")
val todos: List<Todo> = res.decode()            // Todo is a @Serializable class

// Write
bf.from("todos").insert(mapOf("title" to "write docs")).execute()
bf.from("todos").update(mapOf("done" to true)).eq("id", 7).execute()
bf.from("todos").delete().eq("id", 7).execute()

// Sign a user in: later calls run as that user, and the token is refreshed before it expires
bf.auth.signIn("ada@example.com", "a long password")
bf.auth.sessionFlow.collect { session -> println(session?.userId) }   // sign-in, refresh, sign-out

// SQL with bound values, database functions
val rows = bf.sql("select * from todos where id = $1", listOf(7))
val out = bf.rpc("my_function", mapOf("a" to 1))

// Storage
bf.storage().from("avatars").upload("me/photo.png", pngBytes, contentType = "image/png")
```

Rows are `JsonObject`s (kotlinx.serialization); `QueryResult.decode<T>()` turns them into your classes, and `jsonOf`
turns plain maps and lists into JSON.

## Functions

Call a project's Functions at `/functions/v1/{name}`. No project id is needed: the key identifies the project.

```kotlin
import com.basefyio.*

@Serializable data class HelloRequest(val name: String)
@Serializable data class Greeting(val message: String)

try {
    val greeting = bf.functions.invokeAs<Greeting>("hello", body = FunctionBody.json(HelloRequest("Ada")))
    println(greeting.message)
} catch (e: FunctionsException) {
    when (e) {
        is FunctionsRelayException -> when (e.code) {        // the platform answered, not your function
            RelayErrorCode.RATE_LIMITED, RelayErrorCode.TEAM_CAPACITY -> println("busy, try again shortly")
            RelayErrorCode.FUNCTION_TIMEOUT -> println("the function ran too long")
            else -> println("platform said ${e.code}: ${e.message}")
        }
        is FunctionsHttpException -> println("function answered ${e.status}: ${e.response?.text}")
        is FunctionsTransportException -> println("no answer: ${e.message}")
    }
}

// Read a streamed answer as it arrives (server-sent events pass through unparsed)
bf.functions.stream("chat", body = FunctionBody.text("hello")).use { stream ->
    stream.chunks.collect { chunk -> print(chunk.decodeToString()) }
}
```

- `invoke(name, body, headers, method, query, timeout)` returns a `FunctionResponse` (`status`, `headers` with
  `header(name)` for a case-insensitive lookup, `data`, `text`, `json()`, `decode<T>()`, and `value`: a
  `FunctionValue.Json` for `application/json`, `FunctionValue.Text` for a `text/` type and `FunctionValue.Bytes`
  otherwise). `invokeAs<T>()` decodes the 2xx body for you. A mistyped name (empty, a `.`/`..` segment, `?` or `#`), a
  method or a header that could split the request throws `IllegalArgumentException` before any request is sent.
- Bodies: `FunctionBody.json(value)` (a `@Serializable` value, a `JsonElement`, or plain maps and lists),
  `FunctionBody.text(string)`, `FunctionBody.bytes(bytes, contentType)`. A `Content-Type` in `headers` wins and is sent
  even without a body; with no body and no such header no `Content-Type` is sent, even a client-wide one.
- `apikey` is always the client's key and cannot be overridden. The signed-in user's token is sent as `Authorization`
  unless you pass a non-blank one in `headers`.
- `method` defaults to `POST`; any method works. `query` adds query parameters. A name may carry a sub-path
  (`hello/a/b`).
- Failures are a `FunctionsException` (a `BasefyioException`) in three subclasses, with `kind` `RELAY`, `HTTP` or
  `TRANSPORT`: `FunctionsRelayException` (the platform answered: `x-bf-relay-error` or `x-relay-error` is `true`; `code`
  is the relay code, compare it with the `RelayErrorCode` constants), `FunctionsHttpException` (your function's own
  non-2xx answer, `response` intact), `FunctionsTransportException` (no answer: network failure or timeout).
- `invoke` times out after 150 s, headers and body together (`timeout = 30.seconds` to change it). There are no
  automatic retries: a call is not assumed to be safe to repeat.
- `stream` returns a `FunctionStream` once the headers arrive; `timeout` covers that wait only, and the body may then
  stay silent as long as it likes. `chunks` is a `Flow<ByteArray>` collected once; each chunk is a piece of data as the
  engine hands it over (no waiting for a line feed or a full buffer). A non-2xx answer is read to the end and thrown as
  for `invoke`. Stopping the collection early (`first()`, `take(n)`, an exception, a cancelled collector) or calling
  `close()`/`cancel()` stops the request; use `use { }` when you may not collect at all. A body cut short (lost
  connection, or `cancel()` while it is being collected) ends the flow with a `FunctionsTransportException`, never as
  if it were complete.
- Cancelling the coroutine that runs a call cancels the request and throws `CancellationException`, as everywhere in
  Kotlin coroutines; it is not reported as a `FunctionsTransportException`.

## HTTP engine and timeouts

Without `httpClient` the client builds a Ktor `HttpClient` with the engine on the classpath (OkHttp, which this package
brings on the JVM and Android), with no request or socket timeout of its own, so a long function call or a silent
stream is not cut by the engine; Functions apply their own timeouts. To use another engine, a proxy or your own
plugins, pass `httpClient = HttpClient(MyEngine) { ... }`. A client you pass in is used as it is: give it no shorter
timeouts than your longest function call, and close it yourself. `bf.close()` stops open streams and closes the
`HttpClient` the client created.

## Errors

Every failure is a `BasefyioException` with `message`, `status` (null for a network failure), `code` and `details`.
Mistakes in a query chain (an unknown operator, a negative limit) are kept and thrown by `execute()`, before any request
is sent. A refresh the server refuses (4xx) ends the session; a network failure keeps it so you can retry.

## What it covers

Auth (`signUp`, `signIn` with a `captchaToken`, `signOut`, `getUser`, `refresh`, `setAccessToken`, `session`,
`sessionFlow`), table queries (filters, `inList`, `or`, `and`, `not`, text search, `order`, `limit`, `range`,
`single`), `rpc`, `sql` with bound values, Functions (`invoke`, `invokeAs`, `stream`) and storage (buckets, upload,
download, list, remove, signed and public URLs). Realtime and passkeys are not in this client yet.

## Tests

```sh
./gradlew check
```

Needs a JDK 17 or later to run Gradle (the wrapper downloads Gradle itself, checked against its SHA-256). The tests
answer every request from a fake server on Ktor's `MockEngine` (`FunctionsContractTest` is the Functions client
contract the JavaScript, Dart and Swift clients run too) and, for what depends on the engine, from a loopback server
with the default OkHttp engine (`WireTest`). Nothing touches a real project.

## Maintainers: publishing

Version 0.1.0 is on Maven Central under `com.basefyio:basefyio-kotlin` (with `basefyio-kotlin-jvm`). A new release
needs the owner's credentials. Releasing needs:

1. The `com.basefyio` namespace verified on <https://central.sonatype.com> (a DNS TXT record on `basefyio.com`) and a
   user token from the Central Portal.
2. A GPG key whose public half is on a public key server.
3. `version` in `build.gradle.kts` set to the release, then:

```sh
export SIGNING_KEY="$(gpg --armor --export-secret-keys <key id>)" SIGNING_PASSWORD=...
export CENTRAL_USERNAME=<token user> CENTRAL_PASSWORD=<token password>
./gradlew check publishAllPublicationsToCentralRepository
```

The `central` repository is the Portal's OSSRH staging API; after the upload, transfer the deployment to the Portal
(`POST https://ossrh-staging-api.central.sonatype.com/manual/upload/defaultRepository/com.basefyio` with the same token)
and publish it there. Without the `CENTRAL_*` variables only the local `staging` repository exists:
`./gradlew publishAllPublicationsToStagingRepository` writes a signed Maven layout to `build/staging-deploy`, which can
be zipped and uploaded in the Portal instead. Artifacts are signed only when `SIGNING_KEY` is set; Maven Central refuses
unsigned ones.
