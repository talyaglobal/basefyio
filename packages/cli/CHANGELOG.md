# Changelog

All notable changes to `basefyio-cli` are documented here.

## 2.6.0

### Changed

- **`db dump` and `db pull`** write the whole structure of the `public` schema: types, sequences, keys, constraints,
  partitions, functions, views, indexes, triggers and row-level security with its policies. The file can be applied to an
  empty project and run again on the same one. Before, it held columns only.
- **`gen types`** matches what the API sends: `bigint` and `numeric` are `string`, an enum is a union of its values, a
  nullable column includes `null`, arrays are typed, and any table or column name gives valid TypeScript.
- **`gen client`** writes a client that works: TypeScript and JavaScript configure `basefyio-js`, Python sends
  the key in the `apikey` header and values as parameters.

### Fixed

- `db dump`, `db pull` and `gen types` mixed in the columns of a table of the same name in another schema, for example
  `auth.users` into `public.users`.
- `db pull` in a Prisma project hid a failure of `prisma db pull` and wrote `db/schema.sql` instead.
- `inspect --table` listed foreign keys of other tables whose constraint had the same name, and every
  combination of the columns of a composite key.
- `logs` never worked outside a development machine: it tried to open the platform's own database. It now shows your last
  SQL runs on the project.
- `db execute` printed `json` values as `[object Object]` and cut a result at 100 rows without saying so. It prints up to 1,000
  rows, says when there may be more, and shows values as they are stored.
- `secrets list` printed the password inside `DATABASE_URL`. It is hidden now.
- A quoted value in `.env`, as Prisma writes `DATABASE_URL`, was read with its quotes, so commands that connect to the
  database failed.
- `migration down --step -1` rolled back every migration but one, and `--step abc` answered "Already up to date". A step
  that is not a whole number of at least 1 is refused.
- `migration down` skipped a migration without a `-- down` section and went on with older ones, and `migration up`
  skipped an empty one and applied the ones after it. Both now stop there with exit code 1.
- A migration whose last line is a comment after an unfinished statement no longer fails with a syntax error.
- `functions deploy` leaves out the `._` files that macOS writes beside the real ones on some disks.
- Storage commands accept bucket names with underscores, dots, spaces and capital letters, such as `user_files`.

## 2.5.2

### Fixed

- A rate limit or an outage while renewing the session, or two commands at the same time, no longer deletes the saved
  login.

## 2.5.0

### Added

- **`functions` commands** (alias `fn`): `new`, `deploy`, `list`, `versions`, `rollback`, `delete`,
  `invoke`, `logs [--tail]` and `secrets list|set|unset|import`. `deploy` packs the directory as a
  plain `.tar.gz` (no symbolic links, no `.env` files) and `--dir` reads an existing
  `supabase/functions/<name>` tree, including `verify_jwt = false` from `supabase/config.toml`
  (`--no-verify-jwt` is an alias of `--auth public`). `invoke` uses the project key from the
  linked `.env`. Needs Functions to be enabled for the project.
- `secrets` (local `.env`) now points to `functions secrets` for server-side function secrets.
- **`functions logs`** takes `--follow` (`-f`, `--tail` stays as an alias), `--level warn,error`, `--search <text>`
  and `--since 15m|2h|1d|<ISO time>`; following uses the server's id cursor, so lines that arrive late are shown.
- **`functions stats <name> [--range 1h|24h|7d|14d]`**: calls, errors, p50/p95 duration, cold starts and CPU.
- **`functions schedule`**: `add`/`update` take `--timezone <IANA>` and `--retries 0-3`; `schedule run <name> <id>`
  runs a schedule now.
- **`functions new <name> --template <id>`** starts from one of the templates (payment webhook, push, streamed AI
  answer, OAuth code exchange, image thumbnail, scheduled clean-up, account deletion, in-app purchase check, mail)
  and lists the secrets it reads.
- **`functions serve`** runs functions locally with the platform's engine wrapper (needs Deno 2): the
  function's `.env`, shared code, static files, `deno.json(c)` and `deno.lock`, and a reload on every change.
- **`functions deploy` without a name deploys every function**; `functions/_shared/` is packed with each
  function so `../_shared/` imports work after the deploy.
- **`functions download`** writes a deployed version back to disk; **`functions schedule
  list|add|update|remove`** manages cron schedules.
- **CI without a login**: `BASEFYIO_ACCESS_TOKEN` (an API token) is used instead of the saved session,
  never refreshed or saved, and never opens a browser.

## 2.4.4

### Fixed

