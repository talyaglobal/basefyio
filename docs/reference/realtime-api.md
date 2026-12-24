# Realtime API (basefyio)

basefyio realtime has three parts, all served over one Server-Sent Events
stream per client:

- **Data changes** — `INSERT` / `UPDATE` / `DELETE` events for the tables and
  collections you **enable** (per-entity opt-in). Nothing broadcasts until you
  enable it.
- **Presence** — who is on a channel right now (join / leave / sync).
- **Broadcast** — messages from one client to the others on a channel, without a
  database round trip.

Several API instances can serve the same project: events are fanned out through
Redis, and each subscriber receives every event exactly once.

There are **three ways** to enable/disable realtime on a table or collection:

1. **Dashboard UI** — project → **Realtime** (its own page) → toggle per entity.
   The same page has a **Live events** inspector (the last 100 change events of
   every enabled table and collection, with pause and clear; it reconnects on
   its own) and a **Limits** block. The inspector reads
   `GET /api/projects/:projectId/realtime-bindings/inspect` (SSE, as the service
   role, so it shows every row regardless of RLS); the limits come from
   `GET /api/projects/:projectId/realtime-bindings/status` (the values of §6 in
   force, plus the open streams on the API server that answered). Realtime has
   no per-plan quota.
2. **Service-key REST API** — for SDK clients and **agents that only hold a
   project API key** (no dashboard login). ← this is what you want for automation.
3. **Codefyio adapter actions** — `realtime.list` / `realtime.set` (for agents
   driving the product from the Codefyio IDE). See [CODEFYIO_ADAPTER.md](../integrations/codefyio-adapter.md).

---

## 1. Manage bindings from an agent (service-key REST API)

Base: `https://api.basefyio.com` · the **API key identifies the project** (sent as
the `apikey` header), so there is no project id in the path.

| Method | Path | Key | Purpose |
|--------|------|-----|---------|
| GET | `/api/rest/v1/realtime/bindings` | anon **or** service | List current bindings (which entities broadcast). |
| PUT | `/api/rest/v1/realtime/bindings` | **service_role** | Enable/disable realtime for one entity. |

> Changing bindings is a privileged operation → it requires the project's
> **service_role** key (`kb_service_...`), not the anon key. Reading is allowed
> with either key. Keep the service key server-side / in the agent's secrets.

### List enabled entities
```bash
curl -s https://api.basefyio.com/api/rest/v1/realtime/bindings \
  -H "apikey: $SERVICE_KEY"
# → [ { "kind": "table", "entity": "orders", "createdAt": "..." }, ... ]
```

### Enable realtime on a table
```bash
curl -s -X PUT https://api.basefyio.com/api/rest/v1/realtime/bindings \
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \
  -d '{ "kind": "table", "entity": "orders", "enabled": true }'
```

### Disable it again
```bash
curl -s -X PUT https://api.basefyio.com/api/rest/v1/realtime/bindings \
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \
  -d '{ "kind": "table", "entity": "orders", "enabled": false }'
```

**Body:** `{ kind: "table" | "collection", entity: string, enabled: boolean }`.
`entity` must match `^[A-Za-z_][A-Za-z0-9_]*$` (the table/collection name).

**Errors:** `401` invalid/missing key · `403` non-service key on PUT ·
`400` bad `kind`/`entity`.

### Node example (agent)
```ts
const BASE = 'https://api.basefyio.com/api/rest/v1/realtime/bindings';
const headers = { apikey: process.env.BASEFYIO_SERVICE_KEY!, 'Content-Type': 'application/json' };

// turn realtime ON for a table
await fetch(BASE, { method: 'PUT', headers, body: JSON.stringify({ kind: 'table', entity: 'orders', enabled: true }) });

// see what's enabled
const bindings = await (await fetch(BASE, { headers })).json();
```

---

## 2. The event stream

```
GET /api/realtime/v1/stream
```

