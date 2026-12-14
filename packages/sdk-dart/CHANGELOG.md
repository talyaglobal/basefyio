## 0.2.0

- Add `client.functions` with `invoke` and `invokeStream` to call a project's Functions at
  `/functions/v1/{name}`. It works without a `projectId`. Failures are a `FunctionsException` (a
  `BasefyioException`) whose `kind` is `relay`, `http` or `transport`. The call needs Functions to be
  enabled for the project.
- `HttpLayer.sendRaw`: a raw send path (any body, no throw on non-2xx, streamed answer).

## 0.1.0

- First release: table queries, `rpc`, `sql`, end-user auth and storage.
