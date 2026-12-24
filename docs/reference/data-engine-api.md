# Data Engine API (`/api/v1/projects/:projectId`)

The Data Engine stores *entities* — schema-flexible JSON documents with a declared field list
— in a document store chosen by the operator: MongoDB, Couchbase, CouchDB, or JSONB tables in
PostgreSQL. It is optional: with `DATA_ENGINE_PROVIDER=disabled` (the compose default) every
route below answers 503.

## Collections or entities?

A project has two document stores, and they do not share data:

- **NoSQL collections** (`/api/rest/v1/collections`, [collections-api.md](./collections-api.md)) are
  JSONB tables in the project's own Postgres database (schema `nosql`). They are what the dashboard's
  *New → NoSQL Collection* creates, work with the anon key under row-level security, and appear in
  realtime and backups with the database.
- **Data Engine entities** (this page) live in the operator's document store, carry a declared field
  list, versions (`If-Match`), soft delete and vectors, and need the service key. The dashboard's
  *New → Entity* creates one.

A collection is not an entity: calling this API with a collection's name answers `404 Entity "<name>" is
not registered`. Pick collections for client-side access with policies; pick entities for server-side
records with a schema, versioning and vector search. The full comparison is in
[document-stores.md](./document-stores.md).

## Authentication

Service key (`apikey`) or a dashboard session; the anon key is refused (`403`) on every route — except the health
route, which any key may call. A signed-in user's token with the anon key does not change this: these routes have no
row-level security, so call them from your backend (the collections API is the one for client-side access).

The routes live on the dashboard API host, so the platform-wide limit of 300 requests per 60 seconds per client
address applies to them (`429` above it, see [errors.md](./errors.md)). Writing 1000 records one by one hits it
after about 300; use `POST data/:entity/bulk` (500 per request) instead.

## Entities and records

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/v1/projects/:projectId/entities` | service | list entity definitions |
| POST | `/api/v1/projects/:projectId/entities` | service | define an entity |
| GET | `/api/v1/projects/:projectId/entities/:entity` | service | one definition (404 `Entity "<name>" not found`) |
| PATCH | `/api/v1/projects/:projectId/entities/:entity` | service | change `displayName` and/or `description` (other keys 400) |
| POST | `/api/v1/projects/:projectId/entities/:entity/fields` | service | add optional fields (the next schema version) |
| POST | `/api/v1/projects/:projectId/entities/:entity/rename` | service | rename the entity: `{ "name": "<new name>" }` (409 name taken, re-embed running or leftover documents under the new name; 422 over 100,000 documents; 403 unless `DATA_ENGINE_ENTITY_RENAME=on`) |
| DELETE | `/api/v1/projects/:projectId/entities/:entity` | service | delete an empty entity (204; 409 while it holds documents) |
| POST | `/api/v1/projects/:projectId/data/:entity` | service | create a record |
| POST | `/api/v1/projects/:projectId/data/:entity/bulk` | service | insert 1 to 500 records |
| POST | `/api/v1/projects/:projectId/data/:entity/bulk-delete` | service | delete 1 to 500 records by id |
| GET | `/api/v1/projects/:projectId/data/:entity` | service | query records (`fields` for projection) |
| GET | `/api/v1/projects/:projectId/data/:entity/count` | service | `{ "count": n }` of live records matching `filter` |
| GET | `/api/v1/projects/:projectId/data/:entity/:id` | service | one record (`fields` for projection) |
| PATCH | `/api/v1/projects/:projectId/data/:entity/:id` | service | merge fields |
| PUT | `/api/v1/projects/:projectId/data/:entity/:id` | service | replace |
| DELETE | `/api/v1/projects/:projectId/data/:entity/:id` | service | soft-delete (204); `?purge=true` removes it for good (204) |
| GET | `/api/v1/projects/:projectId/data-engine/health` | anon | `{ available, reachable }` |

Entity definition body:

```json
{ "logicalName": "orders", "displayName": "Orders", "fields": [ … ], "rules": [ … ], "description": "…", "generatedByAI": false, "aiPrompt": "…" }
```

