# MCP server

`POST /api/mcp` is basefyio's Model Context Protocol server (Streamable HTTP,
stateless, JSON responses). An AI agent connects with a platform API token
(`bf_pat_…`, see [API_TOKENS.md](api-tokens.md)); the token's scopes decide which
tools the agent is shown and what each call may do.

Source: `apps/platform-api/src/modules/mcp/` (`mcp-tools.ts` is the catalogue,
`mcp.service.ts` the checks, `mcp.controller.ts` the route).

## Request

```
POST /api/mcp
Authorization: Bearer bf_pat_…
Content-Type: application/json
Accept: application/json, text/event-stream
```

The body is one JSON-RPC message (`initialize`, `tools/list`, `tools/call`, …). No
session id is issued; every request stands alone. `GET /api/mcp` answers 405.

| Status | When |
|---|---|
| 200 | the message was handled; a denied tool call is a result with `isError: true` and the reason |
| 401 | no token, not a `bf_pat_` token (dashboard sessions are refused), or the token is revoked or expired; `WWW-Authenticate: Bearer` |
| 403 | the token holds no scope that unlocks any tool |
| 429 | more than 120 requests in a minute for this token (the global per-IP limit applies too) |

## Tools

| Tool | Scope | Service it calls |
|---|---|---|
| `list_teams` | `team:read` | `TeamsService.findAllForUser` (a team-restricted token sees its team only) |
| `list_projects` | `projects:read` | `ProjectsService.findAll`, per team |
| `get_project` | `projects:read` | `ProjectsService.findOne`, returned through an allowlist (no password, keys or tokens) |
| `list_tables` | `schema:read` | `ProjectDataService.listTables` |
| `describe_table` | `schema:read` | `ProjectDataService.getColumns` + `getForeignKeys` |
| `select_rows` | `data:read` | `ProjectDataService.getRows`, at most 200 rows a page |
| `insert_row` | `data:write` | `ProjectDataService.insertRow` + an activity entry |
| `update_rows` | `data:write` | `ProjectDataService.updateRow` + an activity entry |
| `delete_row` | `data:write` | `ProjectDataService.deleteRow` + an activity entry |
| `query_sql` | `sql:read` | `SqlService.execute` with `readOnly: true` |
| `run_sql` | `sql:run` | `SqlService.execute` as the database owner (the SQL editor path) |
| `search_docs` | `projects:read` | `DocsSearch` (`mcp-docs-search.ts`): the website's index at `<DOCS_URL>/api/docs-search`, kept 10 minutes and matched in process; the query is not sent out. At most 20 sections of 1,200 characters |
| `list_migrations` | `sql:read` | `SqlService.execute` with `readOnly: true` on `_bf_migrations`, at most 200 a page |
| `apply_migration` | `sql:run` | `SqlService.execute` as the database owner (below) + an activity entry |
| `rollback_migration` | `sql:run` | `SqlService.execute` as the database owner (below) + an activity entry |
| `list_buckets` | `storage:read` | `StorageService.listBuckets` |
| `list_objects` | `storage:read` | `StorageService.listObjects`, at most 1,000 entries |
| `create_bucket` | `storage:write` | `StorageService.createBucket` + an activity entry |
| `delete_bucket` | `storage:write` | `StorageService.deleteBucket` (bucket and every file in it) + an activity entry |
| `list_s3_keys` | `secrets:read` | `S3KeysService.info` + `list`: endpoint, region, bucket names, keys without secrets |
| `create_s3_key` | `secrets:write` | `S3KeysService.create`; the answer holds the secret, once |
| `revoke_s3_key` | `secrets:write` | `S3KeysService.revoke`; the MinIO user is deleted first |
| `list_db_roles` | `secrets:read` | `ProjectsService.listExtraRoles`: extra database roles, never a password |
| `create_db_role` | `secrets:write` | `ProjectsService.createExtraRole` (`label`, `name?`, `kind?`, `memberOf?`); the answer holds the password, once |
| `reset_db_role_password` | `secrets:write` | `ProjectsService.rotateExtraRolePassword`, generated password, in that answer only |
| `drop_db_role` | `secrets:write` | `ProjectsService.dropExtraRole`; what the role owns goes to the project owner first |
| `list_auth_users` | `auth:read` | `KeycloakAdminService.listUsers`, at most 100 a page |
| `get_project_logs` | `logs:read` | `ProjectActivityService.listForProject`, newest first; filters `q`, `kind`, `from`, `to`; `limit` at most 200; no metadata, detail cut to 500 characters |

### Migration tools

Source: `mcp-migration-tools.ts`. The record is the CLI's own table, `_bf_migrations (id, name, applied_at)` in the
project database, so `basefyio migration status` and the MCP tools agree.

