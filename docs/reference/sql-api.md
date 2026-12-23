# SQL API

`POST /api/sql/execute` runs one SQL statement (or a batch separated by `;`) against a
project's database and returns the rows. It is the route the JavaScript SDK's `from()`
query builder and `sql()` use, and the route the dashboard SQL editor uses.

## Authentication

| Credential | How the statement runs |
|---|---|
| service key (`apikey`) | as the Postgres role `service_role`, which bypasses row-level security |
| anon key (`apikey`) | as `anon`: reads only what policies allow; the default grants give it `SELECT` on tables and nothing else. A statement that names a `SECURITY DEFINER` function is refused with 403 unless the owner opened that function to `anon` (`REVOKE EXECUTE … FROM PUBLIC; GRANT EXECUTE … TO anon`), the same rule as `/rest/v1/rpc` (`ANON_SQL_DEFINER_CHECK=log` only logs) |
| anon key + `Authorization: Bearer <end-user token>` | as `authenticated`, with the user's claims available to policies through `auth.uid()`, `auth.jwt()`, `auth.email()` |
| dashboard session (Bearer Keycloak JWT, no `apikey`) | as the project's owner database user — the SQL editor path; DDL is allowed |

The guard decides which of the two is in play by the headers: a `Bearer` token is tried
first as a dashboard session; an `apikey` header is tried as a project key.

## Request