`logicalName` and `displayName` are required (400). Each entry of `fields` must carry `name` and
`validationRules` (an array, `[]` for none); a missing one is a `400` naming it, for example
`fields[0].validationRules is required (an array; use [] for none)`. A complete field definition:

```json
{
  "logicalName": "orders",
  "displayName": "Orders",
  "fields": [
    {
      "id": "f1", "name": "title", "displayName": "Title",
      "kind": "scalar", "type": "text",
      "required": true, "unique": false, "indexed": false,
      "validationRules": [
        { "id": "r1", "type": "minLength", "config": { "value": 3 }, "errorMessage": "At least 3 characters" }
      ]
    }
  ]
}
```

`kind` is `scalar`, `object` (with `children`), `array` (with `itemSchema`), `lookup`, `relation`, and others;
`type` (scalars) is `text`, `longText`, `number`, `currency`, `boolean`, `date`, `datetime`, `email`, `phone`,
`url`, `json` or `multiLookup`; rule `type` is `required`, `minLength`, `maxLength`, `regex`, `email`, `phone`,
`minValue`, `maxValue`, `lookupExists` or `customExpression`. A rule is `{ "type", "config" }` (`id` and
`errorMessage` optional): `minLength`/`maxLength` take `config.value` (a whole number of characters),
`minValue`/`maxValue` `config.value` (a number), `regex` `config.pattern`. The short forms
`{ "type": "maxLength", "value": 5 }`, `{ "type": "maxLength", "params": { "value": 5 } }` and `ruleType` for
`type` are stored as that shape. An unknown rule type or a missing or wrong `value` is a `400` naming the rule,
for example `fields[0].validationRules[0].config.value must be a whole number of characters`. On entities
created from 14 December 2026 the rules are enforced on create, bulk insert, replace and update (a PATCH checks
the fields it sends): `required`, `minLength`, `maxLength` (counted in characters), `minValue`, `maxValue`,
`regex`, `email` and `phone`; a value that breaks one is a `400` `Validation failed: …` naming the field, with the
rule's `errorMessage` when it has one. `lookupExists` and `customExpression` are stored, not enforced. Rules on
entities created before that date are stored but not applied. The stored definition is
`{ id, logicalName, displayName, storageStrategy, schemaVersion, fields, generatedByAI, description? }`.

Bulk insert: `POST data/:entity/bulk` with `{ "documents": [ ... ] }` (1 to 500 objects). Every document is
validated first; one bad document (named by its index) rejects the whole batch with `400` and nothing is
written. If a write fails midway the answer is `207` with `inserted`, `failedIndex` and `error`.

Bulk delete: `POST data/:entity/bulk-delete` with `{ "ids": [ ... ], "purge": false }` (1 to 500 ids,
duplicates ignored). Without `purge` every record is soft-deleted (restorable); `"purge": true` removes them for
good (`501` on a provider without purge). Ids with no record are listed in `notFound` and do not fail the batch;
the answer is `{ deleted, purged, notFound }`. Any other failure stops the batch with `207` and `failedId`.

Update an entity: `PATCH entities/:entity` with `{ "displayName": "Orders", "description": "…" }` (either one;
`description: null` clears it). The logical name (the API path) cannot be changed: to rename an entity, create
a new one, copy its records with the bulk insert, then delete the old one.

Add fields: `POST entities/:entity/fields` with `{ "fields": [ … ] }` (the field format above) appends them,
raises `schemaVersion` by one and answers the updated definition. A new field cannot be required (`required`,
a `required` rule, or the same anywhere inside it) and its name cannot start with `_` (`400`); a name that
already exists is a `409`. Existing fields cannot be changed or removed. Stored records are not touched, but
from now on a write that sends the new field is checked against its type, including a `PUT` that sends back a
value of another type stored earlier.

In the dashboard, an entity's *Export* button downloads the records matching the filter (all without one) as a
JSON array of their data, and *Import* adds the records of such a file as new records through the bulk insert
(at most 50 000 either way). Ids, versions and vectors are not carried over, records written during an export
may be missed, and an import that stops midway keeps what it already wrote and says how many. Collections have
the same two buttons.

