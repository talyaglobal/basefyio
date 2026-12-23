# JavaScript SDK (`basefyio-js`)

The TypeScript/JavaScript client for a basefyio project: authentication, tables, SQL,
functions, storage, collections, the Data Engine and realtime, from a browser or Node.
Published on npm as `basefyio-js` (MIT); source in `packages/sdk`.

```bash
npm install basefyio-js
```

```ts
import { createClient } from 'basefyio-js';

const bf = createClient({
  apiUrl: 'https://api.basefyio.com',      // the API origin; "/api" is appended for you
  projectId: '3f2b8c1e-…',
  apiKey: 'kb_anon_…',                     // the anon key in a browser; the service key only on a server
});
```

Options left out fall back to `BASEFYIO_API_URL`, `BASEFYIO_PROJECT_ID` and
`BASEFYIO_ANON_KEY` from `process.env` (Node and other runtimes that provide it); `apiUrl`
defaults to `https://api.basefyio.com`. A browser bundle has no `process.env`, so pass the
values explicitly there (for example from `import.meta.env.VITE_…` under Vite). Further options:
`autoRefreshToken` (default `true`), `headers` (sent on every request) and `auth` (session
persistence, below).

### Keeping the session across reloads

By default the session lives in memory and a page reload signs the user out. Persistence is
opt-in:

```ts
// browser: localStorage, under basefyio.auth.<projectId>
const bf = createClient({ projectId, apiKey, auth: { persistSession: true } });

// any store with getItem / setItem / removeItem (each may return a Promise),
// e.g. cookies in a Next.js route handler or server component
import { cookies } from 'next/headers';
const jar = await cookies();
const bf = createClient({
  projectId, apiKey,
  auth: {
    storage: {
      getItem: (k) => jar.get(k)?.value ?? null,
      setItem: (k, v) => jar.set(k, v, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' }),
      removeItem: (k) => jar.delete(k),
    },
  },
});
await bf.auth.initialize();   // resolves once the stored session has been read back
```

With a synchronous store (localStorage) the session is back right after `createClient()`; with an
async one, `await bf.auth.initialize()` before the first signed-in call. A stored session whose
access token has expired is refreshed at once; a refresh the server refuses (400/401) removes it
from the store, a network error or 5xx keeps it. Sign-in, refresh, `getUser()` and sign-out
update the store. `storageKey` changes the key. Without `persistSession` or `storage`, nothing is
written anywhere, as before. The stored value holds the refresh token: keep a
cookie store `httpOnly` and `secure`.

This page describes `basefyio-js` as it is in `packages/sdk`. The npm release 2.4.0 has everything
on this page except the server-side `signOut()` and `getUser()` answering 401 without a request
when nobody is signed in, which arrive in 2.5.0, and the Data Engine vector methods, which arrive
in 2.8.0. Second-factor and anonymous sign-in, realtime
channels, image transforms, resumable uploads and storage access rules are in 2.3.0 and later.
Session persistence (`auth`), `rpc(…, { throwOnError: false })` and embedded selects are in
`packages/sdk` and reach npm with the next release after 2.10.0.

Every method returns `{ data, error }` — `error` is `{ message, status?, code? }` and is never
thrown — except `rpc()` without `{ throwOnError: false }`, which returns the rows directly (and
throws), and the realtime calls. `code` is set
when the API answers with a machine-readable code (for example `mfa_required`,
`totp_required`, `invalid_code`).

## Authentication — `bf.auth`