| Input | Where | Notes |
|-------|-------|-------|
| anon key | `apikey` header **or** `?apikey=` | The query form exists because `EventSource` cannot set headers. |
| service key | `apikey` header only | **Refused in the query string** (a URL reaches access logs, browser history and Referer headers). A server may subscribe with it in the header; it then sees every row. |
| user access token | `Authorization: Bearer <jwt>` **or** `?access_token=<jwt>` | Verified against the project's own realm, exactly like `rest/v1`. An invalid token is refused (`401`). The stream ends when the token expires (see below). |
| `ticket` | query | A single-use stream ticket from `POST /api/realtime/v1/ticket` (60 s), instead of the token in the URL. Not together with an access token (`400`); a used, expired or foreign ticket is `401`. |
| `filter` | query, repeatable (≤ 4) | Server-side row filter on data changes: `<column>=eq.<v>`, `neq.<v>` or `in.(a,b)`. All must match; the row checked is `new` (INSERT/UPDATE) or `old` (DELETE); a collection document matches on its field inside `data`. A row that does not carry the column (an event with `partial`, e.g. SQL `DELETE … RETURNING id`) does not match, so write with `RETURNING *` (the SDK builder's default) for filtered subscribers. Filtering happens on the server before the row-level-security check, so the service key receives only the matching rows too. A malformed filter is a `400`. |
| `channels` | query | Comma list of `table:<name>`, `collection:<name>`, `broadcast:<name>`. Omit for every enabled entity. Anything else is a `400` naming the bad entry. A table/collection whose realtime is off (or that does not exist) is accepted and reported as `inactive` in `ready` plus a `warning` frame; `strict=true` makes it a `404`. |
| `Last-Event-ID` | header (or `?last_event_id=`) | Resume: replays the data changes and broadcasts after that id (row-level security applied as for live delivery), kept for `REALTIME_REPLAY_WINDOW_SEC` (120 s) and at most `REALTIME_REPLAY_MAX_EVENTS` (500) per project. An id outside the window answers a `replay_gap` warning. The JavaScript SDK does this on every reconnect from 2.14.1. Broadcast is fire-and-forget: nothing is kept beyond that window. The dashboard's Live events inspector uses its own stream, which does not resume. |
| `presence` | query | A member key (`^[A-Za-z0-9_.:@-]{1,128}$`) or `auto` for the signed-in user's id. Requires explicit `channels`. |
| `presence_meta` | query | JSON object (≤ 1 KB) shown to the other members. |

The stream's headers and `ready` frame go out at most about 3 seconds after the
request is authenticated: when the binding and source lookups are slower than
that (a loaded server), the stream opens without them (no `inactive` list, no
`source` in `ready`) instead of waiting in silence.

A project whose Data API is turned off answers `403` with code `DATA_API_DISABLED` to a stream with
a `table:` or `collection:` channel, or with no `channels`, for every key including the service
key (as `rest/v1` does). A stream whose channels are all `broadcast:` channels stays allowed.

Frames, as SSE `event:` names:

| event | data |
|-------|------|
| `ready` | `{ subscriptionId, channels, role, presence?, inactive?, resumedAfter?, filters?, expiresAt?, source? }` — first frame; `role` is `anon`, `authenticated` or `service_role`; `expiresAt` is when a signed-in stream ends; `source` is where the project's change events come from when the stream opened (`api` or `database_log`, see the status route). |
| `token_expired` | `{ reason: "token_expired" \| "session_revoked", message }` — the access token of the stream expired, or its session was signed out or revoked; the stream ends. Reconnect with a fresh token (an expired or signed-out one is `401`). |
| `data_change` | `{ eventId, type, kind, entity, new, old, commitTimestamp, upsert?, partial? }` — `upsert: true` marks an INSERT written as an upsert (the row may already have existed: replace it by primary key). `old` is the primary key on UPDATE (never the previous values), the deleted row as the write returned it on DELETE, `null` on INSERT. `partial` lists the table's columns the row (`new`, or `old` on DELETE) does not carry: a SQL write returns only what its `RETURNING` names (`DELETE … RETURNING id` → `old: { id }`, `partial: [...]`); REST, SDK builder, Table editor and collection writes carry the whole row. Events are published by the platform when it writes the change, not decoded from the WAL, so `REPLICA IDENTITY` does not affect them. A `bigint` written through the REST API arrives as a number, one written in the dashboard Table editor can arrive as a string. Carries the SSE `id:` field. |
| `warning` | `{ code, message, channels? }` — `channel_not_enabled`, or `replay_gap` when the resume id is older than the replay window (reload what you show). |
| `presence` | `{ type: "join" \| "leave" \| "sync", channel, key?, meta?, members?, at }` |
| `broadcast` | `{ eventId, channel, event, payload, sender: { role, sub? }, sentAt }` |
| `ping` | `{ t }` every 25 s |
| `closed` | `{ reason: "project_deactivated", message }` — a team member deactivated the project; the stream ends. Reconnecting with a key activates the project again, or answers `423` when it cannot be activated ([errors.md](./errors.md)) |

```ts
const es = new EventSource(
  `https://api.basefyio.com/api/realtime/v1/stream?apikey=${ANON_KEY}&channels=table:orders`,
);
es.addEventListener('data_change', (m) => console.log(JSON.parse(m.data)));
```

### Row-level security on the stream

A change event carries the whole row. For a table **with row-level security
enabled**, the API re-selects the changed row under each subscriber's role and
claims — the same `SET LOCAL ROLE` + `request.jwt.claims` the REST data plane
uses — and delivers the event only to subscribers who may read that row:

- a **signed-in user** (anon key + access token) receives only rows their
  policies allow;
- a **service-key** subscriber receives everything;
- a `DELETE` on such a table cannot be re-selected, so the deleted row is
  evaluated against the table's SELECT policies for each subscriber's role and
  claims (permissive policies OR-ed, restrictive ones AND-ed, as Postgres does);
  only a subscriber that could read it receives the event, with the whole
  deleted row. A DELETE whose old row lacks some of the table's columns
  (`partial`, e.g. SQL `RETURNING id`, or a collection delete the writer could
  not read back) cannot be judged (a policy would read NULL where the row had a
  value), so it reaches service-key subscribers only.
  `REALTIME_RLS_DELETE=pk` restores the former behaviour (primary key only, to
  every subscriber);
- a table with RLS but **no primary key** cannot be checked, so its events reach
  service-key subscribers only (the API logs a warning naming the table).

A table **without RLS** is delivered to every subscriber, unchanged.

Table and column grants apply as they do on the REST data API, with or without
RLS: a public-key or user-token subscriber whose role has no SELECT privilege on
the table receives none of its events, and a role granted SELECT on some columns
only receives rows with just those columns (a row filter on a column the role
cannot read withholds the event). Service-key subscribers are not affected.
`REALTIME_GRANT_FILTER=off` on the server turns this check off. Grants are cached
per table for `REALTIME_RLS_META_TTL_MS`.

The scope of the check is set by `REALTIME_RLS_FILTER` on the server:

| value | meaning |
|-------|---------|
| `all` (default) | Every subscriber is filtered, public-key (anon) subscribers too, under the `anon` role. |
| `jwt` | Only subscribers that presented an access token are filtered; anon subscribers are not. |
| `off` | No filtering. |

### Stream tickets and token expiry

```
POST /api/realtime/v1/ticket
apikey: <anon key>
Authorization: Bearer <access token>
→ 201 { "ticket": "…", "expiresIn": 60 }
```

Open the stream with `?ticket=<ticket>` instead of `?access_token=`: the ticket
is opaque, works once and only for 60 seconds, so no long-lived credential sits
in a URL. Without a signed-in user the endpoint answers `400`.

A stream opened with a user's token (header, query or ticket) ends at the
token's `exp` with a `token_expired` frame; the SDK reconnects with its
refreshed token. `REALTIME_TOKEN_EXPIRY_CLOSE=off` on the server keeps streams
open past expiry (the former behaviour).

A sign-out (local, others or global) or a session revoke from the dashboard
also ends the open streams of that session within about 30 seconds: they get a
`token_expired` frame with `reason: "session_revoked"` and end; reconnecting
with a token of that session is `401`. A Redis outage skips this check (the
stream then ends at token expiry, as before).

---

## 3. Presence

Join with `presence=<key>` (or `presence=auto` with an access token). Everyone on
the channel — members or not — receives `join` and `leave`; the joiner alone
receives a `sync` with the current member list. A member with several
connections (two tabs) joins once and leaves when the last connection closes.
Members whose heartbeats stop are announced as gone after
`REALTIME_PRESENCE_TTL_SEC` (default 90 s).

A presence key is chosen by the client and proves nothing. For a signed-in
member the server adds `verified_user_id` (the user id from the verified token)
to its `meta`, and removes a `verified_user_id` a client sent itself: identify
users by that field, not by the key. A signed-in user may pick any free key,
including another user's id, and two connections with the same key count as
one member, so the key must never be shown or trusted as a user identity.
Self-hosted servers can pin the key with `REALTIME_PRESENCE_KEY_PIN=on` (#604):
a signed-in member's key is then its user id (`presence=auto`), or
`<user id>:<key>` for any other key (the `ready` frame names the key in use).
It is off by default; while it is off the API logs a `would-deny` warning with a
running count whenever it would have prefixed a key. The anon key alone has no
user id: its keys stay as sent and carry no `verified_user_id`.

Broadcast messages carry the signed-in sender's id as `sender.sub`. Who may
listen, send and be a presence member on a channel is set by the project's
channel access rules (§3a); with them off, anyone with the anon key can listen
and send.

```bash
curl -N "https://api.basefyio.com/api/realtime/v1/stream?apikey=$ANON_KEY&channels=broadcast:room-1&presence=alice&presence_meta=%7B%22color%22%3A%22red%22%7D"
# event: ready     data: {"subscriptionId":"…","channels":["broadcast:room-1"],"role":"anon","presence":"alice"}
# event: presence  data: {"type":"sync","channel":"broadcast:room-1","members":[{"key":"alice","meta":{"color":"red"},"lastSeen":…}],"at":"…"}
```

---

## 3a. Channel access rules (broadcast and presence)

A per-project switch decides, by channel name, who may:

| Action | Applies to | Checked |
|--------|------------|---------|
| `join` | `broadcast:` channels: receive their broadcasts, and their presence frames unless the switch below is on | when the stream opens, and again on open streams every 30 s |
| `send` | `broadcast:` channels: `POST /realtime/v1/broadcast` | on every message, before the rate limits |
| `presence` | any channel: be a member with `presence=<key>` | when the stream opens, and again every 30 s |

Who: `service` (the service key), `authenticated` (the anon key with a
verified access token or stream ticket) and `anon` (the anon key alone).
Table and collection rows are not affected: they stay governed by row level
security and the realtime bindings.

**Off** by default: realtime behaves exactly as before. Turn it on per
project; with no rules the safe default below applies.

With the switch on, a check uses the **first** rule (in list order) whose
pattern matches the whole channel name, else the stored `default`, else the
safe default:

```json
{ "join": ["service", "authenticated", "anon"], "send": ["service", "authenticated"], "presence": ["service", "authenticated"] }
```

That is: anyone may listen; the anon key alone may neither send broadcasts nor
be a presence member (so it cannot appear in a "who is online" list).

**Who sees presence frames.** By default every listener of a channel receives
its presence frames (`join` and `leave`, with each member's key and `meta`,
including `verified_user_id`), also a listener that may not be a presence
member itself: under the safe default, the anon key alone sees who is online.
Self-hosted servers can limit presence frames to listeners the `presence` list
allows with `REALTIME_PRESENCE_FRAMES_MEMBERS_ONLY=on` (#605); the joiner's own
`sync` and the dashboard's live inspector are not affected, and with a
project's rules off every listener still receives them. It is off by default;
while it is off the API logs a `would-deny` warning with a running count
whenever a frame reaches a listener it would have left out.

Patterns are not regular expressions. They start with `broadcast:`, `table:` or
`collection:` (or are `*` alone), use letters, digits and `_ . : -`, and may
hold up to 3 `*` wildcards (any run of characters, also none). Channel names are
case-sensitive for delivery (`room-a` and `ROOM-A` are two channels), but a rule
governs every letter case of the names it matches: `broadcast:private-*` also
decides for `broadcast:PRIVATE-X`. A check passes only when the first rule matching
with case and the first rule matching without case both allow it, so a case variant
never escapes a rule. At most 50 rules, 140 characters per pattern.
On `table:` and `collection:` channels a rule decides presence only (rows
follow row level security), and the name is written as a stream names it,
without a schema: `table:public.orders` is stored as `table:orders`
(`collection:nosql.posts` as `collection:posts`); another schema, or a
character a table name cannot hold, is a `400`.

Refused requests answer `403` with code `CHANNEL_FORBIDDEN`, before any stream
header is written:

```json
{ "statusCode": 403, "code": "CHANNEL_FORBIDDEN", "channel": "broadcast:private-1", "action": "join",
  "message": "The anon key without a signed-in user may not listen to broadcast:private-1 (the project's channel access rules)." }