Delete an entity: `DELETE entities/:entity` answers `204` for an empty entity and `409` while it still
holds documents (soft-deleted ones included). Remove them for good first with
`DELETE data/:entity/:id?purge=true`, then delete the entity.

Purging: `DELETE data/:entity/:id?purge=true` removes one document, soft-deleted or live, together with its
vector, and cannot be undone. It is scoped to the project and entity in the URL (the same id in another project
or entity is never touched), answers `204`, `404` when no such document exists, and `501` on a provider
without it (MongoDB and PostgreSQL support it). Without `purge` (or with `purge=false`) the delete stays a soft
delete that `restore` can undo. Every purge is recorded in the audit log as `data.document.purged` (severity
HIGH; a refused attempt as `data.document.purged.failed`).

Filters are objects: a literal value means equality (`{ "status": "active" }`), and an operator object
applies one or more operators to a field path (`{ "age": { "$gte": 18, "$lt": 65 } }`, nested paths as
`"address.city"`). Operators: `$eq`, `$ne` (`$neq`), `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`,
`$contains`, `$containsAny`, `$exists` (boolean), `$regex`, `$iregex`, `$like`, `$ilike`; combine with
`$and`, `$or` (arrays of filters) and `$not`. An unknown operator is a `400` naming it.

`PATCH data/:entity/:id` merges **top-level** fields only: sending `{ "address": { "city": "Izmir" } }`
replaces the whole `address` object, so send every nested field you want to keep (or use `PUT`).
Projection: `GET data/:entity?fields=name,address.city` (and `GET data/:entity/:id?fields=…`) returns only
those data paths, at most 50, comma-separated, dot paths for nested fields (array paths such as `items[]` are a
`400`). Envelope fields (`_id`, `_version`, `_createdAt`, …) always come back, so a projected record can still be
updated with `If-Match`. A path the record lacks is left out.

Counting: `GET data/:entity/count?filter={...}` answers `{ "count": n }` for live records (soft-deleted ones are
not counted). A list call's `total` gives the same number for its filter. On MongoDB both stop counting at 100,000; `hasMore` and `nextCursor`
stay right beyond that. A list or count that runs longer than 30 seconds (15 on PostgreSQL) is a `400`.

Querying `GET data/:entity` takes JSON-encoded parameters `filter` (an object matched against
the document), `sort` (an object `{ "createdAt": -1 }` (1, -1, `"asc"` or `"desc"`) or an array `[{ "path": "_createdAt", "direction": "desc" }]`, at most 5 fields), `limit` (1 to 1000), `offset` or `cursor` (the `nextCursor` of the previous page; not both), and
returns a page `{ data, total, hasMore, nextCursor? }`. A `limit`, `offset` or `cursor` that is not a whole number in range is a `400`. Records with equal sort values come back in a stable order (the id breaks ties), so paging never repeats or skips one. Document size, nesting depth and array length
are bounded by `DATA_ENGINE_MAX_DOC_KB` (1024), `DATA_ENGINE_MAX_NESTING_DEPTH` (8) and
`DATA_ENGINE_MAX_ARRAY_ITEMS` (1000).

## Vectors

Users can store vector embeddings alongside operational document data in MongoDB: each record of
an entity can carry one vector next to its fields, and the entity can be searched by similarity.
Available when the operator runs the Data Engine on MongoDB (`DATA_ENGINE_PROVIDER=mongodb`);
every other provider answers `501 VECTOR_NOT_SUPPORTED`. Service key or a dashboard session only,
like the record routes.

An entity's vectors come from one of two places, its **mode**:

- **`client`** — you compute the vectors with the model of your choice and send them. The platform
  never calls an embedding model for these entities, so nothing about plans, keys or the AI switch
  applies.
- **`platform`** — the platform computes each record's vector from the text at the entity's
  `sourcePaths`, with the project's embedding model (the same provider the
  [embeddings API](./embeddings-api.md) uses). You never send a vector.

