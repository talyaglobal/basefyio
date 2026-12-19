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

## Authentication

Sign-in, sign-up, sessions and password reset are on `basefyio.auth`; the full list is in the
[Auth docs](https://basefyio.com/docs/auth). Three methods that are easy to miss:

### Anonymous sign-in

Let a visitor use your app before creating an account. Turn it on under Auth > Settings ("Allow
anonymous sign-in"); until then the call is refused with 403, and sign-ins are rate-limited (429).

```ts
const { data, error } = await basefyio.auth.signInAnonymously();
basefyio.auth.isAnonymous(); // true

// Later: keep the same user id and data, add an email and password
await basefyio.auth.upgradeAnonymous({ email: 'jane@example.com', password: 'a-strong-password' });
```

The tokens carry the claim `is_anonymous`, so a policy can tell these users apart.

### Multi-factor authentication (authenticator app)

```ts
// A signed-in user adds an authenticator: show enrollment.otpauthUrl as a QR code
const { data: enrollment } = await basefyio.auth.enrollMfa();
const { data: done } = await basefyio.auth.verifyMfaEnrollment('123456');
// done.recoveryCodes: shown once, each works a single time

// At sign-in, an account with an authenticator returns no session:
const { error, mfa } = await basefyio.auth.signIn({ email, password });
if (mfa) {
  await basefyio.auth.verifyMfa(mfa.challengeId, '123456');
  // or with a recovery code: verifyMfa(mfa.challengeId, 'a1b2c3d4', { recovery: true })
}
```

`signIn` answers `error.code === 'mfa_required'` together with the `mfa` challenge. Needs basefyio-js 2.11.0 or newer.

## Collections (NoSQL documents)

Read one record or many by property name on `db`:

```ts
const { data: user } = await basefyio.db.users.findOne({ name: 'Batuhan' });        // Document | null
const { data: page } = await basefyio.db.users.findMany({ company: 'technoplatz' }); // { data: Document[], count }

// findMany options: sort, limit, skip, project
await basefyio.db.users.findMany({ company: 'technoplatz' }, { sort: { name: 'asc' }, limit: 20, skip: 0 });
```

`findOne` answers `data: null` (no error) when nothing matches. `basefyio.db.<name>` is the same as
`basefyio.collection('<name>')`, so `insert`, `find`, `findById`, `updateById`, `replaceById`,
`deleteById` and `count` work on it too. A collection named like a reserved property (`then`,
`toJSON`, `constructor`) is reached with `basefyio.collection('then')`.

### Realtime: `on(filter?, handler?)`

```ts
// Documents (NoSQL collections) and PostgreSQL tables use the same call:
bf.db.users.on({ company: 'technoplatz' }).then((event) => {
  console.log(event.type, event.document);   // runs on EVERY matching change
});
bf.tables.orders.on({ company: 'technoplatz' }, (event) => console.log(event.type, event.document));
```

`on()` returns a live subscription. **Its `then` is a stream listener, not a one-shot promise**: the
callback runs for every matching change until `unsubscribe()`, `.then(a).then(b)` registers both
(each call returns the same subscription), and `.catch(fn)` / `.then(a, onError)` receive what a listener throws
(delivery goes on). Other members: `ready` (the stream is open), `next()` (the next event once),
`unsubscribe()`. `await sub` is safe: it resolves once with the next event after the await and never loops
(so do not `return` a subscription from an async function). Events that arrive before the first listener are
kept (the last 100; older ones are dropped with one console warning) and replayed.

- `event` is `{ type: 'INSERT' | 'UPDATE' | 'DELETE', document, previous?, eventId, commitTimestamp }`.
  `document` is the new document or row, or the deleted one on a DELETE. On an UPDATE `previous` is only
  the key (`{ id }`): the server never sends the old values.
- `bf.db.<name>` is for NoSQL collections, `bf.tables.<name>` for PostgreSQL tables (the client cannot tell a
  table from a collection by name). Both need realtime enabled for the entity (dashboard, Realtime).
  All `on()` calls of one client share one realtime stream, which closes with the last `unsubscribe()`.
- The stream cannot filter on document fields, so the SDK matches the filter in the client. An UPDATE is
  delivered when the new document matches, a DELETE when the deleted one does; a document that stops matching
  after an UPDATE is **not** reported. Operators: `$eq $ne $gt $gte $lt $lte $in $nin $contains $exists
  $regex $iregex $and $or`; any other throws a `TypeError`. Without a filter every change arrives.
- On a table with row-level security, a DELETE reaches a non-service subscriber only when the table keeps previous
  values (dashboard, Realtime, "Previous values"). A collection has no such switch: on a project that reads changes from
  the database log its DELETE events were delivered to the service key only (checked live with the anon key).

Tables also have `findOne` / `findMany`: `await bf.tables.orders.findMany({ status: 'open' }, { sort: { id: 'desc' }, limit: 20 })`
(filters there: equality and `$eq $ne $gt $gte $lt $lte $in`).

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
