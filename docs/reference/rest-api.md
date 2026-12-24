# Table data API (`/api/rest/v1`)

Reads and writes rows of a project's tables through URL parameters, using the PostgREST query
grammar: a client written for `postgrest-js` or `supabase-js` can point at a basefyio project
without a rewrite. Every statement runs under the caller's database role, so row-level
security applies exactly as it does in SQL.

The API speaks two dialects, chosen per request:

- **Platform** (default) — what basefyio-js and basefyio-python read: reads answer
  `{ data, count }`, writes `{ count }`, `rpc` an array of rows, errors
  `{ statusCode, message, code?, timestamp }`.
- **PostgREST** — what supabase-js and postgrest-js expect: bare arrays, `Content-Range`,
  `Prefer:` hints, 201/204, 406 for `.single()`, errors `{ code, message, details, hint }`.
  A request is served this way when it carries any of `X-Client-Info: supabase-*` /
  `postgrest-*`, `Accept-Profile`, `Content-Profile`, or an `Accept: application/vnd.pgrst.*`
  media type. supabase-js and postgrest-js always send the first two, so pointing one at
  `https://<api>/api` just works. `REST_SUPABASE_COMPAT=off|always` on the server disables or
  forces it.

**Choosing the dialect explicitly.** Detection depends on headers that custom fetch wrappers
and server-side fetches may drop or rewrite, so the dialect can also be named:

| How | Value | Effect |
|---|---|---|
| `X-Basefyio-Compat` header | `postgrest` or `platform` | wins over detection |
| `compat` query parameter | `postgrest` or `platform` | same, for a client that cannot set headers; removed before the filters are read |

The header wins over the query parameter; the server switch wins over both. Any other value is
ignored (a real column named `compat` keeps working as a filter: `?compat=eq.1`). Every
`/api/rest/v1` response carries `X-Basefyio-Dialect: postgrest` or `platform`, exposed to
browsers through CORS, so a client can check which one answered.

```
GET /api/rest/v1/todos?select=*&compat=postgrest     -> [ {...}, ... ]
GET /api/rest/v1/todos?select=*                       -> { "data": [ ... ], "count": 2 }
```

The sections below describe the platform dialect first and the PostgREST differences after.

### Platform dialect and PostgREST dialect side by side

The same request gives a different wire format depending on the dialect. The query grammar,
filters, ordering, `limit`/`offset`, `in.(...)` filters and embeds behave the same in both.

| | Platform (default) | PostgREST (supabase-js, postgrest-js) |
|---|---|---|
| List response body | `{ "data": [...], "count": n }` | bare array `[...]` |
| Row count | in the body (`count`); `Content-Range` is not sent | `Content-Range: 0-9/n` on `Prefer: count=exact`; 206 for a partial page |
| `rpc` returning a scalar | array of rows, e.g. `[{ "add": 5 }]` | the bare value, e.g. `5` |
| Unknown table | 400 with code `PGRST205` | 404 `PGRST205` |
| Error body | `{ statusCode, message, code?, timestamp }` | `{ code, message, details, hint }` |
| Single object | read `data[0]` | `Accept: application/vnd.pgrst.object+json`, 406 `PGRST116` when not exactly one row |

Existing supabase-js or postgrest-js code needs no change: their headers select the PostgREST
dialect. New code written against basefyio-js receives the platform dialect. To force one
dialect for a raw HTTP client, send `X-Basefyio-Compat: postgrest` (or set
`REST_SUPABASE_COMPAT` on a self-hosted server).

## Authentication

`apikey` header with the anon or service key. With the anon key, add
`Authorization: Bearer <end-user access token>` to act as that user (`authenticated` role);
without it the request is `anon`. The service key runs as `service_role`, which bypasses RLS,
and must never leave your server. This API is exempt from the per-IP rate limit.

The key alone names the project; no other header is needed. An `x-project-id` header is
optional, and when sent it must be the key's own project id: another id, or an empty value,
answers `400` (`x-project-id does not match the API key`), so a key mixed up with another
project's id shows up at once. Usage is always counted against the key's project.