```
POST /api/sql/execute
Content-Type: application/json
apikey: <key>            (or Authorization: Bearer <dashboard JWT>)
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `projectId` | uuid | yes | the project whose database runs the statement; must be the key's project |
| `query` | string | yes | the SQL text; `$1 … $n` placeholders refer to `params` |
| `params` | array | no | bound values for the placeholders, at most 65 535 |
| `page` | integer ≥ 1 | no | page of a paginated `SELECT`; default 1 |
| `limit` | integer 1–1000 | no | page size; default 100 |
| `countTotal` | boolean | no | also count the full result (capped at 10 001 rows) |
| `readOnly` | boolean | no | dashboard (owner) access only: run one read statement (`SELECT`, `WITH`, `VALUES`, `TABLE`, `EXPLAIN`) inside a `READ ONLY` transaction that is always rolled back; anything else answers `400`. The AI assistant's Agent mode uses it |
| `separateStatements` | boolean | no | dashboard (owner) access only, not with `params` or `readOnly`: run each statement of the script on its own and continue past a failing one (see below) |

**Always pass values as `params`, never inline.** The guard scans the whole statement —
string literals included, because a literal is where a smuggled `COPY` would hide — so an
ordinary value such as `"grant access"` written into the SQL is refused as the operation it
names. A bound value is never scanned as SQL and can never become syntax.

## Response

```json
{
  "rows": [ { "id": 1, "title": "Buy milk" } ],
  "fields": [ { "name": "id", "dataTypeId": 20 }, { "name": "title", "dataTypeId": 25 } ],
  "rowCount": 1,
  "page": 1,
  "limit": 100
}
```

`rowCount` is the number of rows returned (for `SELECT`) or affected (for writes). With
`countTotal: true` the response also carries the total of the unpaginated result. A `SELECT`
is wrapped as `SELECT * FROM (<your query>) AS _bf_paged LIMIT <limit> OFFSET <offset>`;
non-`SELECT` statements and multi-statement scripts are run as written and are not paged;
they return at most 1,000 rows per result set, and the response carries `capped: true` when
rows were cut.

`RAISE NOTICE` and `RAISE WARNING` messages raised by the statement come back in `notices`
(`[{ "severity": "NOTICE", "message": "hello-42" }]`, at most 200). A Postgres error is a `400`
whose body carries `details` with the SQLSTATE `code`, `detail`/`hint` when Postgres gave them and,
when it points at a place in your SQL, the 1-based `position`, `line` and `column`.

Each row is an object keyed by column name. When a query returns two columns with the same
name (`select count(*), count(*) filter (where done) from todos`), the repeats are renamed
`count`, `count_1`, `count_2`, ... in both `rows` and `fields`, so no value is lost. Alias the
columns to choose your own names.

### Exact values

By default a value is converted on its way to JSON: a timestamp keeps milliseconds, a `date` becomes a
timestamp, `NaN` and `infinity` become `null`, and a number inside `json` with more than about 15 digits is rounded. A
dashboard session can send the header `x-basefyio-values: exact` to get every digit: microseconds stay,
`date`, `interval`, `bytea`, `NaN` and `infinity` arrive as Postgres writes them, and a `json` value holding a number that
would be rounded arrives as text. The dashboard's table and SQL editors use it, here and on
`GET /api/projects/:projectId/tables/:tableName/rows`. Project keys ignore the header, so applications
keep the formats they know; cast a column to `text` in the query to read it exactly with a key.

### Realtime events

A single `INSERT`, `UPDATE` or `DELETE` that ends in `RETURNING` publishes one realtime event per
returned row, whichever client sent it (the SDK builder, a plain API call, or the dashboard SQL editor).
A statement without `RETURNING`, a multi-statement script and a `WITH … INSERT` publish nothing, which is
why most editor runs are silent. There is no request flag to suppress events; leave `RETURNING` off to
write without publishing. Details: [realtime-api.md](realtime-api.md).

### One transaction, or statements separately

By default a multi-statement script is sent as one simple-protocol query, which Postgres runs
as **one transaction**: if any statement fails, none of the script is kept and the response is
the first error. With `separateStatements: true` (the SQL editor's *Run statements separately*
switch) each statement runs on its own, in order, and commits by itself; a failing statement is
reported and the next one still runs. The script is split on top-level semicolons (dollar-quoted
bodies and `BEGIN ATOMIC` blocks stay whole), at most 500 statements. The response is `200` with
`mode: "separate"`, `succeeded`, `failed`, `skipped` and `statements: [{ index, statement, ok,
skipped?, rowCount, error?, line?, duration }]`; `resultSets` holds the outputs of the statements
that succeeded, in order. A transaction the script opens and does not close is rolled back at the end.

The guard reads every statement before anything runs. In this mode a statement it refuses (`GRANT`,
`REVOKE`, `ALTER DEFAULT PRIVILEGES`, `COPY`, …) is **skipped**, never sent to the database, and listed
with `skipped: true` and the refusal in `error`; the other statements run, so a migration bundle with
`GRANT` lines works in the editor (run the grants over the direct connection). Two cases still refuse
the whole script with `400`: `SET ROLE` / `SET SESSION AUTHORIZATION` (skipping them would run the rest
with more privilege than written), and anything the guard finds in the remaining statements read
together. Without `separateStatements` one refused statement refuses the whole script, as before.

## Limits

- Statement timeout: 30 seconds (`statement_timeout` on the connection).
- Page size: at most 1000 rows per call.
- Every execution is written to the audit log with the caller, duration and row count, and
  appears in the project's activity timeline in the dashboard.

## Statements that are refused

The lists live in `apps/platform-api/src/modules/sql/sql-guard.ts`. Comments are stripped
before matching, so a token hidden in `/* … */` or after `--` is still found.

**A public key (anon, with or without a user token) works from an allowlist** (`CALLER_STATEMENTS`):
every statement of the script must start with `SELECT`, `WITH`, `INSERT`, `UPDATE`, `DELETE`, `VALUES`,
`TABLE` or `EXPLAIN`. Anything else (`SET`, `RESET`, `DISCARD`, `BEGIN`, `COMMIT`, `DO`, `CALL`, all DDL, …)
is a 400. Inside an allowed statement a public key is also refused:

- `set_config()`, `query_to_xml()` and its variants, `cursor_to_xml()`, `ts_stat()`, `ts_rewrite()`,
  `crosstab()`, `connectby()` and `dblink`: they change the caller's identity or run SQL given as text;
- the large-object functions, `pg_sleep()` and the `pg_settings` view;
- for `anon`, a `SECURITY DEFINER` function the owner did not open to it (403, see above).

These checks are the second layer. What a public key can read or change is decided by the grants of
`anon` / `authenticated` and by row-level security: a table `anon` may select from without row-level
security is readable by everyone who has the key.

**Refused for every caller** (`FORBIDDEN_PATTERNS`): `DROP DATABASE`, `DROP ROLE`,
`CREATE ROLE`, `ALTER ROLE`, `CREATE DATABASE`, `COPY `, `pg_read_file`, `pg_write_file`,
`pg_read_binary_file`, `pg_ls_dir`, `pg_stat_file`, `lo_import`, `lo_export`,
`CREATE EXTENSION`, `LOAD `, `SET ROLE`, `SET SESSION AUTHORIZATION`, `GRANT `, `REVOKE `,
`CREATE USER`, `ALTER USER`, `DROP USER`, `CREATE TABLESPACE`, `ALTER SYSTEM`,
`PG_READ_SERVER_FILES`, `PG_WRITE_SERVER_FILES`, `PG_EXECUTE_SERVER_PROGRAM`, `DBLINK`,
`CREATE FOREIGN`, `CREATE SERVER`, `CREATE PUBLICATION`, `CREATE SUBSCRIPTION`.

**Named refusals for a public key** (`OWNER_ONLY_PATTERNS`; the owner in the dashboard and the service
key are not bound by this list, though the service key's database role still cannot run DDL): `SET LOCAL ROLE`,
`SET request.jwt.*`, `CREATE TABLE`, `ALTER TABLE`, `DROP TABLE`, `TRUNCATE`,
`CREATE SCHEMA`, `DROP SCHEMA`, `ALTER SCHEMA`, `CREATE INDEX`, `DROP INDEX`, `CREATE VIEW`,
`ALTER VIEW`, `DROP VIEW`, `CREATE MATERIALIZED VIEW`, `CREATE POLICY`, `ALTER POLICY`,
`DROP POLICY`, `ROW LEVEL SECURITY`, `CREATE FUNCTION`, `CREATE OR REPLACE FUNCTION`,
`DROP FUNCTION`, `CREATE PROCEDURE`, `CREATE TRIGGER`, `DROP TRIGGER`, `CREATE SEQUENCE`,
`ALTER SEQUENCE`, `CREATE TYPE`, `DROP TYPE`, `SECURITY DEFINER`.

The second list exists so that a public anon key can never take the lid off the mechanism
that bounds it (disable RLS, rewrite a policy, or define a `SECURITY DEFINER` function and
call it back through `rpc`). Postgres grants already prevent most of this; the guard is the
second layer.

Extensions are not created through SQL on any path; use the dashboard's Database → Extensions
page or `PUT /api/projects/:projectId/database/extensions` (see
[project-admin-api.md](./project-admin-api.md)).

For the owner and the service key, a refusal names the way forward after the pattern:

| Refused | Do instead |
|---|---|
| `CREATE EXTENSION` | Database → Extensions. Once the extension is on, a `CREATE EXTENSION IF NOT EXISTS name [WITH] [SCHEMA s] [VERSION v] [CASCADE];` line in the dashboard SQL editor (or with the service key) is skipped with a notice and the rest of the script runs; for an extension that is not on yet it is refused with that hint. `CREATE EXTENSION` without `IF NOT EXISTS` stays refused. |
| `GRANT`, `REVOKE`, `ALTER DEFAULT PRIVILEGES` | Settings → Data access grants new tables to `anon` / `authenticated` (and always to `service_role`); for your own grants, run the migration over the direct database connection, where it runs as the project owner |
| `SET ROLE service_role` | `SET LOCAL ROLE service_role;` as the first statement of the same run (it ends with the run; bypasses RLS, so it seeds `FORCE ROW LEVEL SECURITY` tables) |
| `COPY` | Table Editor import, or `\copy` from psql over the direct connection |

A Postgres error that a migration from a host with a uuid `auth.uid()` or an `auth.users` table
typically hits carries a `details.hint` with the fix instead of Postgres' generic one:
`operator does not exist: uuid = text` and `default expression is of type text` (switch
`auth.uid()` to uuid, or cast), and `relation "auth.users" does not exist` (drop the foreign
key). See the import checklist on the security docs page.

`auth.uid()` returns `uuid` in projects created since December 2026 (the bootstrap creates it
only where no `auth.uid()` exists, so older projects keep their `text` helper until they choose
Database → Policies → *Switch to uuid*). `select pg_typeof(auth.uid())` tells which one a project
has; `user_id = auth.uid()::uuid` and `owner_id = auth.uid()::text` work with either.

The dashboard SQL Editor's **Open .sql file** loads a file of up to 2 MB into a new tab without
running it.

## Database isolation

Each project has its own database and its own roles on the shared cluster. A project database is
created with `CONNECT` revoked from `PUBLIC` and granted only to that project's roles (the owner
role, the read-only role and its extra roles), so another tenant's role cannot open a connection to
it, and the project's roles hold no `CONNECT` on any other project's database.

The cluster catalogs `pg_database` and `pg_roles` are shared by every database in Postgres and are
readable by every role: a query on them lists database and role names, not their contents. Hiding
those names is not done, because revoking read access to the catalogs breaks common drivers and
admin tools. This holds for the public anon key too: `select datname from pg_database` and
`select rolname from pg_roles` answer with the names of every project's database and roles and of the
platform's own (generated `kb_…` names for project databases; an extra role keeps the name its owner
gave it). The names open nothing: there is no `CONNECT` on another project's database, `dblink` and
foreign servers are refused, and `pg_authid` / `pg_shadow` answer `permission denied`.

Within the project's own database the catalogs are readable as well: table, column and function names,
policy expressions (`pg_policies`), and function and view source (`pg_proc.prosrc`, `pg_get_viewdef`).
Keep secrets out of function bodies, views, policies and comments.

Operators: `apps/platform-api/scripts/harden-tenant-connect.ts` audits a cluster and, with
`--apply`, revokes any leftover `CONNECT` (project databases still open to `PUBLIC`, tenant roles
granted on a database that is not theirs, and any `CONNECT` granted to the cluster-wide `anon`,
`authenticated` or `service_role` roles, which every project's owner role is a member of). Platform
databases are closed to `PUBLIC` only when named with `--close-system=` (their owner and the roles in
`--keep=` keep `CONNECT`). Before and after applying it prints every database a tenant role can
really connect to (`has_database_privilege`, so a path through role membership shows up too), and
exits non-zero if any remains after `--apply`. The default is a dry run that changes nothing. A
retried project create that finds its database already there still revokes `CONNECT` from `PUBLIC`.

## Examples

Read with the anon key as a signed-in user (RLS applies):

```bash
curl -s https://api.basefyio.com/api/sql/execute \
  -H "apikey: $ANON_KEY" \
  -H "Authorization: Bearer $USER_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"'$PROJECT_ID'","query":"select id, title from todos where done = $1 order by created_at desc","params":[false],"limit":50}'