```

An open stream that a tightened rule no longer admits receives
`event: closed` with `{ "reason": "channel_forbidden", "channel", "action" }`
and ends. A signed-in stream still ends at token expiry (`token_expired`); the
reconnect is checked again with the new token, or as the anon key without one.

Rules are read from the project of the key, so a key or token of project A is
never judged by, and never reaches, the channels of project B (channel names
are per project).

### Manage the rules (dashboard API)

Realtime page → **Channel access**, or with a dashboard session / platform
token (`realtime:read` to read, `realtime:write` to change), as a team member:
`GET /api/projects/:projectId/realtime-bindings/channel-access` and
`PUT /api/projects/:projectId/realtime-bindings/channel-access`.

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "https://api.basefyio.com/api/projects/$PROJECT_ID/realtime-bindings/channel-access"
# → { "enabled": false, "default": null, "effectiveDefault": {…safe default…}, "rules": [], "limits": { "maxRules": 50, … } }

curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  "https://api.basefyio.com/api/projects/$PROJECT_ID/realtime-bindings/channel-access" \
  -d '{
    "enabled": true,
    "rules": [
      { "pattern": "broadcast:public-*", "join": ["service", "authenticated", "anon"], "send": ["service", "authenticated", "anon"], "presence": ["service", "authenticated"] },
      { "pattern": "broadcast:private-*", "join": ["service", "authenticated"], "send": ["service", "authenticated"], "presence": ["authenticated"] },
      { "pattern": "broadcast:announcements", "join": ["service", "authenticated", "anon"], "send": ["service"], "presence": [] }
    ]
  }'
```