## Routes

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/rest/v1/` | secret key | the OpenAPI (Swagger 2.0) description of the tables and views, as PostgREST serves it |
| GET | `/api/rest/v1/:table` | anon | select rows |
| POST | `/api/rest/v1/:table` | anon | insert one row or an array of rows |
| PATCH | `/api/rest/v1/:table` | anon | update the rows matched by the filters |
| DELETE | `/api/rest/v1/:table` | anon | delete the rows matched by the filters |
| POST | `/api/rest/v1/rpc/:fn` | anon | call a function in the `public` schema |
| GET | `/api/rest/v1/rpc/:fn` | anon | call a function with its arguments in the query string (`.rpc(fn, args, { get: true })`); HEAD is served here too |

"anon" here means any key is accepted by the guard; what the call may *do* is decided by
Postgres grants and policies for the role the key resolves to. New tables grant `SELECT` to
`anon` and full DML to `authenticated` by default — see
[../concepts/security-model.md](../concepts/security-model.md).

## Reading

```
GET /api/rest/v1/todos?select=id,title,done&done=eq.false&order=created_at.desc&limit=20&offset=0
```

Response:

```json
{ "data": [ { "id": 7, "title": "Buy milk", "done": false } ], "count": 1 }
```

`count` is the total number of rows matching the filters, regardless of `limit`/`offset`; the
platform dialect always computes it.

A read returns at most 1,000 rows: with no `limit` you get 1,000, and a larger `limit` is lowered to
1,000. Every read carries `X-Max-Rows: 1000`; compare `count` (or, in the PostgREST dialect, `Content-Range`) with the rows you
received and page with `offset`. There is no `page` parameter: `?page=2` answers `400` naming `limit`
and `offset`.

`count` is the exact total of the filtered rows, and on a large table it can cost more than the page
itself. Send `Prefer: count=none` to skip it; `count` is then `null`.

A bulk insert can be larger than Postgres's ceiling of 65,535 bound values per statement (rows x
columns). The API splits it into several statements inside one transaction, so it still succeeds or
fails as a whole. Where it cannot split (an insert that returns a shaped `select=`, or a
PostgREST-client insert), a larger body answers `400` with the number of rows that fit.

**PostgREST dialect**: the body is the bare array. The total is computed only on
`Prefer: count=exact` (`planned`/`estimated` are treated as exact) and returned in
`Content-Range: <from>-<to>/<total>` (`*/<total>` for an empty page, `/*` when no count was
asked for); the status is 206 when the page is a strict subset of the total, 200 otherwise.
`HEAD` runs the count only. `Accept: application/vnd.pgrst.object+json` (`.single()`) returns
one object, or 406 `PGRST116` when the query matched zero or several rows. A `Range: 0-9`
header pages like `offset`/`limit`. `Accept-Profile` / `Content-Profile` choose the schema (see
[Exposed schemas](#exposed-schemas)); GeoJSON and `vnd.pgrst.plan` are not served (406 `PGRST107`), and `text/csv`
only on reads and `rpc` (see [CSV](#csv)). In this
dialect `order=col` without `nullsfirst`/`nullslast` follows Postgres (ASC NULLS LAST / DESC
NULLS FIRST), which is what `.order()` expects; the platform dialect keeps its original
default (ASC NULLS FIRST / DESC NULLS LAST).

### CSV

A table read with `Accept: text/csv` (postgrest-js `.csv()`) answers `text/csv; charset=utf-8` in
both dialects: a header line with the column names, then one line per row (RFC 4180 quoting). NULL
is an empty field, `true`/`false` are written as such, timestamps as ISO 8601 and JSON or array
columns as their JSON text. No rows, empty body. By default values are written as stored, as PostgREST
does: a text value starting with `=`, `+`, `-` or `@` is not escaped (see CSV formula protection below). The dashboard's CSV exports prefix such text values with `'` (plain numbers such as
`-5` stay as they are). When `Accept` lists several types, the first one
served wins (`application/json, text/csv` is JSON). `rpc` (POST and GET) answers CSV the same way:
the rows of a set-returning or table function, one row for a composite result, and a bare value as a
one-column file headed by the function's name; a `void` function still answers 204. Writes answer
JSON only; `Accept: text/csv` there is 406 `PGRST107` in the PostgREST dialect.

An insert may also send its rows as CSV: `POST /api/rest/v1/<table>` with `Content-Type: text/csv`,
in both dialects. The first line names the columns, each following line is a row; RFC 4180 quoting,
LF or CRLF line ends. Every value is sent as text for Postgres to cast to the column's type; an
empty field is an empty string and the word `NULL` (quoted or not) is SQL null, as in PostgREST. A
line with a different number of fields than the header, a repeated or empty column name, or a broken
quote answers 400 (`PGRST102` in the PostgREST dialect) before anything is written. At most 10 MB,
100,000 rows, 1,600 columns and 500,000 values (rows x columns) per body, and at most 1 MiB
(1,048,576 characters) per value or column name; a body past the row, column, value-count or
value-length limit answers 400 (past 10 MB, 413), so split big imports into several inserts and
send very large values in a JSON body.
Upserts (`Prefer: resolution=…`), `?columns=` and `Prefer: return=representation` work as with a JSON body, and the inserted rows go to realtime as usual.

By default CSV values are written exactly as stored, as PostgREST does: a value that starts with `=`, `+`, `-`
or `@` is not escaped or prefixed, so a spreadsheet (Excel, LibreOffice, Google Sheets) may run it
as a formula when the file is opened. When the table holds text that end users can write, sanitise
such values before opening the export in a spreadsheet (for example prefix them with a single quote
`'`), or import the file as text instead of opening it directly.

**CSV formula protection.** A project can have the REST API do this: **Settings → CSV formula
protection** (or `PATCH /api/projects/:id/rest-csv` with `{ "formulaGuard": true }`, dashboard
session, owners and admins). Every `Accept: text/csv` answer of the project, table reads and `rpc`,
then puts a `'` in front of text values and column names that start with `=`, `+`, `-`, `@`, a tab or
a carriage return. Numbers, including text that is a plain number such as `-5`, stay as they are, and
JSON answers never change. It is off by default because a program reading the CSV gets `'=x` where the
table holds `=x`.

### OpenAPI description

`GET /api/rest/v1/` with the **secret key** answers `application/openapi+json`: a Swagger 2.0
document with one definition per table or view the key's role can use (columns with their Postgres
type in `format`, `required` for NOT NULL columns without a default, primary keys marked `<pk/>`) and
the read, insert, update and delete operations of each, as PostgREST serves it. `Accept-Profile`
chooses an exposed schema. Functions the key's role may execute are listed under `/rpc/<name>`:
their input arguments as the POST body (required unless they have a default; overloads merged, an
argument required only when every overload requires it), a GET operation for `STABLE` and
`IMMUTABLE` functions, the function's comment as its description, and a note on `SECURITY DEFINER`
functions. Trigger functions, functions owned by an extension and functions with unnamed arguments
(other than a single JSON one) are left out. Listing a function changes nothing about calling it:
the grants and the `SECURITY DEFINER` rule for the anon key apply as before. The anon key gets 403:
the document lists every table and function name, which a public key should not reveal.

### Exposed schemas

By default the API serves the `public` schema only, and every project keeps that until its owner
changes it. A project can expose extra schemas with `PATCH /api/projects/:id/rest-schemas`
(dashboard session, team owners and admins; see the project admin reference). `public` is always
served and always first.

A PostgREST client chooses the schema per request: `Accept-Profile: <schema>` on `GET` and `HEAD`,
`Content-Profile: <schema>` on `POST`, `PATCH`, `DELETE` and `POST /rpc/:fn`. supabase-js sends
them from `createClient(url, key, { db: { schema: 'r6s' } })` or `supabase.schema('r6s')`. No header
means `public`. The name must match an exposed schema exactly; anything else answers 406:

```json
{ "code": "PGRST106", "message": "The schema must be one of the following: public, r6s",
  "details": null, "hint": "Add the schema to the project's exposed REST schemas, or send one of the listed schemas in Accept-Profile / Content-Profile." }
```

- Tables, embeds and functions are looked up in the chosen schema only; a dotted name such as
  `/rest/v1/r6s.items` is not a schema selector (400).
- Exposing a schema grants nothing. The API roles still need `USAGE` on the schema and privileges
  on its tables (`GRANT USAGE ON SCHEMA r6s TO anon, authenticated; GRANT SELECT ON r6s.items TO anon;`),
  and row-level security applies as in `public`. Without them the request answers 401/403
  (`42501`) or 404 `PGRST205`.
- Inside the request the search path is the chosen schema, then `public`, so unqualified names in
  your functions and triggers resolve as they do under PostgREST.
- Realtime events are sent for `public` tables only; writes to other schemas are not broadcast.
- System and platform schemas cannot be exposed: `pg_*`, `information_schema`, `auth`, `storage`,
  `realtime`, `extensions`, `graphql`, `graphql_public`, `vault`, `pgsodium`, `cron`, `net`,
  `nosql`, names starting with `_`, `supabase_` or `basefyio`, and the other extension schemas.
- The basefyio SDK dialect (requests without PostgREST headers) always uses `public`.

### Value formats

By default `numeric` is a string (`"12.50"`), `bigint` a number while it is a safe integer, and
`date`, `timestamp` and `timestamptz` ISO strings in UTC (`"2026-12-13T00:00:00.000Z"`). A project
can switch to PostgREST's formats (off by default; Settings → REST value formats, or
`PATCH /api/projects/:id/rest-value-formats` with `{ "postgrestTypes": true }`, dashboard session,
team owners and admins; `GET` reads it): `numeric` becomes a JSON number (a value a double cannot hold
exactly, `NaN` and `Infinity` stay strings), `date` is `"2026-12-13"`, `timestamp`
`"2026-12-13T10:00:00"` and `timestamptz` `"2026-12-13T10:00:00+00:00"`; arrays of them follow. The
switch applies to both dialects and takes effect on the next request.

### Query parameters

| Parameter | Syntax | Notes |
|---|---|---|
| `select` | `col,col2,alias:col3,rel(cols),rel!inner(cols),rel!fk_name(cols),alias:fk_col(cols),rel(count)` | columns, aliases and embedded related rows resolved through foreign keys; `*` for all columns |
| `<column>` | `<op>.<value>` | a filter; several filters are ANDed |
| `<column>` | `not.<op>.<value>` | negated filter |
| `or` / `and` | `or=(a.eq.1,b.gte.10)`, `and=(…)`, `not.and(…)`, nested | boolean trees |
| `order` | `col.asc`, `col.desc`, `col.desc.nullslast`, `col.asc.nullsfirst`, comma-separated | |
| `limit` / `offset` | non-negative integers | `limit` is capped at 1000 (a larger value is lowered to 1000); anything that is not a whole number is 400 |
| JSON paths | `data->settings->>theme=eq.dark`, `select=data->>name` | `->` keeps JSON, `->>` yields text |

Operators: `eq neq gt gte lt lte like ilike match imatch in is isdistinct fts plfts phfts
wfts cs cd ov sl sr nxl nxr adj`. `in` takes `in.(1,2,3)`; `is` takes `is.null`, `is.true`,
`is.false`; full-text search accepts a language: `fts(english).cat`. Values are always bound,
never interpolated into SQL. A name that is not a valid identifier, an unknown operator or a
malformed tree is 400 `Invalid <what>: "…"`.

An embed may also be named by the foreign key instead of the table: by its column
(`author:author_id(name)`, returned under the alias, else under `author_id`) or by its constraint
name (`posts_author_id_fkey(title)`). `rel(count)` returns the number of related rows instead of
the rows: `"comments": [{ "count": 3 }]` for a to-many relation, `{ "count": 1 }` for a to-one;
the embed's filters apply (`comments.status=eq.open`), and `rel(n:count)` renames the key.

Embedded resources need a foreign key between the two tables; the schema cache is refreshed
once when a request names a relation or column it has not seen, so a table you just created
works on the first request.

## Writing

Writes answer `{ "count": n }` unless the request carries `Prefer: return=representation`,
in which case the affected rows are returned (`?select=` shapes them, on an insert, an update and a delete).
`Prefer: return=minimal` answers with no body: 201 for an insert, 204 for a `PATCH` or `DELETE`.

An insert of `{}` (or an array of `{}`) adds rows made only of the columns' defaults (identity
ids, `now()` stamps, counters), like `INSERT … DEFAULT VALUES`; a column without a default
gets `NULL`, or the not-null error names it. An upsert needs at least one column, and an array
that mixes `{}` with filled rows answers 400 `No columns provided`.

```
POST /api/rest/v1/todos            body: { "title": "Buy milk" }  or  [ {…}, {…} ]
PATCH /api/rest/v1/todos?id=eq.7   body: { "done": true }
DELETE /api/rest/v1/todos?id=eq.7
```

- An insert body may be one object or an array; in the platform dialect the columns are the
  keys of the first row, plus any other column of the table a later row has a value for (rows
  without one get the column's default). An upsert uses the first row's keys only. 400 `Empty body` / `No columns provided`.
- `limit`, `offset` and `order` do not narrow a `PATCH` or `DELETE`: every row the filters match is changed. Filter by
  key (`?id=in.(1,2)`) to change some of them.
- `PATCH` and `DELETE` without any filter are refused (400), so a missing `?id=eq.…` cannot
  touch every row.
- Upsert: `Prefer: resolution=merge-duplicates` (or `ignore-duplicates`) on a `POST` becomes
  `ON CONFLICT (<on_conflict columns, else the primary key>) DO UPDATE SET …` (or `DO NOTHING`);
  a table with no primary key needs `on_conflict=` (400 otherwise). It runs under the caller's
  role, so row-level security applies.
- A read whose `Accept` header excludes JSON and CSV (for example `application/geo+json`) is 406;
  `text/csv` is served on reads and `rpc`, and accepted as an insert body (see [CSV](#csv)).
- A `bigint` column is a JSON number while it is a safe integer, as it already is inside an
  embedded row, and a string beyond 2^53 where a number would lose digits.
- A value for a `json` or `jsonb` column may be any JSON value: an object, an array (`[]` stays `[]`),
  a number, a string. Text that is itself valid JSON is stored as the JSON it holds. The same is true
  of a `json`/`jsonb` parameter of a function.
- A JSON-path column is named after its last key: `select=meta->>color` returns `{ "color": … }`.
- Error bodies name the failing constraint or input where Postgres does; a denied write says
  whether a grant is missing or a row-level security policy refused the row.
- Every successful write is published to realtime subscribers of the table if the table is
  enabled for realtime (see [../REALTIME_API.md](realtime-api.md)).

**PostgREST dialect**:

- `POST` answers 201 with no body, or the inserted rows under
  `Prefer: return=representation` (`.select()` after the write); `PATCH`/`DELETE` answer 204
  with no body, or 200 with the rows. `Prefer: count=exact` puts the affected count in
  `Content-Range`. `.single()` after a write demands exactly one affected row, otherwise the
  write is rolled back with 406 `PGRST116`.
- Insert columns are the union of every row's keys (or the `columns=` hint the client sends
  for arrays). A key a row lacks is `NULL`, or `DEFAULT` under `Prefer: missing=default`
  (`defaultToNull: false`). An empty array inserts nothing and answers 201 `[]`.
- Upsert: `Prefer: resolution=merge-duplicates` (`.upsert()`) becomes
  `ON CONFLICT (<on_conflict columns, else the primary key>) DO UPDATE SET col = EXCLUDED.col`
  for every inserted column; `resolution=ignore-duplicates` becomes `DO NOTHING`. A table with
  no primary key needs `on_conflict=` (400 otherwise).
- `select=` on a write (`.insert(…).select('id,author:users(name)')`) shapes the returned
  rows like a read, embedded resources included.
- An unfiltered `PATCH`/`DELETE` is still refused, as `{ "code": "21000", … }`.

## Conditional requests (ETag)

Every read answers with an `ETag`, which a browser can read (it is in `Access-Control-Expose-Headers`).

- **Conditional GET.** Send it back as `If-None-Match` on the next read of the same URL: while the rows are
  unchanged the answer is `304 Not Modified` with no body. `If-None-Match` and `If-Modified-Since` are
  allowed in cross-origin requests. The answer carries no `Last-Modified`, so `If-Modified-Since` has no effect on its own.
- **Optimistic concurrency.** Send the ETag of a read as `If-Match` on a `PATCH` or `DELETE` with the same
  filter. The write runs only while the rows still read as that ETag says; otherwise it answers
  `412 Precondition Failed` and changes nothing (the PostgREST dialect gets
  `{ "code": "PRECONDITION_FAILED", … }`). The check re-reads the rows just before the write, and the tag is
  compared weakly. Requests without `If-Match` (or with `If-Match: *`) are not checked.

## Functions (`rpc`)

`POST /api/rest/v1/rpc/<fn>` with a JSON object whose keys are the function's argument names:

```bash
curl -s "$API/rest/v1/rpc/add_to_cart" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"product_id": 42, "qty": 1}'
```

The function must live in the `public` schema. Every argument is bound as a parameter by
name; when the function is overloaded, the overload whose parameter names cover the keys sent
(and whose parameters without defaults are all present) is called. In the platform dialect,
keys the function does not name are ignored and the result rows are returned as an array. A
`SECURITY DEFINER` function runs as its owner, so policies do not apply inside it; for that
reason it **cannot be called with the anon key alone** (403) — send a signed-in user's token or
call it with the service key from your server — **unless you revoke EXECUTE from `PUBLIC` and grant it to `anon`**.
That is how a function meant for visitors who are not signed in yet (an invitation lookup
before sign-up, a reset-token check) is opened, one function at a time:

```sql
-- over the direct database connection (Connection page); the SQL editor refuses GRANT
REVOKE EXECUTE ON FUNCTION public.get_invitation_details(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_invitation_details(text) TO anon;
-- and to close it again
REVOKE EXECUTE ON FUNCTION public.get_invitation_details(text) FROM anon;
```

The rule reads the function's ACL, and both conditions must hold. Every new function starts with
a `PUBLIC` grant and a default grant to `anon`, so a grant alone opens nothing: revoking `PUBLIC`
is the deliberate step. Write
such a function defensively: it runs as its owner, so it must check its arguments itself,
return only what a visitor may see, and set `search_path` (the `security_definer_search_path`
advisor flags one that does not). A Supabase dump that carries `GRANT … TO anon` lines behaves
as it did there once those lines are applied.

`GET /api/rest/v1/rpc/<fn>?a=1&b=2` calls it with the arguments from the query string (an
array argument as `{a,b}`); `HEAD` is served the same way. Both run in a read-only
transaction, so a function that writes must be called with `POST` (over GET it answers 405).
A successful `POST` answers 200 with the function's rows. Each argument is passed
as the type the chosen overload declares, so the overload that runs is always the one
selected by the argument names.

**PostgREST dialect**: the body is the function's value — a bare scalar or JSON value, one
object for a composite type or `OUT` parameters, an array for `SETOF` (bare values for a
scalar set) — and `void` answers 204. `POST` answers 200. A key no overload names is 404
`PGRST202` (`Could not find the function public.<fn>(<args>) in the schema cache`).
`Prefer: params=single-object`, or a function whose only parameter is an unnamed `json`/
`jsonb`, receives the whole body as that parameter. The definer refusal is
`{ "code": "42501" }` 403. Filtering, ordering or `select=` on an `rpc` result is not
applied yet.

## Examples

```ts
// basefyio-js executes from() through the SQL route; for the PostgREST grammar use fetch or postgrest-js:
const res = await fetch(`${API}/rest/v1/todos?select=id,title&done=eq.false&order=created_at.desc`, {
  headers: { apikey: ANON_KEY, Authorization: `Bearer ${accessToken}` },
});
const { data, count } = await res.json();
```

```ts
// supabase-js, unchanged: point it at the API root. Its own headers select the PostgREST dialect.
import { createClient } from '@supabase/supabase-js';
const supabase = createClient('https://api.basefyio.com/api', ANON_KEY);
const { data, count, error } = await supabase
  .from('todos')
  .select('id,title,author:users(name)', { count: 'exact' })
  .eq('done', false)
  .order('created_at', { ascending: false })
  .range(0, 19);
await supabase.from('todos').upsert({ id: 7, done: true }).select().single();
const { data: total } = await supabase.rpc('cart_total', { user_id: 42 }); // bare value
```

```python
client.from_("todos").select("id,title").eq("done", False).order("created_at", desc=True).execute()
```

## Errors

| Status | When |
|---|---|
| 400 | `Invalid table name`; parser errors `Invalid column: "…"`; `Empty body`; `No columns provided`; `No data to update`; a write without filters; an `rpc` call whose arguments fit no overload of an existing function (names the missing or unknown argument); a Postgres error from your statement (its message) |
| 401 | missing/invalid key; invalid Bearer token |
| 403 | `Function "<fn>" is SECURITY DEFINER …`; key of another project; `Project not found or inactive` |
| 404 | `rpc` to a function that does not exist: `{ "code": "PGRST202", "message": "Function \"<fn>\" not found" }` (the PostgREST dialect sends its own `PGRST202` body). PostgREST dialect only: unknown table (`PGRST205`). The platform dialect answers an unknown table with 400 and the same code |

**PostgREST dialect**: every error is `{ "code", "message", "details", "hint" }`, which
postgrest-js returns verbatim as `error`. A Postgres error carries its SQLSTATE as `code`
with PostgREST's status for it (`23505`/`23503` → 409, `42501` → 403, or 401 for the
anonymous role, `42P01`/`42883` → 404, `P0001` → 400, connection and resource classes → 503,
…). The API's own codes: `PGRST100` malformed request, `PGRST116` `.single()` mismatch (406),
`PGRST106` schema that is not exposed (406), `PGRST107` unsupported media type (406),
`PGRST200` no relationship for an embed, `PGRST204` unknown column, `PGRST205` unknown table
(404), `PGRST202` unknown function (404), `PGRST301` missing or invalid key (401), `21000`
unfiltered write.

Source: `apps/platform-api/src/modules/projects/public-api.controller.ts`, `public-api.service.ts`,
`postgrest/parser.ts`, `postgrest/builder.ts`, `postgrest/schema-cache.ts`, `postgrest/types.ts`;
PostgREST dialect: `postgrest/compat.ts`, `postgrest/compat.filter.ts`, `postgrest/errors.ts`,
`postgrest/rpc.ts`, exercised end to end by `public-api.supabase-compat.spec.ts`.

## Rate limits and overload responses

Every request is admitted through three checks after authentication, so a burst from one
project never reaches the database at the expense of everyone else:

- **Per-project rate limit**: a token bucket sized by the plan (`Plan.features.api_rps` and
  `api_burst`; by default Free 50 req/s with a burst of 100, Pro 200/400, Business 500/1000).
  Every response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`.
  Over the limit the API answers `429` with `code: "rate_limited"` and `Retry-After`.
  Responses can also carry `X-RateLimit-*` headers: those come from the separate platform-wide per-address
  limiter of the dashboard API host (300 requests per 60 s) and are not the project budget; see
  [errors.md](errors.md) ("Two header families").
- **Per-process concurrency**: each API process serves a bounded number of requests at once;
  the next ones wait briefly in line (at most 1.5 s, visible as `X-Admission-Wait-Ms`), and when
  the line is full the request is shed at once with `503`, `code: "overloaded"` and
  `Retry-After: 1`. Dashboard sessions have their own share of the line, so customer traffic
  cannot lock the console out.
- **Restarting instance**: during a deploy a draining process answers `503 overloaded` for new
  work while it finishes the requests it has; the load balancer stops sending it traffic.

Clients should retry `429` and `503` with the `Retry-After` delay and jitter, idempotent
requests only. The platform operator runs these checks in `log` mode first (every decision is
counted, nothing rejected) and switches to `enforce` after reading a week of counters; see
`ADMISSION_MODE` in the configuration reference.
