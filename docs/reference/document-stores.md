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
| Projection | `project={"title":1}` | `fields=title,address.city` |
| Count | `GET …/collections/:name/count` | `GET …/data/:entity/count` |
| Bulk | `POST` an array | `POST …/data/:entity/bulk` (1–500), `POST …/data/:entity/bulk-delete` (1–500 ids) |
| Page size | default 50, max 1000 | max 1000; `offset` or `cursor` |
| Realtime | yes (`collection:<name>`) | no (outbox events) |
| Vectors | no | yes (MongoDB store) |
| Backups | with the project database | nightly document-store backup, 14 days, restore on request |
| SDK | `bf.collection('posts')` | `bf.data.collection('patients')` |

## Pitfalls

- A collection name on the Data Engine API answers `404 Entity "<name>" is not registered`.
- Entity `PATCH` merges top-level fields only (a nested object is replaced whole).
- There is no built-in move between the stores: page through the source (`limit` ≤ 1000) and write to the
  target (a collection takes an array per `POST`, an entity up to 500 documents per `bulk`).
