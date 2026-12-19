# Document stores: collections vs entities

A project can keep JSON documents in two separate systems. They have separate APIs and do not share
data. Public page: `/docs/document-stores` on docs.basefyio.com.

- **NoSQL collections** ([collections-api.md](./collections-api.md)): JSONB tables in the project's own
  Postgres database (schema `nosql`), created by the dashboard's *New → NoSQL Collection*.
- **Data Engine entities** ([data-engine-api.md](./data-engine-api.md)): documents in the operator's
  document store with a declared field list, created by the dashboard's *New → Entity*.

## Which one

- Collection: a browser or mobile app reads/writes directly with the anon key under row-level security;
  realtime, database backups and branches; documents next to SQL tables.
- Entity: server-side records with a schema validated on every write, versions (`If-Match`), soft delete
  and restore, vector search. Service key only.

## Comparison

| | NoSQL collection | Data Engine entity |
|---|---|---|
| Storage | JSONB table in the project database | Operator document store (MongoDB, Couchbase, CouchDB or Postgres JSONB) |
| Public API | `/api/rest/v1/collections/:collection` | `/api/v1/projects/:projectId/data/:entity` |
| Create / drop | `/api/projects/:projectId/collections` | `/api/v1/projects/:projectId/entities` |
| Keys | anon (with policies), user token, service | service key or dashboard session; anon is 403 except `data-engine/health` |
| Access control | row-level security per role | project-level (service key) |
| Schema | none | declared fields, validated on write |
| Document shape | `{ id, data: {...}, created_at, updated_at }` | user fields at the top level next to the `_` envelope (`_id`, `_version`, …) |
| Versions | no | `_version`, `ETag`, `If-Match` (409 when stale) |
| Delete | permanent | soft delete + restore; `?purge=true` permanent |
| Filter operators | `$eq $ne $gt $gte $lt $lte $in $nin $contains $exists $regex $iregex $like $ilike $all $elemMatch $and $or` | `$eq $ne` (`$neq`) `$gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike $and $or $not` |
| Sort | `sort={"views":-1}` | `sort={"views":-1}` or `[{"path":"views","direction":"desc"}]` (at most 5 fields) |
| Update with `PATCH` | merges top-level keys of `data` (a nested object is replaced whole) | merges top-level fields (a nested object is replaced whole) |
| List response | `{ data: [{ id, data, created_at, updated_at }], count }` | `{ data: [...], total, hasMore, nextCursor? }` |
| Rate limit | public routes exempt from the per-IP limit | platform limit of 300 requests per minute per IP (`429`); use bulk |
| Projection | `project={"title":1}` | `fields=title,address.city` |
| Count | `GET …/collections/:name/count` | `GET …/data/:entity/count` |
| Bulk | `POST` an array | `POST …/data/:entity/bulk` (1–500), `POST …/data/:entity/bulk-delete` (1–500 ids) |
| Page size | default 50, max 1000 | max 1000; `offset` or `cursor` |
| Realtime | yes (`collection:<name>`) | no (outbox events) |
| Vectors | no | yes (MongoDB store) |
| Backups | with the project database | nightly document-store backup, 14 days, restore on request |
| SDK | `bf.collection('posts')` | `bf.data.collection('patients')` |

## Reading documents with the JS SDK

```ts
const { data: user } = await bf.db.users.findOne({ name: 'Batuhan' });          // one document, or null
const { data: page } = await bf.db.users.findMany({ company: 'technoplatz' });   // { data: [...], count }
await bf.db.users.findMany({ company: 'technoplatz' }, { sort: { name: 'asc' }, limit: 20, skip: 0 });
```

`bf.db.users` is the same as `bf.collection('users')` (basefyio-js 2.13.0 and newer).

Realtime: `bf.db.users.on({ company: 'technoplatz' }).then((e) => console.log(e.type, e.document))` (collections) and
`bf.tables.orders.on({ ... })` (PostgreSQL tables) stream changes. `then` there is a listener that runs on every matching
change until `unsubscribe()` (not a one-shot promise; `await sub` resolves once with the next event). Realtime must be enabled for the
entity; the filter is matched in the client (the stream cannot filter on document fields), a document that stops matching after an
UPDATE is not reported, and `previous` on an UPDATE is only the key.

## Pitfalls

- A collection name on the Data Engine API answers `404 Entity "<name>" is not registered`.
- `PATCH` merges top-level fields only, on both stores: a nested object in the body replaces the stored one whole.
- The anon key is refused (`403`) on every Data Engine route except `data-engine/health`.
- There is no built-in move between the stores: page through the source (`limit` ≤ 1000) and write to the
  target (a collection takes an array per `POST`, an entity up to 500 documents per `bulk`).
