## 0.2.2

- **Fix: two filters on one column are both sent.** `.gte('id', 1).lt('id', 5)` or two `or()` groups sent only the last one,
  so a read returned, and an `update` or `delete` changed, more rows than asked. Please upgrade.
- `select()` after `insert`, `update` or `delete` names the columns the write returns. It used to turn the write into a
  read without a word, so nothing was written.
- `limit`, `offset` and `range` on an `update` or `delete` are refused: the write changes every row its filters match, and
  the limit was ignored without a word.
- `setAccessToken` replaces the whole session. The old refresh token used to stay, so the client could return to the earlier
  user at the next refresh.
- A local `DateTime` in a filter is sent with its offset; the server used to read it as UTC.
- Requests made while the token is being refreshed wait for the new token instead of going out with the old one.
- Every upload uses its own multipart boundary, and line breaks are removed from the file name.
- JSON answers are always read as UTF-8.

## 0.2.1

- A refresh that meets a rate limit (429) or any other passing error no longer signs the user out: only a refused token
  (400 or 401) ends the session. A refresh that answers after `signOut` no longer brings the session back.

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