| Method | Calls | Notes |
|---|---|---|
| `signUp({ email, password, firstName?, lastName?, captchaToken? })` | `POST /rest/v1/auth/signup` | `{ userId, emailVerified, verificationRequired }` plus tokens; when the project holds sign-in until the address is confirmed there are no tokens and no session starts — `verifyEmail`, then `signIn` |
| `signIn({ email, password, totp? })` | `POST /rest/v1/auth/signin` | returns `{ data, error, mfa }`; when `mfa` is set, finish with `verifyMfa` |
| `verifyMfa(challengeId, code, { recovery? })` | `POST /rest/v1/auth/mfa/challenge` | completes a sign-in challenge |
| `getMfaStatus()` | `GET /rest/v1/auth/mfa` | `{ enrolled, enrollmentRequired, recoveryCodesLeft, verifiedAt }` |
| `enrollMfa({ challengeId? })` | `POST /rest/v1/auth/mfa/enroll` | `{ secret, otpauthUrl, … }` — render `otpauthUrl` as a QR code |
| `verifyMfaEnrollment(code, { challengeId? })` | `POST /rest/v1/auth/mfa/verify-enrollment` | `{ enabled: true, recoveryCodes }` (show once); plus tokens when a challenge was used |
| `disableMfa(code, { recovery? })` | `POST /rest/v1/auth/mfa/disable` | |
| `regenerateRecoveryCodes(code)` | `POST /rest/v1/auth/mfa/recovery-codes` | |
| `signInAnonymously()` | `POST /rest/v1/auth/signin/anonymous` | tokens with `isAnonymous: true`; the project must allow it |
| `upgradeAnonymous({ email, password, firstName?, lastName? })` | `POST /rest/v1/auth/anonymous/upgrade` | same user id, now an account |
| `signOut({ scope?, redirectTo?, state? })` | `POST /rest/v1/auth/signout` (+ `POST /rest/v1/auth/logout-url`) | revokes the refresh token on the server and clears the local session (2.5.0; earlier versions only cleared it locally). `scope: 'others'` keeps this session and ends the rest, `'global'` ends all. With `redirectTo` (a registered redirect URL) it also ends the browser's sign-in session left by a social sign-in and navigates there, without a confirmation page when the session came from `handleProviderCallback` (its `idToken`); `data.url` is the URL. Without a session nothing is sent and no `SIGNED_OUT` fires |
| `resendVerification(email)` | `POST /rest/v1/auth/verify-email/resend` | a new verification code; same answer whether or not the address has an account; 429 after three per address and hour |
| `verifyEmail(otp, { email? })`, `forgotPassword(email)`, `resetPassword(otp, newPassword, { email? })` | the matching routes | pass `email` (2.6.0): the code then works only for that address and wrong guesses are limited; `verifyMagicLink(otp, { email? })` the same |
| `sendMagicLink(email)`, `verifyMagicLink(otp)` | | |
| `captchaToken` | | when the project turned on bot protection: `signIn({ …, captchaToken })`, and the `{ captchaToken }` option of `signInAnonymously`, `sendMagicLink`, `forgotPassword` and `resendVerification`; otherwise 400 `captcha_failed` ([details](auth-api.md#bot-protection-captcha)) |
| `changeEmail(newEmail)`, `confirmChangeEmail(otp)` | | needs a session |
| `requestReauth()`, `verifyReauth(otp)` | | re-authentication for sensitive actions |
| `inviteUser(email)` | `POST /rest/v1/auth/invite` | service key only |
| `signInWithProvider(provider, { redirectTo?, prompt?, state? })` | `GET /rest/v1/auth/signin/:provider` | `provider` is a configured provider id such as `google` or `github`; `prompt` is `login`, `select_account`, `consent` or `none`; `state` is your own value (1–512 of `A-Z a-z 0-9 - . _ ~`), returned in the callback; in a browser, navigates to the provider |
| `signInWithPasskey({ redirectTo?, prompt?, state? })` | `GET /rest/v1/auth/signin/passkey` | the project's hosted login page with the passkey prompt; in a browser, navigates there; finish with `handleProviderCallback()`. 400 while the project has passkeys off ([limits](auth-api.md#passkeys-webauthn)) |
| `registerPasskey({ redirectTo?, state? })` | `POST /rest/v1/auth/passkey/register` | needs a session; in a browser, navigates to the hosted login, where the user signs in and creates a passkey |
| `listPasskeys()`, `removePasskey(id)` | `GET /rest/v1/auth/passkeys`, `DELETE /rest/v1/auth/passkeys/:id` | needs a session; `[{ id, label, createdAt }]` |
| `handleProviderCallback()` | — | reads the tokens the callback put in `location.hash` (with `idToken` and your `state`), stores them, clears the hash; null when there are none |
| `providerCallbackError()` | — | `{ error, description?, state? }` when the sign-in came back without a session (`access_denied`, `login_required`, `missing_profile`, `oauth_failed`, …), else null |
| `getUser()` | `GET /rest/v1/auth/me` | includes `provider` (`github`, `google`, `password`, `anonymous`) and `providers` |
| `getSession()`, `getAccessToken()`, `setAccessToken(token)`, `isAnonymous()` | — | local session; `isAnonymous()` reads the `is_anonymous` claim of the current token |
| `refreshSession()` | `POST /rest/v1/auth/refresh` | also runs automatically before expiry when `autoRefreshToken` is on |
| `onAuthStateChange((event, session) => …)` | — | events `SIGNED_IN`, `SIGNED_OUT`, `TOKEN_REFRESHED`, `EMAIL_VERIFIED`, `EMAIL_CHANGED`; returns `{ unsubscribe }` |

Once a user is signed in, the client sends `Authorization: Bearer <accessToken>` with every
request, so tables, storage and SQL run as that user under row-level security. The session is
kept in memory only; persist `getSession()` yourself if you need it across reloads.

```ts
const res = await bf.auth.signIn({ email, password });
if (res.mfa) {
  // a second factor is required: res.error is { code: 'mfa_required' } and there is no session yet
  const done = await bf.auth.verifyMfa(res.mfa.challengeId, await askForCode());
  if (done.error) show(done.error.message);
} else if (res.error) {
  show(res.error.message);
}
```

Check `mfa` before `error`: a sign-in that needs a second factor reports
`error.code === 'mfa_required'` as well, so code written before MFA existed sees it as a
sign-in without a session rather than as a success.

## Tables — `bf.from(table)`

A chainable query builder that compiles to **SQL with bound parameters** and runs it through
`POST /api/sql/execute` under the caller's role (it does not use the PostgREST route; for
that grammar see [rest-api.md](./rest-api.md)). Await the builder to execute it.

```ts
const { data } = await bf.from<Todo>('todos')
  .select('id,title,done')
  .eq('done', false)
  .order('created_at', { ascending: false })
  .limit(20);

await bf.from('todos').insert({ title: 'Buy milk' });
await bf.from('todos').insert([{ title: 'a' }, { title: 'b' }]);
await bf.from('todos').update({ done: true }).eq('id', 7);
await bf.from('todos').delete().eq('id', 7);
await bf.from('settings').upsert({ key: 'theme', value: 'dark' }, { onConflict: 'key' });
```

| Group | Methods |
|---|---|
| operation | `select(columns = '*')`, `insert(row \| rows)`, `update(patch)`, `delete()`, `upsert(rows, { onConflict })` |
| filters | `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like`, `ilike`, `is`, `in`, `not(column, operator, value)` |
| boolean | `or((q) => q.eq('status', 'active').eq('role', 'admin'))`; `orRaw(sql)` exists but interpolates your string — prefer `or()` |
| shape | `order(column, { ascending?, nullsFirst? })`, `limit(n)`, `offset(n)`, `range(from, to)`, `single()`, `maybeSingle()`. `limit()`, `offset()` and `range()` are for reads: on `update()` or `delete()` they answer an error from 2.14.1 (older versions ignored them and changed every matching row) |
| debugging | `toSQL()`, `toQuery()` → `{ text, params }` |

Column and table names are quoted as identifiers; values are always bound. A refused statement
(see the SQL guard in [sql-api.md](./sql-api.md)) comes back as `error`.

**Who may write.** With the default data access settings, the anon key alone can read public
tables (`select`) but not write them: `insert`, `update`, `upsert` and `delete` answer
`permission denied for table`. Sign the user in first; a signed-in user may write every table,
so add row level security policies to limit which rows. The service key may do everything and
ignores policies; use it only on a server. Projects that turned off "Grant API access to new
tables automatically" grant each table themselves.

**Writes need a filter.** `update()` and `delete()` without at least one filter (`eq`, `in`, `or`, …)
answer `{ data: null, error }` and send nothing (only `toSQL()` and `toQuery()` throw), so a missing `.eq()` can never change or remove a whole table. To
change every row on purpose, write the statement yourself with `bf.sql()`.

**`single()` and `maybeSingle()`** return one object instead of an array. `single()` expects exactly
one row: zero rows or more than one comes back as `error` (`code: 'PGRST116'`). `maybeSingle()` accepts
zero rows (`data: null`, no error) and still errors on more than one.

**Embedded selects.** A column list that names a related table loads it through its foreign key:

```ts
const { data } = await bf.from('people')
  .select('id, name, company:companies(name, country)')
  .eq('active', true)
  .order('name');
// [{ id: 1, name: 'Ada', company: { name: 'Acme', country: 'DE' } }, …]
```

Such a select is sent to the table data API (`GET /rest/v1/people?select=…`) instead of SQL, with
the filters, `or()`, `order()`, `limit()`/`range()` and `single()` rendered in its grammar (at most
1000 rows per request). `orRaw()` cannot be combined with an embed. A select without parentheses
runs as SQL exactly as before.

## SQL and functions

```ts
const { data } = await bf.sql<{ n: number }>('select count(*)::int as n from todos where user_id = $1', [userId]);
const { data: cart, error } = await bf.rpc<Cart>('add_to_cart', { product_id: 42, qty: 1 }, { throwOnError: false });
const rows = await bf.rpc<Cart>('add_to_cart', { product_id: 42, qty: 1 });   // POST /rest/v1/rpc/add_to_cart; throws on error
const { data: tables } = await bf.listTables();            // GET /projects/:id/tables (service key)
const { data: cols } = await bf.getColumns('todos');        // GET /projects/:id/tables/todos/columns
```

`rpc()` by default resolves to the rows and throws on failure; the array also carries `data`
and `error: null`, so `const { data } = await bf.rpc(…)` works on success. Pass
`{ throwOnError: false }` to get `{ data, error }` and never a thrown error.

Pass values as the second argument of `sql()`, never inside the string: the API scans the
statement text — string literals included — for forbidden operations.

## Storage — `bf.storage`

```ts
const avatars = bf.storage.from('avatars');
await avatars.upload(`${user.id}/me.png`, file, { contentType: 'image/png' });
const { data: objects } = await avatars.list(`${user.id}/`);
const { data: signed } = await avatars.createSignedUrl(`${user.id}/me.png`, { expiresIn: 600 });   // or just 600 (seconds)
const { data: blob } = await avatars.download(`${user.id}/me.png`);
await avatars.remove([`${user.id}/me.png`]);
const url = avatars.getPublicUrl('banner.png');                                   // download route
const thumb = avatars.getPublicUrl('banner.png', { transform: { width: 320, format: 'webp' } }); // render route

const { data: stored } = await avatars.uploadResumable('talks/keynote.mp4', bigFile, {
  chunkSize: 8 * 1024 * 1024,      // the server clamps it to 5–64 MiB
  onProgress: ({ uploaded, total, percent }) => setProgress(percent),
  signal: abortController.signal,  // also maxRetries (default 3), retryDelayMs (default 500)
});
await avatars.resumeUpload(sessionId, bigFile);              // continue a session after a crash or reload
const { data: session } = await avatars.getUploadSession(sessionId);
await avatars.abortUpload(sessionId);
await avatars.createUploadSession('talks/keynote.mp4', bigFile.size, { contentType: 'video/mp4' }); // drive the chunks yourself
```

`getPublicUrl(path)` returns a plain string. Both forms carry the anon key as `?apikey=`, so the URL
loads directly in a browser `<img src>` or link: without a transform it is the download route, with a
`transform` the render route. It works for objects the bucket's access rule lets the public key read;
for a private object you hand to a browser, use `createSignedUrl()`.
Call it on a client created with the anon key: from 2.11.1 it throws for a client holding a service or
secret key, because a link must not carry one. `.select()` after `insert()`, `update()`, `upsert()` or
`delete()` names the columns the write returns.

Bucket administration (service key): `bf.storage.listBuckets()`, `createBucket(name,
{ public?, fileSizeLimit?, allowedMimeTypes? })`, `updateBucket(name, { public?, fileSizeLimit?,
allowedMimeTypes? })`, `deleteBucket(name)`. `fileSizeLimit` is bytes or a size string (`'5MB'`),
`allowedMimeTypes` a list such as `['image/*']`, `null` removes either; an upload over the size
answers 413 and another type 415 (see [storage-api.md](storage-api.md#upload-limits-per-bucket));
access rules:
`getPolicies()`, `setBucketPolicy(bucket, { mode, pathPrefix? })`,
`removeBucketPolicy(bucket, pathPrefix?)` with modes `public-read`, `authenticated-read`,
`owner-write`, `owner-only`. Most object routes need a signed-in user (download and render accept the anon
key alone); see [storage-api.md](./storage-api.md).

## Collections — `bf.collection(name)` and `bf.collections`

```ts
const posts = bf.collection<Post>('posts');
await posts.insert({ title: 'Hello', status: 'draft' });
const { data } = await posts.find({ status: 'published', views: { $gte: 100 } }).sort('views', 'desc').limit(10);
const { data: one } = await posts.findById(id);
await posts.updateById(id, { views: 42 });   await posts.replaceById(id, doc);   await posts.deleteById(id);
const { data: n } = await posts.count({ status: 'draft' });
// 2.13.0: one record / many records, also by property name on bf.db
const { data: user } = await bf.db.users.findOne({ name: 'Batuhan' });          // Document | null (null = no match, no error)
const { data: list } = await bf.db.users.findMany({ company: 'technoplatz' }, { sort: { name: 'asc' }, limit: 20, skip: 0, project: { name: 1 } });
await bf.collections.create('posts');  await bf.collections.list();  await bf.collections.drop('posts'); // service key
```

A filter field whose value is `undefined` is not sent, so `findOne({ email: undefined })` matches any document: check the value before you ask. From 2.14.1 an empty id is refused (`findById('')` used to answer with the whole list), and ids are encoded.

```ts
// realtime (2.13.0): documents and tables, same call
bf.db.users.on({ company: 'technoplatz' }).then((e) => console.log(e.type, e.document)); // runs on EVERY matching change
const sub = bf.tables.orders.on({ company: 'technoplatz' }, (e) => console.log(e.type, e.document));
sub.unsubscribe();   // also: await sub.ready; await sub.next(); await sub (one event, no loop)
```

`on()` returns a stream: its `then` is a listener that runs on every matching change until `unsubscribe()`, not a one-shot promise (`.then(a).then(b)` registers both, `.catch(fn)` handles a throwing listener; `await sub` resolves once with the next event). Events seen before the first listener are buffered (last 100). Needs realtime enabled for the collection or table; all calls share one stream. The event is `{ type, document, previous?, eventId, commitTimestamp }` (`previous` is only the key on UPDATE). The stream cannot filter on document fields, so the SDK matches the filter in the client (`$eq $ne $gt $gte $lt $lte $in $nin $contains $exists $regex $iregex $and $or`); a document that stops matching after an UPDATE is not reported. `bf.db.<name>` is for collections, `bf.tables.<name>` (with `findOne`, `findMany`, `on`) for PostgreSQL tables.

`bf.db.<name>` equals `bf.collection('<name>')`; reserved property names (`then`, `toJSON`, `constructor`) go through `bf.collection(name)`. Filter grammar in [collections-api.md](./collections-api.md).

## Data Engine — `bf.data`

```ts
const orders = bf.data.collection<Order>('orders');
await orders.insert({ total: 12.5 });
const { data: page } = await orders.find({ status: 'open' }).sort('createdAt', 'desc').limit(20); // { data, total, hasMore, nextCursor? }
await orders.get(id);  await orders.update(id, patch);  await orders.replace(id, doc);  await orders.delete(id);
await orders.restore(id);
await bf.data.listEntities();  await bf.data.health();
```

Vectors (2.8.0, MongoDB Data Engine): store vector embeddings alongside operational document
data. Either the platform computes each record's vector from its text (`platform` mode), or you
send your own (`client` mode).

```ts
// Platform mode: the vector is computed from these fields after every write.
await bf.data.vectorConfig('articles').set({ mode: 'platform', sourcePaths: ['title', 'body'] });
const { data: status } = await bf.data.vectorStatus('articles');     // { embedded, total, pending, failed, mismatch, reembed, … }
const articles = bf.data.collection('articles');
const { data: hits } = await articles.search({ query: 'waterproof boots', filter: { lang: 'en' }, limit: 5 });
// hits.data: records with _distance and _score, closest first
await bf.data.reembed('articles');                                 // after the project's embedding model changed

// Client mode: your own vectors.
await bf.data.vectorConfig('notes').set({ mode: 'client', dimensions: 768 }, { purge: true });
const notes = bf.data.collection('notes');
await notes.setVector(id, vector);  await notes.getVector(id);  await notes.deleteVector(id);
await notes.search({ vector: queryVector, limit: 10, threshold: 0.5 });
await bf.data.vectorConfig('notes').delete({ purge: true });
```

Service key only; the module is optional on the server ([data-engine-api.md](./data-engine-api.md)).

## Realtime — `bf.realtime`

Data changes, presence and client-to-client broadcast over one Server-Sent Events stream.
Tables and collections deliver changes only after they are enabled (dashboard → Realtime, or
the bindings route). When a user is signed in, their token is sent with the stream, so a table
with row-level security delivers only the rows that user may select.

```ts
// changes
const sub = bf.realtime.subscribe({ table: 'todos', event: '*' }, (change) => {
  // change: { eventId, type: 'INSERT'|'UPDATE'|'DELETE', kind, entity, new, old, commitTimestamp }
});
sub.unsubscribe();

// a named channel with presence and broadcast
const room = bf.realtime.channel('room-1', { presenceKey: 'auto', presenceMeta: { name } })
  .on('presence', { event: 'sync' }, () => render(room.presenceState()))
  .on('broadcast', { event: 'cursor' }, (msg) => draw(msg.payload));
room.on('data_change', { table: 'todos', event: 'INSERT' }, (change) => add(change.new)); // same connection
await room.subscribe();
await room.send({ event: 'cursor', payload: { x, y } });    // POST /realtime/v1/broadcast; { echo: true } to receive it yourself
await room.track({ name: 'Ada' });  await room.untrack();
room.unsubscribe();

await bf.realtime.broadcast('room-1', 'cursor', { x, y });  // without a channel object
```

**Transport.** With nobody signed in, the client opens the stream with `EventSource` and the
anon key in the URL. Once a user is signed in, it reads the stream with `fetch` so the key and
the user's token travel as headers, never in a URL (it falls back to `EventSource` with
`?access_token=` where streaming `fetch` is unavailable). Without a global `EventSource` (Node)
it uses `fetch` for the signed-out stream too. The client that `createClient()` builds
always uses this automatic choice; to force one, construct
`new RealtimeClient(apiUrl, apiKey, { transport: 'fetch' | 'eventsource', tokenAccessor })`
yourself. Reconnection uses exponential backoff (1 s doubling to 15 s). Protocol details in
[../REALTIME_API.md](realtime-api.md).

## Functions — `bf.functions`

Calls `{api}/functions/v1/<name>` with the project key and, when signed in, the user's token.
The HTTP contract (auth modes, relay errors, limits) is in [functions-api.md](./functions-api.md).
The error classes are exported from the package root: `FunctionsError`, `FunctionsRelayError`,
`FunctionsHttpError` and `FunctionsTransportError`. Streaming on React Native or Expo depends on the
runtime's `fetch`, see the note on `stream` below.

| Method | Returns |
| --- | --- |
| `invoke(name, { body, headers, method, query, signal, timeout })` | `{ data, error, response }`; never throws for a failed call |
| `stream(name, options)` | `{ data: AsyncIterable<Uint8Array>, error, response }` |

`error` is one of `FunctionsRelayError` (platform answered; `code`, `message`, `status`),
`FunctionsHttpError` (the function answered non-2xx; `status`, `headers`, `body`, `text`,
`json()`) or `FunctionsTransportError` (no response: network, timeout, cancel); all extend
`FunctionsError` (`kind`: `'relay' | 'http' | 'transport'`). A relay answer carries
`x-bf-relay-error: true` or `x-relay-error: true`. A bad name (empty, `.`/`..` or empty segment,
`?`, `#`) or method throws `TypeError` before any request. Body rules: none = no `Content-Type`;
string = `text/plain; charset=utf-8`; `Uint8Array`/`ArrayBuffer`/`Blob` =
`application/octet-stream`; anything else (arrays included) = JSON. `apikey` cannot be
overridden; a per-call `Authorization` wins over the session token unless empty. Default timeout
150 s (for `stream`, the wait for headers only); no retries. A stream cut short throws a
transport error from the iterator. Without streaming `fetch` (some React Native versions) `stream`
yields one chunk; use `invoke` there. Until the gateway is live for a project, the path answers
the API's ordinary 404, reported as `http`.

## Types

All public types are exported from the package root: `BasefyioClientOptions`,
`BasefyioResponse`, `BasefyioError`, `AuthTokens`, `SignUpResult`, `SignInWithProviderOptions`,
`OAuthPrompt`, `ProviderCallbackError`, `Session`, `User`, `MfaChallenge`,
`MfaEnrollment`, `MfaStatus`, `SignInResponse`, `StorageBucket`, `StorageObject`,
`ImageTransform`, `StoragePolicy`, `UploadSession`, `UploadProgress`, `RealtimeChangePayload`,
`RealtimePresenceMember`, `RealtimeBroadcastMessage`, `FilterOperator`, `SqlResult`,
`CollectionInfo`, `Document`, `NoSqlFilter`, `DataEnginePage`, `EntityInfo`, `FunctionInvokeOptions`, `FunctionsResult`, and the client
classes (`BasefyioClient`, `AuthClient`, `QueryBuilder`, `StorageClient`, `StorageBucketApi`,
`CollectionClient`, `DataEngineClient`, `RealtimeClient`, `RealtimeChannel`, `FunctionsClient`, `FunctionsError`, `FunctionsRelayError`,
`FunctionsHttpError`, `FunctionsTransportError`).

## Node

The SDK uses the global `fetch` (Node 18+). Realtime without a signed-in user uses
`EventSource` where the runtime has one (browsers); Node has no global `EventSource` (not even
Node 24), so there the client reads the stream with `fetch` and needs no polyfill. Never put the service key in code that reaches a browser; create a
second client with it on the server when you need to bypass policies.

Source: `packages/sdk/src/BasefyioClient.ts`, `lib/fetch.ts`, `lib/types.ts`,
`modules/auth.ts`, `modules/database.ts`, `modules/storage.ts`, `modules/collection.ts`,
`modules/data-engine.ts`, `modules/realtime.ts`, `modules/functions.ts`.