The PUT replaces the whole document and is validated whole: an unknown role,
action or field, a duplicate pattern, or a pattern outside the syntax above is a
`400` and nothing is stored. `"default": { "join": […], "send": […], "presence": […] }`
replaces the safe default for unmatched channels; omit it to keep the safe one.
Turning the switch off keeps the rules for later.

---

## 4. Broadcast between clients

```
POST /api/realtime/v1/broadcast
apikey: <anon or service key>
Authorization: Bearer <access token>   (optional)
{ "channel": "room-1", "event": "cursor", "payload": { "x": 1, "y": 2 }, "from": "<own subscriptionId>" }
```

Delivered as a `broadcast` frame to every subscriber of `broadcast:room-1` on
any instance. No database is involved. `from` is the sender's own subscription
id, so the sender does not receive its own message.

| Status | Meaning |
|--------|---------|
| `202` | `{ ok: true, eventId }` — accepted and fanned out |
| `400` | bad `channel` (`^[A-Za-z0-9_.:-]{1,128}$`), `event` (`^[A-Za-z0-9_.:-]{1,64}$`) or `from` |
| `413` | payload above `REALTIME_BROADCAST_MAX_BYTES` (default 64 KB) |
| `429` | more than `REALTIME_BROADCAST_RATE_PER_MIN` (default 600) from one sender, or `REALTIME_BROADCAST_PROJECT_RATE_PER_MIN` (default 6000) for the project |
| `403` | the deployment requires a signed-in user (`REALTIME_BROADCAST_REQUIRE_JWT=1`), or `CHANNEL_FORBIDDEN`: the project's channel access rules (§3a) do not let this sender send on the channel |