**How a vector is stored.** The vector is kept in the same MongoDB document as the record, beside
its fields (never inside them), as packed float32 values with its width and the time it was
written. It is scaled to unit length when written, so a vector read back has the same direction
but not necessarily the same numbers you sent. It is never part of a record read: `GET`, list,
`PATCH`, `PUT` and aggregation results do not contain it, and writing a vector does not change
the record's `_version` (ETag), `_eventSequence` or `_updatedAt`. Updating or replacing the
record's fields keeps its vector; in client mode you re-send the vector when the text it was
computed from changes (platform mode does this for you, see below). A soft-deleted record keeps its
vector but is never a search hit; restoring the record makes it searchable again.

An entity stores vectors only after its vector config is set. Until then nothing about the
entity changes, and vector writes and searches answer `409 VECTOR_CONFIG_MISSING`.

| Method | Path | Tier | Purpose |
|---|---|---|---|
| PUT | `/api/v1/projects/:projectId/entities/:entity/vector-config` | service | `{ "mode": "client", "dimensions": 1536 }` or `{ "mode": "platform", "sourcePaths": ["title", "body"] }` — turn vectors on or change the setup; `?purge=true` deletes existing vectors first |
| GET | `/api/v1/projects/:projectId/entities/:entity/vector-config` | service | `{ mode, dimensions, updatedAt }`, in platform mode also `sourcePaths` and `modelTag` (404 when none) |
| DELETE | `/api/v1/projects/:projectId/entities/:entity/vector-config` | service | turn vectors off; `?purge=true` is required when vectors exist and deletes them all |
| GET | `/api/v1/projects/:projectId/entities/:entity/vector-status` | service | counts, model, pending work and re-embed progress (below) |
| POST | `/api/v1/projects/:projectId/entities/:entity/reembed` | service | platform mode: re-embed every record with the project's current model (202) |
| PUT | `/api/v1/projects/:projectId/data/:entity/:id/vector` | service | client mode: `{ "vector": [0.12, -0.03, …] }` — set or replace the record's vector |
| GET | `/api/v1/projects/:projectId/data/:entity/:id/vector` | service | `{ id, dims, model, source, hash, updatedAt, vector }` (the stored, unit-length vector) |
| DELETE | `/api/v1/projects/:projectId/data/:entity/:id/vector` | service | remove the record's vector (204) |
| POST | `/api/v1/projects/:projectId/data/:entity/vectors` | service | client mode: `{ "items": [ { "id": "…", "vector": [ … ] } ] }` — up to 100; answers `{ written, missing }` |
| POST | `/api/v1/projects/:projectId/data/:entity/search` | service | nearest records to a vector or a text query (200) |

**Client mode.** `dimensions` is the width every vector of the entity must have, 1 to 2048.
Changing it while vectors exist is a `409`: send it with `?purge=true` (or delete the config with
`?purge=true`) first. In a batch write, ids with no live record in the entity are listed in
`missing` and nothing is written for them; an invalid vector fails the whole batch before
anything is written.

**Platform mode.** `sourcePaths` names 1 to 8 fields under the record's data, as dot paths
(`"title"`, `"body.text"`; the same characters as filter paths, no `[]` and no segment starting
with `$`). The text of a record is the value at each path in the order given, joined with a line
break: strings as they are, numbers, booleans, arrays and objects as JSON text; missing fields,
`null` and empty strings are skipped. Text longer than 24 000 characters is cut. A record whose
text is empty has no vector and is not a search hit. `dimensions` is not sent: it comes from the
project's embedding model, which must produce at most 2048 dimensions (`400 VECTOR_MODEL_TOO_WIDE`
otherwise), and is stored with the model's tag (`modelTag`, e.g. `openai/text-embedding-3-small`).

```json
PUT /api/v1/projects/:projectId/entities/articles/vector-config
{ "mode": "platform", "sourcePaths": ["title", "body"] }
→ { "mode": "platform", "dimensions": 1536, "sourcePaths": ["title", "body"],
    "modelTag": "openai/text-embedding-3-small", "updatedAt": "…", "reembed": { "queued": true, "total": 812 } }
```

