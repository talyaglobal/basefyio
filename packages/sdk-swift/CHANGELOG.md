# Changelog

## Unreleased

- Add `client.functions`: `invoke` (raw and decoded), `stream`, `FunctionBody`, `FunctionResponse` and `FunctionsError`
  (`relay`, `http` and `transport` kinds). Needs Functions to be enabled for the project.
  `FunctionResponse.value` gives parsed JSON, text or bytes from the `Content-Type`. `stream` returns a `FunctionStream`
  whose timeout covers the wait for headers only and which cancels the request when iteration ends or the stream is dropped.