A sender is the signed-in user when a token is present, otherwise the client
address. The service key is exempt from the per-sender limit.

---

## 5. JS SDK

```ts
import { createClient } from 'basefyio-js';
const bf = createClient({ projectId, apiKey });

// Data changes (unchanged API). With a signed-in user the stream carries the
// user's token as a header, so row-level security applies to what arrives.
const sub = bf.realtime.subscribe({ table: 'orders', event: 'INSERT' }, (c) => console.log(c.new));
sub.unsubscribe();

// A channel: presence + broadcast (+ optional data changes) on one connection.
const room = bf.realtime
  .channel('room-1', { presenceKey: 'auto', presenceMeta: { color: 'red' } })
  .on('presence', { event: 'sync' }, () => render(room.presenceState()))
  .on('presence', { event: 'join' }, (p) => console.log('joined', p.key))
  .on('broadcast', { event: 'cursor' }, (msg) => draw(msg.payload))
  .on('data_change', { table: 'orders' }, (c) => refresh(c));
await room.subscribe();
await room.send({ event: 'cursor', payload: { x: 1, y: 2 } });
await room.track({ color: 'blue' });   // update presence metadata
room.unsubscribe();

// After a dropped connection the SDK (2.14.1 and later) resumes after the last event it received; a sender does not hear
// its own messages again.
// Warnings: the stream is open but something was announced (stream_gap, changes_skipped, replay_gap, channel_not_enabled).
bf.realtime.subscribe({ table: 'orders', onWarning: (w) => w.code === 'stream_gap' && reload() }, (c) => refresh(c));
room.onWarning((w) => console.warn(w.code, w.message));
// room.source is 'api' | 'database_log' when the server reports it (older servers: undefined).
```

