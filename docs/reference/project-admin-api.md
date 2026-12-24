# Project administration API

The routes the dashboard and the CLI use to run a project: create and delete it, read its
connection details, manage tables and database objects, edit row-level security policies,
import data, take and restore backups, recover to a point in time and create preview branches.
Your application's own data traffic belongs on the data API ([rest-api.md](./rest-api.md),
[sql-api.md](./sql-api.md)); these routes act with the project owner's rights.

## Authentication

| Tier | Credential |
|---|---|
| `service` | the project's **service key** in the `apikey` header, or a dashboard session. The anon key is refused with 403. |
| `session` | a dashboard session (`Authorization: Bearer <Keycloak JWT>`) only. Keys are refused with 401; an API token is refused with 403 `API tokens are not accepted on this route; it needs a dashboard session.` |
| `session · token` | a dashboard session or an [API token](api-tokens.md) (`bf_pat_…`) holding the scope named in the row. |
| `root` | a dashboard session of a platform operator (user role `ROOT`); every other account gets 403. |

Every project-scoped route also checks that the signed-in person is a member of the project's
team (403 `Not a member of this team`, or 404 `Project not found` where the service prefers not
to confirm the project exists). A few routes need more than membership; the *Who* notes below
say which.

The `service`-tier routes in [Tables, rows and foreign keys](#tables-rows-and-foreign-keys) and
`GET connect` run on a connection as the project's database **owner**: row-level security does
not apply to them. That is why the anon key can never reach them.

## Project lifecycle

| Method | Path | Tier | Purpose |
|---|---|---|---|
| POST | `/api/projects` | session · token `projects:write` | create a project — `{ name, teamId, description?, databaseType?, dbPassword?, computeTier?, region?, dataAccess?, starter?, async? }`; `?async=1` or `async: true` answers 202 while the setup runs, see [Async create](#async-create) |
| GET | `/api/projects/:id/provisioning` | session · token `projects:read` | the setup's `status`, `steps` and `error` (async create) |
| POST | `/api/projects/:id/provisioning/retry` | session · token `projects:write` | set a `FAILED` project up again (202) |
| GET | `/api/projects/compute-options` | session · token `projects:read` | `?teamId=` — the compute sizes the team may choose, each with `available` and the `reason` it is not |
| GET | `/api/projects/:id/resources` | session only | region, compute, and database and file storage against the plan's limits; see [Pricing and limits](pricing-and-limits.md) |
| GET | `/api/projects` | session · token `projects:read` | `?teamId=` — the team's active projects |
| GET | `/api/projects/all` | session · token `projects:read` | active projects of every team the caller belongs to, one request; each row carries `teamId` and `teamName`. `?sizes=0` (also on `/api/projects?teamId=`) leaves out `projectSizeBytes`, which is measured per database and slow on large accounts |
| GET | `/api/projects/deleted` | session · token `projects:read` | `?teamId=` — projects in the trash |
| GET | `/api/projects/deactivated` | session · token `projects:read` | `?teamId=` — deactivated projects |
| GET | `/api/projects/:id` | session · token `projects:read` | one project — no credentials, see [The project object](#the-project-object) |
| PATCH | `/api/projects/:id` | session · token `projects:write` | `{ name?, description?, folderId?, tags? }` |
| GET | `/api/projects/:id/activity` | session · token `logs:read` | `?page=&limit=` — the project's activity log (limit 1–500, default 50). `title` and `detail` are English; `titleCode` and `detailCode` (`{ code, params }`) name the same text for an interface in another language and are left out when the text is not one of ours. Also answers for a project in the trash, to its team members, until the retention purge removes it |
| PATCH | `/api/projects/:id/max-rows` | session · token `settings:write` | `{ maxRowsPerTable }` — page-size ceiling of the dashboard data grid |
| POST | `/api/projects/:id/move-to-team` | session | `{ teamId }` — move the project to another team (an API token is refused) |
| POST | `/api/projects/:id/deactivate` | session · token `projects:write` | freeze the project without deleting data |
| POST | `/api/projects/:id/reactivate` | session · token `projects:write` | bring a deactivated project back |
| DELETE | `/api/projects/:id` | session · token `projects:write` | move the project to the trash — optional body `{ reasonCode?, reasonLabel?, details? }` |
| POST | `/api/projects/:id/restore` | session · token `projects:write` | take a project out of the trash |
| DELETE | `/api/projects/:id/permanent` | session · token `projects:write` | permanently delete a project that is in the trash |
| GET | `/api/projects/deletion-reasons` | root | `?limit=` — recent deletion events (at most 500): `kind` (`trashed`, `restored`, `permanent`), project name without the trash suffix, team, actor, reason. Permanently deleted projects stay listed. `reasonCode: null` means no reason was chosen; `none` means "None of the above" (rows written before deletion records existed, #190, used `none` for both) |

### Create

```
POST /api/projects
{
  "name": "orders",
  "teamId": "<team id>",
  "description": "…",
  "databaseType": "RELATIONAL",
  "dbPassword": "…",
  "computeTier": "shared",
  "dataAccess": { "dataApi": true, "autoGrantNewTables": false, "rlsOnNewTables": true }
}
```

`name` must not be blank and must be unique within the team (400 `A project with this name
already exists in this team`); keep it to 64 characters, as the dashboard does.
`databaseType` is `RELATIONAL` (default) or `NOSQL`. Creating a
project provisions its PostgreSQL database and database user, its identity realm, the
row-level-security roles, the default extensions and the read-only companion role (see
[Connection and credentials](#connection-and-credentials); an operator can switch the last two off
with `PROVISION_DEFAULT_EXTENSIONS` and `PROVISION_READONLY_ROLE`). A `NOSQL` project also gets its
document-store tenant. The plan's project quota is enforced. The response is the new project
record, including its `anonKey` and — this once — the generated `dbPassword` and the
`serviceKey`. No later response returns them; see [Credentials](#credentials).

Every field after `databaseType` is optional; leaving them out creates the project exactly as
before.

The database side (database, owner role, row-level-security roles, extensions, read-only role)
and the identity realm are created side by side. If either fails, the create waits for the
other, removes the realm, the database, the owner role and the read-only role, and answers with
the same error as before; nothing is left behind.

Each create writes one log line per provisioning step and a summary line
(`project-create timings: … total=<ms>`) on the API, so operators can see where the time goes.

| Field | Values | Default | Meaning |
|---|---|---|---|
| `dbPassword` | 12–128 characters, no spaces, with upper and lower case, a number and a special character | generated | the database password; empty or omitted means the server generates one |
| `computeTier` | `shared`, `micro`, `small`, `medium`, `large`, `xl` | `shared` | `shared` runs on the shared PostgreSQL server. A dedicated size reserves CPU and memory (Micro 0.25 vCPU / 0.5 GB … XL 4 vCPU / 8 GB) and is accepted only when the region has a host for dedicated databases and the team's plan includes one; otherwise 400 `Dedicated compute is not available yet. Create the project with Shared compute.` (checked first) or `Dedicated compute is not available on the <plan> plan`. Only an explicit dedicated size gets a dedicated database: `shared` never does, on any plan. If an accepted size cannot be set up, the create answers 503 with `code: "dedicated_compute_failed"`, nothing is created or charged, and the project is never placed on the shared server instead |
| `region` | `eu-central` | `eu-central` | where the data lives (one region today) |
| `dataAccess.dataApi` | boolean | `true` | `false`: the REST data API (`/api/rest/v1/…`) answers 403 `The Data API is disabled for this project` for every key; the dashboard, the SQL editor, auth and storage keep working |
| `dataAccess.autoGrantNewTables` | boolean | `true` | `false`: new `public` tables and sequences are not granted to `anon` and `authenticated`; grant access table by table. `service_role` is always granted |
| `dataAccess.rlsOnNewTables` | boolean | `false` | `true`: an event trigger enables row-level security on every new `public` table |
| `starter` | `CRM`, `Inventory`, `ERP`, `Marketplace`, `SaaS`, `CMS`, `AI`, `Analytics`, `Files`, `General` | none | relational projects only: create that starter's tables in `public` as the project owner, so the data access settings above apply to them. Each table has `id uuid`, `owner_id text` (defaults to `auth.uid()`) and `created_at`, plus its own columns and foreign keys. A failure does not stop the project; the activity feed says so |

### Async create

Creating a project takes from a few seconds to over a minute on a busy platform. A client that
would rather not hold the request open asks for async mode with `POST /api/projects?async=1` or
`"async": true` in the body. Without it the create behaves exactly as before: it answers 201 with
the ready project, the generated `dbPassword` and the `serviceKey`.

In async mode the name, team membership, permission, plan quota, compute size, password and the
identity service are checked first (the same 4xx answers as above), the project row is saved
with `status: "PROVISIONING"` and the call answers **202**:

```
{
  "id": "…", "name": "orders", "slug": "orders_x1", "teamId": "…",
  "status": "PROVISIONING", "existing": false,
  "provisioning": { "status": "PROVISIONING", "startedAt": "…", "finishedAt": null, "error": null,
    "steps": [ { "key": "database", "label": "Database", "state": "running" },
               { "key": "authentication", "label": "Authentication", "state": "pending" },
               { "key": "api", "label": "API", "state": "pending" } ] },
  "statusUrl": "/api/projects/<id>/provisioning"
}
```

Poll `GET /api/projects/:id/provisioning` (or `GET /api/projects/:id`, which carries the same
`provisioning` object while the project is being set up) every few seconds. Step states are
`pending`, `running`, `done` and `failed`. The project ends:

- `ACTIVE`: ready. The 202 carries no key or password; read them from
  `POST /api/projects/:id/secrets/reveal`.
- `FAILED`: `provisioning.error` says why. Everything created for the project (database, roles,
  identity realm) was removed. `POST /api/projects/:id/provisioning/retry` sets it up again under
  the same name; `DELETE /api/projects/:id` removes it at once (no trash).

A setup that has not finished after 10 minutes is marked `FAILED` with
`Setup did not finish within 10 minutes. Everything created for it was removed. Retry or delete
the project.`

A `PROVISIONING` project counts toward the plan's project limit; a `FAILED` one does not. Monthly active users are not measured for either until the project is `ACTIVE`.
Repeating the same create (same name, same user) while the first is still being set up answers
202 with that project and `"existing": true` instead of creating a second one. While a project
is `PROVISIONING` or `FAILED`, its other routes answer **409** with `code: "PROJECT_PROVISIONING"`
or `"PROJECT_PROVISIONING_FAILED"`; `DELETE` of a `PROVISIONING` project answers 409 too. Its API
keys are not valid until it is `ACTIVE`.

In the dashboard, a project that is being set up opens on a "Setting up your project" page that
lists the three steps and refreshes every 2 seconds; it switches to the normal project view when
the project is `ACTIVE`, and shows the reason with **Retry setup** and **Delete project** when it
is `FAILED`. The New project dialog asks for async mode and opens that page as soon as the
project is accepted; the projects list marks such projects **Provisioning** or **Setup failed**.

Dedicated compute sizes are always created synchronously: a request for async mode with a
dedicated `computeTier` answers 201 with the ready project. While async mode is switched off on
the server (`PROJECT_ASYNC_CREATE`), every async request is also answered that way, so a client
must accept both 201 and 202.

`dataAccess`, when sent, carries all three fields. `GET /api/projects/compute-options?teamId=`
answers `{ region, planAllowsDedicated, dedicatedAvailable, tiers: [{ id, label, vcpu, memoryGb,
available, reason }] }`, the same rule the create call enforces. `reason` is `Coming soon` while no
host can run a dedicated database (every plan), else `Pro and above` on a plan without one, else null.

### The project object

`GET /api/projects/:id` answers the project's settings: `id`, `name`, `slug`, `description`,
`status`, `teamId`, `databaseType`, `dbName`, `dbHost`, `dbPort` (the pooler endpoint),
`dbUser`, `keycloakRealm`, `anonKey` (public), the data access and region settings, `folder`,
`tags`, `previewBranch`, `github`, `vercel`, `lastImportAt`, `createdAt` and `updatedAt`.
`status` is `ACTIVE`, `PAUSED`, `DEACTIVATED`, `PROVISIONING` or `FAILED` (async create, see
[Async create](#async-create)); for the last two `provisioning` carries the setup's steps and
`anonKey` is null, otherwise `provisioning` is null.
It never carries a credential: `dbPassword`, `serviceKey`, `dbReadonlyPassword` and the
integration tokens are left out for every caller, the team owner included. `GET /api/projects`,
`PATCH /api/projects/:id`, the realtime events and the MCP `get_project` tool leave them out too.
A client that read `dbPassword` or `serviceKey` from this response reads them from
`POST /api/projects/:id/secrets/reveal` instead.

### Data access

`PATCH /api/projects/:id/data-access` (session · token `settings:write`, team owners and admins)
takes any of `{ dataApi, autoGrantNewTables, rlsOnNewTables }` and answers the three settings.
Changing the last two applies the default privileges or the event trigger to the project database
first; tables that already exist keep the grants and the RLS state they have. Projects created
before these settings existed have `dataApi` and `autoGrantNewTables` on and `rlsOnNewTables` off.

`GET /api/projects/data-access-defaults` (token `projects:read`) answers
`{ dataApi, autoGrantNewTables, rlsOnNewTables, safeDefaults }`: what a new project starts with on
this deployment. With the deployment switch `SAFE_DATA_ACCESS_DEFAULTS` on (see
[configuration.md](configuration.md)) that is RLS on new tables and no automatic grants; a create
request may still choose otherwise.

`POST /api/projects/:id/data-access/tighten` (session · token `settings:write`, team owners and
admins, relational projects) is the explicit opt-in for an existing project: it revokes `TRUNCATE`,
`REFERENCES` and `TRIGGER` from `anon` and `authenticated` on every `public` table and in the
default privileges for new tables. `TRUNCATE` is not subject to row-level security, so a role holding
it can empty a table whatever its policies say. `SELECT`, `INSERT`, `UPDATE` and `DELETE` are kept,
so the data API keeps working. Idempotent; answers `{ tightened: true }`. Settings → Data access has
a **Tighten table grants** button for it.

Turning the Data API off also closes the row data of realtime: `GET /api/realtime/v1/stream` with a
`table:` or `collection:` channel, or with no `channels` (every table), answers 403 with code
`DATA_API_DISABLED`, for every key including the service key, as the REST routes do. A stream
whose channels are all `broadcast:` channels carries no row data and stays allowed, as does
`POST /api/realtime/v1/broadcast`. Streams opened before the switch keep running until they
reconnect.

### REST value formats

`GET /api/projects/:id/rest-value-formats` (session only, any team member) answers
`{ postgrestTypes: false }`. `PATCH` with `{ "postgrestTypes": true }` (session only, team owners and
admins; anything but a boolean is 400) makes the REST API return `numeric` as a JSON number and
`date` / `timestamp` / `timestamptz` as PostgREST writes them (see the REST API reference, Value
formats). Off by default; stored as `restPostgrestTypes` in the project's `modules`.

### CSV formula protection

`GET /api/projects/:id/rest-csv` (session only, any team member) answers `{ formulaGuard: false }`.
`PATCH` with `{ "formulaGuard": true }` (session only, team owners and admins; anything but a boolean
is 400) makes the REST API's `Accept: text/csv` answers prefix text values a spreadsheet would run as
a formula with `'` (see the REST API reference, CSV). Off by default; stored as `restCsvFormulaGuard`
in the project's `modules`.

### Exposed REST schemas

`GET /api/projects/:id/rest-schemas` (session only, any team member) answers
`{ schemas: ["public", ...], exposedSchemas: [...] }`. `PATCH /api/projects/:id/rest-schemas`
(session only, team owners and admins) takes `{ exposedSchemas: ["r6s"] }`, replaces the list and
answers the same shape. Platform API tokens get 403 on both: widening what the project keys can
reach needs a dashboard session.

- `public` is always served and is not stored; an empty list means `public` only, which is what
  every project has until this is set.
- At most 10 schemas. Names are plain identifiers (letters, digits, `_`, at most 63 characters);
  duplicates are dropped. System and platform schemas (`pg_*`, `information_schema`, `auth`,
  `storage`, `realtime`, `extensions`, `nosql`, `_*`, `supabase_*`, `basefyio*`, …) answer 400.
- Nothing is granted in the database. Grant `USAGE` on the schema and the table privileges the
  API roles need yourself; RLS applies. See the REST reference, *Exposed schemas*.

### Trash, deactivation and permanent deletion

- `DELETE /api/projects/:id` renames the database and its user and disables the realm; nothing is
  erased. The project stays in the trash for 24 hours, then an hourly job removes it for good.
  About six hours before that, whoever created the project and the organization's owners get one
  bell notification and one e-mail with a link to the trash.
  Its preview branches go to the trash with it. Answer: `{ "message": "Project deleted" }`.
- `POST /api/projects/:id/restore` undoes that while the project is still in the trash. 403 when a
  live project in the team already uses the original name.
- `DELETE /api/projects/:id/permanent` starts the teardown of a trashed project in the background
  and answers at once with `{ "message": "Project deletion started", "status": "deleting" }`.
- `POST /api/projects/:id/deactivate` disables sign-in and data access but keeps every byte; a
  deactivated project does not count against the plan's project quota and is never purged. The
  next request that carries one of its keys, or opens one of its public files or a valid signed
  URL, activates it again when the plan has a free slot (see [errors.md](./errors.md)).
  `reactivate` checks the quota again and answers `402` (`Reactivating "<name>" would exceed your
  plan's project limit…`) without changing anything when the organization is full. A project the
  idle sweep put to sleep keeps its slot, and waking it is never refused.

*Who:* deleting and deactivating need the team owner or the project's creator; restoring and
permanent deletion also accept a team admin. Moving a project needs the owner of the source team
and membership in the target team.

### Row limit

`PATCH /api/projects/:id/max-rows` accepts `1000`, `10000` or `100000`; the plan sets the ceiling
(pro 10 000; enterprise, and the retired business plan, 100 000; every other plan 1 000) and a higher value is 403. Answer:
`{ maxRowsPerTable, planCeiling }`. It caps how many rows `GET …/tables/:tableName/rows` returns
per page; it does not limit how many rows a table can hold.

## Connection and credentials

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:projectId/connect` | service | connection details with every password and the service key masked, read-only role, extra roles and pooler limit |
| POST | `/api/projects/:id/secrets/reveal` | session | the credentials in clear: database passwords, the URIs that carry them, the service key while unused |
| PATCH | `/api/projects/:id/db-password` | session · token `secrets:write` | `{ password? }` — rotate the owner password (random when omitted) |
| POST | `/api/projects/:id/db-readonly-role` | session · token `secrets:write` | create the read-only companion role, or repair its grants |
| PATCH | `/api/projects/:id/db-readonly-password` | session · token `secrets:write` | `{ password? }` — rotate the read-only role's password |
| DELETE | `/api/projects/:id/db-readonly-role` | session · token `secrets:write` | remove the read-only role |
| GET | `/api/projects/:id/db-role-prefix` | session · token `secrets:read` | `{ prefix, locked }` — the prefix of named roles, and whether a role already uses it |
| PUT | `/api/projects/:id/db-role-prefix` | session · token `secrets:write` | `{ prefix }` — choose the prefix of named roles (see Role prefix) |
| GET | `/api/projects/:id/db-extra-roles` | session · token `secrets:read` | the project's extra database roles with their memberships and limits, never their passwords |
| POST | `/api/projects/:id/db-extra-roles` | session · token `secrets:write` | `{ label, name?, kind?, memberOf?, settings? }` — create an extra LOGIN role, or a NOLOGIN group role with `kind: "group"`; `name` makes it `<prefix>_<name>` (see Extra database roles) |
| PATCH | `/api/projects/:id/db-extra-roles/:roleId` | session · token `secrets:write` | `{ memberOf?, settings? }` — change its memberships or limits |
| PATCH | `/api/projects/:id/db-extra-roles/:roleId/password` | session · token `secrets:write` | `{ password? }` — rotate its password |
| DELETE | `/api/projects/:id/db-extra-roles/:roleId` | session · token `secrets:write` | remove the role |
| PATCH | `/api/projects/:id/db-connection-limit` | session · token `settings:write` | `{ maxDbConnections: number \| null }` — pooled connections allowed to this database |

*Who:* every database role route needs the team permission **reset database password** (team owners
always have it); others get 403 `Your role does not have the "canResetDbPassword" permission in
this team`. The reveal route needs a team owner or admin, or a role with that permission; see
[Credentials](#credentials).

### `GET connect`

```json
{
  "uri": "postgresql://<user>:[YOUR-PASSWORD]@<direct host>:<direct port>/<database>",
  "poolerUri": "postgresql://<user>:[YOUR-PASSWORD]@<pooler host>:6432/<database>",
  "host": "<pooler host>", "port": 5432, "database": "…", "user": "…", "password": null,
  "poolerHost": "<pooler host>", "poolerPort": 6432,
  "restUrl": "https://api.example.com/api/rest/v1",
  "publicBaseUrl": "https://api.example.com",
  "keycloakRealm": "…", "keycloakUrl": "https://auth.example.com",
  "anonKey": "…", "serviceKey": null,
  "readonly": { "user": "kb_user_…_readonly", "password": null, "uri": "…", "poolerUri": "…" },
  "extraRoles": [{ "id": "…", "label": "…", "user": "…", "password": null, "memberOf": "none", "uri": "…", "poolerUri": "…", "directUri": null, "verifiedPoolerUri": null, "createdAt": "…" }],
  "directUri": null,
  "verifiedPoolerUri": null,
  "databaseTls": {
    "enabled": true, "host": "<project id>.db.example.com", "certificateReady": true, "rootCertFile": "basefyio-ca.crt",
    "direct": { "available": false, "port": 5432 }, "verifiedPooler": { "available": false, "port": 6432 }
  },
  "secretsMasked": true,
  "canResetDbPassword": true,
  "canRevealSecrets": true,
  "pooler": { "effective": 20, "source": "plan", "planCeiling": 100 }
}
```

The shape is the one this route always had, with every credential masked: each `password` and
`serviceKey` is `null` and each URI carries `[YOUR-PASSWORD]`. `readonly` is `null` until the
companion role exists. `pooler.source` is `project`, `plan`, `platform` or `none` and says where
`effective` comes from. `canResetDbPassword` and `canRevealSecrets` are only `true` for a dashboard
session that holds the permission. The pooler endpoint is PgBouncer and requires TLS: add
`sslmode=require` to the URI, because a plaintext connection is refused.

`databaseTls`, `directUri` and `verifiedPoolerUri` (and the same two URIs on `readonly` and each
extra role) describe the project's own database host, `<project id>.<DB_TLS_HOST_SUFFIX>`, which
carries a certificate from the project's own CA. `uri` and `poolerUri` never change because of it,
and neither does what is pushed to Vercel or Buildfyio. A verified URI ends in
`?sslmode=verify-full&sslrootcert=basefyio-ca.crt` (download the file from
`GET /api/public/projects/:id/database-ca.crt`). Each is `null` until its path is live:
`directUri` (unpooled, port 5432) once the operator sets `DB_TLS_DIRECT_LIVE`, `verifiedPoolerUri`
(pooled) once `DB_TLS_POOLER_SNI_LIVE` is set, and both only after the project's certificate exists
(`certificateReady`). A project on a dedicated database never gets either. With `DB_TLS_HOST_SUFFIX` unset, `databaseTls.enabled` is `false` and
`host` is `null`. A direct connection that uses `channel_binding=require` fails; see
[Database TLS](#database-tls).

The project read (`GET /api/projects/:id`) carries `dbTlsNoticeAt`: a timestamp while the
project is marked as still connecting without TLS (the dashboard then shows a notice on every
project page), otherwise `null`. The platform clears it within about five minutes of seeing a
TLS connection from the project's database user on the pooler.

### Credentials

`POST /api/projects/:id/secrets/reveal` (dashboard session only; an API token or a project key
is refused) returns the values `GET connect` masks:

```json
{
  "password": "…",
  "uri": "postgresql://<user>:<password>@<direct host>:<direct port>/<database>",
  "poolerUri": "postgresql://<user>:<password>@<pooler host>:6432/<database>",
  "serviceKey": "bf_service_…",
  "serviceKeyRevealable": true,
  "directUri": null,
  "verifiedPoolerUri": null,
  "readonly": { "user": "…", "password": "…", "uri": "…", "poolerUri": "…", "directUri": null, "verifiedPoolerUri": null },
  "extraRoles": [{ "id": "…", "user": "…", "password": "…", "uri": "…", "poolerUri": "…", "directUri": null, "verifiedPoolerUri": null }]
}
```

- *Who:* team owners and admins, and any role holding the **reset database password**
  permission. Other members get 403 and work with the masked details.
- Every call writes a `project.secrets_revealed` entry to the project's activity log
  (`GET /api/projects/:id/activity`) naming the person and the fields revealed, never the
  values. When the entry cannot be written the call fails and nothing is revealed.
- The answer carries `Cache-Control: no-store`.
- `serviceKey` follows the [API keys](#api-keys) rule: it is returned only while no application
  has used the key (`serviceKeyRevealable: true`); afterwards it is `null`. Rotate it or create a
  secret key instead.

### Passwords

A supplied password must be at least 8 characters with a lowercase and an uppercase letter, a
digit and a special character, and no spaces (400 naming the rule otherwise). Both rotation routes
answer `{ "password": "…" }`; existing connections keep working until they reconnect.

### Read-only role

`POST …/db-readonly-role` creates `<dbUser>_readonly` — a login that can `SELECT` every table and
sequence in the database, including rows protected by row-level security, and can write nothing.
Calling it again repairs the grants and keeps the current password. Answer:
`{ user, password, warnings }`. `DELETE` answers `{ message, warnings }`; rotating or removing a role
that does not exist is 400.

### Extra database roles

Up to ten LOGIN roles per project for applications that connect with their own credentials, named
`kb_xr_<hex>` (or `<prefix>_<name>`, see Role prefix) and labelled for the dashboard. The attributes
are fixed: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`. A role is granted
`CONNECT` on the project's own database only. A guide with connection and migration examples:
[guides/extra-database-roles.md](../guides/extra-database-roles.md).

- `memberOf`: `"none"`, one of `anon`, `authenticated`, `service_role`, a comma list, or an array such
  as `["anon", "authenticated"]`. Every membership is `INHERIT FALSE, SET TRUE`: the role has none of
  their rights until the session runs `SET [LOCAL] ROLE anon` (or `authenticated`) itself.
- `settings`: run-time limits set on the role, in milliseconds or as `"30s"`, `"5min"`, `"1h"`
  (0 = no limit, at most 24 h): `statementTimeout`, `idleInTransactionSessionTimeout`, `lockTimeout`.
  They are part of the role and are re-applied every time it is repaired; in `PATCH`, `null` removes
  one. Other names are refused with 400.
- The role logs in directly or through the pooler (port 6432) with its own password; the pooler
  configuration is regenerated when a role is created, changed, rotated or removed.

Answer of `GET`, `POST` and `PATCH`: `{ id, label, kind, roleName, password, memberOf, memberships,
settings, createdAt }` — `roleName` the real Postgres name, `memberOf` as stored (`"anon,authenticated"`),
`memberships` as a list, `settings` in ms. `password` is set only in the `POST` answer of a login role
(store it then); `GET` and `PATCH` answer `null`, and a group always has `null`. The credentials reveal
(`POST …/secrets/reveal`, dashboard session) returns stored passwords; rotation returns a new one.

Every create, change, rotation and removal writes an entry to the project's activity log
(`GET /api/projects/:id/activity`) with the person, the role name and the action
(`metadata.event`: `db_role.created`, `db_role.updated`, `db_role.password_rotated`, `db_role.dropped`;
`db_role.prefix_set` for the prefix), never the password. When a project is deleted for good, its extra
roles are removed with it; what they own is handed to the project owner first.

#### Role prefix

`PUT …/db-role-prefix { prefix }` gives the project readable role names. Roles created afterwards with
a `name` are called `<prefix>_<name>` (`myapp_app`, `myapp_owner`); roles created without a `name` keep
the generated `kb_xr_` / `kb_xg_` names. Answer: `{ prefix, locked }`.

- `prefix`: 3–20 characters, `^[a-z][a-z0-9]{2,19}$`, lower case only. Refused with 400: `anon`,
  `authenticated`, `service_role`, `kolaybase`, `postgres`, `pg`, and anything starting with `pg_`, `kb_`,
  `kolaybase`, `supabase` or `basefyio`.
- 409 when another project uses the prefix, or when a database role named `<prefix>` or starting with
  `<prefix>_` exists on the server and is not one of this project's roles.
- The prefix can change until the first role uses it; afterwards a different value is 409 and the same
  value is accepted again unchanged.
- `name` in `POST`: `^[a-z][a-z0-9_]{1,30}$`, the whole name at most 63 bytes. `name` without a prefix is
  400 (set the prefix first). A name that already exists as a database role is 409 and nothing is
  created: the role is made in one transaction.
- A named login role can only join this project's group roles (`memberOf: ["myapp_owner"]`); it is never
  a member of `anon`, `authenticated`, `service_role`, the owner role or another project's role. Roles
  with generated names keep the memberships described above.
- Limits: ten login roles and ten group roles per project (400 beyond).

#### Group roles

`POST … { label, kind: "group" }` creates a NOLOGIN role `kb_xg_<hex>` for the project (up to ten):
never a superuser, never `BYPASSRLS`, a member of nothing, with no password. Use it to own
`SECURITY DEFINER` functions and to receive grants, so a function can read a `FORCE ROW LEVEL
SECURITY` table through a policy written for the group, without the owner's or `service_role`'s rights.

- The project owner is a member `WITH INHERIT FALSE, SET TRUE`: it can `ALTER FUNCTION … OWNER TO
  kb_xg_…`, `GRANT … TO kb_xg_…` and `SET ROLE kb_xg_…`, but does not use the group's rights by
  accident.
- A login role lists the group in `memberOf` (`["authenticated", "kb_xg_…"]`). Group memberships
  inherit, like ordinary Postgres groups; built-in roles still need `SET ROLE`.
- Postgres lets a role own a function only in a schema where it may create objects, and the
  project owner cannot grant that on `public`. Keep definer functions in a schema the owner
  creates, and grant what they need before handing them over (`kb_xg_GROUP` stands for your
  group's `roleName`):

  ```sql
  CREATE SCHEMA app_private;
  GRANT USAGE ON SCHEMA app_private TO authenticated, kb_xg_GROUP;
  CREATE FUNCTION app_private.is_member(org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
    AS $$ SELECT EXISTS (SELECT 1 FROM org_members WHERE org_id = org AND user_id = auth.uid()) $$;
  REVOKE EXECUTE ON FUNCTION app_private.is_member(uuid) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION app_private.is_member(uuid) TO authenticated;
  GRANT SELECT ON org_members TO kb_xg_GROUP;
  CREATE POLICY group_reads ON org_members FOR SELECT TO kb_xg_GROUP USING (true);
  GRANT CREATE ON SCHEMA app_private TO kb_xg_GROUP;
  ALTER FUNCTION app_private.is_member(uuid) OWNER TO kb_xg_GROUP;
  REVOKE CREATE ON SCHEMA app_private FROM kb_xg_GROUP;
  ```

  After the hand-over, change the function's grants as the group (`SET ROLE kb_xg_…`).
- `PATCH` and password rotation do not apply to a group (400). `DELETE` hands everything the group
  owns back to the project owner first, revokes its grants, and removes it from the login roles
  that listed it; nothing the project created is deleted. Removing a login role also hands what it
  owns to the project owner first.

### Pooler connection limit

`maxDbConnections` is a whole number from 1 to the plan's ceiling (403 above it) or `null` to fall
back to the plan or platform default. Answer: `{ maxDbConnections, planCeiling, effective, source }`.
The pooler configuration is regenerated right away.

## API keys

These routes take a dashboard session or an [API token](api-tokens.md): `GET` needs
`secrets:read`, every `POST` and `DELETE` (revealing the service key included) needs `secrets:write`.

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/api/projects/:projectId/api-keys` | team member | anon key; service key masked, with `revealable` and `lastUsedAt`; secret keys (name, hint, created, last used); `canManage` |
| POST | `/api/projects/:projectId/api-keys/service/reveal` | owner, admin or the credentials permission; session only (no platform token); recorded in the activity log | the full service key, only until an application first uses it (then 409) |
| POST | `/api/projects/:projectId/api-keys/service/rotate` | credentials permission | a new service key, returned once; the old one is refused from the next request |
| POST | `/api/projects/:projectId/api-keys/anon/rotate` | credentials permission | a new anon key; the old one is refused from the next request — every app shipping it needs the new one |
| POST | `/api/projects/:projectId/api-keys/secret` | credentials permission | `{ name }` → `{ id, name, key, hint }`; the key is returned only here, only its SHA-256 is stored (at most 20 active) |
| DELETE | `/api/projects/:projectId/api-keys/secret/:keyId` | credentials permission | revoke; refused from the next request |

Secret keys (`bf_secret_…`) have the service key's rights and, like it, are accepted only in the `apikey` header. "Credentials permission" is the team role's `canResetDbPassword` (owners always have it).

## Tables, rows and foreign keys

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:projectId/tables` | service | tables with `name`, `schema`, `rowCount` |
| POST | `/api/projects/:projectId/tables` | service | create a table — `{ name, columns: [{ name, type, nullable, isPrimary, isUnique?, defaultValue? }] }` |
| PATCH | `/api/projects/:projectId/tables/:tableName` | service | rename a table — `{ name }` (400 when the name is taken or longer than 63 characters) |
| DELETE | `/api/projects/:projectId/tables/:tableName` | service | drop a table |
| GET | `/api/projects/:projectId/tables/:tableName/columns` | service | `?schema=` — column definitions (`name`, `type`, `nullable`, `defaultValue`, `isPrimary`, `isUnique`) |
| POST | `/api/projects/:projectId/tables/:tableName/columns` | service | add a column — `{ name, type, nullable, defaultValue?, isUnique? }` |
| PUT | `/api/projects/:projectId/tables/:tableName/columns/:columnName` | service | alter a column — `{ name?, type?, nullable?, defaultValue?, isUnique? }` |
| DELETE | `/api/projects/:projectId/tables/:tableName/columns/:columnName` | service | drop a column |
| GET | `/api/projects/:projectId/tables/:tableName/rows` | service | `?page=&limit=&schema=&search=&orderBy=&orderDir=` — a page of rows |
| POST | `/api/projects/:projectId/tables/:tableName/rows` | service | insert one row — the body is the row |
| PUT | `/api/projects/:projectId/tables/:tableName/rows` | service | `{ pkWhere, data, expected? }` — update the row matching the primary-key values; with `expected` (column to the value last seen) the update is refused with `409` if one of those columns changed meanwhile |
| DELETE | `/api/projects/:projectId/tables/:tableName/rows` | service | `{ pkWhere }` — delete the matching row |
| POST | `/api/projects/:projectId/tables/:tableName/deduplicate-rows` | service | `{ keyColumns, preview? }` — delete rows that repeat the key, keeping one |
| GET | `/api/projects/:projectId/tables/:tableName/foreign-keys` | service | foreign keys of a table |
| POST | `/api/projects/:projectId/tables/:tableName/foreign-keys` | service | `{ columnName, foreignTableName, foreignColumnName }` |
| DELETE | `/api/projects/:projectId/tables/:tableName/foreign-keys/:constraintName` | service | drop a foreign key |

`GET …/rows` returns

```json
{ "rows": [ … ], "fields": [ { "name": "id", "dataTypeId": 20 } ],
  "total": 1234, "totalIsApprox": false, "page": 1, "limit": 50, "totalPages": 25, "rlsBypassed": true }
```

`limit` defaults to 50 and is capped at the project's row limit (`max-rows` above). Each row also
carries `_bf_ctid`, the physical row address the dashboard grid uses to find the row. It is not a column: it is left out of `fields`, and an insert or update never writes it (it only addresses a row, as `match`/`pkWhere`). `rlsBypassed` tells you the
rows were read as the owner — a policy-bound caller may see fewer.

`deduplicate-rows` takes 1–24 distinct key columns. With `preview: true` it only counts
(`{ preview: true, rowsToDelete, previewCapped? }`); otherwise it deletes in batches and answers
`{ preview: false, deleted, partial?, batchesRun? }` — `partial: true` means more duplicates remain
and the call should be repeated.

Every write is recorded in the project's activity log.

## Database objects

All `session`; any member of the project's team may use them. Identifiers must match
`^[A-Za-z_][A-Za-z0-9_]*$` (400 `Invalid <what> name` otherwise). Objects are listed from the
`public` schema.

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:projectId/database/indexes` | session · token `schema:read` | `name`, `table`, `definition`, `isUnique`, `isPrimary`, `size` |
| POST | `/api/projects/:projectId/database/indexes` | session · token `schema:write` | `{ table, columns, unique?, method?, name? }` — `method` is `btree` (default), `hash`, `gin`, `gist` or `brin` |
| DELETE | `/api/projects/:projectId/database/indexes/:name` | session · token `schema:write` | drop an index |
| GET | `/api/projects/:projectId/database/triggers` | session · token `schema:read` | `name`, `table`, `definition`, `enabled` |
| POST | `/api/projects/:projectId/database/triggers` | session · token `schema:write` | `{ name, table, timing: BEFORE\|AFTER, events: [INSERT\|UPDATE\|DELETE], functionName, forEach?: ROW\|STATEMENT }` |
| PUT | `/api/projects/:projectId/database/triggers/toggle` | session · token `schema:write` | `{ name, table, enabled }` |
| DELETE | `/api/projects/:projectId/database/triggers/:table/:name` | session · token `schema:write` | drop a trigger |
| GET | `/api/projects/:projectId/database/functions` | session · token `schema:read` | SQL and PL/pgSQL functions with `args`, `returns`, `language`, `definition` |
| POST | `/api/projects/:projectId/database/functions` | session · token `schema:write` | `{ sql }` — exactly one `CREATE [OR REPLACE] FUNCTION` statement |
| DELETE | `/api/projects/:projectId/database/functions/:name` | session · token `schema:write` | `?args=` — the identity arguments, as listed |
| GET | `/api/projects/:projectId/database/extensions` | session · token `schema:read` | the extensions a project may enable, with `installedVersion` and `enabled` |
| PUT | `/api/projects/:projectId/database/extensions` | session · token `schema:write` | `{ name, enabled }` — install or remove one |
| POST | `/api/projects/:projectId/database/extensions/defaults` | session · token `schema:write` | install the default set new projects get |

Write routes answer `{ "message": "…" }`. Statements run with a 30-second timeout.

Extensions a project may enable: `uuid-ossp`, `pgcrypto`, `pg_trgm`, `citext`, `hstore`,
`unaccent`, `fuzzystrmatch`, `btree_gin`, `btree_gist`, `intarray`, `ltree`, `tablefunc`, `cube`,
`earthdistance`, `vector`, `postgis`; anything else is 400 `Extension is not in the allowed list`.
`POST …/extensions/defaults` installs `pg_trgm`, `pgcrypto`, `unaccent`, `btree_gist`, `uuid-ossp`
and `vector` (plus `pg_stat_statements` where the server preloads it) and answers
`{ installed, skipped: [{ statement, error }], error? }` — a missing extension is reported, never
fatal.

## Row-level security

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:projectId/database/policies` | session · token `schema:read` | every `public` table with its RLS flags and policies, plus the `auth.*` helpers present |
| POST | `/api/projects/:projectId/database/policies` | session · token `schema:write` | create a policy |
| PUT | `/api/projects/:projectId/database/policies/:table/:name` | session · token `schema:write` | replace a policy (drop and create in one transaction; the name may change) |
| DELETE | `/api/projects/:projectId/database/policies/:table/:name` | session · token `schema:write` | `?dryRun=true&check=true` — drop a policy |
| POST | `/api/projects/:projectId/database/policies/rls` | session · token `schema:write` | `{ table, enabled, force?, dryRun?, check? }` — switch RLS on or off for a table |
| POST | `/api/projects/:id/ensure-rls-bootstrap` | session · token `schema:write` | (re)install the `anon` / `authenticated` / `service_role` roles, `auth.*` helpers and default grants |
| GET | `/api/projects/:id/rls-diagnose` | session · token `schema:read` | check those roles from the data API's point of view, changing nothing |

A policy body is

```json
{ "table": "todos", "name": "owner can read", "command": "SELECT",
  "roles": ["authenticated"], "permissive": true,
  "using": "user_id = auth.uid()", "withCheck": null,
  "dryRun": false, "check": false }
```

Every mutation answers `{ sql, applied, checked, message }`. `dryRun: true` returns the SQL without
opening a connection; `check: true` runs it inside a transaction that is rolled back, so a mistake
in an expression surfaces as a 400 with Postgres' message and nothing changes. Expressions are
refused when they contain `;`, comments, unbalanced quotes or parentheses, or a statement the SQL
guard forbids. Postgres errors map to 403 (the database user does not own the table), 404 (table or
policy missing), 409 (a policy of that name exists, or the table is locked) and 400 (invalid
expression).

`GET …/policies` answers `{ tables: [{ schema, name, rlsEnabled, rlsForced, policies: [{ name,
command, permissive, roles, using, withCheck }] }], helpers: { uid, jwt, role, email,
uidReadsLegacyClaimKey }, roles }`; `helpers.uid` is `text`, `uuid` or `null` and tells you how to
compare `auth.uid()` with your columns. See [../concepts/security-model.md](../concepts/security-model.md).

`ensure-rls-bootstrap` is idempotent and answers `{ bootstrappedAt, sentinelPassed, rolesPresent,
failedRoles, currentUser }`; `rls-diagnose` answers `{ projectId, onSharedHost, currentUser,
connectingUser, rolesPresent, memberships, setRoleResults, failedRoles, sentinelPassed }`. Use them
when the data API answers `permission denied to set role …`. Projects on a dedicated database host
are refused with 500.

## Advisors

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:id/advisors` | session · token `schema:read` | `?category=security\|performance&refresh=true` — scan the project database for security and performance problems, each with a suggested fix |
| GET | `/api/projects/:id/advisors/slow-queries` | session · token `schema:read` | The 20 slowest statements of this project database from `pg_stat_statements` (mean time, calls, total, max, rows). Answers `available: false` with a hint when the server does not preload the library or the project has not enabled the extension. The platform's own statements (`BEGIN`, `SET LOCAL`, savepoints, `set_config`, catalog reads through `pg_catalog`/`information_schema`/privilege checks, the storage bucket list) are left out and counted in `hiddenPlatformQueries`; `?includePlatform=true` shows them. `statsResetAt` is when the statistics were last reset (Postgres 14+, else null) |

Any team member may read the advisors. The scan is read-only: catalog `SELECT`s (`pg_catalog`,
`pg_stat_user_indexes`) in a `READ ONLY` transaction that is always rolled back, 5 s per rule and
at most 200 rows per rule. The fix SQL is shown, never run; copy it into the SQL editor after
reading it. Platform and system schemas (`auth`, `storage`, `extensions`, `realtime`, `pg_*`,
`information_schema`, `_bf_*` and the like) and objects owned by an extension are skipped. A
report is cached for 60 seconds; `refresh=true` scans again.

The answer is

```json
{ "generatedAt": "2026-11-25T10:00:00.000Z",
  "counts": { "total": 2, "error": 1, "warn": 1, "info": 0, "security": 1, "performance": 1 },
  "findings": [{ "id": "rls_disabled:public.todos", "ruleId": "rls_disabled", "severity": "error",
    "category": "security", "title": "Public write access without row-level security",
    "detail": "…", "entity": "public.todos",
    "fixSql": "ALTER TABLE public.todos ENABLE ROW LEVEL SECURITY;\n…", "docsHint": "…",
    "params": { "writers": "anon", "policies": 0 } }],
  "skippedRules": [] }
```

The texts are English. `ruleId` and `params` say the same in machine-readable form, so that a client can write the
finding in another language, as the dashboard does: `params` holds the values the texts use besides `entity`
(names and numbers; a name ending in `Bytes` is a size, `since` an ISO date). Fall back to the texts for a
`ruleId` you do not know.

| Rule | Category | Severity | Finds |
|---|---|---|---|
| `rls_disabled` | security | `error` when `anon` or `authenticated` may insert, update or delete, else `warn` | a table with row-level security off. The detail says when the table has policies: they are not applied until row-level security is turned on |
| `rls_enabled_no_policy` | security | `info` | a table with row-level security on and no policy (the data API sees no rows) |
| `security_definer_view` | security | `error` when `anon` may select from the view, `warn` when only `authenticated` may, `info` when neither may yet (one grant would expose every row) | a view over a table with row-level security that was not created `WITH (security_invoker = true)`: it reads the table with its owner's rights, so the table's policies do not apply to its readers. Fix: `ALTER VIEW … SET (security_invoker = true);` (PostgreSQL 15+; older servers get a `REVOKE SELECT … FROM anon, authenticated` instead). The dashboard's Advisors panel can apply this fix with one click |
| `security_definer_view_chain` | security | same scale as above, by who may select from the outer view | a view that reads a row-level-security table through another view that runs with its owner's rights: the outer view can have `security_invoker = true` and still leak, because the inner view skips the policies. Reported on the outer view; the fix is `ALTER VIEW … SET (security_invoker = true);` on every owner-rights view in the chain (copy and review it; the panel does not apply it in one click) |
| `materialized_view_exposed` | security | `error` when `anon` may read it, else `warn` | a materialized view that stores rows of a table with row-level security (directly or through other views) and that the API roles may read: it has no policies, so every stored row is returned. Fix: `REVOKE SELECT … FROM PUBLIC, anon, authenticated;` |
| `private_bucket_no_rule` | security | `warn` | a private storage bucket with no access rule: any signed-in end user can list, upload, overwrite and delete every file in it. Read from the platform, not the database. The finding carries `action: { kind: "storage_policy", bucket, choices: ["owner-only", "authenticated-read"] }`; the Advisors panel sets the chosen rule with one click. New private buckets start `owner-only`; existing ones are never changed without this choice |
| `security_definer_search_path` | security | `warn` | a `SECURITY DEFINER` function without `SET search_path` |
| `security_definer_exposed` | security | `warn` | a `SECURITY DEFINER` function (not a trigger function) that `anon` or `authenticated` may execute. New functions are executable by both by default; the API refuses anon-key calls to `SECURITY DEFINER` functions, but any signed-in user can call one through `/rpc`. Fix: `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated; GRANT EXECUTE … TO service_role;` |
| `extension_relation_exposed` | security | `error` when `anon` may read it, else `warn` | a table or view that an extension created in one of your schemas (for example `pg_stat_statements` installed in `public`) and that `anon` or `authenticated` may read, so the data API serves it. PostGIS reference tables are left out. Fix: `REVOKE SELECT … FROM PUBLIC, anon, authenticated;` when your role owns it; objects owned by the platform are closed by the platform |
| `auth_brute_force_disabled` | security | `warn` | the project's sign-in has brute-force protection off, so failed sign-ins never lock an account. Read from the platform, not the database. Turn it on in Authentication → Policies (new projects start with it on) |
| `duplicate_index` | performance | `warn` | an index that covers the same columns in the same order as another one on its table (same method, operator classes and condition). The primary key, constraint and unique indexes are kept. Fix: `DROP INDEX` |
| `unindexed_foreign_key` | performance | `warn` | a foreign key whose columns do not lead any index |
| `unused_index` | performance | `info` | a non-unique, non-constraint index with no scan since statistics began; tables under 1 MB, statistics younger than 7 days and indexes that cover a foreign key are ignored |
| `no_primary_key` | performance | `info` | a table without a primary key |

The SQL editor (`POST /api/sql/execute`) adds a `WARNING` entry to `notices` for every view a
script creates without `security_invoker` (temporary and materialized views aside), with the
`ALTER VIEW` fix as its `hint`; the statement itself runs unchanged.

`skippedRules: [{ ruleId, reason, code }]` lists rules that could not run (`code: "TIMED_OUT"`, or `"FAILED"`
with the database's message in `reason`); the other findings still hold. An unknown `category` is 400.

## Importing data

| Method | Path | Tier | Purpose |
|---|---|---|---|
| POST | `/api/projects/import-supabase/validate` | session · token `projects:write` | `{ supabaseUrl, serviceRoleKey }` → `{ valid, projectName, tableCount }` |
| POST | `/api/projects/import-supabase` | session · token `projects:write` | start an import job (body below) |
| GET | `/api/projects/import-supabase/jobs/:jobId/status` | session · token `projects:read` | `{ id, state, progress, result?, failedReason? }` |
| GET | `/api/projects/import-supabase/jobs/:jobId/events` | session · token `projects:read` | the same as a server-sent event stream |
| POST | `/api/projects/import-supabase/jobs/:jobId/cancel` | session · token `projects:write` | stop a job still waiting or running (the person who started it, or someone who may delete the project; a finished job answers 409); a newly created project is removed, a re-import target is kept |
| POST | `/api/projects/:id/import-supabase/repair-keys` | session · token `projects:write` | add the source's primary keys to imported tables that lack one |
| GET | `/api/projects/migrate/sources?teamId=` | session · token `projects:read` | `{ firestore, postgres }`: the optional migration sources switched on for the team; `"mongodb": true` is added while the MongoDB source is on |
| POST | `/api/projects/migrate/firestore/validate` | session · token `projects:write` | Firestore (behind a feature flag): `{ serviceAccount, teamId, sampleSize? }` → `{ valid, sourceProjectId, projectName, collections, proposal }` |
| POST | `/api/projects/migrate/firestore` | session · token `projects:write` | Firestore (behind a feature flag): start a migration job for an approved proposal |
| POST | `/api/projects/migrate/postgres/validate` | session · token `projects:write` | PostgreSQL (behind a feature flag): connection → version, size, tables, what will not be migrated, write-access warning |
| POST | `/api/projects/migrate/postgres` | session · token `projects:write` | PostgreSQL (behind a feature flag): create a project and start the copy |
| POST | `/api/projects/migrate/mongodb/validate` | session · token `projects:write` | MongoDB (behind a feature flag): connection string and database → version, size, collections, the proposal to approve, write-access warning |
| POST | `/api/projects/migrate/mongodb` | session · token `projects:write` | MongoDB (behind a feature flag): create a project and start the copy of an approved proposal |
| POST | `/api/projects/import-export-zip` | session · token `projects:write` | create or overwrite a project from a basefyio export archive (multipart) |
| POST | `/api/projects/:id/data-imports/inspect` | session · token `data:write` | upload a CSV, XLSX or JSON file → preview and an inferred column plan |
| POST | `/api/projects/:id/data-imports/jobs` | session · token `data:write` | start the import into a new or existing table (plan body) |
| GET | `/api/projects/:id/data-imports/jobs/:jobId/status`, `/events` | session · token `data:read` | job state, or the same as an event stream; send the access token in the `Authorization` header |
| GET | `/api/projects/:id/data-imports/jobs/:jobId/errors` | session · token `data:read` | CSV of the rejected rows: row number, reason, raw row |

A data import that is interrupted, for example by an update of the platform, continues at the row where it
stopped; its state is `delayed` or `active` meanwhile and each row is written once. The event stream sends
`failed` only when the job has failed or you cannot read it. If the stream ends without `completed` or
`failed`, open it again or ask for the status.

**Codes beside the English lines.** The lines of an import, a migration, a restore, an export and a source listing
(`warnings`, `writeWarning`, `notMigrated[].reason`, `tables[].note`, `proposal.notes`, `badRowsSample[].reason`)
are English. The answer adds `textCodes`, a map from a line to `{ "code", "params", "nested"? }`, and a progress
event adds `detailCode` beside `detail`:

```json
{ "warnings": ["Realtime could not be switched on for todos; switch it on in the Realtime page."],
  "textCodes": { "Realtime could not be switched on for todos; switch it on in the Realtime page.":
    { "code": "REALTIME_NOT_ON", "params": { "name": "todos" } } } }
```

`params` are plain values (a name ending in `Bytes` is a size); `nested` holds the code of a param that is such a line
itself. A line without an entry has no code, for example the message of the source database: show the line. The
stored import log of a project (`supabaseImportLog` in `GET /api/projects/:id`) carries the codes too, also for logs
written before they existed.

**Column names are ASCII.** The import turns every header into a plain identifier: letters with
diacritics are folded to their ASCII base (`şehir` becomes `sehir`, `açıklama` becomes
`aciklama`), the name is lowercased, any other character becomes `_`, a leading digit gets a
`_` prefix and the name is cut at 63 bytes. Unicode column names are not supported on purpose,
so the same name works unquoted in SQL, REST filters and every SDK. A column target that is not
`[a-z0-9_]` in a plan sent to `/jobs` is answered with `400` ("not a valid column name"); use the
`name` the `inspect` call returned. Rename the column afterwards if you want another ASCII
name. When the file has an `id` column it becomes the primary key; otherwise an auto-numbered
`id` is added. A column is marked nullable when the sampled rows hold an empty cell; the *Nullable* checkbox of each column in the preview (the `nullable` field of the plan) overrides it.

### Sheet to App (blueprints)

`POST /api/blueprints/:id/generate` takes `{ projectId, sheets? }`. It creates the tables of the
approved model in the target project and, when `sheets` is sent ("Import the rows too"), inserts
their rows into the tables it created in this run. A table that already existed is never written to;
the response's `notes` names it. `rows` maps each table to the rows inserted, and `notes` says why a
table got none (no matching sheet, no matching column, rows that did not fit the column types). The
dashboard reads the header from the first well-filled row of each sheet, so a title line above the
table is skipped, and sends up to 20,000 rows per sheet.

Relations come from column names: a `<x>_id` column links to the sheet called `x` (or `xs`, `xes`,
`…ies`) when that sheet has a column of the same name and type, or its own `id` column (kept as
`source_id`, since `id` is the generated key). The target column gets a `UNIQUE` constraint and the
source a `FOREIGN KEY`; a link the rows do not satisfy is skipped with a note and the tables stay as
created.

### Supabase import

```json
POST /api/projects/import-supabase
{
  "supabaseUrl": "https://<ref>.supabase.co",
  "serviceRoleKey": "…",
  "name": "orders",
  "teamId": "<team id>",
  "databasePassword": "…",
  "existingProjectId": "<project id>",
  "mode": "full",
  "repairKeys": false,
  "tables": ["public.orders", "public.customers"],
  "includeIndexes": true,
  "includeForeignKeys": true
}
```

`databasePassword` (optional) lets the importer read the source database directly; without it
tables are read over the source's REST API. The direct read copies json, jsonb and array columns
(jsonb[] included) as their exact text; over the REST API a JSON null inside them becomes SQL NULL
and json loses its original spacing. Users are created with the ids they had at the
source, so `auth.users` references and `auth.uid()` policies keep matching them. Their password
hashes can only be read from the source database: with `databasePassword` they are kept
(encrypted) and checked on each user's first sign-in, which then stores the password in the
project's identity provider; without it users must reset their password. The result's
`auth.passwords` counts the users whose password is waiting for that first sign-in. `existingProjectId` re-imports into a project of the
same team instead of creating one. `mode: "sync"` requires `existingProjectId` and fetches only
what the source has gained; with `repairKeys: true` a sync first adds missing primary keys.
`tables` (optional) limits the copy to the listed `public` tables; absent means every table.
`includeIndexes` and `includeForeignKeys` (optional booleans, absent means `true`) choose whether
the schema copy carries the source's non-unique indexes and its foreign keys. Primary keys, unique
constraints and unique indexes are always copied. Both apply only to the schema copy over
`databasePassword` (the REST route builds primary keys only, so they are ignored there) and are
ignored by a sync. What was left out by choice is listed in the result's `notMigrated`
(`{ kind: "index" | "foreign key", count, reason: "not copied (by choice)" }`). The
answer is `{ jobId, project: { id, name, slug }, reimport }`.

For an unknown job id the status route answers 200 `{ "error": "Job not found" }`. The event
stream sends `connected`, then `state` and `progress` events, and ends with `completed`
(`{ progress: <result> }`) or `failed` (`{ error }`). A completed result carries a per-table
reconciliation (`tables[]`: rows at the source, rows imported, rows here, primary-key state); the
same report is stored on the project and shown on its import log.

### Firestore migration

Behind a feature flag (`MIGRATION_SOURCE_FIRESTORE`, off by default), not yet generally available. While
the flag is off, both Firestore routes answer 404 whatever the body holds (the switch is checked before the
body is validated) and `GET /api/projects/migrate/sources` reports `{ "firestore": false }`, so the
dashboard does not show the source at all. A job queued before the flag was switched off refuses to start
and fails with a message saying nothing was copied.

```json
POST /api/projects/migrate/firestore/validate
{ "serviceAccount": "<the key file's JSON text>", "teamId": "<team id>", "sampleSize": 20 }
```

`serviceAccount` is the text of a Google service-account key file (at most 16 KB). Only
`project_id`, `client_email` and `private_key` are read; every URL in the file (`token_uri` and the
others) is ignored. The server signs a JWT with the key (RS256) and exchanges it at the fixed host
`https://oauth2.googleapis.com/token` for an access token with the scope
`https://www.googleapis.com/auth/datastore`, the narrowest one Firestore accepts (there is no
read-only scope). Give the service account the **Cloud Datastore Viewer** role so the key can only
read. Every request goes only to `oauth2.googleapis.com` and `firestore.googleapis.com` over
verified TLS, redirects are refused, a request that stays silent for 30 seconds (or runs past two
minutes) is retried, and only read methods of the Firestore REST API are called
(`listCollectionIds`, `runQuery`, document lists and aggregation counts) on the `(default)` database.

The answer lists `collections[]` (`unit` is the collection path with `{}` for a document id, for
example `users` or `users/{}/orders`; `estimatedRows`, `estimatedBytes`) and a `proposal`: each
unit's target collection, the fields seen in `sampleSize` documents (1 to 50, default 20) with
their types, what will not be migrated, and an estimate of size and time. Sampling reads at most 16 MB
of documents in all and keeps only field types, sizes and counts; collections past that budget are
listed without their fields (a note says so) and are still migrated in full. Subcollections are found
under up to 5 documents of each collection (documents that only hold subcollections included), at most
4 collection levels deep and 200 collections in all. What discovery cannot reach is listed under
`notMigrated` with a `code`: `beyond-limit` (collections past the first 200), `too-deep`
(subcollections below 4 levels) and `unsampled-parents` (subcollections that only exist under
documents that were not looked at; their number is not known, so `count` is 0). A key that does not
connect answers 400 `could not connect with these credentials`, whatever the reason. Validation is
limited to 5 calls per user and 10 per team in 10 minutes (429); when the limit cannot be checked
the call answers 503. Each API process runs at most 2 Firestore validations and starts at once; more
answer 503 with the same "try again" message. A user runs one validation at a time (429 while one is
running), and a validation that takes longer than 90 seconds is stopped (504). Discovery keeps at
most 200 collection paths (each at most 1,024 characters); what lies beyond is only counted. A
Google answer is read up to 8 MB; a bigger page is asked for again at half the size, and a page of a
single document is read up to 32 MB.

```json
POST /api/projects/migrate/firestore
{
  "serviceAccount": "…",
  "teamId": "<team id>",
  "name": "shop",
  "proposal": { "...": "the validate answer's proposal, with \"skip\": true on the units left out" },
  "existingProjectId": "<project id>"
}
```

Only the proposal's units, their `skip` flags and the `code` of its `notMigrated` entries are used.
Target names are worked out again on the server with the naming rule below, and a proposal whose names
differ is refused (400); the reasons in the report are the server's own text. `existingProjectId`
(optional) runs the migration again into a project of the same team; without it a new project is
created. Starts share the validation limits' shape: 5 per user and 10 per team in 10 minutes (429,
503 when the limit cannot be checked). One Firestore migration runs per team at a time: a lock is
taken before anything is created (409 while another one holds it) and released by the job when its
run has stopped, or by cancel or the stale sweep for a job that never ran. A lock whose job ended
less than about 40 seconds ago still counts as held, since its run may still be stopping; if the
queue cannot be read, the start answers 503 rather than taking the lock over. It expires after 15
minutes until the job is queued, and after 9 hours once it is (renewed when the job starts). A start
or a job that finds its lock taken over stops before copying anything and asks you to start again
(409, or a failed job). A job that reaches the 8-hour limit, or that the queue monitor fails, stops
its run (requests in flight are aborted) before the lock is released. The answer, the status and event routes, cancel and the
stored report are those of the Supabase import (`/api/projects/import-supabase/jobs/:jobId/...`).
Cancel reaches a run on any API replica. Cancelling a migration into a new project deletes that
project with everything copied into it; a re-run into an existing project keeps what it wrote.

What the run writes:

- Each collection becomes a document collection of the project (the `nosql` schema), readable with
  `db.<collection>.findOne`, `findMany` and `on` in basefyio-js. A subcollection becomes its own
  collection named after the path without the document ids (`users/{}/orders` → `users_orders`);
  characters other than letters, digits and `_` become `_`, a name that starts with a digit gets a
  leading `_`, names longer than 63 characters are shortened with a hash, and names that would clash
  (ignoring case, so `Users` and `users`) get `_2`, `_3`, … in sorted order, root collections first.
  A collection whose index name would pass Postgres's 63-character limit gets a hashed index name,
  so two long names never collide. A collection the database refuses to create is reported and the
  run goes on with the others; a lost database connection stops the run.
- Every document keeps its Firestore id in `_firestoreId`; a subcollection document carries the
  path of its parent document in `_parent`. The row id is derived from the Firestore project and
  the document path, so running again updates the same documents instead of adding copies.
  `created_at` and `updated_at` take Firestore's create and update times.
- Values: strings, booleans, nulls, maps and arrays as JSON; doubles as numbers (NaN and the
  infinities as the text `"NaN"`, `"Infinity"`, `"-Infinity"`, with a warning); integers as numbers
  when they are within ±2^53-1, otherwise as their decimal text with a warning; timestamps as the
  ISO 8601 UTC text Firestore sends (nanoseconds kept); bytes as base64 text; references as the
  document path inside the database (`users/u1`); geopoints as `{ "lat", "lng" }`. A value of an
  unknown type is left out of its document and reported; the rest of the document is kept.
- Limits are those of a document collection: a document over 1 MB, nested deeper than 8 levels or
  with an array over 1,000 items, with a key containing `.` or starting with `$`, or with the NUL
  character (U+0000, which jsonb cannot hold; the text `\u0000` itself is fine), is skipped and
  listed under `notMigrated` with its collection and a sample of document ids; nothing is cut down
  to fit. A document whose Firestore answer is over 32 MB is skipped and listed the same way.
  Collections left unticked are listed there too. A field named `__proto__`,
  `constructor` or `prototype` is kept as an ordinary field.
- Realtime is switched on for every migrated collection. Firestore security rules are not read or
  migrated: the report lists them under `notMigrated` (`security rules`), and the new collections
  allow only the service role until you add access policies.

The completed report has `tables[]` (one line per collection: documents at the source, copied,
here) and `notMigrated[]` (`kind`, `name`, `count`, `reason`, `ids`). The key is sealed in the job
while it runs and cleared when the job ends; it is never logged or stored with the project.

### PostgreSQL migration

Copy a PostgreSQL database into a new basefyio project. The source is only read. Behind a feature flag
(`MIGRATION_SOURCE_POSTGRES`, off by default): while it is off both routes answer 404 (before the body
is validated) and `GET /api/projects/migrate/sources` reports `"postgres": false`. Sources from
PostgreSQL 12 to 17 are supported: the API image carries `pg_dump` 16 and 17, and the schema of a
source is read with the oldest of them that is at least as new as the source. A source older than 12
or newer than every `pg_dump` in the image is refused with a message that names the supported range. PostgreSQL 18
is not supported yet: a PostgreSQL 18 source is refused the same way.
Only the `public` schema is migrated; validate lists every other schema under `notMigrated` before
anything starts.

```json
POST /api/projects/migrate/postgres/validate
{ "teamId": "…", "connectionString": "postgresql://reader:…@db.example.com:5432/shop" }
```

Instead of `connectionString`, give the separate fields `host`, `port` (default 5432), `database`,
`user` and `password`; sending both forms is a 400, except `database` next to a string that names no
database (or the same one). Leave the database out (no `database` field, no path or `dbname` in the
string) and validate lists the databases on the server instead: see
[Picking the database](#picking-the-database). Only host, port,
database, user, password and `sslmode` are read from a connection string; other parameters
(`sslrootcert`, `passfile`, `options`) are ignored, a `host` or `port` parameter and lists of hosts are
refused, and `sslmode=disable` is refused.

The connection is always TLS. The certificate is verified against the host name with the system's
trust store; `caCertificate` (PEM, at most 16 KB) adds the server's CA, for example a cloud provider's
root. `"trustCertificate": true` is the explicit opt-in for a self-signed server: the connection stays
encrypted, the certificate is not checked, and the answer says `tls.verified: false`. The host must
resolve only to public addresses; private, loopback, link-local and metadata addresses, ports below
1024 and the ports 2375, 2376, 2379, 2380, 6443, 10250 and 10255 are refused, and the name is checked
again on every connection. The server must accept connections from basefyio's addresses.

The answer:

```json
{
  "valid": true, "host": "db.example.com", "database": "shop", "user": "reader",
  "version": "PostgreSQL 16.4", "sizeBytes": 734003200, "maxSourceBytes": 2147483648, "tooLarge": false,
  "tableCount": 12, "estimatedRows": 120400,
  "tables": [{ "schema": "public", "name": "orders", "rows": 90000, "bytes": 52428800, "indexes": 3,
               "primaryKey": true, "uniques": 0, "references": ["public.customers"] }],
  "notMigrated": [{ "kind": "schema", "name": "analytics", "count": 4, "reason": "Only the public schema is migrated." }],
  "canWrite": true, "writeWarning": "This login can change data at the source. …",
  "warnings": [], "tls": { "verified": true }
}
```

`canWrite` is true when the login can insert, update, delete or empty a table, or is a superuser (and
the server is not a standby). It is a warning, not a refusal. A login that can only read is safer:

```sql
CREATE ROLE basefyio_reader LOGIN PASSWORD '…';
GRANT pg_read_all_data TO basefyio_reader;  -- PostgreSQL 14 or newer
-- older: GRANT USAGE ON SCHEMA public TO basefyio_reader;
--        GRANT SELECT ON ALL TABLES IN SCHEMA public TO basefyio_reader;
```

`notMigrated` lists what the source holds and the migration will not bring: roles and their grants,
schemas other than `public`, extensions a project cannot have, large objects, foreign tables,
functions in a language other than SQL and PL/pgSQL, policies that name roles of the source, event
triggers and publications. `warnings` names a pooled connection (use the direct one if the schema copy
fails), an encoding other than UTF-8, a server that cannot share a snapshot, tables whose rows
row-level security hides from the login, a trusted certificate, and a source newer than the
platform's own PostgreSQL (objects that use a feature added after that version may not copy; each one
that does not is listed by name in the report). Errors are fixed messages, never
the server's text. Every failure before sign-in (an address that is not allowed, a name that does not
resolve, a refused or silent port, any TLS failure) has one message, "Could not connect to the server.
Check the address, that it accepts connections from basefyio, and its certificate.", and answers after
the same time (20 s); otherwise the server refused the login, or its version is not supported. Host
names are resolved through public DNS servers only (`MIGRATION_DNS_SERVERS`).

#### Picking the database

PostgreSQL, MySQL and MariaDB, SQL Server, MongoDB and Couchbase (a bucket) validate a connection without
a database too: the answer then lists the databases on the server, and nothing of any database is read.
Validate again with one of them to get its tables (or the proposal), then start with it. Each start copies
one named database into one new project; the dashboard can queue several of them (see
[Several databases in one run](#several-databases-in-one-run)). A start without a database answers 400
`Choose the database to migrate: …` (Couchbase: `Choose the bucket to migrate: …`).

```json
{
  "valid": true, "chooseDatabase": true, "host": "db.example.com", "user": "reader", "version": "PostgreSQL 16.4",
  "databases": [{ "name": "shop", "sizeBytes": 734003200 }, { "name": "analytics", "sizeBytes": null }],
  "databaseLimit": 200, "moreDatabases": false, "warnings": [], "tls": { "verified": true }
}
```

`databases` holds at most 200 entries, sorted by name; `moreDatabases` (and a warning) says the server has
more, and another one can still be typed. `sizeBytes` is null where the server does not say. The check
counts against the same limits as any validate (10 per user per minute, 20 servers per team per day),
runs where a validate runs (the migration worker with `MIGRATION_WORKER=off`), uses the same address and
TLS rules and the same fixed messages, and sends only reads:

| Source | Signs in to | Lists | Size |
|---|---|---|---|
| PostgreSQL | `postgres`, else `template1` | `pg_database`: accepts connections, not a template, `CONNECT` granted to the login | `pg_database_size` |
| MySQL, MariaDB | no database | `information_schema.SCHEMATA` (the schemas the login holds a privilege on) without `mysql`, `information_schema`, `performance_schema`, `sys` | data and index length of the base tables, when `information_schema.TABLES` answers within 15 s |
| SQL Server | `master` | `sys.databases`: online, `HAS_DBACCESS`, without `master`, `tempdb`, `model`, `msdb` | data and log files (`sys.master_files`), when the login may see them; none on Azure SQL Database |
| MongoDB | `admin` | `listDatabases` with `authorizedDatabases: true` (names only when the server refuses sizes), without `admin`, `local`, `config` | `sizeOnDisk` |
| Couchbase | the Query service | `system:buckets` (the buckets the login holds a role on) | none |

A login that cannot open the sign-in database (an Azure SQL Database user contained in one database, a
PostgreSQL server without `postgres` and `template1` open to it) cannot list: give the database name.
PocketBase has a single database. Appwrite keeps its own default (every database of the project, see
below); its validate answer lists the databases so one can be picked instead.

##### Several databases in one run

For PostgreSQL, MySQL and MariaDB, SQL Server, MongoDB and Couchbase (buckets) the dashboard's list has a
checkbox per database, with Select all and Clear, the number picked and their total listed size. One
ticked database goes on as a single pick (its tables, or for MongoDB and Couchbase its collections and
proposal, are listed and can be chosen and reviewed). Two or more make a run over several databases:
every table of each is copied, and each database becomes its own new project (a project holds one
database), named `<prefix>-<database>`, or the database name when no prefix is given; a name the team
already has, or that repeats in the run, gets `-2`, `-3`. There is no new API: the browser makes the same
calls for each database in turn, with the connection held in the page's memory only: a validate with
that database name, a start without `tables` (every table), and the job's event stream until it reports
`completed` or `failed`. Only then does the next database start, because the server runs one migration
per team at a time (any source; a start while another holds the team lock answers 409). A 409 right
after the previous job, a 429 rate limit other than the daily server count and a 503 are waited out and
asked again (for up to 12 minutes; the limit of 5 starts per user every 10 minutes counts each database).
Any other refusal or failure is recorded for that database and the run goes on with the next; a
database with no tables is skipped as failed. The page must stay open until the run ends (closing the
dialog is refused while it runs); Stop cancels the running migration (its new project is deleted) and
starts no further database, while databases already migrated keep their projects. The end view lists
each database with its project link or its error.

MongoDB databases and Couchbase buckets in such a run are not reviewed one by one: the proposal each
validate answers is sent with the start exactly as a single pick sends it when every collection stays
ticked and the proposal is approved (every unit, none with `skip`). The plan shown before Start says so;
to review a database's proposal, pick that database on its own. A database whose proposal would need a
person is not started and is recorded as failed with `Needs a manual review: … Pick this database on its
own to review it.` (Couchbase: bucket). That is the case when it is over the team's size limit (`tooLarge`,
or its collections' estimated sizes add up past `maxSourceBytes`: collections would have to be unticked),
when whole collections or files would be left out (a `notMigrated` entry of kind `collection` or
`file bucket`: a Couchbase collection that cannot be read without an index, a MongoDB time-series
collection, GridFS files), and when the proposal does not match the listed collections. What every
database has (views, indexes, users and roles, documents a sample found unfit) does not stop it: the
console lists it before the start, and the report after. A database or bucket with no collections is
skipped as failed. Appwrite and PocketBase keep a single choice.

```json
POST /api/projects/migrate/postgres
{ "teamId": "…", "connectionString": "…", "name": "shop",
  "tables": ["public.orders", "public.customers"], "includeIndexes": true, "includeForeignKeys": true }
```

`tables` (as `public.name`, at most 5000) defaults to every table of `public`; a partitioned table
brings its partitions. `includeIndexes` and `includeForeignKeys` (default true) leave out non-unique
indexes or foreign keys; primary keys and unique constraints always come. The answer is
`{ jobId, project: { id, name, slug }, reimport: false }`; status, events and cancel are the import-job
routes above, and cancelling deletes the new project.

How the copy runs:

- One snapshot: a `REPEATABLE READ READ ONLY` transaction exports its snapshot; the schema
  (`pg_dump --schema-only --no-owner --no-privileges`, run by the API) and every table are read at it.
  Each table is one `COPY (SELECT …) TO STDOUT` at the source piped into `COPY … FROM STDIN` in the
  project, as the project's own role. Generated columns are computed again by the project.
- Extensions on the platform's list are created first. Foreign keys and triggers are added after the
  data; sequences are set last, to the source's position or past the highest key copied.
- A table the project refuses is listed in `database.failedTables` and the copy goes on. A schema
  statement the project refuses (a function, view, constraint, …) is listed in `notMigrated[]` by
  kind and name with the reason "The project database refused it." (the first 50 by name, the rest
  counted in one entry). The report
  has `tables[]` (rows at the source in the snapshot, copied, here) and `notMigrated[]`, as for the
  other sources.

Limits: the selected tables may hold at most the database size of the team's plan (as the plans
table holds it), and never more than `MIGRATION_POSTGRES_MAX_SOURCE_BYTES` (default 50 GiB); a run is
stopped after 8 hours; one migration runs per team at a time, whatever its source (409 otherwise;
the Supabase import keeps its own rules). Connection
checks are limited to 10 per user per minute and 20 different servers per team per day; starts to 5
per user and 10 per team every 10 minutes (429). The credentials are sealed in the job while it runs
and cleared when it ends; they are never logged or stored with the project.

### MongoDB migration

Copy a MongoDB database into a new basefyio project. The source is only read. Each MongoDB collection
becomes a document collection of the project (`db.<collection>` in the SDK). Behind a feature flag
(`MIGRATION_SOURCE_MONGODB`, off by default): while it is off both routes answer 404 (before the body
is validated) and `GET /api/projects/migrate/sources` does not list `mongodb`.

```json
POST /api/projects/migrate/mongodb/validate
{ "teamId": "…", "connectionString": "mongodb+srv://reader:…@cluster0.ab1cd.mongodb.net/", "database": "shop",
  "sampleSize": 20 }
```

`connectionString` is a `mongodb://` or `mongodb+srv://` string (at most 4096 characters, at most 16
hosts); `database` is the database to copy (default: the database in the string's path; without either,
or with only `admin` in the path, validate lists the databases instead, see
[Picking the database](#picking-the-database); `admin`,
`local` and `config` are refused). Only the hosts, the user name and password, `authSource` and
`authMechanism` (`SCRAM-SHA-1`, `SCRAM-SHA-256`) are read from the string; client tuning such as
`retryWrites`, `w`, `appName` or `readPreference` is ignored. Refused with a message: `tls=false` or
`ssl=false`, options that turn certificate checks off (`tlsInsecure`, `tlsAllowInvalidCertificates`,
`tlsAllowInvalidHostnames`), options that read files (`tlsCAFile`, `tlsCertificateKeyFile`), proxies,
compression, `loadBalanced=true`, other sign-in methods (X.509, Kerberos, LDAP, AWS, OIDC) and unknown
options. `sampleSize` (1 to 50, default 20) is the number of documents per collection read for the
proposal (16 MB of samples in all).

The connection is always TLS, verified against the host name with the system's trust store;
`caCertificate` (PEM, at most 16 KB) adds the server's CA, and `"trustCertificate": true` is the
explicit opt-in for a self-signed server (encrypted, not verified; the answer says `tls.verified:
false`). For a `mongodb+srv://` string the API resolves the SRV and TXT records itself: every target
must lie inside the cluster's own domain, and the TXT record may only set `authSource` and
`replicaSet`. Every host must resolve only to public addresses (the same rules as the PostgreSQL
source: private, loopback, link-local and metadata addresses, ports below 1024 and the infrastructure
ports are refused). The API connects to one member directly and never to members the server
announces, and checks the name again on every connection. Compression is off. The server must accept
connections from basefyio's addresses.

The answer:

```json
{
  "valid": true, "host": "cluster0.ab1cd.mongodb.net (SRV)", "database": "shop", "user": "reader",
  "member": "cluster0-shard-00-01.ab1cd.mongodb.net:27017", "kind": "replica set member",
  "version": "MongoDB 7.0.14", "sizeBytes": 734003200, "maxSourceBytes": 2147483648, "tooLarge": false,
  "collectionCount": 4, "estimatedDocuments": 120400,
  "collections": [{ "unit": "users", "kind": "collection", "estimatedRows": 1200, "estimatedBytes": 524288 }],
  "proposal": { "version": 1, "source": "mongodb", "target": "NOSQL", "units": [ … ], "notMigrated": [ … ],
                "estimate": { … }, "notes": [ … ] },
  "canWrite": false, "warnings": [], "tls": { "verified": true }
}
```

`proposal.units[]` maps each collection to its basefyio name (`{ source, as: "collection", target,
fields }`, with the field paths, types and presence seen in the sample). `canWrite` is true when the
login may insert, update or remove documents in the database (or the server has no access control);
it is a warning, not a refusal. A login with only the read role is safer:

```js
db.getSiblingDB("admin").createUser({ user: "basefyio_reader", pwd: "…", roles: [{ role: "read", db: "shop" }] })
```

Values are mapped to JSON: an ObjectId becomes its 24-digit hex text (so `findOne({ _id: "<hex>" })`
finds the document), Decimal128 its decimal text, a date ISO 8601 text in UTC, a 64-bit integer beyond
2^53 its decimal text, binary data base64 text (a UUID its canonical text), a timestamp `{ t, i }`.
Code, MinKey and MaxKey values are left out and reported. Every document keeps its `_id`.

`notMigrated` lists, by name, what will not come: views, time-series collections, GridFS buckets
(`<bucket>.files` and `.chunks`), database users and their roles, and TTL, text, geospatial, hashed,
wildcard, partial and collation indexes. Single-field and compound indexes are created as collection
field indexes; a unique index becomes a plain index (collections do not enforce unique values), and
the report says so. Documents the sample shows will be skipped (larger than 1024 KB, nested deeper
than 8 levels, arrays longer than 1000, or field names with `.` or a leading `$`) are counted. Errors
are fixed messages, never the server's text. Every failure before sign-in (an address that is not
allowed, a name that does not resolve, a refused or silent port, any TLS failure) has one message,
"Could not connect to the server. Check the address, that it accepts connections from basefyio, and its
certificate.", and answers after the same time (20 s); otherwise the server refused the login. Host names,
SRV and TXT records are resolved through public DNS servers only (`MIGRATION_DNS_SERVERS`).

```json
POST /api/projects/migrate/mongodb
{ "teamId": "…", "connectionString": "…", "database": "shop", "name": "shop", "proposal": { … } }
```

`proposal` is the validate answer's proposal as the user approved it: a unit with `"skip": true` is
not copied and is listed as not migrated; the names must be the ones validate proposed. The answer is
`{ jobId, project: { id, name, slug }, reimport: false }`; status, events and cancel are the import-job
routes above, and cancelling deletes the new project.

How the copy runs: each collection is read in `_id` order, 500 documents (at most 32 MB) at a time,
and written as upserts with a row id derived from the `_id`, so a page read twice is written once. A
read that fails reconnects and continues after the last `_id` written (three times, then the job
fails). Documents the project refuses are skipped and listed under `notMigrated` with their `_id`s
(up to 20 per reason). A collection whose name is taken by a table is not written. The report has
`tables[]` (documents read, written and counted here) and `notMigrated[]`, as for the other sources.
At the end, realtime is switched on for every migrated collection, so `bf.db.<collection>.on(...)`
receives changes right away; a collection whose switch could not be set is named in `warnings` (switch
it on in the Realtime page) and the migration still completes.

Limits: the selected collections may hold at most the database size of the team's plan (as the plans
table holds it), and never more than `MIGRATION_MONGODB_MAX_SOURCE_BYTES` (default 50 GiB); a run is
stopped after 8 hours; one migration runs per team at a time, whatever its source (409 otherwise). Connection checks
are limited to 10 per user per minute and 20 different servers per team per day; starts to 5 per user
and 10 per team every 10 minutes (429). The credentials are sealed in the job while it runs and cleared
when it ends; they are never logged or stored with the project.

### MySQL migration

Copy a MySQL database into a new basefyio project: MySQL 5.7 or newer, MariaDB 10.3 or newer, and
servers that speak the MySQL protocol (PlanetScale and other Vitess hosts, Amazon Aurora MySQL,
Google Cloud SQL, Azure Database for MySQL). The source is only read. Behind a feature flag
(`MIGRATION_SOURCE_MYSQL`, off by default): while it is off both routes answer 404 (before the body is
validated) and `GET /api/projects/migrate/sources` does not list `mysql`; while it is on the answer has
`"mysql": true`. One database (MySQL's schema) is copied into the project's `public` schema.

```json
POST /api/projects/migrate/mysql/validate
{ "teamId": "…", "connectionString": "mysql://reader:…@db.example.com:3306/shop" }
```

Instead of `connectionString` (`mysql://` or `mariadb://`), give the separate fields `host`, `port`
(default 3306), `database`, `user` and `password`; sending both forms is a 400, except `database` next to
a string that names none. Without a database, validate lists the databases on the server
([Picking the database](#picking-the-database)); a start needs one. Only host,
port, user, password and database are read from a connection string. A parameter that turns TLS off
(`ssl-mode=DISABLED`, `sslmode=disable`, `ssl=false`, …) is refused, as are `host`, `port` or `socket`
parameters and lists of hosts.

The connection is always TLS: the API dials the checked address, the server must offer TLS, and the
connection is upgraded before the user name is sent; a server without TLS is refused before sign-in.
The certificate is verified against the host name with the system's trust store; `caCertificate`
(PEM, at most 16 KB) adds the server's CA, and `"trustCertificate": true` is the explicit opt-in for a
self-signed server (still encrypted, `tls.verified: false`). The address rules are those of the
PostgreSQL migration (public addresses only, the same refused ports, the name checked again on every
connection). The session never offers `LOCAL INFILE`, multiple statements or compression, sends the
password in the clear only inside verified TLS, reads every value as raw bytes, and meters what the
server sends (`MIGRATION_MYSQL_*` limits).

The answer has the shape of the PostgreSQL one (`version` is for example `"MySQL 8.0.36"` or
`"MariaDB 10.11.6"`). `canWrite` is true when the
login holds INSERT, UPDATE, DELETE, DROP, ALTER or CREATE on the database (or globally), and the server
is not read-only. It is a warning, not a refusal. A login that can only read is safer:

```sql
CREATE USER 'basefyio_reader'@'%' IDENTIFIED BY '…' REQUIRE SSL;
GRANT SELECT, SHOW VIEW ON your_database.* TO 'basefyio_reader'@'%';
```

`notMigrated` lists views, stored procedures and functions, triggers, scheduled events and CHECK
constraints (their code is MySQL SQL), the first 200 of each by name. `warnings` names a server that
cannot share a snapshot, tables in a storage engine without transactions (MyISAM, MEMORY, …; read as
they are at that moment), and a trusted certificate. Errors are fixed messages, never the server's
text; every failure before sign-in has the single connection-failure message and timing of the
PostgreSQL migration.

```json
POST /api/projects/migrate/mysql
{ "teamId": "…", "connectionString": "…", "name": "shop",
  "tables": ["public.orders", "public.customers"], "includeIndexes": true, "includeForeignKeys": true }
```

`tables` (as `public.name`, at most 5000; a name may hold any character MySQL allows) defaults to every
base table of the database. The options and the answer are those of the PostgreSQL migration.

How the copy runs:

- One snapshot: `START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY` on one connection, in UTC.
  The catalogue (`information_schema`) and every table are read on it. A table whose copy fails ends that
  connection; the tables after it are read on a new one, and the report says so.
- The schema is written by basefyio from the catalogue, by the table below: columns, `NOT NULL`,
  defaults, primary keys (AUTO_INCREMENT becomes `GENERATED BY DEFAULT AS IDENTITY`), unique and
  ordinary B-tree indexes, then the rows, then foreign keys, enum checks and `NOT NULL` on date columns;
  identities continue past the source's AUTO_INCREMENT position.
- Each table is one `SELECT` streamed into one `COPY … FROM STDIN` in the project, as the project's own
  role: a table the project refuses is copied not at all, never half. A value that cannot be carried
  exactly (a NUL character in text, bytes that are not UTF-8 in a text column) fails its table with that
  reason in `tables[].note`, and the copy goes on.
- Not migrated and listed: full-text, spatial, prefix and functional indexes; foreign keys to another
  database; `ON UPDATE CURRENT_TIMESTAMP`; generated columns (copied as plain values); defaults
  PostgreSQL cannot read. Text columns with a case-insensitive collation are named once: in PostgreSQL
  their comparisons, unique keys and sorting are case-sensitive.

| MySQL | PostgreSQL | Note |
|---|---|---|
| `tinyint(1)` | `boolean` | only when every value is 0, 1 or NULL; otherwise `smallint`, with a warning |
| `tinyint`, `tinyint unsigned`, `smallint` | `smallint` | |
| `smallint unsigned`, `mediumint` (both), `int` | `integer` | |
| `int unsigned`, `bigint` | `bigint` | |
| `bigint unsigned` | `numeric(20,0)` | `bigint` when it is AUTO_INCREMENT |
| `decimal(p,s)`, `numeric(p,s)` | `numeric(p,s)` | every digit kept |
| `float` | `real` | |
| `double`, `real` | `double precision` | |
| `bit(1)` | `boolean` | |
| `bit(n)` | `bit(n)` | |
| `char(n)`, `varchar(n)` | `char(n)`, `varchar(n)` | |
| `tinytext` … `longtext` | `text` | |
| `binary`, `varbinary`, `tinyblob` … `longblob` | `bytea` | |
| `date` | `date` | zero dates (`0000-00-00`) become NULL and are counted |
| `datetime(p)` | `timestamp(p)` | zero dates become NULL and are counted |
| `timestamp(p)` | `timestamptz(p)` | read in UTC |
| `time(p)` | `interval` | MySQL `TIME` is a duration (-838:59:59 to 838:59:59) |
| `year` | `smallint` | |
| `json` | `jsonb` | |
| `enum(…)` | `text` | with a CHECK constraint on the allowed values |
| `set(…)` | `text[]` | |
| spatial types (`geometry`, `point`, …) | `text` | as WKT, with a warning |
| `uuid` (MariaDB) | `uuid` | |
| `inet4`, `inet6` (MariaDB) | `inet` | |
| any other type | `text` | with a warning; never left out silently |

Limits: the selected tables may hold at most the database size of the team's plan, and never more
than `MIGRATION_MYSQL_MAX_SOURCE_BYTES` (default 50 GiB); the run holds to it as it streams. A source
with more than 5000 tables is refused; a run is stopped after 8 hours; one migration runs per team at a
time, whatever its source (409 otherwise). Connection checks and starts are limited as for the
PostgreSQL migration (429). The credentials are sealed in the job while it runs and cleared when it
ends; they are never logged or stored with the project.

### SQL Server migration

Copy a SQL Server database into a new basefyio project: SQL Server 2016 or newer, Azure SQL Database and
Azure SQL Managed Instance. The source is only read. Behind a feature flag (`MIGRATION_SOURCE_MSSQL`, off
by default): while it is off both routes answer 404 (before the body is validated) and `GET
/api/projects/migrate/sources` does not list `mssql`; while it is on the answer has `"mssql": true`. One
database is copied; every table of every schema lands in the project's `public` schema under its own
name, or as `<schema>_<table>` when another schema holds a table of the same name (`dbo` keeps the plain
name). A name that still collides is listed in `notMigrated`.

```json
POST /api/projects/migrate/mssql/validate
{ "teamId": "…", "connectionString": "Server=tcp:myserver.database.windows.net,1433;Initial Catalog=shop;User ID=reader;Password=…" }
```

`connectionString` may be an ADO.NET string (`Server=…;Database=…`, `Initial Catalog`, `User ID`/`UID`,
`Password`/`PWD`, values in `{…}` when they hold `;`), a JDBC string
(`[jdbc:]sqlserver://host:port;databaseName=…;user=…;password=…`) or a URL
(`mssql://user:password@host:port/database`, also `sqlserver://`). Instead, give the separate fields
`host`, `port` (default 1433), `database`, `user` and `password`; sending both forms is a 400, except
`database` next to a string that names none. Without a database, validate signs in to `master` and lists
the databases ([Picking the database](#picking-the-database)); a start needs one.
Only host, port, user, password and database are read from a string. Refused: a setting that turns
encryption off or makes it optional (`Encrypt=False`, `Encrypt=Optional`, …), Windows and Microsoft Entra
ID sign-in (`Integrated Security`, an `Authentication` other than `SqlPassword`; only SQL Server logins), named instances
(`host\instance`: give the instance's port), named pipes and shared memory, failover partners and
multi-subnet failover, and lists of hosts. `TrustServerCertificate` in a string is ignored; only the
`trustCertificate` field turns verification off.

The connection is always encrypted: the API dials the checked address and the TLS handshake (TLS 1.2,
inside SQL Server's pre-login) completes before the login is sent; a server that does not offer
encryption is refused before sign-in. The certificate is verified against the host name with the
system's trust store; `caCertificate` (PEM, at most 16 KB) adds the server's CA, and
`"trustCertificate": true` is the explicit opt-in for a self-signed server (still encrypted,
`tls.verified: false`). The address rules are those of the PostgreSQL migration (public addresses only,
the same refused ports, the name checked again on every connection). A server that redirects the
connection to another host (Azure SQL's `Redirect` connection policy, read-only routing) is refused: use
the `Proxy` connection policy, or connect to the host that answers. The session meters what the server
sends (`MIGRATION_MSSQL_*` limits).

The answer has the shape of the PostgreSQL one (`version` is for example `"SQL Server 2022 (16.0.4135)"`
or `"Azure SQL Database"`); each table also has `source`, the `schema.table` it comes from. `canWrite` is
true when the login holds INSERT, UPDATE, DELETE or ALTER permission on the database or on any of its
tables, or is a member of `sysadmin`, `db_owner`, `db_datawriter` or `db_ddladmin`. It is a warning, not a refusal. A login that
can only read is safer:

```sql
CREATE LOGIN basefyio_reader WITH PASSWORD = '…';        -- in master
CREATE USER basefyio_reader FOR LOGIN basefyio_reader;  -- in your database
ALTER ROLE db_datareader ADD MEMBER basefyio_reader;
GRANT VIEW DEFINITION TO basefyio_reader;
```

`notMigrated` lists views, stored procedures and functions, triggers, CHECK constraints, sequences,
synonyms, user-defined types and full-text indexes (their code is T-SQL), the first 200 of each by name.
`warnings` names a database without SNAPSHOT isolation, memory-optimized tables, tables renamed to
`schema_table`, and a trusted certificate. Errors are fixed messages, never the server's text; every
failure before sign-in has the single connection-failure message and timing of the PostgreSQL migration.

```json
POST /api/projects/migrate/mssql
{ "teamId": "…", "connectionString": "…", "name": "shop",
  "tables": ["public.orders", "public.sales_customers"], "includeIndexes": true, "includeForeignKeys": true }
```

`tables` (as `public.<name>`, the name a table lands under; at most 5000) defaults to every user table
of the database. The options and the answer are those of the PostgreSQL migration.

How the copy runs:

- One snapshot: when the database allows SNAPSHOT isolation (`ALLOW_SNAPSHOT_ISOLATION ON`), the
  catalogue and every table are read in one SNAPSHOT transaction on one connection. Otherwise each table
  is read as it is at that moment with READ COMMITTED (row versions when `READ_COMMITTED_SNAPSHOT` is on,
  shared locks when not), and `warnings` says so. The session runs with a low deadlock priority and a
  lock timeout, so it gives way to the source's own work. A table whose copy fails ends that connection;
  the tables after it are read on a new one, and the report says so.
- The schema is written by basefyio from the catalogue (`sys.*` views), by the table below: columns,
  `NOT NULL`, defaults, primary keys (IDENTITY becomes `GENERATED BY DEFAULT AS IDENTITY` with its seed
  and increment), unique and ordinary B-tree indexes (descending keys and `INCLUDE` columns kept), then the
  rows, then foreign keys with their `ON UPDATE` / `ON DELETE` actions; identities continue past the
  source's last identity value.
- Each table is one `SELECT` streamed into one `COPY … FROM STDIN` in the project, as the project's own
  role: a table the project refuses is copied not at all, never half. Exact numbers, dates and times are
  converted to text by the server, so no digit is lost. A value that cannot be carried exactly (a NUL
  character, a lone UTF-16 surrogate) fails its table with that reason in `tables[].note`; a table the
  source cannot read names only the SQL Server error number. The copy goes on.
- Not migrated and listed: computed columns (copied as plain values), system versioning of temporal
  tables (the period columns are copied), rowversion columns (copied as bytes), XML, spatial,
  columnstore, filtered and disabled indexes, disabled foreign keys, and defaults PostgreSQL cannot read.
  Text columns with a case-insensitive collation are counted once: in PostgreSQL their comparisons,
  unique keys and sorting are case-sensitive.

| SQL Server | PostgreSQL | Note |
|---|---|---|
| `bit` | `boolean` | |
| `tinyint`, `smallint` | `smallint` | |
| `int` | `integer` | |
| `bigint` | `bigint` | |
| `decimal(p,s)`, `numeric(p,s)` | `numeric(p,s)` | every digit kept; an IDENTITY `decimal(p,0)` up to 18 digits becomes `bigint` |
| `money`, `smallmoney` | `numeric(19,4)`, `numeric(10,4)` | |
| `float` | `double precision` | |
| `real` | `real` | |
| `char(n)`, `nchar(n)` | `char(n)` | |
| `varchar(n)`, `nvarchar(n)` | `varchar(n)` | `(max)` becomes `text` |
| `text`, `ntext` | `text` | |
| `binary`, `varbinary`, `image` | `bytea` | |
| `rowversion` (`timestamp`) | `bytea` | its values no longer change on update |
| `date` | `date` | |
| `datetime` | `timestamp(3)` | |
| `smalldatetime` | `timestamp(0)` | |
| `datetime2(p)` | `timestamp(p)` | at most 6 fraction digits: the seventh is dropped, not rounded |
| `datetimeoffset(p)` | `timestamptz(p)` | the same instant; the offset is not kept |
| `time(p)` | `time(p)` | at most 6 fraction digits |
| `uniqueidentifier` | `uuid` | |
| `xml` | `xml` | |
| `json` | `jsonb` | |
| `sql_variant` | `text` | with a warning |
| `geography`, `geometry` | `text` | as WKT, with a warning |
| `hierarchyid` | `text` | as its path (`/1/2/`), with a warning |
| .NET (CLR) types | `bytea` | with a warning |
| any other type | `text` | with a warning; never left out silently |

Limits: the selected tables may hold at most the database size of the team's plan, and never more
than `MIGRATION_MSSQL_MAX_SOURCE_BYTES` (default 50 GiB); the run holds to it as it streams. A source
with more than 5000 tables is refused; a run is stopped after 8 hours; one migration runs per team at a
time, whatever its source (409 otherwise). Connection checks and starts are limited as for the
PostgreSQL migration (429). The credentials are sealed in the job while it runs and cleared when it
ends; they are never logged or stored with the project.

### PocketBase migration

Copy the collections of a PocketBase server into a new basefyio project with a relational database
(PostgreSQL). The source is only read. Behind a feature flag (`MIGRATION_SOURCE_POCKETBASE`, off by
default): while it is off both routes answer 404 (before the body is validated) and `GET
/api/projects/migrate/sources` does not list `pocketbase`; while it is on the answer has
`"pocketbase": true`. Every base and auth collection becomes a table in the project's `public` schema
under its own name; view collections and PocketBase's own system collections are not copied.

```json
POST /api/projects/migrate/pocketbase/validate
{ "teamId": "…", "url": "https://pb.example.com", "email": "admin@example.com", "password": "…" }
```

`url` is the server's address (`https://` only, at most 512 characters, port 443 or 1024 to 65535, no
login, query or fragment); a trailing `/_/` (the dashboard) or `/api` is dropped. Sign in with a
superuser's `email` and `password`, or send `token`, a superuser auth token, instead (never both: 400).
Reading every collection's records needs a superuser: PocketBase has no read-only administrator, so
`canWrite` is always true and `writeWarning` says so. Create a superuser for the migration and delete
it when the copy is done.

Every request goes through the migration's address checks (public addresses only, the name checked again
on every request, the refused ports of the PostgreSQL migration) and verified TLS; `caCertificate` (PEM,
at most 16 KB) adds the server's CA, and `"trustCertificate": true` is the explicit opt-in for a
self-signed server (`tls.verified: false`). Redirects are not followed. Each check and each run signs in
once (a `POST` to PocketBase's `/api/collections/_superusers/auth-with-password`, or to
`/api/admins/auth-with-password` on a server older than 0.23; none with a token) and then sends only `GET`
requests: the collection list and the records. Answers are
capped (`MIGRATION_POCKETBASE_*` limits). Errors are fixed messages, never the server's text: a refused
login reads "PocketBase refused the superuser email and password, or the token."; anything that is not a
PocketBase answer reads as the single connection failure of the PostgreSQL migration.

The answer has the shape of the SQL Server one. `version` is `"PocketBase 0.23 or newer"` or
`"PocketBase (before 0.23)"` (PocketBase does not report its exact version); `database` is the first
label of the host name; `tables` are the collections that will be copied, each with `source` (the
collection name, with ` (auth)` for an auth collection); `sizeBytes` and each table's `bytes` are
estimates from a sample of 20 records. `notMigrated` lists the system collections, view collections,
each auth collection (its passwords and sign-in settings), the number of file fields, the number of API
rules, and hooks, settings, logs and backups.

```json
POST /api/projects/migrate/pocketbase
{ "teamId": "…", "url": "https://pb.example.com", "email": "admin@example.com", "password": "…",
  "name": "shop", "tables": ["public.posts", "public.authors"], "includeIndexes": true, "includeForeignKeys": true }
```

`tables` (as `public.<collection>`) defaults to every listed collection. The options and the answer are
those of the PostgreSQL migration.

How the copy runs:

- The schema is written by basefyio from the collection list: one column per field, the record `id` as
  `text` primary key, `created` with `DEFAULT CURRENT_TIMESTAMP`, the collection's plain column indexes
  (unique ones too, and `WHERE col != ''` as `WHERE (col <> '')`), then the records, then foreign keys for
  single relations whose target collection is copied too (`ON DELETE CASCADE` when the relation cascades,
  `NO ACTION` when it is required, `SET NULL` otherwise). An index on an expression, with `COLLATE NOCASE`
  or another `WHERE` is listed in `notMigrated`.
- Records are read in pages of up to 500, in `id` order with a keyset filter (`id > last`), asking only
  for the copied fields; a page that is too large is read again in smaller pages. Each page is streamed
  into one `COPY … FROM STDIN` per collection in the project. There is no single snapshot: a record
  written during the copy may or may not come across.
- Auth collections are copied without `password` and `tokenKey`; their `email`, `emailVisibility`,
  `verified` and your own fields come across. These accounts cannot sign in to basefyio with their
  PocketBase passwords.
- File fields keep the file names; the files themselves are not copied (copy them from `pb_data/storage`
  or the server's S3 bucket to basefyio Storage). JSON numbers keep every digit the server sent.
- Empty values: an empty date and an empty single relation become `NULL`; empty text stays `''`, an
  empty number `0`, an empty multi-value field `{}`, as PocketBase stores them.

| PocketBase | PostgreSQL | Note |
|---|---|---|
| `id` | `text PRIMARY KEY` | |
| `text`, `editor`, `email`, `url` | `text` | |
| `number` | `double precision` | |
| `bool` | `boolean` | |
| `date` | `timestamptz` | an empty date becomes `NULL` |
| `autodate` (`created`, `updated`) | `timestamptz` | set on create: `DEFAULT CURRENT_TIMESTAMP`; the refresh on update is not migrated |
| `select` (one value / several) | `text` / `text[]` | |
| `json` | `jsonb` | |
| `file` (one / several) | `text` / `text[]` | the file names only |
| `relation` (one) | `text` | foreign key when the target collection is copied too |
| `relation` (several) | `text[]` | the record ids, without a foreign key |
| `geoPoint` | `jsonb` | `{"lon": …, "lat": …}` |
| `password` (auth collections) | not migrated | |
| any other type | `jsonb` | with a warning |

Limits: the selected collections may hold at most the database size of the team's plan, and never more
than `MIGRATION_POCKETBASE_MAX_SOURCE_BYTES` (default 50 GiB); the run holds to it as it streams. A
server with more than 1000 collections is refused; a run is stopped after 8 hours; one migration runs per
team at a time, whatever its source (409 otherwise). Connection checks and starts are limited as for the
PostgreSQL migration (429). The login is sealed in the job while it runs and cleared when it ends; it is
never logged or stored with the project.

### Appwrite migration

Copy the databases of an Appwrite project (Appwrite Cloud or self-hosted, 1.0 or newer) into a new basefyio
project with a relational database (PostgreSQL). The source is only read. Behind a feature flag
(`MIGRATION_SOURCE_APPWRITE`, off by default): while it is off both routes answer 404 (before the body is
validated) and `GET /api/projects/migrate/sources` does not list `appwrite`; while it is on the answer has
`"appwrite": true`. Every collection becomes a table in the project's `public` schema.

```json
POST /api/projects/migrate/appwrite/validate
{ "teamId": "…", "endpoint": "https://fra.cloud.appwrite.io/v1", "projectId": "…", "apiKey": "…", "databaseId": "main" }
```

`endpoint` is the project's API endpoint (`https://` only, at most 512 characters, port 443 or 1024 to
65535, no login, query or fragment; the trailing `/v1` may be left out). `projectId` and `databaseId` are
Appwrite IDs (up to 36 of `a-z A-Z 0-9 . - _`). Without `databaseId` every database of the project is
copied (at most 100), and the validate answer adds `databases` (`[{ "name": "<database ID>", "label":
"<its name>", "sizeBytes": null }]`, read from the same databases request, at most 200) with
`databaseLimit` and `moreDatabases`, so one database can be picked instead: validate again with its ID. `apiKey` is an API key of the project; the migration needs the read scopes
`databases.read`, `collections.read`, `attributes.read` and `documents.read` and nothing more. basefyio
cannot read a key's scopes, so `canWrite` is always true and `writeWarning` asks for a read-only key.

Every request goes through the migration's address checks (public addresses only, the name checked again
on every request, the refused ports of the PostgreSQL migration) and verified TLS; `caCertificate` (PEM,
at most 16 KB) adds the server's CA, and `"trustCertificate": true` is the explicit opt-in for a
self-signed server (`tls.verified: false`). Redirects are not followed. Only `GET` requests are sent:
`/v1/health/version` without any key (Appwrite refuses an API key on that public route), then, with the
project and the key in the `X-Appwrite-Project` and `X-Appwrite-Key` headers, the databases, their collections (with attributes and indexes; `/attributes` when the listing has none)
and pages of documents. Answers are capped (`MIGRATION_APPWRITE_*` limits). Errors are fixed messages,
never the server's text: "Appwrite refused the API key for this project.", "Appwrite has no project with
this ID at this endpoint.", "The Appwrite project has no database with this ID.", and a missing scope
names the scopes above; anything that is not an Appwrite answer reads as the single connection failure of
the PostgreSQL migration.

The answer has the shape of the SQL Server one. `version` is `"Appwrite 1.6.1"` (from
`/v1/health/version`); `user` is the project ID; `database` is the database's name (its ID when the name
is not a plain identifier), or the project ID when several databases are copied; `tables` are the
collections, each with `source` (`database/collection name` when several databases are copied or the
table is named by ID); `sizeBytes` and each table's `bytes` are estimates from a sample of 20 documents.
Appwrite counts at most 5000 documents per collection: for a collection at that count `rows` and `bytes`
are null and `warnings` says so. `notMigrated` lists permissions and the services that are not read.

```json
POST /api/projects/migrate/appwrite
{ "teamId": "…", "endpoint": "https://fra.cloud.appwrite.io/v1", "projectId": "…", "apiKey": "…",
  "name": "shop", "tables": ["public.posts", "public.authors"], "includeIndexes": true, "includeForeignKeys": true }
```

`tables` (as `public.<table>`) defaults to every listed collection. The options and the answer are those
of the PostgreSQL migration.

How the copy runs:

- Table names: the collection's name when it is a plain identifier (`[A-Za-z_][A-Za-z0-9_]*`), otherwise
  its ID; with several databases, a name two databases share becomes `<databaseId>_<name>`.
- The schema is written by basefyio from the attributes: the document `$id` as `id text PRIMARY KEY`,
  `$createdAt` as `created_at` (`DEFAULT CURRENT_TIMESTAMP`) and `$updatedAt` as `updated_at` (an
  attribute already named `id`, `created_at` or `updated_at` keeps that name, and the document field lands
  in `"$id"`, `"$createdAt"` or `"$updatedAt"` instead), one column per available attribute, key and
  unique indexes with their order, then the documents, then foreign keys for relationships to one document
  whose collection is copied too. A relationship's `onDelete` (`cascade`, `restrict`, `setNull`) maps onto
  the foreign key on the child side; the parent side's key is `ON DELETE SET NULL`. Required flags and
  defaults are not carried. Full-text and spatial indexes, and attributes or indexes whose status is not
  `available`, are listed in `notMigrated`.
- Documents are read in pages of up to 250 with `cursorAfter` (JSON queries on Appwrite 1.5 and newer,
  the older text form before), so none is read twice; a page that is too large is read again in smaller
  pages. Related documents that Appwrite returns expanded are reduced to their `$id`. Each collection is
  streamed into one `COPY … FROM STDIN` in the project. There is no single snapshot: a document written
  during the copy may or may not come across, and a document deleted while it is the page cursor fails
  that table.
- 64-bit integers keep every digit. `$permissions`, `$sequence`, `$databaseId` and `$collectionId` are
  not copied.
- Not migrated: users and teams (Auth), storage buckets and files, functions, messaging, sites, and
  collection and document permissions (add row-level security policies in basefyio).

| Appwrite | PostgreSQL | Note |
|---|---|---|
| `$id` | `text PRIMARY KEY` (`id`) | |
| `$createdAt`, `$updatedAt` | `timestamptz` (`created_at`, `updated_at`) | the refresh of `updated_at` on update is not migrated |
| `string` (size n) | `varchar(n)` | `text` above 10485760 characters |
| `string` with format `email`, `url`, `ip`, `enum` | `varchar(n)` | the enum's values are not enforced |
| `integer` | `bigint` | |
| `double` (float) | `double precision` | |
| `boolean` | `boolean` | |
| `datetime` | `timestamptz` | |
| any of these as an array | the same type as an array (`varchar(n)[]`, `bigint[]`, …) | |
| `relationship` to one document | `text` | foreign key when the related collection is copied too |
| `relationship` to several documents | `text[]` | the document ids, without a foreign key |
| `point`, `line`, `polygon` | `jsonb` | |
| any other type | `jsonb` | with a warning |

Limits: the selected collections may hold at most the database size of the team's plan, and never more
than `MIGRATION_APPWRITE_MAX_SOURCE_BYTES` (default 50 GiB); the run holds to it as it streams. A project
with more than 1000 collections is refused; a run is stopped after 8 hours; one migration runs per team at
a time, whatever its source (409 otherwise). Connection checks and starts are limited as for the
PostgreSQL migration (429). The API key is sealed in the job while it runs and cleared when it ends; it is
never logged or stored with the project.

### Couchbase migration

Copy a Couchbase bucket (Couchbase Server 7.0 or newer, and Capella) into a new basefyio project. The
source is only read. Each collection of the bucket becomes a document collection of the project
(`db.<collection>` in the SDK). Behind a feature flag (`MIGRATION_SOURCE_COUCHBASE`, off by default):
while it is off both routes answer 404 (before the body is validated) and `GET
/api/projects/migrate/sources` does not list `couchbase`.

```json
POST /api/projects/migrate/couchbase/validate
{ "teamId": "…", "connectionString": "couchbases://cb.ab1cd.cloud.couchbase.com", "bucket": "travel-sample",
  "username": "basefyio_reader", "password": "…", "sampleSize": 100 }
```

Give either `connectionString` (a `couchbases://` string with up to 8 hosts) or `host` with an optional
`port` (default 18093), never both. The migration reads through the cluster's Query service over
HTTPS only, never the data service or an SDK: a plain `couchbase://` string is refused, a port in the
string other than 18093 is refused (it would name the data service), a user name or password inside
the string is refused (they are their own fields), and the string's parameters are ignored. A string
with a single name is looked up as the `_couchbases._tcp.<name>` SRV record (Capella publishes one);
its targets (only those inside the name's own domain, as for `mongodb+srv://`) are the nodes tried,
lowest priority first, always on the Query service port. `bucket` is
the bucket to copy (letters, digits, `.`, `_`, `-`, `%`); without it, validate lists the buckets the
login can see (`SELECT RAW b.name FROM system:buckets`, no sizes; see
[Picking the database](#picking-the-database)), and a start needs one. `sampleSize` (1 to 1000, default 100) is the
number of documents per collection read for the proposal (64 MB of samples in all).

The connection is always TLS 1.2 or newer, verified against the host name with the system's trust
store; `caCertificate` (PEM, at most 16 KB) adds the cluster's CA (Capella: the cluster's security
certificate), and `"trustCertificate": true` is the explicit opt-in for a self-signed cluster
(encrypted, not verified; the answer says `tls.verified: false`). Every host must resolve only to
public addresses (the same rules as the other sources), redirects are not followed, every request
checks the name again and connects to the checked address, and an answer is buffered up to
`MIGRATION_COUCHBASE_MAX_RESPONSE_BYTES`. Every statement is sent with the Query service's `readonly`
flag, so the server itself refuses anything but a read; bucket, scope and collection names are checked
against Couchbase's naming rules before they are written into a statement, and values travel as
positional parameters. The cluster must accept connections to its Query service from basefyio's
addresses.

The answer:

```json
{
  "valid": true, "host": "cb-0.ab1cd.cloud.couchbase.com:18093", "bucket": "travel-sample", "user": "basefyio_reader",
  "version": "Couchbase Server 7.6.2", "sizeBytes": 31457280, "maxSourceBytes": 2147483648, "tooLarge": false,
  "collectionCount": 6, "estimatedDocuments": 63288,
  "collections": [{ "unit": "inventory.hotel", "kind": "collection", "estimatedRows": 917, "estimatedBytes": 2097152 }],
  "proposal": { "version": 1, "source": "couchbase", "target": "NOSQL", "units": [ … ], "notMigrated": [ … ],
                "estimate": { … }, "notes": [ … ] },
  "canWrite": false, "warnings": [], "tls": { "verified": true }
}
```

A unit is `scope.collection`. Its basefyio name: the default collection (`_default._default`) takes the
bucket's name, a collection of the default scope keeps its own name, any other is `scope_collection`;
characters a collection name may not hold become `_`, and names that meet get `_2`, `_3`, … in sorted
order. The system scope is left out. `sizeBytes` and `estimatedBytes` are estimates (document count
times the average encoded size of a sample of 20). `canWrite` is true when the user holds a role that
can change data or definitions in the bucket (or its roles cannot be read); it is a warning, not a
refusal. A user with only the Data Reader (`data_reader`) and Query Select (`query_select`) roles on the
bucket is enough.

Documents come across as the JSON the cluster stores: a number that a double cannot hold exactly (an
integer beyond 2^53, more than 15 significant digits) is kept as its decimal text and counted in
`warnings`. Every document keeps its key as `_id` (so `findOne({ _id: "<key>" })` finds it); a document
that has its own `_id` field with another value keeps it as `_source_id` (when that name is taken too,
the value is reported under `notMigrated`). Binary documents and documents that are a bare JSON value
are skipped and listed by key. Documents created and modified times are not copied (Couchbase keeps no
creation time).

`notMigrated` lists what will not come: collections that cannot be read in key order (no primary index
on a server before 7.6: "create one with `CREATE PRIMARY INDEX ON` the collection, or use Couchbase
Server 7.6 or newer"), Couchbase indexes (add collection field indexes in basefyio), SQL++ user-defined
functions, Eventing functions, Search and Analytics definitions, XDCR and document expiry (TTL), and
the documents the sample shows will be skipped (larger than 1024 KB, nested deeper than 8 levels,
arrays longer than 1000, field names with `.` or a leading `$`). Errors are fixed messages, never the
server's text; every failure before the cluster answers has the one connection-failure message and
answers after the same time (20 s), as for the other sources.

```json
POST /api/projects/migrate/couchbase
{ "teamId": "…", "connectionString": "…", "bucket": "travel-sample", "username": "…", "password": "…",
  "name": "travel", "proposal": { … } }
```

`proposal` is the validate answer's proposal as the user approved it (a unit with `"skip": true` is
not copied); the names must be the ones validate proposed. The answer is `{ jobId, project: { id,
name, slug }, reimport: false }`; status, events and cancel are the import-job routes above, and
cancelling deletes the new project.

How the copy runs: each collection is read in key order (`META().id`), 200 documents at a time (a page
above the response limit is read again in halves, down to one document), and written as upserts with a
row id derived from the bucket, the collection and the key, so a page read twice is written once. A
document larger than 1024 KB is reported without its body being sent. A read that fails reconnects and
continues after the last key written (three times, then the job fails). A collection whose name is
taken by a table is not written. The report has `tables[]` and `notMigrated[]`, as for the other
sources. At the end, realtime is switched on for every migrated collection.

Limits: the selected collections may hold at most the database size of the team's plan and never more
than `MIGRATION_COUCHBASE_MAX_SOURCE_BYTES` (default 50 GiB); a run is stopped after 8 hours; one
migration runs per team at a time, whatever its source (409 otherwise). Connection checks are limited
to 10 per user per minute and 20 different clusters per team per day; starts to 5 per user and 10 per
team every 10 minutes (429). The credentials are sealed in the job while it runs and cleared when it
ends; they are never logged or stored with the project.

### Repairing primary keys

```json
POST /api/projects/:id/import-supabase/repair-keys
{ "supabaseUrl": "…", "serviceRoleKey": "…", "databasePassword": "…", "dryRun": true, "tables": ["orders"] }
```

The source credentials are entered again because the platform keeps neither. `tables` (at most
200) defaults to every table without a key. A key is added only where the rows here are unique and
non-null on it, one table per transaction. The answer is `{ dryRun, examined, added, wouldAdd,
skipped, failed, pending, results: [{ table, columns, status, duplicateGroups?, nullRows?, sql?,
error? }] }` with `status` one of `present`, `added`, `would_add`, `no_source_key`,
`column_missing`, `not_unique`, `failed`, `pending`. A call has a 60-second budget; run it again to
finish `pending` tables.

### Archive import

`POST /api/projects/import-export-zip` takes `multipart/form-data` with the archive in the field
`file` and the fields `teamId`, `nameMode` (`existing` keeps the exported name, `new` uses
`newProjectName`) and optional `existingProjectId` to overwrite a project instead of creating one. Overwriting also
requires `confirmProjectName`, the exact name of the target project; without it the request is
refused with 400 and nothing is written. An archive that holds none of `manifest.json`,
`project.json` or `database/dump.sql`, and a file that is not a ZIP, are refused with 400 before any
project is created.
It restores the database dump, the auth users and the storage objects found in the archive and
answers `{ project: { id, name, slug }, importedName, appliedName, warnings }`. The upload is held in
memory; for large projects prefer restoring a stored backup (below).

**What a restore brings back.** The database dump keeps table and column privileges (exports made
before 2026-12-07 were taken without them). The grants are replayed onto the restoring project's own
roles: the source project's owner and read-only roles become the target's, `anon`, `authenticated`,
`service_role` and `PUBLIC` are kept, and a grant naming any other role is skipped. While the dump
replays, new tables get no automatic API grants, so a table that was closed to the API stays closed;
afterwards the project's Settings → Data access default grants are put back. Row-level security
flags and policies come with the dump. A restore **as a new project** also takes the source project's
Data access settings and its realtime switches from `project.json`. An archive without privileges
restores as before (the project's default grants apply) and says so in `warnings`.

**Extensions and skipped tables.** A dump that creates extensions (for example `vector`) cannot do so
as the project's own role, so before the dump replays the platform creates the extensions it names
as the platform admin login, but only those on the platform's extension list (the same list the
Extensions page and preview branches use: `uuid-ossp`, `pgcrypto`, `pg_trgm`, `citext`, `hstore`,
`unaccent`, `fuzzystrmatch`, `btree_gin`, `btree_gist`, `intarray`, `ltree`, `tablefunc`, `cube`,
`earthdistance`, `vector`, `postgis`, `pg_stat_statements`). An extension outside the list is never
created and, like one that could not be created, is named in `warnings`. A table the server refused
to create (for instance because its column type belongs to a missing extension) is not restored with
its rows; `warnings` lists up to ten such tables with the first error, so a partial import is never
silent.

**Overwrite.** Restoring into an existing project first saves the current database as a plain
archive in Cloud Backups (`<projectId>/pre-restore-<slug>-<time>.zip`, kept 24 hours like any
export; if that copy cannot be made, nothing is written). It then drops the tables, views and
sequences the project role owns that the backup does not have (platform schemas such as `storage`
and `auth` are never touched), and replays the dump. The response carries `rollbackCopy` with the
copy's key.

**Auth users.** `auth/users.json` brings users back with their id, blocked state, e-mail confirmation,
names, phone number, creation time, `app_metadata` and `user_metadata`, a hundred at a time. A user
that already exists in the project is left alone. User ids are unique across the platform, so a
restore as a new project while the source project still exists gives the users new ids; `warnings`
says how many, and also how many existing users have another id than the backup names.

**Not in a backup.** Auth users are recreated without their passwords (password hashes are not
exported); they sign in after a password reset. Flows, webhooks and secrets are not exported. Both
are listed in `warnings`.

### Data import (CSV, XLSX, JSON)

CSV files are read piece by piece and have no size limit of their own. Excel and JSON files are read in one
piece and are limited to 200 MB; save larger ones as CSV.

The job answers `{ rowsRead, rowsInserted, rowsUpdated, rowsSkippedConflict, rowsBad, errorKey }`; a row that cannot be
read or does not fit its column type is counted in `rowsBad` and listed in the `/errors` CSV with the reason. The dashboard
shows this summary when the job ends. When a new table is created with the conflict mode Skip or Update, the chosen conflict
columns become a `UNIQUE` constraint; if the import fails, the half-created table is dropped. The job routes check that the job
belongs to the project and that the caller is a member of it.

## Export, backups and point-in-time recovery

| Method | Path | Tier | Purpose |
|---|---|---|---|
| POST | `/api/projects/:id/export` | session · token `backups:write` | `{ includeDatabase?, includeAuth?, includeStorage?, includeConfig? }` → `{ jobId }` |
| GET | `/api/projects/:id/export/jobs/:jobId` | session · token `backups:read` | one export job: `{ id, state, progress, result?, fileAvailable, failedReason? }`; 404 once the job record is gone |
| GET | `/api/projects/:id/export/jobs/:jobId/status` | session · token `backups:read` | the same body (200 `{ error }` when the job is gone) |
| GET | `/api/projects/:id/export/jobs/:jobId/events` | session · token `backups:read` | the same as a server-sent event stream |
| GET | `/api/projects/:id/export/jobs/:jobId/download` | session · token `backups:read` | the finished archive (`application/zip`); 404 when the job is gone, 410 when the file has expired |
| GET | `/api/projects/:id/backups` | session · token `backups:read` | stored archives: manual exports and nightly backups |
| POST | `/api/projects/:id/backups/restore` | session · token `backups:write` | restore a stored archive into this or a new project (the dashboard defaults to a new project; overwriting asks for the project name) |
| GET | `/api/projects/:id/backups/download?objectKey=&kind=manual\|auto` | session · token `backups:read` | download one cloud backup as a zip, decrypted when it is stored encrypted |
| DELETE | `/api/projects/:id/backups?objectKey=` | session · token `backups:write` | delete a manual export (owner, or a role allowed to delete projects); nightly backups follow their retention and cannot be deleted |
| GET | `/api/projects/:id/pitr/window` | session · token `backups:read` | the range of instants the database can be recovered to |
| POST | `/api/projects/:id/pitr/restore` | session · token `backups:write` | `{ targetTime }` — start recovering the database to that instant → 202 job |
| GET | `/api/projects/:id/pitr/restore/:jobId` | session · token `backups:read` | one restore job: status, phase, message, outcome |
| GET | `/api/projects/:id/pitr/status` | session · token `backups:read` | the project's newest restore job, `{ job: … \| null }` |
| POST | `/api/projects/pitr/run-base-backup` | root | take a physical base backup of the whole cluster now |

Storage in an export: a file that cannot be read is left out and listed with its reason in
`storage/not-exported.json`; `result.storage.missing` is the number of such files.

**Export.** Each part defaults to included. A manual export is kept for 24 hours and then removed
automatically (an hourly sweep); taking a new export does not delete the previous one, but an export older
than 24 hours is gone by then. Download it before then. A job `state` is `waiting`, `active`, `completed`
or `failed`; `fileAvailable` says whether the archive of a completed job can still be downloaded. After the
file has been removed the download answers 410 `This export file has expired`, and once the job record is
gone too, 404 `Export job not found`. The [CLI](./cli.md) wraps these routes as `basefyio backup create|status|download`.

**Stored backups.** `GET …/backups` lists `{ objectKey, filename, size, lastModified, kind:
"manual"|"auto", encrypted }`, newest first. Nightly backups (`auto`, 03:00 UTC, database, auth and
configuration — not storage objects) are kept 14 days. `encrypted` says whether basefyio itself encrypted
that object (AES-256-GCM, file name ending `.enc`): true only for nightly archives on a server that has
both a backup key and local encryption switched on; manual exports are always plain zips, so `false`
there is normal. It says nothing about disk or object-store encryption underneath, which basefyio does not
report. The project's `GET …/backups/health` shows `localEncryption` for the server. Restore with

```json
POST /api/projects/:id/backups/restore
{ "objectKey": "<projectId>/…zip", "kind": "auto", "teamId": "<team id>", "nameMode": "existing", "existingProjectId": "<project id>" }
```

The object key must belong to the project in the path (403 otherwise). An encrypted archive is
decrypted on the way in when the server holds the backup key. The answer is the archive-import
answer above. The request stays open until the restore is done, which for a large backup can take
minutes; keep the client waiting (the dashboard waits up to 20 minutes, then watches for the new project).
While a restore runs, a second restore into the same project (any backup, `existingProjectId`) or of the same backup as a
new project answers `409`, whichever API instance receives it.

**Point in time.** `GET …/pitr/window` answers `{ earliest, latest, continuousFrom, baseBackupCount,
walSegmentCount, retentionDays, mode, exactRecovery, archivingHealthy }`. `mode` is `docker`
(self-hosted), `cluster` (the platform's continuous archive; every instant in the window is exact) or
`unavailable` (exact recovery switched off; restores answer 503). In `cluster` mode a copy of the
current database is saved before anything is written, and a restore can be undone by recovering to the
moment just before it started. `POST …/pitr/restore` takes an ISO timestamp that is not in the
future and answers **202** with a job `{ jobId, status: "queued", phase, message, targetTime, queuePosition, … }`;
the restore runs in the background. Poll `GET …/pitr/restore/:jobId` until `status` is `succeeded`
(`restoredTo`, `exact: true` for a write-ahead-log replay, `exact: false` with an explanatory `message`
when only the nearest snapshot was available) or `failed` (`message` says why and whether the
database changed). One restore per project at a time (409, `details.jobId` names the active one), one
running platform-wide, at most 3 per project per hour (429). How recovery works and what it covers:
[../POINT_IN_TIME_RECOVERY.md](../ops/point-in-time-recovery.md).

## Backup health, restore verification and off-site copies

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:id/backups/health` | session · token `backups:read` | off-site copy state, local encryption and the latest restore verifications |
| GET | `/api/projects/:id/backups/verifications` | session · token `backups:read` | `?limit=` (1–50, default 10) — restore-verification history |
| POST | `/api/projects/:id/backups/verify` | session · token `backups:write` | restore the newest nightly backup into a throwaway database now → 202 `{ verificationId }` |
| POST | `/api/projects/backups/offsite/reconcile` | root | copy whatever the off-site bucket is missing now → 202 `{ message }` |

`GET …/backups/health` answers

```json
{
  "offsite": { "enabled": true, "encrypted": true, "misconfigured": false, "reason": null,
               "endpoint": "…", "bucket": "…",
               "copies": { "<local key>": { "status": "UPLOADED", "createdAt": "…", "encrypted": true, "error": null } } },
  "localEncryption": false,
  "verification": { "enabled": true, "running": false, "latest": { … } },
  "verifications": [ … ]
}
```

A verification record has `id`, `projectId`, `trigger`, `status` (`RUNNING`, `PASSED`, `FAILED`,
`SKIPPED`), `backupObjectKey`, `backupTakenAt`, `archiveBytes`, `tablesExpected`, `tablesRestored`,
`rowsMismatched`, `psqlErrorCount`, `countsCompared`, `details`, `error`, `errorCode`, `requestedBy`, `startedAt`,
`finishedAt` and `durationMs`. `errorCode` (and `offsite.reasonCode`) is `{ code, params? }` for the English text
beside it, or null when there is none. Only one verification runs at a time per API instance (409 while one
is running). Configuration and the schedule: [../BACKUP_OFFSITE_AND_VERIFICATION.md](../ops/backup-offsite-and-verification.md).

## Network access to the database

Who may open a direct database connection (through the pooler) to a project, and whether that connection must use TLS. Both routes need a signed-in session; an API token cannot read or change this.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/projects/:id/network-restrictions` | session | The project's rules: `enabled`, `allowedCidrs`, `tlsRequired`, plus `tlsEnforcedByPlatform` (the pooler refuses unencrypted connections for every project, so the per-project TLS setting has no effect; the dashboard shows it as enforced), `enforced` (whether the pooler applies rules at all) and `clientAddressesVerified` (whether the pooler is known to see real client addresses). Any team member may read it |
| PUT | `/api/projects/:id/network-restrictions` | session | Body `{ "enabled": true, "allowedCidrs": ["203.0.113.0/24"], "tlsRequired": true, "confirmLockout": false }`. `enabled` switches the address list only; `tlsRequired` is independent of it and, when omitted, keeps the stored value. Needs the credentials permission. At most 50 IPv4 or IPv6 ranges; a bare address means a single host. A list that does not contain the caller's own address is refused with `error: "would_lock_out"` unless `confirmLockout` is `true` |

The platform's own access (the API's pooler sidecar) is never subject to these rules. Rules take effect on the
pooler only when the operator turns on `PGBOUNCER_NETWORK_RESTRICTIONS`, or in the database gate in front of the
pooler with `PGBOUNCER_GATE_RULES` (`enforced` is true for either). Until client addresses are known to be real
(`clientAddressesVerified`), the allowlist cannot tell clients apart. See [Network restrictions](../ops/network-restrictions.md).

## Database TLS

Each project gets its own certificate authority and its own database host,
`<project id>.<DB_TLS_HOST_SUFFIX>` (for example `<project id>.db.basefyio.com`), so a client can
connect with `sslmode=verify-full`. The CA may only vouch for that one host (a name constraint), is
valid for ten years and stays the same when the server certificate is renewed (yearly, 30 days
before it ends), so a downloaded CA keeps working. Nothing here exists while the operator leaves
`DB_TLS_HOST_SUFFIX` unset.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/public/projects/:id/database-ca.crt` | none | The project's CA certificate (PEM), as `basefyio-ca.crt` with `Content-Type: application/x-pem-file`. A CA certificate is public, so CI jobs and servers can fetch it with `curl`. Rate limited per address (30 a minute); 404 for an unknown project, before the certificate exists, or while the feature is off |
| GET | `/api/projects/:id/database-tls` | session | Any team member. `{ enabled, available, host, caFingerprintSha256, caExpiresAt, serverCertificateExpiresAt, caDownloadUrl, rootCertFile, direct: { available, port, maxConnections }, verifiedPooler: { available, port } }`. `direct.maxConnections` is how many direct sessions the project may hold at once (null while off). Never a key |

```bash
curl -fsSo basefyio-ca.crt https://api.basefyio.com/api/public/projects/<project id>/database-ca.crt
psql "postgresql://<user>:<password>@<project id>.db.basefyio.com:5432/<database>?sslmode=verify-full&sslrootcert=basefyio-ca.crt"
```

Compare `caFingerprintSha256` with `openssl x509 -in basefyio-ca.crt -noout -fingerprint -sha256`
before trusting a downloaded file.

The direct (unpooled) path goes through the platform's database gate straight to PostgreSQL. It only
accepts TLS, the project's own host name (the client must send it, which every libpq-based client,
node-postgres, pgx and JDBC do), the project's own database and its own login roles (owner,
read-only role, extra login roles). Any other user or database is answered exactly like a wrong
password (`28P01`). `replication` connections are refused. Each project may hold at most
`direct.maxConnections` direct sessions at a time (3 by default), and the endpoint as a whole a fixed
number; beyond that the connection is refused with `53300` and the pooled connection string is the way
to go. A client must finish signing in within 15 seconds. `LISTEN`/`NOTIFY`, advisory locks, session-level prepared
statements and `prisma migrate` work on a direct session. Because the gate terminates TLS, PostgreSQL
offers `SCRAM-SHA-256` without channel binding: `channel_binding=require` fails, the default
`prefer` works.

Prisma does not read `sslmode=verify-full&sslrootcert=` and connects without verifying the server
when given them. For Prisma write `?sslmode=require&sslcert=basefyio-ca.crt&sslaccept=strict`
(the path is relative to `schema.prisma`).

## Custom domains

A hostname of the project's own (for example `api.example.com`) that serves the project's API with its own
certificate. A team may add domains only when its plan includes them (`features.customDomains: true`) or an
operator has granted the team (`CUSTOM_DOMAINS_ALLOWED_TEAMS`); no plan includes them by default while the add-on
has no price. All routes need a signed-in session; an API token cannot
read or change them. While the deployment has not turned the feature on (`CUSTOM_DOMAINS_ENABLED`), `GET` answers
`{ "enabled": false, "domains": [] }` and the other routes answer 404.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/projects/:id/custom-domains` | session | `enabled`, `planAllows`, `planMessage`, `canManage`, `cnameTarget`, `platformSuffix`, `maxPerProject`, `provisioner` (`manual` or `kubernetes`), `priceMonthlyCents` (null while not charged) and `domains`. Any team member may read it |
| POST | `/api/projects/:id/custom-domains` | session | Body `{ "hostname": "api.example.com" }`. Needs the credentials permission and a plan with custom domains (403 `CUSTOM_DOMAIN_PLAN_REQUIRED`). 400 for a hostname that is not accepted, 409 when it is in use, 429 `CUSTOM_DOMAIN_RATE_LIMITED` after `CUSTOM_DOMAINS_ADDS_PER_DAY` adds (default 10) for the project, or twice that for the user, in 24 hours. At most 10 calls a minute per client |
| POST | `/api/projects/:id/custom-domains/:domainId/verify` | session | Checks the DNS records now and moves the domain as far as it can go. A failed domain starts again. A press within 10 seconds of the last check returns the last answer without asking DNS again |
| GET | `/api/projects/:id/custom-domains/:domainId/manifest` | session | The Certificate and Ingress for the domain as a document stream (`{ "yaml": "..." }`), for operators who apply them by hand |
| DELETE | `/api/projects/:id/custom-domains/:domainId` | session | Removes the domain; its Ingress, certificate and key are deleted first when the platform created them |

A domain has `id`, `hostname`, `kind` (`custom`, or `platform` for a name under the platform's own zone),
`status`, `records` (the DNS records to set: `type`, `name`, `value`, `purpose`), `lastCheck` (`txt`, `route`,
`detail`), `lastCheckedAt`, `lastError`, `lastErrorCode` (`{ code, params }` for the English `lastError`, or null when
it has none), `verifiedAt`, `activatedAt` and `createdAt`.

Status moves `pending_dns` → `verified` → `issuing` → `active`, or to `failed` (DNS records not found within
seven days, or the certificate could not be issued). A customer domain needs two records: a CNAME from the
hostname to `cnameTarget`, and a TXT record `_basefyio-challenge.<hostname>` with the value
`basefyio-domain-verification=<token>`, which proves ownership before any certificate is requested.

Accepted hostnames are plain ASCII names of at least three labels. Wildcards, IP addresses, internationalised
names (including `xn--` labels), the platform's own domains and anything below them are refused. Once a domain is
verified, the data API on that hostname only accepts that project's keys: a key of another project answers 403.

A hostname is held by one project at a time. A claim that never proved ownership (still waiting for DNS after
24 hours, or failed before verification) does not block another project: when someone else adds the hostname,
the old claim's records are checked once more, and if they still do not verify the claim is released (audit
action `custom_domain.released`).

## Preview branches

| Method | Path | Tier | Purpose |
|---|---|---|---|
| POST | `/api/projects/:id/branches` | session · token `projects:write` | `{ name, dataMode?: "schema"\|"full" }` — create a branch of this project |
| GET | `/api/projects/:id/branches` | session · token `projects:read` | the project's branches |
| GET | `/api/projects/:id/branches/:branchId/schema-diff` | session · token `projects:read` | read-only schema comparison of the branch with its parent |
| POST | `/api/projects/:id/branches/:branchId/reset` | session · token `projects:write` | `{ confirm: <branch name> }` — recreate the branch from the parent; the old one goes to the trash |
| POST | `/api/projects/:id/branches/:branchId/retry` | session · token `projects:write` | set a branch whose setup failed up again (same name and data mode) |
| DELETE | `/api/projects/:id/branches/:branchId` | session · token `projects:write` | move a branch to the trash (a branch whose setup failed is removed outright) |

A preview branch is a separate project in the same team whose database is populated from the
parent: `schema` (default) copies tables, functions and policies; `full` also copies every row and
is refused for databases larger than `BRANCH_MAX_DB_MB` (default 2048). `name` is 2–40 lowercase
letters, digits and hyphens, unique per parent. A parent may have `BRANCH_LIMIT_PER_PROJECT`
(default 3) live branches (409 beyond); a branch cannot be branched again; only active,
relational projects on the shared cluster can be branched; the plan must include branches (403
otherwise). Branches do not count against the plan's project quota.

Create answers `{ project: { id, name, slug, status, teamId, createdAt }, previewBranch: {
parentProjectId, parentName, parentSlug, branchName, dataMode, syncStatus, syncError } }` as soon
as the branch row exists. With async create on (`PROJECT_ASYNC_CREATE`), `status` is
`PROVISIONING`: the branch's database and auth realm are set up in the background (usually 20 to 60
seconds), the branch turns `ACTIVE`, and then the copy runs and `syncStatus` moves from `pending` to
`ready`, `partial` or `failed`. A setup that has not finished after 5 minutes, whichever step hangs,
or that fails, leaves the branch `FAILED` with the reason in `setup.error` and `syncError`, and
everything created for it is removed (by the names the row stores, at once, and again if the hung
step finishes later); a branch whose server restarted mid-setup is failed the same way after 7
minutes. For up to 10 minutes after a deadline failure, retry and delete answer 409
`SETUP_STILL_SETTLING` with `retryAfterSeconds`, so attempts never stack. Deleting a failed branch
removes its database, role and realm first; if that cannot be done yet the answer is 503
`FAILED_SETUP_CLEANUP_PENDING` and the row stays. Deleting a parent fails and removes a branch
still being set up, and a branch whose parent went during its setup goes to the trash. `pg_dump` and `pg_restore` each get `BRANCH_COPY_TIMEOUT_MS` (default 30
minutes) before the copy is failed. With the switch off, create waits for the setup as before.

The list answers `[{ id, name, slug, status, branchName, dataMode, syncStatus, syncError, createdAt,
createdBy, setup: { status, startedAt, finishedAt, error, steps: [{ key, label, state }] } }]`.
Delete answers `{ "message": "Preview branch moved to trash" }`; a branch still `PROVISIONING`
answers 409 until its setup has finished or failed. Retry is for `FAILED` branches only (409
otherwise; a second retry running at the same time also gets 409): the parent and auth checks run
first, then the failed row is removed and the branch created again with new resource names, so
the answer is the create answer plus `previousBranchId`. Reset needs the branch name in `confirm`
(400 otherwise), refuses while the branch is being set up or copied (409), moves the branch to the
trash and creates it again; if the new one cannot start, now or later in its background setup, the
error says that the old one is in the trash, restorable for 24 hours. The generic `POST /api/projects/:id/provisioning/retry` answers 409
`BRANCH_RETRY_ON_PARENT` for a branch.

## Platform audit log (root console)

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/observability/audit-logs` | root, or the management permission `canViewAuditLogs` | `?page=&limit=` (at most 100) `&search=&severity=&success=SUCCESS\|FAILED&dateFrom=&dateTo=&asOf=` → `{ data, total, totalExact, page, limit, totalPages, asOf }` |
| GET | `/api/observability/audit-logs/:id` | the same | one record with actor and resource labels |

Page 1 fixes `asOf`; send it back on later pages so new records do not shift them. The total is
counted within 3 seconds; past that `totalExact` is `false` and `total` is the table estimate
(unfiltered) or what the pages read so far (filtered, with one more page offered while a page is
full). A page that cannot be read within 10 seconds answers `503` with a message to narrow the date
range or the search; the console shows it with a Retry button.

## ROOT alerts (root console)

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/observability/root-alerts` | root, or the management permission `canViewRootAlerts` | `?status=open\|resolved\|all` (default `open`) `&limit=` (at most 200) → `{ items, counts: { unread, open, resolved, openBySeverity } }`. Without `status` the answer is the older plain array of open alerts. |
| PATCH | `/api/observability/root-alerts/:id/read` | the same | mark one alert read |
| PATCH | `/api/observability/root-alerts/:id/resolve` | the same | mark one alert done; body `{ "note"?: string }` (at most 500 characters). Done also marks it read and records who and when (`resolvedAt`, `resolvedById`). |
| PATCH | `/api/observability/root-alerts/:id/reopen` | the same | open a done alert again; it stays read |
| POST | `/api/observability/root-alerts/resolve-read` | the same | mark every read, still open alert done → `{ count }` |

An unknown alert id answers 404. Each item carries `isRead`, `isResolved`, `resolvedAt`,
`resolutionNote` and `resolvedByDisplay` (the name of who marked it done). The dashboard header
shows ROOT users the number of open alerts on every page, coloured by the most serious one.

## Errors

| Status | When |
|---|---|
| 400 | validation; `Invalid <what> name`; a weak password; `Row limit must be 1,000, 10,000, or 100,000`; `targetTime` invalid or in the future; a branch name, mode or size that is not allowed; `This project has no read-only role` |
| 401 | no credential, an invalid, revoked or expired API token, or a key on a `session` route |
| 403 | anon key on a `service` route; not a member of the team; missing team permission; plan ceiling exceeded; API token without the scope (`API token is missing required scope(s): …`), on a `session` route, or limited to another team (`This API token is limited to another team.`); `root` routes for anyone else |
| 404 | `Project not found`; `Preview branch not found`; `Export job not found` |
| 409 | a restore verification is already running; a branch name is taken or the branch limit is reached; a policy name exists or the table is locked |
| 500 | RLS bootstrap on a dedicated-host project; a database operation the server could not complete (the message names it) |

## Related

- [sql-api.md](./sql-api.md) — run SQL as the owner or under a key's role
- [project-users-api.md](./project-users-api.md) — the project's end users
- [../concepts/security-model.md](../concepts/security-model.md) — keys, roles and policies
- [../API_TOKENS.md](api-tokens.md) — which routes accept an API token
- [cli.md](./cli.md) — the same operations from the terminal

Source: `apps/platform-api/src/modules/projects/projects.controller.ts`, `projects.service.ts`,
`project-data.controller.ts`, `project-data.service.ts`, `project-database.controller.ts`,
`project-database.service.ts`, `project-provisioning.service.ts`, `project-policies.controller.ts`,
`project-policies.service.ts`, `supabase-import.service.ts`, `supabase-import-keys.service.ts`,
`project-archive-import.service.ts`, `project-export.service.ts`, `project-pitr.service.ts`,
`backups/project-backups.controller.ts`, `backups/backup-offsite.service.ts`,
`backups/backup-verification.service.ts`, `branches/project-branches.controller.ts`,
`branches/project-branch.service.ts`, `branches/dto/create-preview-branch.dto.ts`.