- `apply_migration { name, sql, confirm? }` sends one script: create the table if missing, insert the record, then the
  caller's SQL. A multi-statement script is one implicit transaction, so the record and the change are kept together or
  not at all; a recorded name raises `migration <name> is already applied` before the SQL runs.
- `rollback_migration { name, sql, confirm: true }` deletes the record (raising when there is none) and runs the
  caller's reverse SQL the same way. The server does not store reverse SQL.
- `name` is a file name of letters, digits, `.`, `_` and `-` ending in `.sql`. `sql` is at most 200,000 characters and
  may be a CLI file: `-- up` / `-- down` lines select the section; a file with only the wrong section is refused.
- `BEGIN`, `COMMIT`, `ROLLBACK` and the like are refused (`findTransactionControl`), and every rule of the SQL route
  for the owner applies (`GRANT`, `COPY`, `CREATE EXTENSION`, …; see [sql-api.md](sql-api.md)).
- Without `confirm: true` a rollback is refused, and so is a migration with `DROP`, `ALTER … DROP`, `TRUNCATE`, a
  `DELETE` or `UPDATE` without `WHERE`, or a `DO` block. Nothing is sent to the database. It is a check against
  accidents, not a boundary: `run_sql` has the same scope and no such check.

### Functions tools

Source: `mcp-functions-tools.ts` (catalogue) and `mcp-functions-invoke.ts` (the call path). Every
tool calls the service behind the matching [Functions route](functions-api.md) with the token
owner's id and `via: 'token'`, so the four Functions gates (404 `Not found` while the server switch
or the kill flag is off; 403 while the project switch, a suspension or the plan says no), the team's
credentials permission for changes, the per-project deploy slot and the services' own audit rows
(`functions.*`, `function_secrets.*`, `actorRole = API_TOKEN`) apply unchanged. A tool may need more
than one scope; it is listed and callable only when the token holds all of them. The scopes are
those of the routes: `secrets:write` comes with every tool that puts code in place or makes it run
with the service key.

| Tool | Scopes | Service it calls |
|---|---|---|
| `list_functions` | `functions:read` | `EdgeFunctionsService.list` |
| `get_function` | `functions:read` | `EdgeFunctionsService.get` + `versions` (build log of the newest version up to 4,000 characters, older ones 500) |
| `deploy_function` | `functions:write` + `secrets:write` | file list → `packFunctionFiles` → gzip → `EdgeFunctionsService.deploy` (below) |
| `activate_function_version` | `functions:write` + `secrets:write` | `EdgeFunctionsService.activate`; the rollback path |
| `delete_function` | `functions:write` | `EdgeFunctionsService.remove` (schedules and every version purged) |
| `invoke_function` | `functions:write` (+ `secrets:read` for `key: "service"`) | `FunctionsGatewayService.handle`, in process (below) |
| `get_function_logs` | `functions:read` | `FunctionsInsightsService.logs`: `level[]`, `search`, `since`, `invocationId`, `limit` up to 200; lines cut at 2,000 characters |
| `get_function_metrics` | `functions:read` | `FunctionsInsightsService.metrics`, `range` 1h / 24h / 7d / 14d |
| `list_function_invocations` | `functions:read` | `FunctionsInsightsService.list` (up to 100, `status`, `before`), or `get` with `invocationId` (up to 200 log lines) |
| `list_function_secrets` | `functions:read` + `secrets:read` | `FunctionSecretsService.list`: names, digests, times |
| `set_function_secrets` | `functions:write` + `secrets:write` | `FunctionSecretsService.upsert` (`{ NAME: value }`); answers names and digests |
| `unset_function_secret` | `functions:write` + `secrets:write` | `FunctionSecretsService.remove` |
| `list_function_schedules` | `functions:read` | `FunctionSchedulesService.list` |
| `create_function_schedule` | `functions:write` + `secrets:write` | `FunctionSchedulesService.create` |
| `update_function_schedule` | `functions:write` + `secrets:write` | `FunctionSchedulesService.update` |
| `run_function_schedule` | `functions:write` + `secrets:write` | `FunctionSchedulesService.runNow` |
| `delete_function_schedule` | `functions:write` | `FunctionSchedulesService.remove` |
| `list_function_triggers` | `functions:read` | `FunctionTriggersService.list` |
| `add_function_trigger` | `functions:write` + `secrets:write` | `FunctionTriggersService.create` |
| `remove_function_trigger` | `functions:write` | `FunctionTriggersService.remove` |
| `list_function_events` | `functions:read` | `FunctionTriggersService.listEvents` (up to 100; event data over 2,000 characters becomes its size and a preview) |
| `retry_function_events` | `functions:write` + `secrets:write` | `FunctionTriggersService.retry`: one `eventId`, or `allDead: true` |