Transport is chosen automatically: without a signed-in user the SDK uses the
platform `EventSource` with the anon key in the URL (as before); with a user it
reads the stream over `fetch` so the key and token travel as headers. Pass
`transport: 'eventsource'` or `'fetch'` to `new RealtimeClient(url, key, opts)`
to force one.

---

## 5a. Event source: API or database log

By default a project's change events are produced by the platform after its own writes (the `api` source). A
project can instead read them from the database's change log (`database_log`), so SQL from any client, triggers and
functions are delivered too. It is opt-in per project and only appears when the server, the plan and the project
all allow it; otherwise the project stays on `api` and the dashboard shows nothing.

Guarantee: delivery is **best effort with announced gaps**. A stream restart, a lagging consumer or a burst over the
limits is announced to subscribers as a `warning` frame (`stream_gap`, `changes_skipped`); reload what you show when you
get one. After a reconnect an event can arrive more than once, so handle events idempotently (the `eventId` is stable).

| Route | Purpose |
|-------|---------|
| `GET /api/projects/:projectId/realtime-bindings/status` | The `database` object: `available`, `blockedBy`, `source` (in effect), `requested`, `stream` (`state`, `live`), `lastGap`, `limits` |
| `PUT /api/projects/:projectId/realtime-bindings/source` | Body `{ "source": "api" \| "database_log" }`. `403` capability closed or plan lacks it, `409` all streams in use. Going back to `api` always works |
| `GET /api/projects/:projectId/realtime-bindings/previous-values` | Tables that keep the old row |
| `PUT /api/projects/:projectId/realtime-bindings/previous-values` | Body `{ "entity": "orders", "enabled": true }` |

