# CLI (`basefyio` / `bf`)

The command-line tool for working with basefyio projects from a terminal: sign in, create or
link a project, push and pull schema, run SQL and migrations, generate types, and take or
restore backups. Published on npm as `basefyio-cli` (MIT); source in `packages/cli`. This page
describes version 2.1.0. `backup` and `restore` are new in 2.1.0; every other command exists in
2.0.x as well.

There is **no `start` command**: the CLI talks to a running platform, it does not run one. To
run the platform itself, see the Quick Start in the [repository README](../../README.md).

## Install

```bash
npm install -g basefyio-cli
basefyio --version
basefyio --help          # bf is the same program under a shorter name
```

Needs Node.js 18 or newer. `basefyio upgrade` (alias `update`) reinstalls the latest published
version with `npm install -g basefyio-cli@latest`.

**Update notices and automatic updates.** Once a day, after a command has finished, the CLI asks
the npm registry for the latest version and prints a notice when a newer one exists. When a newer
version is already known, the next command first installs it and then re-runs itself on it.
Both are skipped for `login`, `logout` and `upgrade`, in CI (`CI` set), when output is not a
terminal, and when `NODE_ENV=test`. Turn the automatic install off with `BASEFYIO_AUTO_UPDATE=0`
(or `BASEFYIO_NO_AUTO_UPDATE=1`) and the notice with `BASEFYIO_NO_UPDATE_NOTIFIER=1`. A version
that failed to install (for example a system-wide Node that needs `sudo`) is not retried
automatically.

## Sign in

```bash
basefyio login                                    # hosted service, https://api.basefyio.com
basefyio login --api-url https://api.example.com  # your own installation
```

`login` signs you in through the browser; there is no password prompt in the terminal.

1. The CLI starts a one-shot HTTP listener on `127.0.0.1` on a port the operating system picks,
   and generates a random nonce.
2. It calls `POST /api/auth/cli-login-state` with the port and nonce. The API stores the
   request and answers with a URL on the dashboard (`<APP_URL>/cli-authorize?cli_state=…`).
   If that route is missing (an older API), the CLI falls back to
   `GET /api/auth/cli-login`, which redirects to the same page.
3. The browser opens that page. You sign in to the dashboard if you are not already, and click
   **Allow access**. The page shows which account you are signed in as; choose **Not you? Switch account** if it is the wrong one. The dashboard calls `POST /api/auth/cli-authorize`; the API wraps your
   session in a one-time code, and the dashboard sends the browser on to
   `http://127.0.0.1:<port>/callback?code=…`. Since CLI 2.4.3 (with an API that supports it) the browser first makes
   one silent trip through the sign-in server (`prompt=none`, scope `offline_access`, PKCE, the
   verifier kept by the API) and the CLI gets **a session of its own** (an offline session)
   under the same one-time code, with no extra page.
   After a password sign-in on the dashboard the browser holds no sign-in-server session, so
   the silent trip cannot work. The dashboard then shows an optional step, **Keep the CLI
   signed in**: confirm your password (`POST /api/auth/cli/password-session`, limited to 5
   attempts a minute per address and 5 per 5 minutes per user, 3 wrong passwords per login,
   each one counted like a failed dashboard sign-in) and the CLI gets its own session, or
   choose **Skip: use shared session** (`POST /api/auth/cli/password-session/skip`). Accounts
   with an authenticator app, social-only accounts and locked accounts skip this step
   automatically. Whenever an own session cannot be made, the CLI gets the dashboard session,
   as before.
4. The CLI receives the code and exchanges it, together with its nonce, at
   `POST /api/auth/cli/exchange` for an access token and a refresh token. Any failure there
   answers 404, so a stolen code cannot be probed.

The URL is also printed, so you can paste it into a browser by hand. The listener only answers
`GET /callback`, checks the `Host` header and gives up after **5 minutes**. `--api-url` is saved
and used by every later command; run `basefyio login --api-url …` again to switch.

**Headless machines.** `login` refuses to run when standard output is not a terminal, when `CI`
is set, or inside an SSH session (`SSH_TTY`), and exits with 1 (“Browser login requires an
interactive terminal”). There is no token-based sign-in for CI yet. For automation that needs a
project's data, use the project's service key against the HTTP API directly, or an account
[API token](api-tokens.md) on the routes that accept one.