**Deploy from files.** `files` is a list of `{ path, content, encoding? }` (`utf8` by default,
`base64` for binary files): at most 200 files and 2 MB decoded in all (larger functions deploy with
the CLI). Each path goes through `normaliseEntryPath`, the archive validator's own path check, so an
absolute path, a drive letter, a `..` segment, a backslash, a NUL or a path given twice is refused
before anything is stored. The files are packed into the same plain tar the validator re-packs,
gzipped, and handed to `EdgeFunctionsService.deploy` after `assertCanDeploy` and inside
`acquireDeploySlot`, exactly like `POST .../functions/:slug/deploy`; the upload is then validated
again like any archive. Archive refusals answer with their code (`ARCHIVE_PATH`,
`ARCHIVE_NO_ENTRYPOINT`, `ARCHIVE_TOO_LARGE`, ...).

**Invoke.** The tool first runs `EdgeFunctionsService.get` (gates, membership, the function exists),
then builds a request to `/functions/v1/<slug>` with the project's anon key (default) or, with
`key: "service"`, its service key, which also needs `secrets:read` and the credentials permission.
`FunctionsGatewayService.handle` serves it as it serves an HTTP caller: key check, auth mode, quota,
per-project and pool caps, call history. The caller may add a sub-`path`, `query`, up to 20
`headers` (never `authorization`, `apikey`, `cookie`, `host`, `origin`, `x-project-id`,
`x-forwarded-*`, `x-bf-*`, hop-by-hop or proxy headers) and a body of at most 256 KB. The answer is
the status, a few response headers (`content-type`, `location`, `retry-after`,
`x-bf-invocation-id`, `x-bf-cold-start`, `sb-error-code`), `relayError` when the platform answered
instead of the function, and the first 32 KB of the body (`truncated` says when more came; the rest
is read and discarded). Any occurrence of the project's anon or service key in the answer is
replaced with `[redacted project key]`.

Nothing that returns a secret (database password, project keys, connection
strings) and nothing that deletes a project or rotates a project key is exposed, with
these exceptions, each under `secrets:write` and only in that one answer, exactly as the
dashboard does: `create_s3_key` returns the new S3 key's secret, and `create_db_role` and
`reset_db_role_password` return the extra role's password. The audit row stores neither the
arguments nor the answer, so the secret is not logged. Function secret values go in through
`set_function_secrets` and never come back out: every Functions tool answers with names and
digests only, and no Functions tool returns an object key, a signed URL or a source archive. S3 keys only work when the
server sets `S3_KEYS_ENABLED=true` (see [storage-api.md](storage-api.md#s3-access-keys)).

## How each call is checked

1. The token is verified on every HTTP request (`ApiTokensService.verify`): a revoked
   or expired token fails on its next request.
2. The per-request server registers only the tools whose scopes the token holds (all of
   them, for a tool that needs more than one), so `tools/list` shows nothing else and an
   unlisted tool cannot be called.
3. On the call itself the scopes are checked again.
4. A `teamId` argument must equal the token's team (when it is team-restricted) and
   name a team the owner belongs to. A `projectId` argument must name a project that
   is not deleted, whose team matches the token's team restriction, and whose team the
   owner belongs to. All three failures give the same answer, so project ids cannot be
   probed.
5. The service then runs with the owner's user id and repeats its own membership check.

The catalogue is validated when the module loads: a tool with no scope or an unknown
scope (its own or an extra one), a project or team reference under another argument name, or an optional
`projectId` stops the API from booting.

## HTTP answers

Answers are written by the MCP SDK's transport with `enableJsonResponse`: one `application/json` body with
`Content-Length`. The API's compression layer skips them, because MCP clients must send
`Accept: … text/event-stream` and such requests are never compressed. `mcp-http-framing.spec.ts` checks this on a raw
HTTP/1.1 socket.

`search_docs` reads `DOCS_URL` (default `https://docs.basefyio.com`). An installation without outbound access gets
"The docs search is not reachable right now" from that tool; the others are not affected.

## Read-only SQL

`query_sql` accepts exactly one `SELECT`, `WITH`, `VALUES`, `TABLE` or `EXPLAIN`
statement (`findNonReadStatement` in `sql-guard.ts`, after the usual
`findForbiddenSqlPattern`). It is sent over the extended query protocol, which carries
one statement only, inside `BEGIN READ ONLY` and is always rolled back, so Postgres
itself refuses a write hidden in a data-modifying CTE or a function.

## Audit and limits

Every tool call writes an `audit_logs` row: `action = mcp.<tool>`, `actorRole =
API_TOKEN`, `resourceId` = the project, and `metadata_json` with the token id, tool,
scope, project, outcome (`ok`, `denied`, `error`) and status. Arguments are never
recorded and tokens are never logged. Answers longer than 100,000 characters are cut
and say so.
