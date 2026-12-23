# Changelog

## Unreleased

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