**Staying signed in.** Before every command except `login` and `logout`, the CLI refreshes the
access token when it expires within 60 seconds (`POST /api/auth/refresh`). A request that still
gets `401` triggers one refresh and a retry. Only when the API rejects the refresh token itself
(a 4xx answer) are the saved tokens cleared; the CLI then starts the browser sign-in again and
asks you to re-run the command. A network failure during refresh never signs you out.

**Own session vs. shared session.** With its own session (the login prints "This CLI session is
separate from the dashboard"), signing out of the dashboard does not sign the CLI out, and the
session has no fixed end: it stays valid while the CLI is used at least once every 30 days (each
use refreshes it). A shared session is the dashboard's: it ends when you sign out of the
dashboard or when the dashboard session reaches its 30-day limit. Run `basefyio login` again
(and confirm your password if asked) to move to an own session. Accounts with an
authenticator app get an own session only after a dashboard sign-in with Google or GitHub.

**Ending CLI sessions.** These end both kinds, so the CLI asks you to `basefyio login` again:
- changing your password on the Account page (every other session ends; the tab you changed it in
  stays signed in when it can, otherwise it returns to the sign-in page);
- a password reset by e-mail, a required password change, or a reset by an administrator (every
  session ends);
- **Account → Sessions → Sign out of all devices** (`POST /api/auth/logout-all`, dashboard session
  required): every session of the account ends, the current tab too.

Access tokens of an ended session stop working at once: the API refuses them (401) on every
route that takes a dashboard or CLI session, and the CLI then finds its refresh refused and asks you
to log in. What still runs until it ends by itself: an event stream (realtime, job progress) opened
before the session ended, which is not checked again while it stays open. Platform API tokens
(`bf_pat_…`) are not sessions; revoke them on the API tokens page. If the check is switched off
(`PLATFORM_SESSION_REVOCATION_CHECK=off`) or Redis cannot be reached, an issued access token works
until it expires (up to 30 minutes).

`basefyio logout` deletes the saved tokens and profile. With its own session it first ends that
session on the server (`POST /api/auth/logout`); your dashboard stays signed in. A shared session
is only forgotten locally, so the logout never signs you out of the dashboard.

## Where configuration lives

| What | Where | Written by |
|---|---|---|
| Account: API URL, access and refresh token, e-mail | `config.json` in the OS config directory for `basefyio-nodejs` — `~/.config/basefyio-nodejs/` on Linux, `~/Library/Preferences/basefyio-nodejs/` on macOS, `%APPDATA%\basefyio-nodejs\Config\` on Windows | `login`, `logout` |
| Update check cache | `update-cache.json` in the same directory | the update notifier |
| Linked project: `projectId`, `projectName`, `projectSlug`, `teamId`, `linkedAt` | `.basefyio/config.json` in the directory where you ran `init` or `link` | `init`, `link`; removed by `unlink` |
| Project credentials | `.env` next to `.basefyio/` | `init`, `link`; edited by `secrets` |

The account `config.json` holds your tokens, so the CLI writes it readable by you only (mode
`0600`, folder `0700`) and tightens a file left by an older version to those modes the next time
it starts. Windows keeps its own per-user folder permissions.

Commands that need a project look for `.basefyio/` in the current directory and then in each
parent directory, so they work from any subdirectory of a linked project. They read `.env` from
the directory that holds `.basefyio/`.

`init` and `link` write these variables into `.env`. Keys that already exist are updated in
place; other lines are kept; new keys are appended under a comment. `.env` is also added to
`.gitignore` if it is not listed there.

| Variable | Value |
|---|---|
| `BASEFYIO_PROJECT_ID`, `BASEFYIO_PROJECT_SLUG` | the project |
| `BASEFYIO_ANON_KEY`, `BASEFYIO_SERVICE_KEY` | the project keys — the service key bypasses row-level security; never ship it to a browser |
| `BASEFYIO_API_URL` | the API URL you signed in to |
| `BASEFYIO_DB_HOST`, `BASEFYIO_DB_PORT`, `BASEFYIO_DB_NAME`, `BASEFYIO_DB_USER`, `BASEFYIO_DB_PASSWORD` | the project database owner |
| `DATABASE_URL`, `BASEFYIO_DATABASE_URL` | the pooled connection string (PgBouncer) |
| `DIRECT_URL` | the connection string for migrations; the same pooler address on the hosted service |
| `BASEFYIO_KEYCLOAK_REALM` | the project's identity realm |

## Exit codes and `--json`

A command that finishes exits with `0`. A command that cannot continue — not signed in, no
linked project, a refused API call, a failed SQL statement or migration, a bad option value —
prints the reason and exits with `1`. A few commands report a problem and still exit `0`:
`secrets list|set|unset` and `unlink` when the file operation fails, `logs` when it cannot reach
the database, `db seed` when no seed file exists and `db diff` when Prisma cannot produce a diff.
`backup create` and `backup download` print a warning when the downloaded size differs from the
size the server reported; check the archive in that case, because the exit code is still `0`.

`--json` exists on `backup create`, `backup list`, `backup status` and `restore`. It prints the
API's result as JSON instead of tables and spinners. The shape is **best effort and may change
between versions**; do not build long-lived tooling on it without pinning the CLI version.

## Command reference

Every command below needs `basefyio login` first, except `secrets`, `unlink`, `inspect`,
`gen types`, `gen client`, `db pull`, `db reset`, `db dump`, `db diff` and `migration new`, which
only read local files or connect to Postgres with the credentials in `.env`.

### Account

| Command | Does |
|---|---|
| `basefyio login [--api-url <url>]` | browser sign-in, described above; `--api-url` defaults to `https://api.basefyio.com` |
| `basefyio logout` | forget the saved tokens and profile |
| `basefyio upgrade` (alias `update`) | `npm install -g basefyio-cli@latest`; on a permissions error it prints the command to re-run with `sudo` (or from an administrator terminal on Windows) |

### Projects

```
basefyio init [-n, --name <name>]
basefyio link [--project-id <id>] [--no-env] [--force-env]
basefyio unlink
basefyio status [--show-keys]
basefyio projects [--team <name>]    (alias: list)
basefyio projects:create [-n, --name <name>] [-d, --description <description>]
basefyio projects:delete <projectId>
```

| Command | Does | Uses |
|---|---|---|
| `init` | Asks for the team (when you belong to more than one), a name (default: the directory name, or `--name`) and a description; creates the project, links the current directory and writes `.env` with the password and service key from the creation response. Refuses if the directory is already linked. | `GET /api/teams`, `POST /api/projects`, `GET /api/projects/:id/connect` |
| `link` | Links the current directory to an existing project — the one named by `--project-id`, or one you pick from every project in every team you belong to — and writes `.env`. The password and service key come from the reveal endpoint (team owners, admins and roles with the database password permission; each call is in the project's activity log); a value your role cannot get is left out of `.env` and named in a warning. `--no-env` links without writing `.env`; in your home directory `.env` is not written unless you pass `--force-env`; in a git repository whose `.gitignore` does not cover `.env` it warns you. The service key is shown only until an application first uses it. | `GET /api/teams`, `GET /api/projects`, `GET /api/projects/:id`, `GET /api/projects/:id/connect`, `POST /api/projects/:id/secrets/reveal` |
| `unlink` | Deletes `.basefyio/` in the current directory. `.env` is left as it is. | — |
| `status` | Shows the linked project's id, slug, status, database host, port, name, user, realm and anon key. The password and service key are hidden; `--show-keys` fetches them from the reveal endpoint (same rules as `link`). | `GET /api/projects/:id`, `POST /api/projects/:id/secrets/reveal` (with `--show-keys`) |
| `projects` | Lists the projects of **every** team you belong to (name, team, slug, status, created, id); `--team <name>` (name, slug or id) shows one team only. | `GET /api/teams`, `GET /api/projects` |
| `projects:create` | Creates a project in your first team without linking it; prompts for a name when `--name` is missing. | `POST /api/projects` |
| `projects:delete <projectId>` | Asks for confirmation and for the project name typed exactly, then deletes the project. Only the team owner or the project's creator may. Deletion is reversible: the database is renamed and the realm disabled, and the project can be restored from the dashboard's deleted-projects list. | `GET /api/projects/:id`, `DELETE /api/projects/:id` |

### Database

```
basefyio db push
basefyio push                         (same as db push)
basefyio db pull
basefyio db reset [-f, --force]
basefyio db seed
basefyio db dump [-o, --output <file>]     default: schema.sql
basefyio db diff
basefyio db execute [-f, --file <path>] [-q, --query <sql>]
```

Two different paths reach the database, and it matters which one a command uses:

- **Through the API** — `POST /api/sql/execute` with your dashboard session. The statement runs
  as the project's owner database user, the API's SQL guard applies (see
  [sql-api.md](./sql-api.md)) and every statement is written to the audit log.
- **Directly** — a Postgres connection with `DATABASE_URL` from `.env` (the PgBouncer URL `init`
  and `link` wrote), owner credentials, no SQL guard.

| Command | Does | Path |
|---|---|---|
| `db push` | Finds the first of `prisma/schema.prisma`, `db/schema.sql`, `schema.sql`. A Prisma schema is applied with `npx prisma db push` (with `DATABASE_URL` from `.env`); a SQL file is sent as one request. | Prisma: direct · SQL: API |
| `db pull` | With `prisma/schema.prisma` present, runs `npx prisma db pull` (a failure is reported; nothing else is written). Otherwise writes `db/schema.sql`, the same script as `db dump`. | direct |
| `db reset` | **Drops every table in the `public` schema** (`DROP TABLE … CASCADE`). Asks first unless `--force`. Data is gone; take a backup before. | direct |
| `db seed` | Runs the first seed file found: `prisma/seed.ts` or `prisma/seed.js` through `npx prisma db seed`, or `db/seed.sql` / `seeds/seed.sql` through the API. | Prisma: direct · SQL: API |
| `db dump` | Writes the structure of the `public` schema to `--output`, default `schema.sql`: types, sequences, tables with their keys and constraints, partitions, functions, views, indexes, triggers and row-level security with its policies. The file can be applied to an empty project and run again on the same one; what exists is left alone. It has no data, roles or grants, names the extensions to enable first, and lists what it could not include (aggregates, range types). For a copy with data use `backup create`. | direct |
| `db diff` | Runs `npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-url <DATABASE_URL>` and prints Prisma's output. Needs Prisma in the project. | direct |
| `db execute` | Runs `--file` or `--query` (one of them is required) and prints the returned rows as a table, or the affected row count. | API |

The CLI sends SQL text as it is, without bound parameters. The SQL guard reads string literals
too, so a statement is refused when its text names a forbidden operation even inside a quoted
value.

### Inspect

```
basefyio inspect [-t, --table <name>]
```

Without `--table`: every base table in `public` with its estimated row count
(`pg_class.reltuples`, shown as `—` until Postgres has analysed the table) and total size,
largest first. With `--table`: its columns, indexes, foreign keys and size. Connects directly with
`DATABASE_URL`.

### Code generation

```
basefyio gen types [-o, --output <dir>]                 default: ./types
basefyio gen client [-l, --lang <language>] [-o, --output <dir>]
                    language: typescript (default) | javascript | python; dir default: ./lib
```

- `gen types` reads the tables, views and columns of the `public` schema over a direct connection and
  writes `<dir>/database.ts`: one interface per table plus a `Database` interface mapping table
  names to them. Columns that are nullable or have a default are optional, and nullable ones include
  `null`. Types are what the API sends: `bigint` and `numeric` are `string` (no digit is lost), an enum is a
  union of its values, `json` is `Json`.
- `gen client` writes one file, `basefyio.ts`, `basefyio.js` or `basefyio.py`, with the project id
  filled in. The TypeScript and JavaScript files export a `createClient()` that configures
  [`basefyio-js`](./js-sdk.md) (`npm install basefyio-js`). The Python file is a small client on `requests`
  with `sql(query, params)` and `table(name).select(...)`; the key goes in the `apikey` header and values are sent as
  parameters. All of them read `BASEFYIO_ANON_KEY` and `BASEFYIO_API_URL` from the environment.

### Migrations

```
basefyio migration new <name>                 (alias: migrate)
basefyio migration up [-s, --step <n>] [--dry-run]
basefyio migration down [-s, --step <n>] [--dry-run]     default: 1
basefyio migration status                     (alias: migration list)
```

Migrations are plain SQL files in `./migrations`, named `<UTC timestamp>_<name>.sql` and applied
in file-name order. A file has an up part and an optional down part:

```sql
-- up
create table posts (id bigint generated always as identity primary key, title text not null);

-- down
drop table posts;
```

A file without the `-- up` / `-- down` markers is applied whole and cannot be rolled back.

| Command | Does |
|---|---|
| `migration new <name>` | Creates `migrations/<timestamp>_<name>.sql` from the template above; the name is lower-cased and every character other than `a-z0-9` becomes `_`. |
| `migration up` | Creates the tracking table `_bf_migrations (id, name, applied_at)` in the project database if needed, then applies every local file not recorded there, at most `--step` of them. Stops at the first failure and exits 1. `--dry-run` lists what would run. |
| `migration down` | Runs the down part of the newest applied migrations, `--step` of them (default 1), and removes them from the tracking table. A file without a down part is skipped. |
| `migration status` | Lists every local file as applied or pending. |

All migration SQL goes through the API (`POST /api/sql/execute`) as the owner, so the SQL guard
applies. A migration's SQL and its tracking-table row are two separate requests, not one
transaction: if the second fails, re-running `up` applies the file again — write migrations that
tolerate that (`if not exists`).

### Logs

```
basefyio logs [-n, --tail <lines>]          default: 50
```

Reads the SQL audit log for the linked project. It does this by connecting **directly to the
platform's own database** with built-in local-development credentials, so it only works on a
development machine where that database is reachable that way. Against the hosted service or a
production installation it prints “Could not fetch logs”.

### Functions

```
basefyio functions new <name> [--template <id>] [--dir <path>]
basefyio functions deploy [name] [--auth key|user|public] [--no-verify-jwt] [--no-activate]
                          [--dir <path>] [--project <id>] [--json]
basefyio functions serve [name] [--port 54400] [--env-file <path>] [--dir <path>] [--no-watch]
                         [--inspect [host:port]] [--timeout <s>] [--memory <mb>] [--deno <path>]
basefyio functions download <name> [--version <n>] [--dir <path>] [--force]
basefyio functions list | versions <name> | delete <name> [--force]
basefyio functions rollback <name> <version>
basefyio functions schedule list <name>
basefyio functions schedule add <name> "<cron>" [--timezone <IANA>] [--retries <0-3>] [--payload <json>] [--disabled]
basefyio functions schedule update <name> <id> [--cron "<cron>"] [--timezone <IANA>] [--retries <0-3>]
                                               [--payload <json>] [--enable|--disable]
basefyio functions schedule run <name> <id>
basefyio functions schedule remove <name> <id>
basefyio functions invoke <name> [--data <json|string>] [--method POST] [--header k:v]... [--key anon|service]
basefyio functions logs <name> [--follow|-f] [--level <list>] [--search <text>] [--since <time>]
                           [--invocation <id>] [--limit <n>] [--json]
basefyio functions stats <name> [--range 1h|24h|7d|14d] [--json]
basefyio functions triggers list <name>
basefyio functions triggers add <name> database <table|schema.table> [--events insert,update,delete]
basefyio functions triggers add <name> storage [bucket] [--events created,deleted]
basefyio functions triggers add <name> auth [--events created,signed_in,deleted]
                               [--max-attempts <1-10>] [--disabled]
basefyio functions triggers update <name> <id> [--events <list>] [--max-attempts <n>] [--enable|--disable]
basefyio functions triggers remove <name> <id>
basefyio functions triggers events <name> [eventId] [--status pending|running|delivered|dead] [--trigger <id>]
basefyio functions triggers retry <name> <eventId> | --dead
basefyio functions invocation <id> [--key anon|service]
basefyio functions secrets list
basefyio functions secrets set NAME=value [NAME=value ...]
basefyio functions secrets unset NAME
basefyio functions secrets import --env-file <path>
```

The routes these commands call, the limits and the error codes are in
[functions-api.md](./functions-api.md). `fn` is an alias of `functions`. Functions must be enabled for the project; when the server answers
404 with no body the CLI says "Functions is not enabled on this server". Every error shows the
server's `code` and `message`.

- `new` writes `basefyio/functions/<name>/index.ts` with `export default { async fetch(req, env) { ... } }`.
  With `--template <id>` it writes that template's `index.ts` instead (default `hello`) and prints
  the secrets the template needs and the deploy command to use. Template ids: `hello`,
  `payment-webhook`, `push-fcm`, `push-apns`, `ai-stream`, `oauth-exchange`, `image-thumbnail`,
  `scheduled-cleanup`, `account-deletion`, `receipt-validation`, `send-mail`.
- `deploy` packs the function directory (entrypoint `index.ts` at its root) as a plain ustar
  `.tar.gz` with no symbolic links (a link is an error), leaves out `node_modules`, `.git` and
  `.env*` files, and uploads it as a new version (`POST /api/projects/:id/functions/:slug/deploy`).
  Without `--dir` it looks in `basefyio/functions/<name>`, then `supabase/functions/<name>`.
  `--dir` accepts an existing `supabase/functions/<name>` tree; the function's `verify_jwt = false`
  in `supabase/config.toml` (`[functions.<name>]`) becomes `--auth public`. `--no-verify-jwt` is an
  alias of `--auth public`; `--auth` wins over both. `--no-activate` builds the version without
  switching traffic; `rollback` activates any READY version. Limits: 1,000 files, 50 MB unpacked,
  10 MB packed. `functions/_shared/` beside the function is packed with it (under `_bf_shared/`,
  counted in the limits), so `import { x } from "../_shared/x.ts"` works after the deploy; the CLI
  warns about any other `../` import. `deno.json` or `deno.jsonc`, `deno.lock` (used frozen) and
  non-code files (shipped read-only beside the bundle) are part of the upload; see
  [Writing a function](./functions-api.md#writing-a-function).
- `deploy` without a name deploys every function in `basefyio/functions` (or `supabase/functions`,
  or the functions directory given with `--dir`) one after another: every sub-directory with an
  entrypoint, never `_shared` or names starting with `_` or `.`. It goes on after a failure and
  exits 1 if any function failed. `--auth`, `--no-activate` apply to all of them.
- `serve` runs functions on your machine with the platform's engine and wrapper: the same handler
  forms, `env` and `ctx.waitUntil`, the same `console` capture, the function's `deno.json(c)` and
  `deno.lock` (frozen), shared code and static files, and the platform's permissions (network and
  environment; read its own files; write only a scratch working directory). It needs
  [Deno 2](https://deno.com) on the PATH (or `--deno`, or `BASEFYIO_DENO`) and warns when the
  local version differs from the platform's (2.9.9). Call it at
  `http://127.0.0.1:54400/functions/v1/<name>` (also under `/api/functions/v1/`). Without a name
  it serves every function of the functions directory. Variables: the linked project's URL and
  keys (`BASEFYIO_URL`, `BASEFYIO_ANON_KEY`, `BASEFYIO_SERVICE_ROLE_KEY`, `BASEFYIO_PROJECT_ID`
  from its `.env`), `BASEFYIO_FUNCTION_NAME`, `BASEFYIO_REGION=local`, then `functions/.env` and
  the function's own `.env` (or `--env-file`); reserved names in those files are skipped, as on
  the server. A change to the function, `_shared` or the env file restarts it. Locally a call is
  not checked for keys and any browser preflight is allowed; the deployed function checks keys by
  its access mode. macOS and Linux (on Windows, use WSL).
- `download` writes a deployed version's source (default: the active version) to
  `basefyio/functions/<name>/` (or `--dir`) and its shared code to `../_shared/`. Files that
  already exist with other contents are listed and nothing is written unless `--force`.
- `schedule` manages the function's cron schedules (five-field cron read in the schedule's time
  zone; each run is a `POST` with the JSON payload and `x-bf-trigger: cron`). `--timezone` is an
  IANA name (default `UTC`); `--retries` is 0 to 3 (default 0): a run that ends in a 5xx answer,
  a timeout, a crash or a `runtime_unavailable` refusal is tried again after 1, 2 and 4 minutes
  (a 4xx answer of the function's own code is not retried). `run` starts one run at once with the
  schedule's payload (409 `SCHEDULE_RUNNING` while the previous run is still going). `add`,
  `update` and `run` need the same scopes as a deploy. The invalid values answer
  `INVALID_TIMEZONE` and `INVALID_RETRIES`.
- `triggers` runs the function on events: inserts, updates and deletes on a table (which needs a
  primary key), storage objects created or deleted, auth users created, signed in or deleted.
  `events` lists deliveries newest first; `retry` runs one finished event again, `--dead` every
  dead one. See [Event triggers](./functions-api.md#event-triggers); the server switch must be on.
- `invoke --async` sends `Prefer: respond-async`: the call is queued and answers 202 with an id;
  `invocation <id>` shows its state with the same key. Where asynchronous calls are not switched
  on, the call runs synchronously and the CLI says so.
- `invoke` calls `{api}/api/functions/v1/<name>` with the project's `BASEFYIO_ANON_KEY` (or
  `BASEFYIO_SERVICE_KEY` with `--key service`) from the linked `.env`; it never uses the dashboard
  token, so a function in `user` mode needs a user token (use the SDK). Valid JSON in `--data` is sent as JSON,
  anything else as text. A platform answer (`x-bf-relay-error`) is shown with its `code`; a
  function's own non-2xx answer is shown as the function's.
- `logs` prints the function's log lines (default: the last hour, newest last). `--level` takes a
  comma list of `debug`, `info`, `log`, `warn`, `error`; `--search` keeps lines that contain the
  text (case-insensitive, at most 200 characters); `--since` takes an ISO time or a time ago
  such as `15m`, `2h` or `1d`; `--invocation` shows one call's lines. `--follow` (`-f`; `--tail`
  is an alias) keeps printing new lines as they arrive, using the logs route's `after` cursor.
  `--json` prints machine-readable output.
- `stats` prints the function's calls, errors, server errors, rejected calls, cold starts, p50 and
  p95 duration and average CPU time over `--range` (default `24h`), from the metrics route.
- **CI.** Every command can run without a login: set `BASEFYIO_ACCESS_TOKEN` to an
  [API token](./api-tokens.md) (`bf_pat_…`) and pass `--project <id>`. With a token from the environment the saved session is
  never used, refreshed or changed, no browser opens, and `BASEFYIO_API_URL` (when set) picks the
  server. A deploy token needs `functions:write` and `secrets:write` (deployed code runs with the
  project's service key); restrict it to the project's team and give it a short expiry. See
  [Deploying functions from CI](../guides/functions-ci.md).
- `secrets` here are stored on the server, encrypted, and read by functions as environment
  variables; values are never printed back. `import` skips names the platform reserves
  (`BASEFYIO_`, `BF_`, `SUPABASE_`, `DENO_`) and reports them. The `secrets` command below still edits the local `.env`.

### Secrets

```
basefyio secrets list
basefyio secrets set <key> <value>
basefyio secrets unset <key>
```

These edit the linked project's local `.env` file only — nothing is sent to the platform. For secrets that functions read on the server, use `basefyio functions secrets`. `list`
masks the values of keys containing `PASSWORD`, `SECRET`, `KEY` or `TOKEN`.

### Storage

```
basefyio storage buckets          [--project <id>] [--json]
basefyio storage create-bucket <name> [--public] [--project <id>] [--json]
basefyio storage delete-bucket <name> [--force] [--project <id>]
basefyio storage status           [--project <id>] [--json]
basefyio storage keys             [--project <id>] [--json]
basefyio storage create-key <name> [--project <id>] [--json]
basefyio storage revoke-key <keyId> [--force] [--project <id>]
```

`status` prints the S3 endpoint, region, path-style addressing and, per bucket, the physical name
an S3 client uses (`docs  →  bf-<prefix>-docs`); it never prints a secret. `create-key` prints the
new key as `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_REGION` / `AWS_ENDPOINT_URL_S3`
lines, once: the platform does not keep the secret. `keys` shows the access key id and the last
four characters of the secret. Keys need `S3_KEYS_ENABLED=true` on the server and the team's
credentials permission; see [storage-api.md](storage-api.md#s3-access-keys).

### Backups

```
basefyio backup create [-o, --out <file>] [--no-wait]
                       [--skip-database] [--skip-auth] [--skip-storage] [--skip-config]
                       [-p, --project <id>] [--timeout <minutes>] [--json]
basefyio backup list   [-p, --project <id>] [--kind auto|manual|all] [--json]
basefyio backup status <jobId> [-p, --project <id>] [--json]
basefyio backup download <jobId> [-o, --out <file>] [-p, --project <id>]
basefyio restore <target> [-p, --project <id>] [--new-project <name>] [--team <id>] [-y, --yes] [--json]
```

The project is `--project`, else the linked project, else `BASEFYIO_PROJECT_ID` from `.env`.

A backup is the same `.zip` archive the dashboard's export produces: the database dump, the
project's auth users, its storage objects and its configuration (each can be left out with a
`--skip-*` flag).

| Command | Does | Uses |
|---|---|---|
| `backup create` | Starts an export job, polls it every 2 seconds with its progress, then downloads the archive to `--out` or `<slug>-backup-<UTC yyyymmdd-hhmmss>.zip`. A generated name never overwrites an existing file; an explicit `--out` may. The download is written to `<file>.part` and renamed when complete. `--timeout` (minutes, default 60) bounds the wait. `--no-wait` prints the job id and returns. | `POST /api/projects/:id/export`, `GET /api/projects/:id/export/jobs/:jobId/status`, `GET /api/projects/:id/export/jobs/:jobId/download` |
| `backup status <jobId>` | The job's state, progress, and archive name and size once completed. | `GET /api/projects/:id/export/jobs/:jobId/status` |
| `backup download <jobId>` | Downloads a completed job's archive. The server keeps it for **24 hours**. | `GET /api/projects/:id/export/jobs/:jobId/download` |
| `backup list` | The project's cloud backups, newest first, numbered `#1`, `#2`, …: the daily automatic backups (kept 14 days) and manual exports (kept 24 hours). `--kind` filters. | `GET /api/projects/:id/backups` |
| `restore <target>` | Restores a backup into the project, or into a new project with `--new-project <name>` (in `--team`, default the project's team). | local archive: `POST /api/projects/import-export-zip` · cloud backup: `POST /api/projects/:id/backups/restore` |

`<target>` is either a path to an existing local `.zip` file, or a cloud backup named by its
object key, its filename (when only one backup has it), its row number from `backup list`
(`#2`), or `latest`, `latest:auto`, `latest:manual`. A local archive is uploaded; a cloud backup
is restored on the server without leaving it. The server holds an uploaded archive in memory
while restoring it, so the CLI warns above 1 GB and suggests restoring a cloud backup instead.

Before anything changes, `restore` prints the plan and asks for confirmation: restoring into the
current project requires typing the project name; restoring into a new project asks yes/no.
`--yes` skips the question and is **required** when the CLI is not running in a terminal.

**What a restore does.** Tables present in the archive are dropped and recreated with the
archived data; tables that are not in the archive are left untouched. Auth users in the archive
are recreated with temporary passwords, so they must reset their passwords. Storage buckets and
objects in the archive are written to the project. The server applies the database dump
statement by statement and does not stop at the first failing one, so a partly applied dump is
not reported as a failure — check the result with `basefyio inspect` and read the warnings the
command prints.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Browser login requires an interactive terminal` | `login` was run in CI, over SSH or with output piped. Sign in on a desktop terminal. |
| The browser says “Authorization successful” but the terminal keeps waiting | Something blocks the loopback request to `127.0.0.1` (firewall, browser policy). Press Ctrl+C and run `basefyio login` again. |
| `Session expired … Run: basefyio login` | The refresh token was rejected (expired, revoked, or the account was signed out everywhere). Sign in again. |
| `Network error: Could not connect to basefyio API` | The API URL saved by `login --api-url` is wrong or unreachable. |
| `Not linked to a project` / `Not in a basefyio project` | Run the command inside a directory that holds `.basefyio/`, or run `basefyio link` (or pass `--project` to `backup` and `restore`). |
| `DATABASE_URL not found in .env` | Run `basefyio link` to rewrite the credentials. |
| An `db execute` / `migration up` statement is refused | The API's SQL guard refused it; see the list of refused operations in [sql-api.md](./sql-api.md). |
| `Refusing to restore without --yes in a non-interactive session` | Add `--yes` in scripts. |

Source: `packages/cli/src/index.ts`, `packages/cli/src/commands/*.ts`,
`packages/cli/src/lib/{api,config,browser-login,backups,update-check}.ts`;
`apps/platform-api/src/modules/auth/auth.controller.ts` (CLI sign-in routes).
