# Changelog

## Unreleased

- `select()` after `insert`, `update` or `delete` names the columns the write returns. It used to turn the write into a
  read without a word, so nothing was written.
- `limit`, `offset` and `range` on an `update` or `delete` are refused: the write changes every row its filters match, and
  the limit was ignored without a word.
- `setAccessToken` replaces the whole session. The old refresh token used to stay, so the client could return to the earlier
  user at the next refresh.
- A number 0 or 1 taken from a returned row is sent as a number in a filter; it used to be sent as `false` or `true`.
- A `Date` in a filter keeps its milliseconds.
- Requests made while the token is being refreshed wait for the new token instead of going out with the old one.
- Every upload uses its own multipart boundary, and line breaks are removed from the file name.
- A refresh that meets a rate limit (429) or any other passing error no longer signs the user out: only a refused token
  (400 or 401) ends the session. A refresh that answers after `signOut` no longer brings the session back.
- `functions.invoke` and `functions.stream` refuse a method that is not an HTTP token and a header whose name is not a
  token or whose value contains CR, LF or NUL, before any request is sent (a programming error, like an invalid name).
- Add `client.functions`: `invoke` (raw and decoded), `stream`, `FunctionBody`, `FunctionResponse` and `FunctionsError`
  (`relay`, `http` and `transport` kinds). Functions is not available on projects yet; until the gateway is live a call fails with an ordinary 404 (`http`).
  `FunctionResponse.value` gives parsed JSON, text or bytes from the `Content-Type`. `stream` returns a `FunctionStream`
  whose timeout covers the wait for headers only and which cancels the request when iteration ends or the stream is dropped.
- Document that Apple platforms hold small `text/plain` (and a few other sniffed) responses until 512 bytes arrive, and which
  content types are delivered at once. The stream contract test now uses `application/octet-stream` and runs on macOS and Linux.
- `stream` yields each piece of data as URLSession delivers it (no waiting for a line feed), on every platform including
  Linux; a stream cut short throws a `transport` error. Fix: the package now builds and its tests run on Linux
  (`FoundationNetworking` imports). A blank per-call `Authorization` is ignored, a relay error without `code` has a nil
  code, and a call without a body sends no `Content-Type`.