**Previous values** (opt-in per table) sets `REPLICA IDENTITY FULL`, so UPDATE and DELETE events carry the whole old row in
`old`. The cost: Postgres writes the full old row into its log for every update and delete on that table (more log
volume, disk and I/O). A DELETE on a table with row level security still reaches only subscribers who could read the row.

---

## 6. Server configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `REALTIME_FANOUT` | `redis` | `redis` fans events out across API instances through Redis pub/sub; `off` keeps delivery process-local. Falls back to local delivery when Redis is unreachable. |
| `REALTIME_RLS_FILTER` | `all` | `all` filters every subscriber, public key included; `jwt` filters only subscribers that presented an access token; `off` disables filtering. |
| `REALTIME_GRANT_FILTER` | `on` | `on` honours table and column SELECT grants of `anon` / `authenticated` subscribers; `off` delivers regardless of grants. |
| `REALTIME_RLS_DELETE` | `policy` | `policy` checks a DELETE's old row against the SELECT policies and sends the whole row to those who may read it; `pk` sends the primary key to every subscriber (former behaviour). |
| `REALTIME_TOKEN_EXPIRY_CLOSE` | on | `off` keeps a signed-in stream open after its access token expires (former behaviour). |
| `REALTIME_RLS_META_TTL_MS` | `60000` | Cache lifetime of the per-table "RLS enabled + primary key" lookup. |
| `REALTIME_REPLAY_WINDOW_SEC` | `120` | How long recent events are kept for `Last-Event-ID` resume; `0` disables replay. |
| `REALTIME_REPLAY_MAX_EVENTS` | `500` | Most events kept per project for resume. |
| `REALTIME_PRESENCE_TTL_SEC` | `90` | Presence member expiry once heartbeats stop. |
| `REALTIME_BROADCAST_MAX_BYTES` | `65536` | Maximum serialized broadcast payload. |
| `REALTIME_BROADCAST_RATE_PER_MIN` | `600` | Broadcasts per minute per sender per project. |
| `REALTIME_BROADCAST_PROJECT_RATE_PER_MIN` | `6000` | Broadcasts per minute per project; `0` disables broadcast. |
| `REALTIME_BROADCAST_REQUIRE_JWT` | `0` | `1` refuses broadcasts from a bare anon key without a signed-in user. |

Writes made through `rest/v1`, collections, the dashboard table editor, the
Codefyio adapter and the SDK query builder (`bf.from(...)`) produce events. A
single `INSERT`, `UPDATE` or `DELETE` sent to `POST /api/sql/execute` (which is
what `bf.from(...)` and `bf.sql()` use) publishes one event per row it returns,
so it must end in `RETURNING` (the builder always adds `RETURNING *`). The
`RETURNING` list must be `*` or plain columns of the target table (optionally
qualified by its name or alias); an expression or an alias (`RETURNING 7 AS id`),
an `UPDATE … FROM` and a `DELETE … USING` publish nothing, so an event never
carries values the statement made up. Table editor writes publish only for
tables in `public`. An upsert
is reported as `INSERT` with `upsert: true`. Collection REST writes
(`/api/rest/v1/collections/{name}`) publish too; a collection insert answers
`{ count, ids }`. Not published: SQL without `RETURNING`, multi-statement
scripts, `WITH … INSERT/UPDATE/DELETE`, tables outside `public`, rows written by
database triggers or functions, and writes from external Postgres clients. The stream is fed by the API layer, not by the
write-ahead log.

## 7. Where to find the keys

Project → **Connection** (or the sidebar **API Keys** box): `anon` (public,
browser-safe) and `service_role` (secret, server-only). Use the **service_role**
key for binding management (§1) and the anon key — with the user's access token
when there is one — to subscribe and broadcast.

## Security notes

- Enable an entity only if its rows may reach every subscriber the policy allows:
  a table **without** RLS broadcasts every row to any key holder.
- Binding **writes** require the service key; reads, subscribe and broadcast
  accept the anon key, within the project's channel access rules (§3a).
- The service key is never accepted from a URL.
- Bindings are per project and isolated — a key for project A cannot touch project B.
