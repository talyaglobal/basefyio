## 0.2.0

- Functions contract v1 clarifications: only typed byte data (`Uint8List`, other `TypedData`, `ByteBuffer`)
  is sent as `application/octet-stream`, any other list is JSON; no body sends no `Content-Type`; a blank
  per-call `Authorization` is ignored; a missing or null relay `code` is null.

- Add `client.functions` with `invoke` and `invokeStream` to call a project's Functions at
  `/functions/v1/{name}`. It works without a `projectId`. Failures are a `FunctionsException` (a
  `BasefyioException`) whose `kind` is `relay`, `http` or `transport`. The call needs Functions to be
  enabled for the project.
- `HttpLayer.sendRaw`: a raw send path (any body, no throw on non-2xx, streamed answer).

## 0.1.0

- First release: table queries, `rpc`, `sql`, end-user auth and storage.
