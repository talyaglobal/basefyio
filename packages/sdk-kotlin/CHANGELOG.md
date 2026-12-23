# Changelog

## 0.1.0 (unreleased)

- A refresh that meets a rate limit (429) or any other passing error no longer signs the user out: only a refused token
  (400 or 401) ends the session. A refresh that answers after `signOut` no longer brings the session back.
- First version: `BasefyioClient` with table queries (`from`, filters, `order`, `limit`, `range`, `single`), `rpc`,
  `sql` with bound values, end-user auth (`signUp`, `signIn`, `signOut`, `getUser`, `refresh`, `setAccessToken`,
  `session`, `sessionFlow`, refresh before expiry shared by concurrent calls) and storage (buckets, upload, download,
  list, remove, signed and public URLs).
- Functions: `functions.invoke`, `invokeAs<T>` and `stream` (a `FunctionStream` whose `chunks` is a `Flow<ByteArray>`),
  `FunctionBody`, `FunctionResponse`, `FunctionValue`, and `FunctionsException` with the subclasses
  `FunctionsRelayException`, `FunctionsHttpException` and `FunctionsTransportException`; `RelayErrorCode` names the
  documented relay codes. Same client contract (v1) as the JavaScript, Dart and Swift clients.
- Kotlin Multiplatform common code with a JVM target (Java 8 bytecode, Android-compatible); Ktor client with OkHttp as
  the default engine on the JVM. Publishing to Maven Central is configured but not done.
