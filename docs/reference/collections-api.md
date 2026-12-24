# Collections API

Document collections are schema-free JSON documents stored in the project's own PostgreSQL
database (one table per collection with a JSONB `data` column), queried with a
MongoDB-flavoured filter language. Two route families serve them: a public, key-authenticated
one for applications and an administrative one for creating and dropping collections.

Collections are not Data Engine entities ([data-engine-api.md](./data-engine-api.md)): the two stores
do not share data. [document-stores.md](./document-stores.md) compares them and says which to pick.

## Public routes (`/api/rest/v1/collections`)

`apikey` header; anon key alone is the `anon` role, anon key + `Authorization: Bearer <user
token>` is `authenticated`, service key bypasses row-level security. Exempt from the per-IP
rate limit.

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/rest/v1/collections/:collection` | anon | query documents |
| POST | `/api/rest/v1/collections/:collection` | anon | insert one document or an array |
| GET | `/api/rest/v1/collections/:collection/:docId` | anon | one document |
| PATCH | `/api/rest/v1/collections/:collection/:docId` | anon | merge fields into a document |
| PUT | `/api/rest/v1/collections/:collection/:docId` | anon | replace a document |
| DELETE | `/api/rest/v1/collections/:collection/:docId` | anon | delete a document |

### Querying

```
GET /api/rest/v1/collections/posts?filter={"status":"published","views":{"$gte":100}}&sort={"views":-1}&limit=20&offset=0&project={"title":1,"views":1}
```

Query parameters are JSON-encoded: `filter` (object), `sort` (`{ field: 1 | -1 }`),
`project` (`{ field: 0 | 1 }`), `limit` (default 50; a larger value is cut to 1000), `offset` (default 0).
`sort` compares the stored JSON values: numbers numerically (9 before 10), strings as text; when a field
holds values of different types, strings come before numbers in ascending order, and documents without the
field come last in both directions. Field names that contain `.` cannot be filtered or sorted on, because
`.` is read as a path into a nested object; avoid it in keys.
Response:

```json
{ "data": [ { "id": "…", "data": { "title": "…", "views": 120 }, "created_at": "…", "updated_at": "…" } ], "count": 1 }
```

Filter operators (`apps/platform-api/src/modules/projects/nosql-filter.util.ts`):

| Filter | Meaning |
|---|---|
| `{ field: value }` | equality (JSON containment) |
| `{ field: { $eq, $ne } }` | equal / not equal (text comparison). `null` stands for a missing field or a JSON null: `$eq: null` finds those documents, `$ne: null` all others |
| `{ field: { $gt, $gte, $lt, $lte } }` | numeric comparison |
| `{ field: { $in: [...] }, $nin }` | membership |
| `{ field: { $contains: v } }` | array containment |
| `{ field: { $exists: true|false } }` | the field is present, at any depth (`"a.b"`); a value other than `true` or `false` is a 400 |
| `{ field: { $regex, $iregex } }` | regular expression, case-sensitive / insensitive |
| `{ field: { $like, $ilike } }` | SQL pattern with `%` and `_`, case-sensitive / insensitive |
| `{ field: { $all: [...] } }` | the array holds every listed value |
| `{ field: { $elemMatch: {...} } }` | an element of the array matches: `{ qty: { $gt: 5 } }` tests its fields, `{ $gte: 8 }` the element itself; a value that is not an array never matches |
| `{ $and: [...] }`, `{ $or: [...] }` | boolean combinations |
| `"a.b.c"` | nested path |
| `{ a: { b: value } }` | a nested object without operators is the same as its dotted paths (`{ "a.b": value }`); operators may sit at any depth (`{ a: { b: { $gt: 1 } } }`); an object that mixes operators and fields is a 400 |

### Writing

`POST` body is one object or an array of objects (each at most 16 MB). The response is
`{ "count": n }`, or the inserted documents when the request carries
`Prefer: return=representation`. `PATCH` merges the body into `data` at the top level only (a nested object in the body replaces the stored one whole: sending `{ "address": { "city": "Izmir" } }` drops `address.country`; send the whole object or use `PUT`); `PUT` replaces `data`;
both and `DELETE` answer the document (or 404 `Document "<id>" not found`). Writes are
published to realtime subscribers of `collection:<name>` when the collection is enabled.
Document keys that contain `.` or start with `$` (at any depth) are refused with `400`
(`code: invalid_document_key`, naming the key) in collections created from release 5.4.6 on, because
filters, sort and indexes read them as paths or operators. Collections created earlier keep accepting
them; the marker is the table comment `basefyio:strict-keys`, written at creation.
A collection has row-level security on from creation, so an `anon` or `authenticated` subscriber
receives an event only for a document its role could also read over REST: with no policy on the
collection, REST answers 403 and the stream stays silent for those roles.

### Access: row-level security

Every collection is created with row-level security on and one policy, for `service_role`.
So out of the box only the service key reads and writes; the anon key and signed-in users are
refused until you add a policy for their role. Run the policy in the SQL editor; the
collection is the table `nosql."<name>"` and the document is its `data` column:

```sql
-- anyone with the anon key may read
CREATE POLICY "anon_read" ON nosql."orders" FOR SELECT TO anon USING (true);
-- signed-in users may insert documents that carry their own id
CREATE POLICY "own_insert" ON nosql."orders" FOR INSERT TO authenticated
  WITH CHECK (data->>'user_id' = auth.uid()::text);
