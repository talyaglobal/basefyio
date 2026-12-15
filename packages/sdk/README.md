# basefyio-js

JavaScript/TypeScript client for basefyio: database, auth, storage, collections and the data engine.

```bash
npm install basefyio-js
```

```ts
import { createClient } from 'basefyio-js';

const basefyio = createClient({ projectId: 'YOUR_PROJECT_ID', apiKey: 'YOUR_ANON_KEY' });

const { data, error } = await basefyio.from('todos').select('*').eq('done', false);
```

## Requirements

- Node.js 18 or newer (uses the built-in `fetch`, `FormData` and `Blob`). Browsers: any evergreen browser.
- Realtime: works on Node 18+ with no polyfill (Node has no global `EventSource`, so the SDK reads the stream with `fetch`).

## Configuration

`createClient()` with no arguments reads `BASEFYIO_PROJECT_ID`, `BASEFYIO_ANON_KEY` and `BASEFYIO_API_URL`
from the environment. That only works on the server; in a browser pass `projectId` and `apiKey` explicitly.
The legacy `KOLAYBASE_*` variable names are still read as a fallback.

## Functions

`basefyio.functions` calls your project's Functions (`{api}/functions/v1/<name>`). Availability: the
path answers only once Functions is enabled for the project; until then the API's ordinary 404
comes back, which the client reports as an `http` error, not `relay`.

```ts
const { data, error, response } = await basefyio.functions.invoke('hello', {
  body: { name: 'Ada' },      // JSON; also string, Uint8Array, ArrayBuffer, Blob
  headers: { 'x-trace': '1' },
  method: 'POST',             // GET | POST | PUT | PATCH | DELETE
  query: { lang: 'en' },
  signal: controller.signal,
  timeout: 30_000,            // ms; default 150 000
});
if (error) {
  if (error.kind === 'relay') console.log(error.code, error.message);   // the platform answered
  else if (error.kind === 'http') console.log(error.status, error.json()); // the function answered
  else console.log('no response', error.message);                          // network, timeout, cancel
}
```

- `invoke` never throws for a failed call. `error` is a `FunctionsRelayError` (`code` is an opaque
  string, absent when the platform sent none), a `FunctionsHttpError` (`status`, `headers`, `body`
  bytes, `text`, `json()`) or a `FunctionsTransportError`. A malformed name or method throws a
  `TypeError` before any request.
- `data` is decoded JSON for `application/json`, a string for `text/*`, a `Uint8Array` otherwise.
- Body: no body means no `Content-Type`; a string is `text/plain; charset=utf-8`; `Uint8Array`,
  `ArrayBuffer` and `Blob` are `application/octet-stream`; everything else, including an array of
  numbers, is JSON. A `Content-Type` you pass wins.
- Headers: `apikey` is always the project key and cannot be overridden. The signed-in user's token is
  sent as `Authorization`; a non-empty `Authorization` you pass wins, an empty one is ignored.
- No retries: a call is not assumed to be idempotent.

Streaming (server-sent events or any chunked body):

```ts
const { data: chunks, error } = await basefyio.functions.stream('chat', { body: { prompt } });
if (!error) {
  const text = new TextDecoder();
  for await (const chunk of chunks) process.stdout.write(text.decode(chunk, { stream: true }));
}
```

`stream` returns when the headers arrive and the timeout covers only that wait. A non-2xx answer is
read to the end and returned as `error`. A stream that is cut short throws a
`FunctionsTransportError` from the loop. Use `text/event-stream` for token streams.

**React Native / Expo:** `fetch` response streaming is unavailable in some versions; `stream` then
delivers the whole body as one chunk once it has arrived. Use `invoke` as the React Native path.

## Notes

- `bigint`, `numeric` and `COUNT(*)` values come back as strings (Postgres wire types); convert them yourself.
- `orRaw()` injects its argument into the SQL condition. Never pass user input to it.
- Buckets can limit uploads: `bf.storage.createBucket('photos', { fileSizeLimit: '5MB', allowedMimeTypes: ['image/*'] })`
  (also `updateBucket`; `null` removes a limit). An upload over the size answers 413, another type 415.
- `VERSION` is exported for diagnostics.

Docs: https://basefyio.com/docs/sdk