- After every create, update, replace or restore of a record, its vector is computed in the
  background, never inside your request; the write answers as fast as before. A burst of writes
  to one record is embedded once. The text's sha256 is stored with the vector (`hash`), so a write
  that does not change the text of the source fields costs no embedding. A delete needs nothing:
  the record leaves search with its record.
- Records that exist when platform mode is set are embedded by a re-embed job (`reembed.queued`).
- Changing `sourcePaths` re-embeds the entity with the new text; sending the same paths changes
  nothing. Switching from client to platform mode, or back, while vectors exist needs
  `?purge=true` (they come from different models). While a re-embed runs, changing the paths is a
  `409 VECTOR_REEMBED_RUNNING`.
- You cannot send vectors to a platform-mode entity (`409 VECTOR_MODE_PLATFORM`).
- **Model change.** When the project's embedding model changes
  (`PUT /api/projects/:projectId/embeddings/provider`), nothing is re-embedded automatically.
  `vector-status` shows `mismatch: true`, and a text search answers `409 VECTOR_MODEL_MISMATCH`
  until you call `POST .../entities/:entity/reembed` and it finishes; the entity then holds the new
  model's vectors, width and `modelTag`. Vector searches (`vector` in the body) keep working.
- Platform mode follows the same rules as the embeddings API: `AI_ENABLED=false` → `403
  AI_DISABLED`; no key for the provider → `400`; on the platform's key the team needs the Pro plan
  or above (`403 EMBEDDING_PLAN_REQUIRED`, also at `PUT vector-config` so you learn it at set-up)
  and the project has a daily token limit (`429 EMBEDDING_DAILY_LIMIT`), shared with the
  embeddings API — see [Plans and the daily limit](./embeddings-api.md#plans-and-the-daily-limit).
  A project with its own provider key is never gated or limited.

Re-embed and status:

```json
POST /api/v1/projects/:projectId/entities/articles/reembed
→ 202 { "queued": true, "total": 812, "reembed": { "status": "QUEUED", "done": 0, "total": 812, "failed": 0, … } }

GET /api/v1/projects/:projectId/entities/articles/vector-status
→ { "mode": "platform", "dimensions": 1536, "embedded": 806, "total": 812, "pending": 4, "failed": 2,
    "modelTag": "openai/text-embedding-3-small", "currentModelTag": "openai/text-embedding-3-small",
    "mismatch": false, "sourcePaths": ["title", "body"], "maxScan": 10000, "strategy": "exact",
    "reembed": { "status": "COMPLETED", "done": 812, "total": 812, "failed": 2, "model": "…",
                 "dimensions": 1536, "lastError": "…", "startedAt": "…", "updatedAt": "…", "finishedAt": "…" },
    "platformKeyAllowed": true,
    "dailyTokens": { "limit": 1000000, "used": 48210, "resetsAt": "2026-11-29T00:00:00.000Z" } }
```

- `pending` — live records still waiting for a vector of the current model (new or changed
  records whose job has not run yet, records of an older model). `failed` — records whose last
  embedding failed (the provider rejected their text, for example); they are tried again on their
  next write or re-embed. When the provider could not be reached or was over its rate limit, a
  written record is also tried again by itself, 2 and 30 minutes later. Both are `null` in client mode.
- `reembed` — the last run: `QUEUED`, `RUNNING`, `COMPLETED` or `FAILED`, records done out of
  `total`, how many failed, and the last error (never a key). A run reads 100 records at a time,
  skips records whose text and model did not change, and counts a record that fails without
  stopping. It stops as `FAILED` when the provider, the plan, the AI switch or the daily limit
  refuses (it never retries on its own): fix the cause and start it again. A second `reembed`
  while one runs is a `409 VECTOR_REEMBED_RUNNING`; a run that has not reported for 10 minutes is
  considered dead and a new one may start.
- `platformKeyAllowed` — whether this project may compute embeddings now (its own key, or the
  platform's key on Pro and above). `dailyTokens` — the platform-key limit, today's use and when it
  resets (UTC); `null` on the project's own key.

Search:

```json
POST /api/v1/projects/:projectId/data/:entity/search
{ "vector": [0.12, -0.03, …], "filter": { "kind": "faq", "lang": "en" }, "limit": 10, "threshold": 0.5 }
{ "query": "waterproof hiking boots", "filter": { "lang": "en" }, "limit": 5 }
```

- Exactly one of `vector` or `query`.
- `vector` — same width as the entity's `dimensions`.
- `query` — text, at most 8000 characters; platform-mode entities only. It is embedded with the
  entity's model and counts against the project's daily embedding limit. On a client-mode entity
  it is a `400 VECTOR_QUERY_NEEDS_PLATFORM_MODE`: the stored vectors come from your model, and a
  query embedded with the platform's model could not be compared with them.
- `filter` — optional, the same grammar as the list route's `filter` (`{ "age": { "$gt": 3 } }`,
  `$and`, `$or`, …), applied before scoring.
- `limit` — 1 to 100, default 10.
- `threshold` — maximum cosine distance, 0 to 2, default 0.5. Only records closer than this are
  returned.

```json
{ "data": [ { "_id": "…", "kind": "faq", "…": "…", "_distance": 0.12, "_score": 0.88 } ], "scanned": 840, "strategy": "exact" }
```

`data` holds full records, closest first, each with `_distance` (cosine distance, 0 = same
direction, 2 = opposite) and `_score` (`1 - _distance`). `scanned` is the number of vectors
compared.

**Exact search and its limit.** Search compares the query with every candidate vector (the live
records of the entity that match `filter` and have a vector), so results are exact. One search
compares at most `DATA_ENGINE_VECTOR_MAX_SCAN` vectors (10 000 by default). When more records are
candidates, the search is refused with `422 VECTOR_SCAN_LIMIT`; it never returns results from a
part of the entity. Narrow it with a `filter` (a category, a tenant field, a date range) so that
fewer records are candidates. One search also has a server-side time limit,
`DATA_ENGINE_VECTOR_TIMEOUT_MS` (5 000 ms), and each API process runs at most 4 searches at a
time; above that a search answers `429` and can be retried.

**Backups.** The document store, records and vectors included, is backed up every night and each
backup is kept 7 days. Recovery is operator-assisted on request; there is no
self-service restore and no point-in-time recovery, so a restore brings back the state of one
nightly backup. Platform-mode vectors can also be recomputed from the records with `reembed`.

Errors of the vector routes:

| Status | Code | When |
|---|---|---|
| 400 | `VECTOR_DIMENSION_MISMATCH` | the vector's width differs from the entity's `dimensions` |
| 400 | `VECTOR_INVALID` | not an array of finite numbers, or all zeros |
| 400 | `VECTOR_QUERY_NEEDS_PLATFORM_MODE` | a text `query` on a client-mode entity |
| 400 | `VECTOR_MODEL_TOO_WIDE` | platform mode with a model wider than 2048 dimensions |
| 400 | | malformed `filter`, `limit` or `threshold` out of range, more than 100 items; both or neither of `vector` and `query`; invalid `sourcePaths`; `dimensions` in platform mode; no key for the provider |
| 403 | `AI_DISABLED` | platform mode, text search or re-embed while `AI_ENABLED=false` |
| 403 | `EMBEDDING_PLAN_REQUIRED` | platform mode, text search or re-embed on the platform's key below the Pro plan |
| 404 | `DOCUMENT_NOT_FOUND` | no live record with this id in this entity of this project |
| 409 | `VECTOR_CONFIG_MISSING` | a vector write or search on an entity without a vector config |
| 409 | `VECTOR_MODE_PLATFORM` | sending vectors to a platform-mode entity |
| 409 | `VECTOR_MODEL_MISMATCH` | a text search after the project's model changed; re-embed first |
| 409 | `VECTOR_REEMBED_RUNNING` | a re-embed is already running; changing `sourcePaths` during one |
| 409 | `VECTOR_MODE_NOT_PLATFORM` | `reembed` on a client-mode entity |
| 409 | | changing `dimensions` or the mode while vectors exist without `?purge=true`; deleting the config without `?purge=true` |
| 422 | `VECTOR_SCAN_LIMIT` | more candidates than `DATA_ENGINE_VECTOR_MAX_SCAN`: add a `filter` |
| 429 | `VECTOR_SEARCH_BUSY` | too many searches running on this API process; retry |
| 429 | `EMBEDDING_DAILY_LIMIT` | the project's daily platform-key embedding tokens are used up (text search) |
| 502 / 429 | | the embedding provider rejected the key, is unreachable or hit its own quota (text search) |
| 503 | | the re-embed job could not be queued |
| 501 | `VECTOR_NOT_SUPPORTED` | the Data Engine provider does not store vectors |
| 503 | `VECTOR_SEARCH_TIMEOUT` | the search exceeded `DATA_ENGINE_VECTOR_TIMEOUT_MS`: add a `filter` |

`GET /api/v1/projects/:projectId/data-query/capabilities` reports the provider's vector support
as `capabilities.vector`: `{ embeddings, hybridSearch, strategy, maxDimensions, maxScan }`, or
`null`.

## Queries (`/api/v1/projects/:projectId/data-query`)

| Method | Path | Tier | Purpose |
|---|---|---|---|
| POST | `/api/v1/projects/:projectId/data-query/js` | service | `{ source, page?, limit? }` — run a JavaScript query against the store |
| POST | `/api/v1/projects/:projectId/data-query/aggregation` | service | `{ entity, pipeline }` — an aggregation pipeline; at most 32 MB of rows and 30 seconds, else a `400` |
| GET | `/api/v1/projects/:projectId/data-query/capabilities` | service | what the configured provider supports |
| GET | `/api/v1/projects/:projectId/data-query/saved` | service | saved queries |
| POST | `/api/v1/projects/:projectId/data-query/saved` | service | `{ name, source, entity?, mode?: 'js' \| 'aggregation' }` |
| DELETE | `/api/v1/projects/:projectId/data-query/saved/:id` | service | delete a saved query |

## Structures (`/api/v1/projects/:projectId/structures`)

The unified Data Explorer view of a project: SQL tables and JSON structures together.

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/v1/projects/:projectId/structures` | service | list all structures |
| POST | `/api/v1/projects/:projectId/structures` | service | `{ name, kind: "relational" \| "json" }` — the JSON backend is chosen by the platform, never by the client |

## SDK

```ts
const orders = bf.data.collection<Order>('orders');
await orders.insert({ total: 12.5 });
const { data: page } = await orders.find({ status: 'open' }).sort('createdAt', 'desc').limit(20);
await orders.update(id, { status: 'shipped' });
const { data: health } = await bf.data.health();

await bf.data.vectorConfig('articles').set({ mode: 'platform', sourcePaths: ['title', 'body'] });
const { data: hits } = await bf.data.collection('articles').search({ query: 'waterproof boots', limit: 5 });
```

## Errors

| Status | When |
|---|---|
| 400 | `logicalName is required`; `displayName is required`; malformed `filter`/`sort` JSON |
| 403 | anon key; not a team member |
| 404 | `Entity "<name>" not found`; unknown record |
| 503 | `Data Engine is temporarily unavailable…` (provider disabled or the store is starting) |

Source: `apps/platform-api/src/modules/data-engine/data-engine.controller.ts`,
`data-vector.controller.ts`, `dto/vector.dto.ts`, `data-engine.service.ts`, `data-vector-embedder.service.ts`,
`data-vector.processor.ts`, `vector-source.ts`,
`packages/data-engine/src/providers/mongodb/mongodb-engine.ts`, `apps/platform-api/src/modules/data-query/data-query.controller.ts`,
`dto/*.ts`, `apps/platform-api/src/modules/data-structures/data-structures.controller.ts`;
SDK: `packages/sdk/src/modules/data-engine.ts`.