```

Errors:

| Situation | Answer |
|---|---|
| No policy lets the role read the collection | `403`, `code` `collection_rls_denied` (instead of an empty list) |
| A policy refuses an insert, update or delete | `403`, `code` `collection_rls_denied`, naming the role and the operation |
| A read policy exists but matches no document | `200` with `{ "data": [], "count": 0 }` |
| The body is not a JSON object (or an array of objects) | `400` |
| `filter`, `sort` or `project` is not valid JSON, or `limit` or `offset` is not a number | `400` naming the parameter |
| The collection does not exist, or the document id is not a UUID | `404` |

## Administrative routes (`/api/projects/:projectId/collections`)

Service key, or a dashboard session. The anon key is refused.

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:projectId/collections` | service | list collections |
| POST | `/api/projects/:projectId/collections` | service | create — body `{ "name": "posts" }` |
| DELETE | `/api/projects/:projectId/collections/:collectionName` | service | drop a collection and its documents |
| GET | `/api/projects/:projectId/collections/:collectionName/documents` | service | query (same `filter`/`sort`/`project`/`limit`/`offset` parameters) |
| POST | `/api/projects/:projectId/collections/:collectionName/documents` | service | insert |
| GET | `/api/projects/:projectId/collections/:collectionName/documents/:docId` | service | read one |
| PATCH | `/api/projects/:projectId/collections/:collectionName/documents/:docId` | service | merge |
| PUT | `/api/projects/:projectId/collections/:collectionName/documents/:docId` | service | replace |
| DELETE | `/api/projects/:projectId/collections/:collectionName/documents/:docId` | service | delete one |
| DELETE | `/api/projects/:projectId/collections/:collectionName/documents` | service | body `{ "filter": {…} }` — delete the matching documents |
| GET | `/api/projects/:projectId/collections/:collectionName/count` | service | `?filter={…}` — count the matching documents |
| GET | `/api/projects/:projectId/collections/:collectionName/indexes` | service | list indexes: `[{ name, definition, unique, primary, removable }]` |
| POST | `/api/projects/:projectId/collections/:collectionName/indexes` | service | body `{ "fieldPath": "status" }` — index a document field; nested paths as `"address.city"` (up to 8 levels). Unique indexes are not supported: `"unique": true` is refused with `400` |
| DELETE | `/api/projects/:projectId/collections/:collectionName/indexes/:indexName` | service | remove a field index (documents are untouched) |

Only a `removable` index can be removed: a non-unique field index made through this API. The primary key, the
collection's GIN index, unique indexes and indexes you made in SQL are refused (`400`); an unknown name is a
`404`. The administrative document list orders by your `sort` and then by creation time and id (creation time
and id alone without `sort`), so paging through it does not repeat or skip documents. The public
`/api/rest/v1/collections` list has no default order, so a large collection answers fast: pass `sort` there
when you read page by page. Documents with equal `sort` values follow by creation time and id.

Collection names must match `^[A-Za-z_][A-Za-z0-9_]*$` (400 `Invalid collection name`).

In the dashboard, deleting a document (the row's trash icon or a bulk delete) asks for confirmation
first; the API deletes at once and permanently (collections have no soft delete).
A collection may not share its name with a table in `public` of the same project, and a table
(created from the dashboard, the table API or Sheet to App) may not share its name with a
collection; the check ignores case. Either answers 400 (`A table named "orders" already exists in
this project…` / `A collection named "orders" already exists…`), because the REST API, realtime
and notifications address tables and collections by name.

## SDK

```ts
const posts = bf.collection<Post>('posts');
await posts.insert({ title: 'Hello', status: 'draft' });
const { data } = await posts.find({ status: 'published' }).sort('views', 'desc').limit(10);
await posts.updateById(id, { views: 42 });
await bf.collections.create('posts');      // administrative: needs the service key
```

## Errors

| Status | When |
|---|---|
| 400 | `Invalid collection name: "…"`; `A table named "…" already exists in this project…`; `No documents provided`; `Document exceeds maximum size of 16MB`; a malformed `filter`/`sort` JSON |
| 401 / 403 | key problems as everywhere; anon key on an administrative route |
| 404 | `Document "<id>" not found`; unknown collection |

Source: `apps/platform-api/src/modules/projects/public-collection-api.controller.ts`,
`public-collection-api.service.ts`, `collection.controller.ts`, `collection.service.ts`,
`nosql-filter.util.ts`; SDK: `packages/sdk/src/modules/collection.ts`.