- **`projects` lists the projects of every team you belong to** and names the team of each.
- **`link` never writes `.env` unasked**: it asks before writing project credentials.
- **A command re-runs after an automatic re-login** instead of stopping, and "project not linked" is one message.
- **`inspect`, `gen types`, `db pull`, `db reset` and `db dump` connect to the hosted database.**
  They connected without TLS when `DATABASE_URL` had no `sslmode`, and the server refused them with
  "SSL required".
- **`login` always says which account signed in**, instead of printing an empty "Welcome,".

### Security

- **The account config is readable by you only.** `config.json`, which holds the access and
  refresh tokens, was written with the default mode (world-readable on most Linux systems). It
  is now written `0600` in a `0700` folder, and a file left by an older version is tightened the
  next time the CLI starts.

## 2.4.3

### Changed

- **The CLI keeps its own session.** `basefyio login` used to hold the dashboard session's
  tokens, so signing out of the dashboard, or the dashboard session reaching its 30-day limit,
  signed the CLI out too and `bf` commands asked for a new login. With an API that supports it,
  the login now gets an offline session of its own: it survives a dashboard sign-out and stays
  valid while the CLI is used at least once every 30 days. When the server cannot give one, the
  login works exactly as before. The login says which kind you got. If you signed in to the
  dashboard with a password, the browser asks once (optionally) for that password to create the
  separate session; "Skip: use shared session" keeps the previous behaviour. Accounts with an
  authenticator app keep the shared session unless the dashboard was signed in with Google or
  GitHub.
- **`basefyio logout` ends only the CLI's own session** on the server, and never the dashboard's.

## 2.4.2

### Fixed

- **`basefyio init` no longer reports a slow project creation as a lost connection.** Creating a
  project provisions a database and an auth realm and can take over a minute on a busy server.
  The CLI gave up after 30 seconds and printed "Could not connect to basefyio API" for a project
  that had in fact been created. It now waits up to three minutes, and a request that still times
  out is reported as a timeout, with a hint to check `basefyio projects` before retrying.

## 2.4.1

### Changed

- **Credentials come from the reveal endpoint.** The project read (`GET /api/projects/:id`) and
  `GET /api/projects/:id/connect` no longer return the database password or the service key.
  `basefyio link` and `basefyio status --show-keys` now call
  `POST /api/projects/:id/secrets/reveal`, which needs a team owner, admin or a role with the
  database password permission and is recorded in the project's activity log. `basefyio init`
  uses the password and service key from the creation response. A value the CLI cannot get is
  left out of `.env` (an existing line is kept) and named in a warning; the CLI never writes a
  placeholder. The service key is shown only until an application first uses it, as on the
  dashboard. Earlier CLI versions cannot fill `DATABASE_URL` against this API: upgrade.
- **Works against older servers too.** When the reveal route answers 404 (a server from before
  this change), the CLI uses the `dbPassword` / `serviceKey` fields that server still returns.
  A 403 from the reveal route is shown as a permission message.

## 2.3.0

### Changed

- **`basefyio link` lists your projects most-recently-created first.** The project you just
  created is now at the top of the picker, pre-selected and tagged `· newest`, so linking it is
  a single keypress. (Previously the list was alphabetical, so a new project could be buried.)
  Projects with no creation date sort below dated ones; ties fall back to a name sort.

## 2.2.0

### Fixed — migrations past 100 (upgrade before running `migration up`)

**If a project has more than 100 migrations, upgrade to 2.2.0 before running
`basefyio migration up`.** Earlier versions read only the first 100 rows of the migration
tracking table, so `status` under-counted and `up` could re-run a migration that was already
applied.

- **Applied set is now read in full.** The SQL endpoint pages every `SELECT` (100 rows by
  default); the CLI now pages through the whole `_bf_migrations` table instead of reading a
  single capped page. `migration status` counts and `migration up` pending lists are exact at
  any size, and an already-applied migration is never re-run. If the server reports more rows
  than were read, the command aborts rather than proceeding with a short list.
- **A failed read no longer looks like "nothing applied."** A network error, 5xx or auth
  failure while reading the applied set now aborts `status`, `up` and `down` with a non-zero
  exit and the server's message — instead of silently treating the project as empty and trying
  to apply every migration from the first.
- **Apply-and-record is now atomic.** `migration up` sends the migration SQL and its tracking
  `INSERT` in one request, run in a single transaction; `migration down` does the same with the
  rollback SQL and the tracking `DELETE`. A migration can no longer be applied but left
  unrecorded (which previously caused it to run again on the next `up`).
- **Clearer failures.** On error the CLI now prints the server's status code and message, not
  just `Request failed with status code 400`.