```

Administrative write from your server with the service key:

```bash
curl -s https://api.basefyio.com/api/sql/execute \
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \
  -d '{"projectId":"'$PROJECT_ID'","query":"update orders set status = $1 where id = $2","params":["shipped", 42]}'
```

With the SDK (`from()` compiles to SQL and posts it here; `sql()` sends your text):

```ts
const { data } = await bf.from('todos').select('id,title').eq('done', false).order('created_at', { ascending: false }).limit(50);
const { data: rows } = await bf.sql('select count(*)::int as n from todos where user_id = $1', [userId]);
```

## Dashboard workbench endpoints

These routes back the dashboard SQL editor and are available to signed-in dashboard sessions only (not to API keys).

| Route | What it does |
|---|---|
| `POST /sql/cancel` | cancels a running statement started with the same `runId` |
| `GET /sql/history` | your last 50 executed statements for the project |
| `GET /sql/saved`, `POST /sql/saved`, `PATCH /sql/saved/:id`, `DELETE /sql/saved/:id` | saved queries shared with the project team |

The Database page also reads `GET /projects/:id/database/schemas`, `enums`, `columns` and `roles` (read-only listings).

## Errors

| Status | When |
|---|---|
| 400 | validation (`projectId` not a uuid, `limit` out of range, unknown body property); a refused statement — the message names the pattern, e.g. `Forbidden SQL pattern: CREATE POLICY`; a Postgres error in your SQL (message is the database's) |
| 401 | missing or invalid key / token |
| 403 | the key belongs to another project; anon key on a statement it may not run |
| 404 | project not found or not active |
| 500 | the statement failed for a reason the server does not expose; check the SQL in the dashboard editor |

Source: `apps/platform-api/src/modules/sql/sql.controller.ts`, `sql.service.ts`,
`sql-guard.ts`, `dto/execute-sql.dto.ts`; SDK: `packages/sdk/src/modules/database.ts`.
