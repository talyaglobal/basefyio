# Configuration reference

Every environment variable the platform API, the dashboard (`admin-ui`) and the website read,
with the default the code falls back to, whether each compose file hands it to the container,
and what changes when you set it. The inventory was taken from the code
(`process.env.*` and `ConfigService.get(...)` across `apps/platform-api/src`, the dotted keys
resolved through `apps/platform-api/src/config/configuration.ts`, plus `apps/admin-ui` and
`apps/website`), not from `.env.example`.

## Read this first: what reaches the container

Both compose files give `platform-api` an explicit `environment:` list and no `env_file:`.
A value in your `.env` (development) or `.env.production` (production) is used **only to fill
in the `${VAR}` placeholders of the compose file**. A variable that the compose file does not
list is never seen by the API, however it is spelled in `.env`. Today that includes, among
others, `STORAGE_DRIVER` and every `S3_*`, every `REALTIME_*`, `MFA_*`, `ANON_SIGNIN_*`,
`PROVISION_*`, the PgBouncer pool globals (`PGBOUNCER_MAX_CLIENT_CONN` and friends),
`CRON_LEADER_*`, `METRICS_TOKEN` and every `BACKUP_*` / `BRANCH_*` variable. The
**Compose** column below says, per variable, whether `.env` takes effect.

To pass more variables, add an override file. Two ways, pick one:

**Explicit list** (precise; recommended on an existing installation):

```yaml
# docker-compose.override.yml — merged automatically by `docker compose` in development
services:
  platform-api:
    environment:
      METRICS_TOKEN: ${METRICS_TOKEN:-}
      STORAGE_DRIVER: ${STORAGE_DRIVER:-minio}
      REALTIME_RLS_FILTER: ${REALTIME_RLS_FILTER:-all}
      # …one line per variable you set
```

**Whole file** (convenient on a fresh installation):

```yaml
# docker-compose.override.yml
services:
  platform-api:
    env_file: .env          # production: .env.production
```

Entries under `environment:` take precedence over `env_file:` in Docker Compose, so with the
whole-file variant every value the compose file sets itself (`DATABASE_URL`, `KEYCLOAK_URL`,
`POSTGRES_DB`, …) stays in force; only variables the compose file leaves out are added. Before
using it on an installation that already has projects, check `.env` for the two identifiers
whose `.env.example` value differs from the code default — `PLATFORM_KEYCLOAK_CLIENT_ID` and
`DOCKER_LABEL_PREFIX` (see their rows) — and delete those lines unless you mean to change them.

`docker compose` merges `docker-compose.override.yml` on its own when no `-f` is given. The
production command names its files explicitly, so add the override there too:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.prod.override.yml \
  --env-file .env.production up -d
```

When you run the API outside Docker (`npm run start:dev` in `apps/platform-api`), Nest's
`ConfigModule` reads `apps/platform-api/.env` and every variable in it applies directly.

### How to read the tables

| Compose value | Meaning |
|---|---|
| `yes` | the compose file passes `${VAR}` through: setting it in `.env` takes effect |
| `fixed` | the compose file sets a literal value; `.env` cannot change it without an override |
| `derived` | the compose file builds the value from other variables, e.g. `https://api.${DOMAIN}` |
| `no` | not passed; the code default applies unless you add an override |
| `compose` | read by Docker Compose itself (ports, image tags, replica count), never by the app |

Defaults are what the code uses when the variable is absent or empty. Booleans written as
`!== 'false'` in the code are on unless set to exactly `false`; those written as `=== 'true'`
are off unless set to exactly `true`.

## Core URLs and process

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `DOMAIN` | — | compose / compose | Base domain of a production install: `app.`, `api.`, `auth.`, `storage.`, `db.`, `minio-console.`, `traefik.` are derived from it. Also used by the dev file's `tls` profile. |
| `PORT` | `4000` | fixed `4000` / fixed `4000` | Port the API listens on inside the container. |
| `APP_URL` | `NEXT_PUBLIC_APP_URL`, else `http://localhost:3000` | derived / derived | Dashboard origin: links in mails, the sign-in return address, redirect URIs registered on the dashboard's Keycloak client. Dev builds it from `NEXT_PUBLIC_APP_URL`, so set that one in `.env`; prod uses `https://app.${DOMAIN}`. |
| `NEXT_PUBLIC_APP_URL` | — | compose / no | In the dev file, the input for `APP_URL`. The API reads it only as the fallback for an unset `APP_URL`. |
| `ADMIN_URL` | unset | no / derived | A second dashboard origin allowed as a sign-in return target (prod: `https://admin.${DOMAIN}`, the admin console host). |
| `PUBLIC_API_URL` | `http://localhost:4000` | yes / derived | Public origin of the API: mail links, the platform OAuth callback (`<PUBLIC_API_URL>/api/auth/oauth/callback`), connection details shown to customers. |
| `WEBSITE_URL` | `http://localhost:3002` | no / derived | Public website origin; the CLI's browser login sends the user to `<WEBSITE_URL>/cli-connect`. |
| `DOCS_URL` | `https://docs.basefyio.com` | no / no | Site whose search index (`<DOCS_URL>/api/docs-search`) the MCP tool `search_docs` reads and links to. |
| `CORS_ORIGIN` | `http://localhost:3000,http://localhost:3002` | fixed `*` / fixed `*` | Static origin allowlist. The API accepts requests from every origin anyway (credentials are off, see [docs/README.md](../README.md)), so this changes nothing today. |
| `NODE_ENV` | unset (`development` in audit records) | no / fixed `production` | Environment label on audit records; standard Node meaning. |

## Platform PostgreSQL

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `DATABASE_URL` | — | derived / derived | **Required.** The platform database for Prisma and the Drizzle module; the API does not start without it. Both compose files build it themselves from `POSTGRES_USER`/`POSTGRES_PASSWORD` against the database `kolaybase` on `postgres:5432` (prod appends `connection_limit=${API_DB_CONNECTION_LIMIT:-20}&pool_timeout=30`), so a `DATABASE_URL` line in `.env` is ignored by compose. Also used by the data engine's `postgres` provider. |
| `MIGRATE_BASELINE_ACCEPT_DRIFT` | unset | no / no | One-time escape hatch for the start-up migration step. A database created by an older release (schema applied with `prisma db push`) is baselined only when it already has everything `schema.prisma` describes; otherwise the API refuses to start and logs the difference. `1` records the baseline anyway. Leave unset. |
| `MIGRATE_CONNECT_TIMEOUT_MS` | `60000` | no / no | How long the start-up migration step keeps retrying a database it cannot reach yet (connection refused or timed out, host not resolvable, database still starting) before it gives up and the container exits. `0` disables the retry. Other failures, such as a wrong password, stop it at once. |
| `POSTGRES_HOST` | `localhost` | fixed `postgres` / fixed `postgres` | Host the API uses for administrative connections (creating project databases and roles). |
| `POSTGRES_PORT` | `5432` | fixed `5432` / fixed `5432` | Port for those connections. In the dev file, `POSTGRES_PORT` in `.env` is the **host** port Postgres is published on (default `5433`), not this value. |
| `POSTGRES_USER` | `kolaybase` | yes / yes (required) | Superuser of the cluster; initialises the Postgres container and owns provisioning. |
| `POSTGRES_PASSWORD` | `kolaybase_secret` | yes / yes (required) | Its password. Always set your own. |
| `POSTGRES_DB` | `kolaybase` | fixed `kolaybase` / fixed `kolaybase` | Name of the platform database. `kolaybase` is an internal identifier both compose files hard-code; keep it. |
| `POSTGRES_PUBLIC_HOST` | unset → the pooler's external host | yes (`localhost`) / no | Host printed in a project's **direct** (non-pooled) connection string. |
| `POSTGRES_PUBLIC_PORT` | unset → the pooler's external port | yes (`5433`) / no | Port printed in that string. |
| `POSTGRES_TLS_MODE` | `off` | no / no | TLS for the API's own node-postgres connections (project roles, admin pools, the realtime WAL client) and the `psql`/`pg_dump`/`pg_restore`/`pg_basebackup` it runs, to the platform's own PostgreSQL. `off`: nothing changes. `require`: encrypt, no certificate check (what Prisma's `sslmode=require` does). `verify-ca` / `verify-full`: also check the certificate against `POSTGRES_TLS_CA_FILE` (`verify-full` checks the host name too). Once on, a server without TLS is an error, never a plaintext fallback. Any other value stops the API at start-up. See below. |
| `POSTGRES_TLS_CA_FILE` | unset | no / no | PEM file with the CA of the server certificate. Required by `verify-ca` and `verify-full`; the API does not start when it cannot read it. |
| `POSTGRES_TLS_HOSTS` | unset | no / no | More host names, comma separated, that count as the platform's own PostgreSQL (for example a dedicated project database that serves TLS). `POSTGRES_HOST` always counts. |

#### TLS to the platform PostgreSQL

The switch only applies to hosts in `POSTGRES_HOST` and `POSTGRES_TLS_HOSTS`, compared case-insensitively.
Connections to anything else keep their old behaviour: Supabase imports and other customer databases,
the throwaway PITR recovery server, and the PgBouncer admin console (that one follows
`PGBOUNCER_CLIENT_TLS_MODE`). For a platform host, an `sslmode` inside a connection string
(`DATABASE_URL` for the Drizzle pool and the audit-index build) is replaced by the switch; other
hosts keep it. Child processes get `PGSSLMODE` (and `PGSSLROOTCERT`) in their own environment only;
the API never sets `PGSSLMODE` for the whole process, since node-postgres would then apply it to
foreign hosts as well. Without the switch, `psql` and `pg_dump` use libpq's default `prefer`
(TLS when the server offers it, plaintext otherwise) and node-postgres uses plaintext.

Dedicated project databases started by `DEDICATED_DB_ENABLED` (`bf-pg-<slug>` containers) do not
serve TLS; leave them out of `POSTGRES_TLS_HOSTS`. Prisma is not covered by this switch: it takes
TLS from `sslmode` in `DATABASE_URL`.

A TLS session costs about 1.5–2 ms more per new connection (measured against PostgreSQL 16 on the
same machine: about 4.5–5 ms plaintext, 6.7 ms with `require` or `verify-full`, connect plus
`SELECT 1` plus close). Pools that stay open pay it once; one-off connections pay it each time.

### Platform database load

The API's own bookkeeping on the platform database, per replica. Each switch has a safe default and can be
turned off on its own without a code change.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `AUDIT_LOG_BATCH` | on | no / no | Writes the HTTP access audit rows (`audit_logs`) in batches: rows wait in a bounded in-memory buffer and go out as one multi-row `INSERT` every `AUDIT_LOG_BATCH_FLUSH_MS` or as soon as `AUDIT_LOG_BATCH_MAX_ROWS` are waiting, through the API's shared Prisma pool. Stored rows are unchanged (the API sets the same UUID id and creation time the column defaults would); a row appears up to one flush interval later. The buffer is drained on graceful shutdown (SIGTERM). A failed batch is retried row by row; after 3 consecutive row failures the rest of that batch is dropped and counted. `off` inserts one row per request, as before, on a separate Prisma client. |
| `AUDIT_LOG_BATCH_MAX_ROWS` | `200` | no / no | Rows per `INSERT`, and the queue length that triggers an early flush (1–5000). |
| `AUDIT_LOG_BATCH_FLUSH_MS` | `1000` | no / no | Longest time a row waits before it is written (50–60000). |
| `AUDIT_LOG_BATCH_MAX_BUFFERED` | `10000` | no / no | Hard cap on waiting rows per replica. Past it the oldest rows are dropped, counted and reported in a warning (at most one line a minute) and in the minute stats line. A hard kill (SIGKILL, OOM) loses what is waiting, at most one flush interval of rows. |
| `API_KEY_CACHE` | on | no / no | Keeps what an API key resolves to (its project, status, keys, Data API switch and exposed schemas) in memory per replica, keyed by the key's SHA-256, so a keyed request no longer reads the `projects` row every time; the Data API check uses the same row instead of a second query. Every write to a project or a secret key in this replica drops the affected entries at once and is published on Redis so the other replicas drop theirs too. When that message cannot get through, an entry still expires within `API_KEY_CACHE_TTL_MS`: a project deleted or given new keys on another replica is refused (401) at most that long later, and one that was deactivated or put to sleep is seen as closed by then (its next request opens it, or gets 423). `off` reads the database on every request, as before. |
| `API_KEY_CACHE_TTL_MS` | `5000` | no / no | Lifetime of a cached key (0–5000). Values above 5000 are capped at 5000, because an entry carries the project's status and a deactivation must hold within 5 s. `0` disables the cache. |
| `API_KEY_CACHE_NEGATIVE_TTL_MS` | `2000` | no / no | Lifetime of an "unknown key" answer (0–5000), so a scan with random keys costs one query per key every 2 s instead of one per request. Creating a secret key drops these at once. |
| `API_KEY_CACHE_MAX_ENTRIES` | `10000` | no / no | Most cached keys per replica; the oldest are dropped first. |
| `API_KEY_CACHE_BROADCAST` | on | no / no | Publishes invalidations on the Redis channel `basefyio:apikey-cache-invalidate`. `off` leaves only the TTL to bound staleness across replicas. |
| `DB_LOAD_STATS_INTERVAL_MS` | `60000` | no / no | Every interval each replica logs one `db-load:` line: audit rows waiting, written and dropped, INSERT statements used, the key cache's hit rate and size, and the time of one `SELECT 1` through the Prisma pool (pool wait plus a round trip). The same values are gauges on `GET /api/metrics` (`basefyio_audit_buffer_rows`, `basefyio_audit_rows_written`, `basefyio_audit_rows_dropped`, `basefyio_apikey_cache_entries`, `basefyio_apikey_cache_lookups`, `basefyio_prisma_probe_ms`). `0` turns the line and the probe off. |

The production file runs the cluster image as `ghcr.io/${GHCR_OWNER}/basefyio-postgres:latest`; a digest pin is prepared next
to that line but stays commented out until a planned maintenance window, because changing the reference recreates
Postgres. See [image pinning](../ops/image-pinning.md).

## Keycloak (identity)

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `KEYCLOAK_URL` | `http://localhost:8080` | fixed `http://keycloak:8080` / fixed | Address the API uses to reach Keycloak. |
| `KEYCLOAK_PUBLIC_URL` | `KEYCLOAK_URL` | yes (`http://localhost:8080`) / derived `https://auth.${DOMAIN}` | Address browsers use for sign-in redirects, and the expected issuer of end-user tokens (`<value>/realms/<realm>`). It must equal the URL Keycloak is reached at publicly, because Keycloak stamps `iss` from it; a mismatch makes every signed-in request fail with 401. |
| `KEYCLOAK_ADMIN_USER` | `admin` | yes / yes (required) | Master-realm administrator the API uses to create a realm per project. Also the first dashboard login of a fresh install. |
| `KEYCLOAK_ADMIN_PASSWORD` | `admin` | yes / yes (required) | Its password. |
| `KEYCLOAK_ADMIN_CLIENT_ID` | `admin-cli` | fixed / fixed | Client used for that admin login. |
| `KEYCLOAK_HEALTH_URL` | unset (`<KEYCLOAK_URL>/health/ready`, then port 9000 of the same host when that answers 404) | yes / yes | Readiness URL the health check probes. Keycloak 25 and newer answer on the management port: `http://keycloak:9000/health/ready` (set by `deploy/compose/keycloak-26.yml`). Without it both ports are tried, so the check stays right through an upgrade. |
| `KEYCLOAK_TIMEOUT_AUTH_MS` | `8000` | no / no | Longest wait for Keycloak on sign-in paths (token, refresh, userinfo, logout). A call that gets no answer by then fails with 503 `auth_service_unavailable` and `Retry-After`. |
| `KEYCLOAK_TIMEOUT_ADMIN_MS` | `10000` | no / no | The same for Keycloak admin API calls (realms, clients, users). |
| `KEYCLOAK_TIMEOUT_LONG_ADMIN_MS` | `60000` | no / no | The same for realm creation, realm deletion and the partial import of users. |
| `KEYCLOAK_TIMEOUT_JWKS_MS` | `5000` | no / no | The same for fetching a realm's signing keys. While Keycloak does not answer, access tokens are checked against the keys fetched last (see below); with none fetched, requests that carry a token get 503. |
| `KEYCLOAK_TIMEOUT_OPTIONAL_MS` | `5000` | no / no | Per call, for lookups a sign-in can do without (account pre-checks, the forced-password-change flag, claim mappers); skipped while that realm's circuit is open. A lookup cut by this limit is not counted as a breaker failure. |
| `KEYCLOAK_SIGNIN_DEADLINE_MS` | `15000` | no / no | Total time all Keycloak calls of one sign-in request may take together. A call cut by this deadline is not counted as a breaker failure. |
| `KEYCLOAK_JWKS_STALE_MAX_MS` | `3600000` | no / no | How old the last fetched signing keys may be and still be used while Keycloak does not answer. **After removing a compromised signing key from a realm, restart the API pods**: until then a replica can keep accepting tokens signed with it for up to this long if Keycloak stops answering. |
| `KEYCLOAK_BREAKER_ENABLED` | `true` | no / no | Circuit breakers on Keycloak calls. `false` turns the breakers and the concurrency caps off; the timeouts stay. |
| `KEYCLOAK_BREAKER_FAILURES` / `KEYCLOAK_BREAKER_WINDOW_MS` / `KEYCLOAK_BREAKER_COOLDOWN_MS` | `5` / `30000` / `15000` | no / no | A realm's circuit (per call class: sign-in, admin, keys) opens after this many timeouts (calls that waited the full class timeout), connection errors or 502-504 answers within the window; calls for that realm then fail at once with 503 for the cool-down, after which one call probes Keycloak. The `master` realm (platform sign-in) has circuits of its own. |
| `KEYCLOAK_BREAKER_GLOBAL_REALMS` | `3` | no / no | A global circuit for project realms opens on `KEYCLOAK_BREAKER_FAILURES` connection errors (refused, reset, DNS) in the window, or when this many distinct realms are failing within it (a realm fails with 2 or more timeouts / 502-504 answers in the window, or when its own circuit opens). It never blocks the `master` realm. |
| `KEYCLOAK_BREAKER_MAX_INFLIGHT` / `KEYCLOAK_BREAKER_MAX_INFLIGHT_MASTER` / `KEYCLOAK_BREAKER_MAX_INFLIGHT_TOTAL` | `48` / `64` / `128` | no / no | Concurrent calls waiting on Keycloak: per call class and project realm, per call class for `master`, and per call class over all project realms together. A call past a cap fails at once with 503. |
| `KEYCLOAK_BREAKER_MAX_REALMS` | `2000` | no / no | Most per-realm circuits kept in memory; idle ones are dropped first. |
| `KEYCLOAK_REALM_SMTP` | `false` | yes / yes | `true` with `MAIL_TRANSPORT=smtp`: the API writes the SMTP server into every realm at start-up and into each new realm, so Keycloak's own mail (password reset and verification links of its login pages) can leave. |
| `KEYCLOAK_IMAGE` | `quay.io/keycloak/keycloak:24.0` | compose / compose | Keycloak image; `scripts/install.sh` pins it per release (`deploy/components.env`). |
| `KEYCLOAK_POST_LOGOUT_REDIRECT_URIS` | empty | no / no | Extra post-logout redirect URIs (comma- or space-separated) added to the dashboard's Keycloak client. |
| `PLATFORM_KEYCLOAK_CLIENT_ID` | `kolaybase-platform` | no / no | Client id of the dashboard's OAuth client in the master realm; the API creates or updates it at start-up. Change it only on a fresh install — a new value creates a second client. (`.env.example` shows `basefyio-platform`; compose does not pass it, so the code default is what runs.) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | empty | yes / yes | Google sign-in for the **dashboard** (configured as an identity provider in the master realm). Project end-user providers are set per project, not here. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | empty | yes / yes | GitHub sign-in for the dashboard. |
| `GITHUB_TEAMS_CLIENT_ID` / `GITHUB_TEAMS_CLIENT_SECRET` | empty | yes / yes | OAuth app for the team-level GitHub integration (connecting repositories), separate from sign-in. Use the app's **client ID** (`Ov23…` or `Iv1.…`), never its numeric App ID: GitHub answers an authorize link with an unknown client ID with a "Page not found" page, and a numeric value counts as not configured. The app's callback URL must be `<PUBLIC_API_URL>/api/team-integrations/github/callback`. The secret also signs the connect link's `state` (valid 15 minutes, one use), so the callback accepts only links this API issued. |
| `VERCEL_CLIENT_ID` / `VERCEL_CLIENT_SECRET` | empty | yes / yes | OAuth app for the team-level Vercel integration; the integration is unavailable without it. |
| `BUILDFYIO_API_URL` | `https://api.buildfyio.com/v1` | no / no | Base URL of the Buildfyio REST API used by the project Buildfyio integration. Server configuration only; a request can never choose the host. |
| `BUILDFYIO_APP_URL` | `https://buildfyio.com` | no / no | Buildfyio dashboard origin, used for the integration's "View" link. |
| `BUILDFYIO_OAUTH_CLIENT_ID` | empty | no / no | Public OAuth client registered on Buildfyio (PKCE, no secret) for the team "Connect with Buildfyio" button; redirect URI `${PUBLIC_API_URL}/api/team-integrations/buildfyio/callback`. Empty: only the API token option is offered. |
| `TEAM_OAUTH_STATE_BINDING` | `enforce` | no / no | Team GitHub, Vercel and Buildfyio connections are completed by the dashboard user who started them: the provider's callback only checks the signed `state` and forwards the code to `<APP_URL>/dashboard/team` (in the URL fragment), which posts it with the user's session to `POST /api/team-integrations/oauth/complete`; that route checks the state names the same user, that the user still has "manage integrations" on the team and that the link was not used before (Redis), then exchanges the code. `off` is an emergency rollback to the old flow, where the callback stores the token itself. |

## Object storage

MinIO is bundled; `STORAGE_DRIVER=s3` points the same client at another S3-compatible store.
Behaviour is described in [storage-api.md](./storage-api.md).

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `MINIO_ENDPOINT` | `localhost` | fixed `minio` / fixed `minio` | MinIO host as the API reaches it. |
| `MINIO_PORT` | `9000` | fixed / fixed | Its port. |
| `MINIO_USE_SSL` | off | fixed `false` / fixed `false` | TLS between API and MinIO. |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | `kolaybase` / `kolaybase_secret` | compose / compose | Initialise the MinIO container; compose hands them to the API as `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY`. The API also falls back to them directly. |
| `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | the root user and password | derived / derived | Credentials the API uses. |
| `MINIO_PUBLIC_ENDPOINT` | `localhost` | yes / derived `storage.${DOMAIN}` | Host used in public object URLs and presigned URLs. |
| `MINIO_PUBLIC_PORT` | `MINIO_PORT`, else `9000` | yes / fixed `443` | Port in those URLs. |
| `MINIO_PUBLIC_SSL` | `false` | no / fixed `true` | `https` in those URLs. |
| `MINIO_IMAGE` | `minio/minio:latest` / `ghcr.io/${GHCR_OWNER}/basefyio-minio:RELEASE.2025-09-07T16-13-09Z` | compose / compose | Image of the bundled MinIO. The production file pins the release basefyio runs, mirrored to its registry (needs the registry login the deploy already performs), because `minio/minio` is no longer served anonymously. Changing it recreates the `minio` container. See [image pinning](../ops/image-pinning.md). |
| `STORAGE_DRIVER` | `minio` | no / no | `minio` keeps the `MINIO_*` wiring; `s3` uses the `S3_*` settings below. |
| `STORAGE_BUCKET_PREFIX` | `bf-` | no / no | Prefix of every physical bucket name. Change only on a fresh install. |
| `S3_ENDPOINT` | empty | no / no | URL or `host[:port]` of the S3-compatible store (`STORAGE_DRIVER=s3`). |
| `S3_REGION` | `us-east-1` | no / no | Bucket region; `auto` for Cloudflare R2. |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | empty | no / no | Credentials for that store. |
| `S3_USE_SSL` | on | no / no | `false` for a plain-HTTP endpoint. |
| `S3_PATH_STYLE` | on | no / no | `false` = virtual-host addressing (recommended for AWS). |
| `S3_PUBLIC_ENDPOINT` | empty | no / no | Host for public and presigned URLs when it differs from the endpoint (CDN, custom domain). |
| `S3_BUCKET_POLICIES` | on | no / no | `false` on stores without `PutBucketPolicy` (R2): making a bucket public is then refused with a clear message. |
| `S3_KEYS_ENABLED` | off | yes / yes | `true` lets team members with the credentials permission create project-scoped S3 access keys (MinIO IAM users limited to the project's buckets). Only with `STORAGE_DRIVER=minio`; uses the `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` the API already has, against `MINIO_ENDPOINT` (never the public host). Turning it off stops new keys; existing keys keep working until revoked. See [storage-api.md](./storage-api.md#s3-access-keys). |
| `S3_KEYS_PROJECTS` | empty | yes / yes | Comma-separated project ids or slugs; when set, only those projects may create keys. |
| `S3_KEYS_PUBLIC_ENDPOINT` | derived from `MINIO_PUBLIC_*` | yes / yes | Endpoint URL customers configure, e.g. `https://storage.example.com`. |
| `S3_KEYS_REGION` | `us-east-1` | yes / yes | Region S3 clients sign with; MinIO's own default while `MINIO_REGION` is unset. |
| `S3_KEYS_MAX_PER_PROJECT` | `5` | yes / yes | Active S3 keys per project. |
| `STORAGE_MAX_UPLOAD_MB` | `500` | no / no | Ceiling of a single-request upload; the body is spooled to disk and streamed to the store. |
| `STORAGE_PUBLIC_CACHE_SECONDS` | `300` | no / no | `max-age` of a download from a public bucket with no access rule on the key (shared caches such as a CDN may keep it). `0` makes it revalidate on every read. |
| `STORAGE_UPLOAD_TMP_DIR` | `<os tmp>/basefyio-uploads` | no / no | Disk spool for uploads in flight. |
| `STORAGE_MAX_CONCURRENT_UPLOADS` | `8` | no / no | Uploads streaming to the store at once per API process; beyond it the API answers 503. |
| `STORAGE_RESUMABLE_CHUNK_MB` | `8` | no / no | Default chunk size of a resumable upload (clamped to 5–64). |
| `STORAGE_MAX_RESUMABLE_MB` | `5120` | no / no | Ceiling of one resumable upload. |
| `STORAGE_RESUMABLE_TTL_HOURS` | `24` | no / no | Unfinished upload sessions are aborted after this. |
| `STORAGE_RESUMABLE_RESERVE` | `false` | no / no | Behind a flag, off by default. `true`: the declared size of the organization's open upload sessions counts against the plan quota when a new session opens. |
| `STORAGE_RESUMABLE_MAX_OPEN` | `0` | no / no | Behind a flag, off by default (`0` = no cap). Open upload sessions per project; the next one is refused with 429. |
| `STORAGE_TRANSFORM_MAX_DIMENSION` | `4096` | no / no | Largest width or height the image renderer produces. |
| `STORAGE_TRANSFORM_MAX_SOURCE_MB` | `25` | no / no | Largest source image it transforms. |
| `STORAGE_TRANSFORM_MAX_PIXELS` | `50000000` | no / no | Images with more pixels are refused. |
| `STORAGE_TRANSFORM_MAX_CONCURRENT` | `4` | no / no | Transforms at once per process (503 with `Retry-After` beyond). |
| `STORAGE_TRANSFORM_CACHE_SECONDS` | `3600` | no / no | `Cache-Control: max-age` on rendered images. |

## Functions

Not generally available yet. Every functions route stays closed until all four switches are on:
`EDGE_FUNCTIONS_ENABLED`, the runtime flag `features.edge_functions` (root console), the project's
`modules.edge_functions` set to `true`, and a plan whose `features` grants `edge_functions: true`. Function
secrets need `DB_CRED_ENC_KEY`; without it a write is refused.

Function code runs in a separate runtime service (`apps/fn-runtime`, Deno), reached through the function router
(`apps/fn-router`). The same router image in egress mode (`FN_ROLE=egress`) is the only way out for function
code: HTTP and HTTPS on ports 80 and 443 to public addresses, limited to the project's allow-list, and (Stage 17,
off unless switched on below) TCP by exact `host:port` grant on a safe port set and the project's own database.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `EDGE_FUNCTIONS_ENABLED` | off | no / no | `true` opens the functions routes on this server. Off, they answer 404 and the dashboard hides Functions. |
| `EDGE_FUNCTION_TRIGGERS_ENABLED` | off | no / no | `true` opens event triggers (table rows, storage objects, auth users), their delivery queue and asynchronous calls (`Prefer: respond-async`). Off, the trigger routes answer 404, nothing is captured or delivered and the `Prefer` header is ignored. Needs `EDGE_FUNCTIONS_ENABLED`. |
| `EDGE_RUNTIME_URL` | empty | no / no | URL of the function router. Empty means no runtime on this server: a deploy is stored and its build is marked failed ("runtime not available"). |
| `EDGE_ROUTER_KEY` | empty | no / no | Shared HMAC key between the API and the router (at least 16 characters; `openssl rand -hex 32`). Signs every call to the router and every log batch the router sends back. Without it the runtime is treated as absent. Same value as the router's `FN_ROUTER_KEY`. |
| `EDGE_EGRESS_KEY` | empty | no / no | HMAC key of egress grants, shared with the egress proxy's `FN_EGRESS_KEY`. Without it (or without `EDGE_EGRESS_PROXY_URL`) function code gets no proxy and therefore no outbound network. It also verifies the proxy's host reports (`POST /api/internal/functions/egress`, sent only when the proxy has `FN_EGRESS_REPORT_URL`; they feed the root console's egress host log). |
| `EDGE_EGRESS_PROXY_URL` | empty | no / no | URL of the egress proxy as the runtime reaches it, e.g. `http://fn-egress:3128`. |
| `FUNCTIONS_PREFLIGHT_PRIVATE` | unset | no / no | `function` lets a function that needs a key answer its own browser preflight (`cors.mode: "function"`), as before v05.12.12. Unset, only `public` functions do; the platform answers the others. |
| `EDGE_FUNCTIONS_REGION` | `eu-central` | no / no | Value of `BASEFYIO_REGION` inside functions. |
| `EDGE_FUNCTIONS_TCP_EGRESS` | off | no / no | `true` lets projects add exact `host:port` grants (safe ports only; mail ports never) to their egress list. Off, such an entry is refused and stored ones are not sent to the proxy. |
| `EDGE_FUNCTIONS_DB_PATH` | off | no / no | `true` lets a project turn on the direct database path of its functions (`BASEFYIO_DB_URL`). Needs the egress proxy's database route (`FN_EGRESS_DB_UPSTREAM`). |
| `EDGE_FUNCTIONS_DB_MAX_CONNECTIONS` | `5` | no / no | Connection limit of a project's function database role (1 to 20). The egress proxy caps the same per project and replica with `FN_EGRESS_MAX_DB_CONNECTIONS`. |
| `EDGE_GATEWAY_MAX_INFLIGHT` | `200` | no / no | Function calls one API process relays at once; beyond it calls wait briefly, then answer 429 `rate_limited`. |
| `EDGE_GATEWAY_FREE_SHARE` | `0.5` | no / no | Share (0.05 to 1) of `EDGE_GATEWAY_MAX_INFLIGHT` that Free-plan projects may hold together; past it their calls answer 429 `rate_limited` while paid projects are still admitted (pool-fill rule). |
| `EDGE_FREE_PROJECTS_PER_ACCOUNT` | `2` | no / no | Projects with Functions on that one account (a team's first owner) may hold across its Free-plan teams; checked when the switch is turned on, for new projects and by `scripts/ops/functions-enable-projects.mjs`. |
| `FUNCTIONS_PROBE_PROJECT_ID` | unset | no / no | Project of the Functions canary. With the next two set and all four switches open for that project, the scheduler leader calls the canary every 5 minutes through the public path and raises the critical console alert `functions_probe_failed` after two failing runs in a row (cleared by the next passing run). Any of the three unset: the probe does nothing. |
| `FUNCTIONS_PROBE_FUNCTION` | unset | no / no | Name of the canary function (any function that answers 2xx to a small JSON `POST`). |
| `FUNCTIONS_PROBE_KEY` | unset | no / no | A key of the canary project (the anon key is enough for a `key` function). Sent only as the `apikey` header of the call; never logged. |
| `FUNCTIONS_PROBE_URL` | `PUBLIC_API_URL` | no / no | Origin the canary is called on; its path is ignored. |

Egress proxy settings for TCP and the database path (Stage 17): `FN_EGRESS_TCP_PORTS` (default the safe set 1433,
2197, 3306, 5432, 6379, 6380, 6432, 6543, 27017; a mail port stops the proxy at start), `FN_EGRESS_MAX_TCP_CONNECTIONS`
(16 per project), `FN_EGRESS_TCP_MAX_BYTES` (1 GiB per connection), `FN_EGRESS_TCP_BYTES_PER_HOUR` (4 GiB per project);
`FN_EGRESS_DB_UPSTREAM` (`host:port` of the pooler; unset or `none` = no database route), `FN_EGRESS_DB_CA` (PEM file:
verify the pooler's certificate; without it the hop is encrypted but not verified, and the proxy logs a warning at
start; the manifests mount it from `FN_DB_CA_SECRET`), `FN_EGRESS_DB_SERVERNAME`,
`FN_EGRESS_MAX_DB_CONNECTIONS` (5 per project). Every numeric egress setting (`FN_EGRESS_MAX_CONNECTIONS`,
`FN_EGRESS_MAX_TCP_CONNECTIONS`, `FN_EGRESS_TCP_MAX_BYTES`, `FN_EGRESS_TCP_BYTES_PER_HOUR`,
`FN_EGRESS_MAX_DB_CONNECTIONS`, the port lists) must be a plain whole number: a malformed value (`4GiB`, `1e9`, `0`)
stops the proxy at start instead of switching the cap off; an empty value means the default.

Router settings (`apps/fn-router`, Kubernetes driver) added with the pilot: `FN_K8S_SANDBOX_MAX_AGE_MS` (default
86400000, 24 h; `0` = never) recycles a sandbox pod older than that once it has been quiet for `FN_K8S_EVICT_IDLE_MS`;
`FN_METRICS_TOKEN` (at least 16 characters) opens the router's `GET /metrics` to that bearer token; unset, the route answers 404.
The API exposes `basefyio_functions_*` series and the router `basefyio_fn_router_*` series; see
docs/ops/functions-operations.md. An hourly orphan sweep on the scheduler leader removes Functions data of projects
that no longer exist and unloads sandboxes of missing, deleted or switched-off projects; it runs only while
`EDGE_FUNCTIONS_ENABLED` is on.

Limits per plan (wall clock, CPU time, memory, concurrency, functions, calls per month, request body) have code
defaults per plan name and can be overridden per plan with `features.edge_functions_limits`, never above the
server caps. Call history is kept 14 days and logs 7 days, at most 100,000 log lines per project per day.

## Redis

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `REDIS_URL` | `redis://localhost:6379` | fixed `redis://redis:6379` / fixed | Caches, rate-limit counters, realtime fan-out. |
| `REDIS_QUEUE_URL` | = `REDIS_URL` | `redis://redis-queue:6379` / same | Durable state: BullMQ job queues, the scheduled-job lease, usage counters. The compose files run it as a second instance with `maxmemory-policy noeviction` and an append-only log, because the cache instance's `allkeys-lru` may evict exactly these keys under memory pressure. Unset = everything on `REDIS_URL`, as before. |
| `REDIS_PASSWORD` | unset | **required** / **required** | Password of the cache instance. The compose files start `redis` with `--requirepass` from it and refuse to start without it (`required variable REDIS_PASSWORD is missing a value`); the API fills it into `REDIS_URL` unless that URL already carries a password. Unset outside compose = no AUTH, as before. Use `openssl rand -hex 32`. |
| `REDIS_QUEUE_PASSWORD` | unset | **required** / **required** | Password of `redis-queue`, filled into `REDIS_QUEUE_URL` the same way. When `REDIS_QUEUE_URL` is unset the durable state shares the cache instance and `REDIS_PASSWORD`. Never reuse the cache password. |
| `TRUSTED_PROXY_HOPS` | `1` | `1` / `1` | Proxies between the client and the API (Traefik = 1; a load balancer in front of it = 2). Sets Express's `trust proxy`, which decides what `req.ip` means for rate limits, the sign-in audit and realtime connection keys. Cloudflare in front is not counted here: when the last hop is one of Cloudflare's published ranges, the API takes the visitor from `CF-Connecting-IP`. |
| `SQL_QUERY_EMBEDDING` | `on` | `on` / `on` | `off` stops queueing an embedding job for every executed SQL statement (semantic search over past queries keeps what it already indexed). |
| `IMPORT_STALE_AFTER_MS` | `1800000` | no / no | On boot, an import or export job still marked active after this long with no progress is failed as an orphan of a dead process; younger ones are left alone, since another replica may be running them. |
| `MIGRATION_SAFE_DIAL` | `on` | no / no | How an import reaches the source database. `on`: every connection resolves the host, refuses it unless every address is public and outside `MIGRATION_DENY_CIDRS`, connects to the checked address, and verifies the server certificate against the host name (TLS always; a provider's own root CA is pinned where it signs with one). `off` is the kill switch back to the earlier route (host dialled by name, certificate not checked); use it only if verified connections start failing for working imports, and report it. |
| `MIGRATION_DENY_CIDRS` | unset | no / no | Comma-separated addresses or CIDRs (IPv4 or IPv6) an import may never connect to, on top of every private, loopback, link-local and metadata range, which are always refused. Put the platform's own public node and load-balancer addresses here: dialled from inside, they skip the cloud firewall. An IPv4 entry also covers the IPv6 forms that carry that address (IPv4-mapped, IPv4-compatible, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`). A malformed entry refuses every source connection until it is fixed. |
| `MIGRATION_PGDUMP_CHILD` | `on` | no / no | `on` copies the source schema with the `pg_dump` installed in the API image (as a child process, pinned to the checked address, certificate verified) and only then tries the Docker route (a `postgres:<major>` container, which needs a Docker host). The client must be at least the source's major version: the default one (16) reads sources up to 16 exactly as before, a newer source uses the installed client of its version (17), and a source newer than every installed client falls through to the Docker route and, without Docker, to tables rebuilt from column types. `off` = Docker route only, as before. |
| `MIGRATION_SOURCE_MAX_RESPONSE_BYTES` | `67108864` (64 MB) | no / no | The largest answer read into memory from a migration source over HTTP (schema, listings, REST pages), counted after decompression. A REST page above it is read again in smaller pages (full pages again after that stretch); a single row above it is skipped and listed in the import warnings. |
| `MIGRATION_SOURCE_REQUEST_MAX_MS` | `600000` (10 min) | no / no | Wall-clock limit of one HTTP request to a migration source, on top of the 60-second inactivity limit. |
| `MIGRATION_SOURCE_MAX_OBJECT_BYTES` | `53687091200` (50 GB) | no / no | The largest storage object copied from a source; the bucket's own file size limit applies when it is lower. A larger object is skipped with a warning. |
| `MIGRATION_SOURCE_UNDECLARED_OBJECT_MAX_BYTES` | `67108864` (64 MB) | no / no | The most bytes accepted for a storage object whose size the source does not state (no Content-Length and no size in the listing). |
| `MIGRATION_SOURCE_MIN_OBJECT_BYTES_PER_S` | `262144` (256 KB/s) | no / no | Slowest accepted transfer rate of a storage object: each object gets `MIGRATION_SOURCE_OBJECT_WALL_BASE_MS` plus its allowed size at this rate (at most 8 hours), then it is skipped with a warning. |
| `MIGRATION_SOURCE_OBJECT_WALL_BASE_MS` | `300000` (5 min) | no / no | Fixed part of the per-object time limit above. |
| `MIGRATION_SOURCE_OBJECT_IDLE_MS` | `300000` (5 min) | no / no | A storage object whose source sends nothing for this long is skipped with a warning. |
| `MIGRATION_SOURCE_MAX_ROW_BYTES` | `268435456` (256 MB) | no / no | The direct database copy and the table sync of a re-import measure each page's rows before reading them (the length of every value as it is read, not its compressed stored size), in one read-only snapshot; a row larger than this is skipped with a warning, and a page above it is read in batches below it. |
| `MIGRATION_SOURCE_QUERY_TIMEOUT_MS` | `900000` (15 min) | no / no | Client-side limit of one query to a source database (the server-side `statement_timeout` stays as it is). |
| `MIGRATION_SOURCE_FIRESTORE` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the Firestore migration: the dashboard shows the Firestore source and `/api/projects/migrate/firestore` answers; anything else hides the source and those routes answer 404. The API then connects to `oauth2.googleapis.com` and `firestore.googleapis.com` over HTTPS, so the API pods need egress to them. |
| `MIGRATION_SOURCE_POSTGRES` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the PostgreSQL migration: the dashboard shows the PostgreSQL source and `/api/projects/migrate/postgres` answers; anything else hides the source and those routes answer 404. The API then connects to the database servers users give (public addresses only, see `MIGRATION_DENY_CIDRS`), so the API pods need egress to them. In production (`NODE_ENV=production`) the switch takes effect only with `MIGRATION_WORKER` set (`off` on the API with the migration worker running, or `only` in the worker); with it unset the source stays off and the API logs one warning at boot. |
| `MIGRATION_POSTGRES_MAX_SOURCE_BYTES` | `53687091200` (50 GiB) | no / no | The largest PostgreSQL source (the selected tables' size) a team may migrate, on top of its plan's database size; the lower of the two applies. `0` or `off` leaves only the plan's limit. The sizes the source reports are checked at start, and the run itself holds to the limit whatever they said: the rows it streams may not pass it, and the project database is measured between tables; either stops the run with the size-limit message. A source with more than 5000 tables in its public schema is refused. |
| `MIGRATION_PG_MAX_MESSAGE_BYTES` | `8388608` (8 MiB) | no / no | The largest single protocol message a PostgreSQL source may send to a connection check, a start check or the catalogue reads of a run (65536 to 268435456). A message that announces more ends the connection before its body is read: before sign-in it reads as the single connection failure, after it as "The source sent more data than allowed." Table rows streamed by COPY are not counted; the copy has its own size limit and stall timer. |
| `MIGRATION_PG_MAX_RESPONSE_BYTES` | `33554432` (32 MiB) | no / no | The most a PostgreSQL source may send in answer to one query (sign-in included), COPY aside (1048576 to 1073741824). More ends the connection with "The source sent more data than allowed." |
| `MIGRATION_PG_QUERY_TIMEOUT_MS` | `130000` | no / no | How long one query to a PostgreSQL source may go unanswered, timed on our side because a server can ignore `statement_timeout` (1000 to 1800000). A query that passes it ends its connection and reads as the single connection failure. Table copies (COPY) are not timed by it; a copy whose source sends nothing for 60 s stops. |
| `MIGRATION_PG_DUMP_BINS` | unset | no / no | Comma-separated `pg_dump` paths the PostgreSQL migration may use, for development machines and tests. Unset, it uses `pg_dump` on `PATH` and every `/usr/libexec/postgresql<NN>/pg_dump` (the API image has 16 and 17), and reads a source with the oldest of them that is at least as new as the source. |
| `MIGRATION_SOURCE_MONGODB` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the MongoDB migration: the dashboard shows the MongoDB source and `/api/projects/migrate/mongodb` answers; anything else hides the source and those routes answer 404. The API then connects to the MongoDB servers users give (public addresses only, see `MIGRATION_DENY_CIDRS`) and resolves `mongodb+srv://` names in DNS, so the API pods need egress to them. In production (`NODE_ENV=production`) the switch takes effect only with `MIGRATION_WORKER` set (`off` on the API with the migration worker running, or `only` in the worker); with it unset the source stays off and the API logs one warning at boot. |
| `MIGRATION_MONGODB_MAX_SOURCE_BYTES` | `53687091200` (50 GiB) | no / no | The largest MongoDB source (the selected collections' size) a team may migrate, on top of its plan's database size; the lower of the two applies. `0` or `off` leaves only the plan's limit. |
| `MIGRATION_MONGODB_CHILD_MAX_RSS_MB` | `768` | no / no | Every MongoDB migration session (connection check, proposal, copy) runs the MongoDB driver in its own child process, started from the same build; the parent reads the child's memory every 100 ms. A child whose resident memory passes this many megabytes (at least 64) is stopped, and the check or the copy fails with "The source sent more data than allowed, so the connection to it was closed." The child gets the connection details over its IPC channel only and sees no environment but `PATH`, `NODE_ENV`, `TZ`, `MIGRATION_DENY_CIDRS`, `MIGRATION_DNS_SERVERS` and `MIGRATION_SAFE_DIAL`. |
| `MIGRATION_SOURCE_MYSQL` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the MySQL migration (also MariaDB, PlanetScale and other servers that speak the MySQL protocol): the dashboard shows the MySQL source and `/api/projects/migrate/mysql` answers; anything else hides the source and those routes answer 404. The API then connects to the database servers users give (public addresses only, see `MIGRATION_DENY_CIDRS`), so the API pods need egress to them. In production (`NODE_ENV=production`) the switch takes effect only with `MIGRATION_WORKER` set (`off` on the API with the migration worker running, or `only` in the worker); with it unset the source stays off and the API logs one warning at boot. |
| `MIGRATION_MYSQL_MAX_SOURCE_BYTES` | `53687091200` (50 GiB) | no / no | The largest MySQL source (the selected tables' size) a team may migrate, on top of its plan's database size; the lower of the two applies. `0` or `off` leaves only the plan's limit. The run holds to it as it streams rows, and the project database is measured between tables. |
| `MIGRATION_MYSQL_MAX_RESPONSE_BYTES` | `33554432` (32 MiB) | no / no | The most a MySQL source may send in answer to one catalogue query (1048576 to 1073741824). More ends the connection with "The source sent more data than allowed." Before sign-in the server may send at most 1 MiB; more reads as the single connection failure. |
| `MIGRATION_MYSQL_MAX_ROW_BYTES` | `67108864` (64 MiB) | no / no | The most a MySQL source may send for one row of a table copy (1048576 to 1073741824). A larger row ends the connection and fails that table; the copy goes on with the next one on a new connection. |
| `MIGRATION_MYSQL_QUERY_TIMEOUT_MS` | `130000` | no / no | How long one catalogue query to a MySQL source may go unanswered, timed on our side (1000 to 1800000). A query that passes it ends its connection; the next one reconnects. Table copies are not timed by it; a copy whose source sends nothing for 60 s stops. |
| `MIGRATION_SOURCE_MSSQL` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the SQL Server migration (SQL Server 2016 or newer, Azure SQL Database, Azure SQL Managed Instance): the dashboard shows the SQL Server source and `/api/projects/migrate/mssql` answers; anything else hides the source and those routes answer 404. The API then connects to the database servers users give (public addresses only, see `MIGRATION_DENY_CIDRS`), so the API pods need egress to them. In production (`NODE_ENV=production`) the switch takes effect only with `MIGRATION_WORKER` set (`off` on the API with the migration worker running, or `only` in the worker); with it unset the source stays off and the API logs one warning at boot. |
| `MIGRATION_MSSQL_MAX_SOURCE_BYTES` | `53687091200` (50 GiB) | no / no | The largest SQL Server source (the selected tables' size) a team may migrate, on top of its plan's database size; the lower of the two applies. `0` or `off` leaves only the plan's limit. The run holds to it as it streams rows, and the project database is measured between tables. |
| `MIGRATION_MSSQL_MAX_RESPONSE_BYTES` | `33554432` (32 MiB) | no / no | The most a SQL Server source may send in answer to one catalogue query (1048576 to 1073741824). More ends the connection with "The source sent more data than allowed." Before sign-in the server may send at most 1 MiB; more reads as the single connection failure. |
| `MIGRATION_MSSQL_MAX_ROW_BYTES` | `67108864` (64 MiB) | no / no | The most a SQL Server source may send for one row of a table copy (1048576 to 1073741824). A larger row ends the connection and fails that table; the copy goes on with the next one on a new connection. |
| `MIGRATION_MSSQL_QUERY_TIMEOUT_MS` | `130000` | no / no | How long one catalogue query to a SQL Server source may go unanswered, timed on our side (1000 to 1800000). A query that passes it ends its connection; the next one reconnects. Table copies are not timed by it; a copy whose source sends nothing for 60 s stops. |
| `MIGRATION_SOURCE_POCKETBASE` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the PocketBase migration: the dashboard shows the PocketBase source and `/api/projects/migrate/pocketbase` answers; anything else hides the source and those routes answer 404. The API then calls the REST API (HTTPS only) of the PocketBase servers users give (public addresses only, see `MIGRATION_DENY_CIDRS`), so the API pods need egress to them. In production (`NODE_ENV=production`) the switch takes effect only with `MIGRATION_WORKER` set (`off` on the API with the migration worker running, or `only` in the worker); with it unset the source stays off and the API logs one warning at boot. |
| `MIGRATION_POCKETBASE_MAX_SOURCE_BYTES` | `53687091200` (50 GiB) | no / no | The largest PocketBase source (the selected collections' estimated size) a team may migrate, on top of its plan's database size; the lower of the two applies. `0` or `off` leaves only the plan's limit. The size is estimated from a sample of records; the run holds to the limit as it streams records. |
| `MIGRATION_POCKETBASE_MAX_RESPONSE_BYTES` | `33554432` (32 MiB) | no / no | The most a PocketBase server may send in answer to one request (4194304 to 1073741824). A page of records above it is read again in smaller pages, down to one record; more than that, or a larger catalogue answer, fails with "The source sent more data than allowed." |
| `MIGRATION_POCKETBASE_TIMEOUT_MS` | `120000` | no / no | How long one request to a PocketBase server may take, timed on our side (1000 to 1800000). A request that passes it fails the check or the table being copied. |
| `MIGRATION_SOURCE_APPWRITE` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the Appwrite migration (Appwrite Cloud and self-hosted Appwrite): the dashboard shows the Appwrite source and `/api/projects/migrate/appwrite` answers; anything else hides the source and those routes answer 404. The API then calls the REST API (HTTPS only) of the Appwrite endpoints users give (public addresses only, see `MIGRATION_DENY_CIDRS`), so the API pods need egress to them. In production (`NODE_ENV=production`) the switch takes effect only with `MIGRATION_WORKER` set (`off` on the API with the migration worker running, or `only` in the worker); with it unset the source stays off and the API logs one warning at boot. |
| `MIGRATION_APPWRITE_MAX_SOURCE_BYTES` | `53687091200` (50 GiB) | no / no | The largest Appwrite source (the selected collections' estimated size) a team may migrate, on top of its plan's database size; the lower of the two applies. `0` or `off` leaves only the plan's limit. The size is estimated from a sample of documents (unknown for a collection Appwrite counts at 5000 or more); the run holds to the limit as it streams documents. |
| `MIGRATION_APPWRITE_MAX_RESPONSE_BYTES` | `33554432` (32 MiB) | no / no | The most an Appwrite server may send in answer to one request (4194304 to 1073741824). A page of documents above it is read again in smaller pages, down to one document; more than that, or a larger catalogue answer, fails with "The source sent more data than allowed." |
| `MIGRATION_APPWRITE_TIMEOUT_MS` | `120000` | no / no | How long one request to an Appwrite server may take, timed on our side (1000 to 1800000). A request that passes it fails the check or the table being copied. |
| `MIGRATION_SOURCE_COUCHBASE` | off | no / no | Behind a feature flag, not yet generally available. `on` (or `true`, `1`, `yes`) offers the Couchbase migration (Couchbase Server 7.0 or newer, and Capella): the dashboard shows the Couchbase source and `/api/projects/migrate/couchbase` answers; anything else hides the source and those routes answer 404. The API then calls the Query service (HTTPS, port 18093 by default) of the clusters users give (public addresses only, see `MIGRATION_DENY_CIDRS`) and resolves a single `couchbases://` name's `_couchbases._tcp` SRV record in DNS, so the API pods need egress to them. In production (`NODE_ENV=production`) the switch takes effect only with `MIGRATION_WORKER` set (`off` on the API with the migration worker running, or `only` in the worker); with it unset the source stays off and the API logs one warning at boot. |
| `MIGRATION_COUCHBASE_MAX_SOURCE_BYTES` | `53687091200` (50 GiB) | no / no | The largest Couchbase source (the selected collections' estimated size) a team may migrate, on top of its plan's database size; the lower of the two applies. `0` or `off` leaves only the plan's limit. The run stops when what it has read passes twice the limit (the size is an estimate from a sample). |
| `MIGRATION_COUCHBASE_MAX_RESPONSE_BYTES` | `33554432` (32 MiB) | no / no | The most a Couchbase Query service may send in answer to one statement (4194304 to 1073741824). A page of documents above it is read again in smaller pages, down to one document; more than that, or a larger catalogue answer, fails with "The source sent more data than allowed." |
| `MIGRATION_COUCHBASE_QUERY_TIMEOUT_MS` | `130000` | no / no | How long one statement to a Couchbase Query service may go unanswered (1000 to 1800000); the statement's own server-side timeout is set 5 s shorter. A copy whose read fails reconnects and continues after the last key (three times). |
| `MIGRATION_INDEX_STATEMENT_TIMEOUT_MS` | `600000` (10 min) | no / no | How long one index build of a document migration may run in the project database. A build that passes it is stopped and listed under not migrated; the migration continues. A migration creates at most 64 indexes per collection and 1000 in all; the rest are listed too. |
| `MIGRATION_DNS_SERVERS` | `1.1.1.1,8.8.8.8` | no / no | Comma-separated DNS servers the PostgreSQL, MySQL, MongoDB and Couchbase migrations resolve source host names with (A/AAAA, SRV and TXT for `mongodb+srv://`, and SRV for a single `couchbases://` name), never the cluster's own DNS. Names ending in `.svc` or `.cluster.local`, and single-label names, are refused before any lookup. The process needs egress to these servers on port 53 (UDP and TCP). An entry that is not an address makes every lookup fail. |
| `MIGRATION_PROBE_TIMEOUT_MS` | `25000` | no / no | With `MIGRATION_WORKER=off`, the API hands the PostgreSQL, MySQL, MongoDB and Couchbase connection checks and start checks to the migration worker through the `migration-probe` queue and waits this long for the answer (1000 to 120000). No answer in time reads as the single connection failure; no worker alive answers 503. |
| `MIGRATION_PROBE_CONCURRENCY` | `4` | no / no | Connection checks one migration worker process runs at once from the `migration-probe` queue (1 to 16). |
| `REALTIME_FANOUT` | `redis` | no / no | `off` keeps realtime events (the customer data stream and the dashboard's own stream) inside each API process; with Redis they reach the connections every replica holds. |
| `RELEASE_STAGE` | `ga` | `ga` / `ga` | Which stage the product is in. `ga` (the default) shows no badge and is what `release.stage` on `GET /api/health` reports. `beta` puts a small "beta" badge next to the mark in e-mails and invoices. Anything else counts as `ga`. The dashboard and the website read the same value as `NEXT_PUBLIC_RELEASE_STAGE`, **inlined at build time** — the deploy workflow passes it from `.env.production`, so the value must be there before the build, not only in the running container. |
| `ORG_PERMISSIONS_ENFORCED` | `log` | `log` / `log` | How far the per-role permission flags (Organization → Roles) reach for the actions that ignored them before: creating, deleting, restoring and moving projects, viewing and managing billing. `off` keeps the old rules (owners and creators only); `log` lets the flags grant what they promise and only logs where they would deny (`Permission … would deny …` in the API log); `enforce` grants and denies. Run a week on `log`, read the log, then switch. Waking a deactivated project is never gated beyond membership. |
| `PROJECT_ADMIN_ACTIONS_ENFORCED` | `off` | `off` / `off` | Whether changing a project's name or description (`PATCH /api/projects/:id`) and exporting a whole project (`POST /api/projects/:id/export`) need the project's administrators: the owner, an admin, the project's creator, or a role granted `canDeleteProjects` (the rule deleting a backup follows). `off` keeps any member allowed; `log` allows and logs `Project action … would deny …`; `enforce` answers 403. Folders and tags stay open to every member. |
| `AUDIT_LOG_SLOW_MS` | `1000` | no / no | A successful request that takes at least this many milliseconds writes one `slow request:` warning (method, path without query string, user, duration) to the API log. A missing, non-numeric or negative value means 1000. |
| `AUDIT_LOG_STDOUT` | unset | no / no | `all` also writes one log line per successful request (method, path without query string, user, duration), useful when debugging a self-hosted install. Any other value keeps the default: slow requests only. Per-request history lives in the audit log table either way. |
| `AUDIT_GET_LOG_PER_MINUTE` | `60` | no / no | Most successful plain reads (GET/HEAD with no domain event) one actor writes to the audit log per minute; the rest are not stored. `0` keeps every one. Failed or refused requests, writes and domain events (permanent project deletion, document purge, ...) are never limited. A missing or non-numeric value means 60. |
| `PLATFORM_STATUS_ENABLED` | `false` | `false` / `false` | `true` runs the availability prober on the scheduler leader every 30 s (API, dashboard, auth, database endpoint, storage, realtime, from inside the platform) and the 5-minute roll-ups behind `GET /api/platform-status/public` and the console's Reliability page. Internal probing alone cannot see a dead host, so pair it with an external monitor. |
| `PLATFORM_STATUS_PROBE_TOKEN` | unset | unset / set | Bearer token an external monitor presents to `POST /api/platform-status/samples`; unset means the endpoint answers 401 and only internal samples exist. |
| `PLATFORM_DOMAIN` | `DOMAIN` | — | The public domain the probes target (`api.<domain>`, `app.<domain>`, `auth.<domain>`, `db.<domain>`, `storage.<domain>`). |
| `PLATFORM_STATUS_CANARY_OWNER` | unset | unset / set | E-mail of a ROOT user. When set (and the prober is on), the canary project is created once at boot in that user's personal organization, so the keyed REST, database, storage and realtime probes have a target without anyone clicking in the console. |
| `CAPACITY_SAMPLER_ENABLED` | `false` | `false` / `false` | `true` samples the host (`/host/proc`), the `kolaybase-*` containers, Postgres, the pooler, Redis and the tenancy counts every 60 s on the scheduler leader, keeps a minute row for 30 days and hourly means for good, and recomputes the capacity model every 5 minutes behind the console's Capacity page. |
| `CAPACITY_BENCHMARK_TOKEN` | unset | unset / set | Bearer token a load-test runner presents to `POST /api/admin/capacity/benchmarks/results`; unset means 401. |
| `ADMISSION_MODE` | `log` | `log` / `log` | Admission control for every request after authentication: a per-process in-flight gate with a bounded wait line (separate shares for dashboard and customer traffic) and a per-project token bucket in Redis sized by the plan (`Plan.features.api_rps` / `api_burst`, else free 50/100, pro 200/400, business 500/1000). `off` skips it; `log` counts every decision in `basefyio_admission_decisions_total` and logs a sample without rejecting; `enforce` answers `503 overloaded` or `429 rate_limited` with `Retry-After` and `RateLimit-*` headers. Run a week on `log` first. |
| `ADMISSION_MAX_INFLIGHT` | `200` | `200` / `200` | Requests in flight per API process before new ones wait in line. |
| `ADMISSION_MAX_WAITING` | `400` | `400` / `400` | How many may wait; beyond that a request is shed at once. |
| `ADMISSION_MAX_WAIT_MS` | `1500` | `1500` / `1500` | The longest a request waits for a slot before it is shed. |
| `ADMISSION_DASHBOARD_SHARE` | `30` | `30` / `30` | Per cent of the in-flight limit reserved for dashboard sessions (JWT), so customer traffic cannot lock the owner out of the console. |
| `MESSAGE_BUS_URL` | unset | unset / `amqp://rabbitmq:5672` | The RabbitMQ connection the message bus uses (work queues with retries and dead-letter queues; WP-6 streams). Unset keeps the bus inert: producers answer that it is not configured, consumers stay idle, `GET /api/health` reports `checks.bus` as skipped. |
| `RABBITMQ_USER` / `RABBITMQ_PASSWORD` | unset | **required** / **required** | Credentials of the `rabbitmq` compose service; the compose files no longer fall back to a published default and refuse to start without them. The API fills them into `MESSAGE_BUS_URL` when that URL names no credentials (a URL with credentials is used as written). RabbitMQ applies them only to an empty data volume: on an existing broker change the password with `rabbitmqctl change_password` first (docs/ops/internal-network-hardening.md). The management UI (15672) is reachable only on the internal network. |
| `BUS_CONSUMERS` | `all` | `all` / `all` | Which work queues this process consumes: `all`, `none` (a pure HTTP replica), or a comma-separated list of queue names. |

## Mobile apps

The surface of the basefyio mobile apps, described in [mobile-api.md](mobile-api.md).

| Variable | Default | In compose (dev / prod) | What it does |
|---|---|---|---|
| `MOBILE_API_ENABLED` | `false` | no / no | `true` turns on `/api/mobile/v1/*` and `/api/auth/mobile/*`. Anything else: every one of these routes answers 404. |
| `MOBILE_MIN_VERSION_IOS` | `0.0.0` | no / no | Oldest iOS app version (`x.y.z`) the API still serves; an older one gets 426 `upgrade_required`. A value that is not a version is ignored. |
| `MOBILE_MIN_VERSION_ANDROID` | `0.0.0` | no / no | The same for Android. |

## PgBouncer and per-project pooling

Customer connections go through PgBouncer; the API writes its `pgbouncer.ini` and
`userlist.txt` and reloads it.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `PGBOUNCER_IMAGE` | `edoburu/pgbouncer:latest` / `edoburu/pgbouncer:v1.25.1-p0@sha256:4a8371e7…` | compose / compose | Image of the pooler. The production file pins tag and digest; changing it recreates the `pgbouncer` container, which drops every pooled client connection once. See [image pinning](../ops/image-pinning.md). |
| `PGBOUNCER_HOST` | `pgbouncer` | fixed / fixed | Pooler host as the API reaches it (admin console, `RELOAD`). |
| `PGBOUNCER_PORT` | `6432` | fixed `6432` / fixed `6432` | Its port. In both files `PGBOUNCER_PORT` in `.env` is also the host port the pooler is published on. |
| `PGBOUNCER_EXTERNAL_HOST` | `localhost` | yes / derived `db.${DOMAIN}` | Host printed in a project's pooled connection string. |
| `PGBOUNCER_EXTERNAL_PORT` | `6432` | derived from `PGBOUNCER_PORT` / fixed `6432` | Port printed in it. |
| `PGBOUNCER_CONFIG_DIR` | `/etc/pgbouncer` | fixed / fixed | Directory (a volume shared with the pooler) the API writes the configuration into. |
| `PGBOUNCER_CLIENT_TLS_MODE` | `allow` | optional / optional | `require` makes the pooler refuse unencrypted client connections for every project (the API's own admin-console connections then use TLS too); the project's Network access card then shows **TLS: Enforced** in place of the per-project switch. Anything else keeps `allow`. |
| `PGBOUNCER_NETWORK_RESTRICTIONS` | `false` | no / no | Applies each project's address list and TLS requirement (independent of each other) at the pooler (`auth_type = hba`). Off: `pgbouncer.ini` is exactly as before and no rule file exists. The platform's own access is always allowed (see `PGBOUNCER_PLATFORM_CIDRS`). Only meaningful when the pooler sees real client addresses; see [Network restrictions](../ops/network-restrictions.md). |
| `PGBOUNCER_GATE_RULES` | `false` | no / no | Writes `gate-rules.json` next to `pgbouncer.ini` for the database gate (`pg-gate`), a small proxy in front of the pooler that reads the real client address from the PROXY protocol and applies each project's address list and TLS requirement. Off: nothing is written. See `docs/ops/network-restrictions.md`. |
| `PGBOUNCER_UNIX_SOCKET_DIR` | unset | no / no | Writes `unix_socket_dir` into `pgbouncer.ini`, e.g. `/etc/pgbouncer` (the volume the pooler shares with the gate), so the gate reaches the pooler over its unix socket (`PG_GATE_UPSTREAM_SOCKET`) without a second TLS layer. Unset: no line, `pgbouncer.ini` is as before. |
| `CUSTOM_DOMAINS_ENABLED` | off | no / no | Turns on per-project custom domains: the Custom domains card in project Settings appears and the routes work. Off: the card is hidden and the write routes answer 404. Other `CUSTOM_DOMAINS_*` settings are in `docs/ops/custom-domains.md`. |
| `PGBOUNCER_PLATFORM_CIDRS` | `127.0.0.0/8,::1/128` | no / no | Comma-separated source ranges that always reach every database, TLS or not (the API's own pooler sidecar). Used only with `PGBOUNCER_NETWORK_RESTRICTIONS`. |
| `PGBOUNCER_CLIENT_ADDRESSES_VERIFIED` | `false` | no / no | Set to `true` only once the pooler is known to see real client addresses (PROXY protocol or a direct load balancer). The dashboard shows an allowlist as unverified until then. With `PGBOUNCER_GATE_RULES` on, the gate in the same pod must also report (in `gate-status.json`, under 5 minutes old) that it requires a PROXY header, trusts configured balancer addresses and enforces address lists on the pooled port; otherwise the dashboard still says unverified. |
| `PGBOUNCER_RECONCILE_SECONDS` | `0` (off) | optional / optional | With more than one API replica, each with its own pooler: every N seconds (minimum 15) a replica rebuilds the pooler configuration from the database and reloads it only when it changed. |
| `PGBOUNCER_ADMIN_PASSWORD` | random per process, with a warning | no / yes | Pooler admin credential. Set it so the value survives a restart; required before running more than one API replica. |
| `PGBOUNCER_MAX_CLIENT_CONN` | `1000` | no / no | `max_client_conn` in the generated ini. |
| `PGBOUNCER_DEFAULT_POOL_SIZE` | `20` | no / no | `default_pool_size`. |
| `PGBOUNCER_MIN_POOL_SIZE` | `0` | no / no | `min_pool_size` — server connections kept open per database even when idle. Zero lets an idle database give its connections back after `server_idle_timeout` (10 minutes); a value above zero holds that many per database, which on a shared cluster adds up quickly. |
| `PGBOUNCER_RESERVE_POOL_SIZE` | `5` | no / no | `reserve_pool_size`. |
| `PGBOUNCER_DEFAULT_MAX_DB_CONNECTIONS` | unset (no per-database cap) | no / no | Per-database `pool_size` + `max_db_connections` applied when neither the project nor its plan sets one. |
| `PGBOUNCER_MAX_DB_CONNECTIONS_CEILING` | `100` | no / no | Highest value a project or plan may set. |
| `PGBOUNCER_DB_CLIENT_LIMITS` | off | no / no | Also write `max_db_client_connections` (10× the server cap). Needs PgBouncer 1.24+; the API checks the pooler's version first. |
| `PGBOUNCER_SERVER_RESET_QUERY` | unset (no reset); `RESET ALL` in the production compose file, an empty value in `.env.production` turns it off | no / yes | Writes `server_reset_query` plus `server_reset_query_always = 1`, so the reset also runs in transaction pooling. Transaction pooling otherwise hands a backend to the next client with every session `SET` still on it: one `SET default_transaction_read_only = on` from a psql one-liner makes the owner's other clients fail with "cannot execute INSERT in a read-only transaction". `RESET ALL` is the recommended value (it keeps prepared statements; `DISCARD ALL` would drop them). Only `RESET …`, `DISCARD …`, `DEALLOCATE ALL`, `CLOSE ALL`, `UNLISTEN *` and `SELECT pg_advisory_unlock_all()` are accepted; anything else is ignored with a warning. Costs one extra statement on the server connection per transaction. |

### Per-project database TLS and the database gate

Each project's own CA and host `<projectId>.<DB_TLS_HOST_SUFFIX>`, and the gate's direct (unpooled) listener. See
[Network restrictions](../ops/network-restrictions.md).

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `DB_TLS_HOST_SUFFIX` | unset (off) | no / no | e.g. `db.basefyio.com`. Turns on per-project CAs and server certificates (issued at creation, backfilled, renewed), the CA download route and `gate-tls.json` (with `PGBOUNCER_GATE_RULES`). Unset: nothing is issued or advertised and the routes answer 404 or "off". Needs `DB_CRED_ENC_KEY` and a wildcard DNS record. |
| `DB_TLS_DIRECT_LIVE` | `false` | no / no | Advertise `directUri` (verify-full, port below) in the connection details. Set only once the gate's direct listener is reachable. |
| `DB_TLS_DIRECT_PORT` | `5432` | no / no | Public port of the direct path. |
| `DB_TLS_POOLER_SNI_LIVE` | `false` | no / no | Advertise `verifiedPoolerUri` (the pooled port on the project host). Set only once the pooled port goes through the gate. |
| `DB_TLS_BACKFILL_BATCH` | `20` | no / no | Projects given a certificate per backfill pass (every 10 minutes, 1–200). |
| `DB_TLS_DIRECT_MAX_PER_PROJECT` | `3` | no / no | The project's direct connection limit as the dashboard shows it (`database-tls` → `direct.maxConnections`). Keep it equal to the gate's `PG_GATE_DIRECT_MAX_PER_PROJECT`. |

With `DB_TLS_HOST_SUFFIX` and `PGBOUNCER_GATE_RULES` both on, the pooler's reconcile pass always runs, at least every
60 seconds, whatever `PGBOUNCER_RECONCILE_SECONDS` says (0 included), so `gate-tls.json` converges on every replica.

The gate sidecar (`node dist/pg-gate`) reads its own variables: `PG_GATE_LISTEN_PORT` (6433), `PG_GATE_UPSTREAM`,
`PG_GATE_CERT`/`PG_GATE_KEY`, `PG_GATE_RULES_FILE`, `PG_GATE_TLS_FILE` (`gate-tls.json` beside the rules),
`PG_GATE_STATUS_FILE` (`gate-status.json` beside the rules), `PG_GATE_UPSTREAM_SOCKET` (the pooler's unix socket,
e.g. `/etc/pgbouncer/.s.PGSQL.6432`, instead of loopback TLS to `PG_GATE_UPSTREAM`; needs `PGBOUNCER_UNIX_SOCKET_DIR`),
`PG_GATE_POOLED_ADDRESS_RULES` (`enforce`; `report` logs who a project's address list would refuse on the pooled port
and lets them through, TLS still enforced), `PG_GATE_REQUIRE_PROXY` (`true`; `false` accepts
connections with and without a PROXY header), `PG_GATE_PROXY_TRUSTED_CIDRS` (the peers whose PROXY header is
believed; unset: none, so a PROXY header is refused and `PG_GATE_REQUIRE_PROXY=true` will not start),
`PG_GATE_DENY_ROLES` / `PG_GATE_DENY_DATABASES` (more platform names no project host may reach, besides the built-in
list and `POSTGRES_USER` / `POSTGRES_DB`), and for the direct listener `PG_GATE_DIRECT_LISTEN_PORT` (unset: off),
`PG_GATE_DIRECT_UPSTREAM` (PostgreSQL `host:port`), `PG_GATE_DIRECT_MAX_PER_PROJECT` (3),
`PG_GATE_DIRECT_MAX_PER_TEAM` (6), `PG_GATE_DIRECT_MAX_TOTAL` (12), `PG_GATE_DIRECT_MAX_PENDING_PER_HOST` (2),
`PG_GATE_DIRECT_MAX_PENDING_PER_TEAM` (4), `PG_GATE_DIRECT_MAX_PENDING` (12),
`PG_GATE_DIRECT_MAX_PENDING_PER_ADDRESS` (2), `PG_GATE_DIRECT_MAX_MOCK` (1024), `PG_GATE_DIRECT_AUTH_TIMEOUT_MS`
(5000, 2000–15000), `PG_GATE_DIRECT_MAX_HANDSHAKES` (256, unfinished TLS handshakes on the direct and peer ports),
`PG_GATE_DIRECT_HANDSHAKE_TIMEOUT_MS` (3000, 1000–10000), `PG_GATE_MOCK_SECRET` (the secret the mock sign-in's salts and the signed PROXY headers between gates derive from, the same on every replica;
unset: derived from the shared server key), `PG_GATE_SCRAM_ITERATIONS` (4096), `PG_GATE_DIRECT_CONNECTION_CHECK_MS` (5000, `client_connection_check_interval` set at
sign-in; 0: not set), `PG_GATE_DIRECT_NODE_CHECK` (`kubernetes`, or `off` for a
single host), `PG_GATE_NODE_NAME`, `PG_GATE_PG_NAMESPACE`, `PG_GATE_PG_SELECTOR`, `PG_GATE_DIRECT_PEER_PORT` (unset: off;
6435 on the cluster: off PostgreSQL's node the gate passes direct connections on to this port of a gate on that node),
`PG_GATE_POD_NAME`, `PG_GATE_POD_NAMESPACE` (default: the service account's), `PG_GATE_PEER_SELECTOR` (`app=api`),
`PG_GATE_DIRECT_MAX_TUNNELS` (256), `PG_GATE_DIRECT_TUNNEL_WAIT_MS` (2000, 500–10000, time for a client's first byte before
it is passed on), `PG_GATE_DIRECT_MAX_TUNNEL_WAITING` (1024). Why these caps:
[network restrictions](../ops/network-restrictions.md#direct-unpooled-connections).

With none of the per-database values set, the generated `pgbouncer.ini` is byte-identical to the
one earlier versions wrote. The ini is regenerated and reloaded when the API starts, so a changed
pool global takes effect on the next API restart.

## Project provisioning

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `PROVISION_DEFAULT_EXTENSIONS` | on | no / no | Install `pg_trgm`, `pgcrypto`, `unaccent`, `btree_gist`, `uuid-ossp` and `vector` (plus `pg_stat_statements` where the server preloads it) into new, non-imported project databases. `false` = owner role only. |
| `PROVISION_READONLY_ROLE` | on | no / no | Create the SELECT-only companion role `<dbUser>_readonly` for new projects. |
| `SAFE_DATA_ACCESS_DEFAULTS` | off | no / no | `on`: new projects start with row-level security on new tables and no automatic grants to `anon` / `authenticated` (the New project dialog reads these from `GET /api/projects/data-access-defaults`), and automatic grants to `authenticated` are limited to `SELECT, INSERT, UPDATE, DELETE`. Existing projects keep their settings and grants; nothing is revoked. Off: the defaults every project had before. |

## Security bindings

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `DB_CRED_ENC_KEY` | unset | yes / yes | **Required to create projects.** Encrypts project database passwords (and second-factor secrets) at rest with AES-256-GCM: 32 random bytes as base64 or 64 hex characters (`openssl rand -base64 32`). Without it the API refuses to store a project credential. Losing it makes stored credentials unreadable; rotating it needs a re-encryption, not a swap. |
| `SERVICE_KEY_PROJECT_BINDING` | refuse | no / yes | A service key aimed at another project is refused (403). `log` records the call and lets it through instead. |
| `SQL_PUBLIC_KEYS_BLOCKED` | `off` | no / no | `on` refuses the anon key, with or without a user token, on `POST /api/sql/execute` (403). The JavaScript SDK's query builder and `sql()` use that route with the anon key, so apps built on them stop working. What the key can run while it is off: [sql-api.md](sql-api.md#statements-that-are-refused). |
| `ANON_WRITE_BINDING` | refuse | no / yes | A bare anon key on a route that needs a signed-in user is refused. `log` records and allows it. |
| `EMAIL_VERIFIED_TOKEN_CHECK` | enforce | no / yes | On a project that requires email confirmation, a user token whose address is not confirmed (`email_verified` not true) counts as the anon key alone on the data API, storage, realtime, functions and `/auth/v1`; the server-side `getUser(jwt)` answers 403 `email_not_confirmed`. The native SDK's own-account routes (`/rest/v1/auth/*`: verify-email, resend, sign-out) still see the session. Anonymous users and tokens without an address are not affected. `log` records and allows such tokens instead. |
| `JWT_EMAIL_FALLBACK` | verified | no / no | A dashboard token whose subject is not a known account is matched to an existing account by address only when its `email` claim is verified. `any` restores the former rule (any `email`, or an address-shaped username); `off` disables the match. |
| `PLATFORM_SESSION_REVOCATION_CHECK` | on | no / no | A dashboard access token (master realm, also the CLI's) of a session the API ended — a password change, a password reset, or Sign out of all devices — is refused (401) at once instead of working until it expires. The ended sessions are kept on the durable Redis for the access-token lifetime plus 5 minutes; each dashboard request reads one key, with a 200 ms bound. Redis down or slow admits the token and logs a warning at most once a minute. `off` turns the check off (the records are still written). |
| `PROJECT_TOKEN_AZP_CHECK` | enforce | no / no | A project user token is accepted (data API, storage, realtime, functions, `/auth/v1`) only when its `azp` is the realm's `<realm>-anon` or `<realm>-anon-aal2` client. A token another client of the realm issued (`admin-cli`, `account-console`, …) or one without `azp` is refused as an invalid access token (401). `log` records and admits such tokens on the API-key routes instead. |
| `AAL2_CLIENT_HARDENING` | on | no / no | An `aal2` claim counts only for a session the API minted after a second factor: tokens of `<realm>-anon-aal2` must carry the `bf_mint` claim (from Keycloak's impersonation session note), otherwise they are read as `aal1` (`amr` dropped) by the data API and the MFA routes. The realm's aal2 client gets no password grant and the `bf_mint` mapper: new realms at creation, existing ones on their first aal2 mint or refresh and on `POST /api/projects/:projectId/auth/repair` (no sweep). `log` keeps unmarked tokens at aal2 and logs them (realms are still hardened); `off` restores the earlier behaviour and leaves realms untouched. |
| `SOCIAL_AUTO_LINK_UNVERIFIED` | refuse | no / yes | A Google or GitHub sign-in that Keycloak auto-linked to an existing account whose address is not confirmed and that has another way in (password, passkey, another provider) is refused with `email_not_confirmed`; the link is removed and the account's sessions end. `allow` restores the earlier behaviour (the address is marked confirmed). |
| `METRICS_TOKEN` | unset | no / no | Bearer token that unlocks `GET /api/metrics`; without it the route answers 401. See [health-and-metrics.md](../guides/health-and-metrics.md). |
| `PROJECT_RATE_LIMIT` | off | no / no | `on`: per-project, per-client-IP limits on the REST data API (`/rest/v1`, `/rest/v1/collections`) and the project auth routes (`/rest/v1/auth`, `/auth/v1`), counted in Redis in fixed windows. The service key and secret keys are never counted. Over the limit: `429` `rate_limited` with `Retry-After`; every limited response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. `X-RateLimit-*` headers on the same responses belong to the platform-wide limiter, not to this one (see errors.md, "Two header families"). Redis unreachable: requests pass. |
| `PROJECT_RATE_LIMIT_REST` | `1200/60` | no / no | Requests / seconds per project and IP on the data API. |
| `PROJECT_RATE_LIMIT_SIGNUP` | `10/60` | no / no | Sign-ups and invites per project and IP. |
| `PROJECT_RATE_LIMIT_SIGNIN` | `30/60` | no / no | Credential checks per project and IP: sign-in, token, OTP, magic link, password reset, verify, MFA challenge. Counts across accounts, so password spraying from one address is cut off. |
| `PROJECT_RATE_LIMIT_AUTH` | `120/60` | no / no | Other project auth routes (me, refresh, sign-out, settings) per project and IP. |
| `FLOW_WEBHOOK_TOLERANCE_SECONDS` | 300 | no / no | How far a flow webhook's signed timestamp may be from the server clock (30 to 3600). See [flows-api.md](flows-api.md). |

## End-user authentication

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `MFA_CHALLENGE_TTL_SECONDS` | `300` | no / no | How long a sign-in second-factor challenge stays valid. |
| `MFA_MAX_ATTEMPTS` | `5` | no / no | Wrong codes allowed per challenge before it is destroyed and the session behind it revoked. |
| `CHANGE_EMAIL_CODE_BINDING` | enforce | no / no | Native SDK email change (`/rest/v1/auth/change-email`): the six-digit code is bound to the user who asked and to the new address, `change-email/verify` needs that user's access token, and five wrong codes for the user or for the new address within an hour end the pending change (`429`). A new request replaces the earlier code and link. The mailed link carries a long random token (`change-email-callback?token=`). The address is checked again right before it is written. `off` also accepts the code without a user token and the earlier `?otp=` link form. |
| `AUTH_REFRESH_REUSE_REVOKE` | on | no / no | Projects with single-use refresh tokens: a rotated refresh token presented again more than 10 seconds after its rotation ends the session it belongs to (Keycloak session and its access tokens), as a replay of a stolen token. Inside the 10 seconds the same token gets the pair it was rotated into, so two tabs refreshing at once both stay signed in. `off` keeps the 10-second window but only refuses a late reuse. Projects with reusable refresh tokens are not affected. |
| `SESSION_REVOKE_ON_CREDENTIAL_CHANGE` | on | no / no | A password change (`PUT /auth/v1/user`), a password reset (`/rest/v1/auth/reset-password`) and a confirmed email change end the user's other sessions. The session that made the change stays; a change made from a mailed link or a code without a session ends every session, and a session the link signs in with afterwards is kept. `off` leaves sessions alone. |
| `MFA_STEP_UP_FOR_CREDENTIAL_CHANGE` | on | no / no | A user with a verified MFA factor changes the password, the address or the phone number through `PUT /auth/v1/user` only from an `aal2` session; an `aal1` session answers `403` `insufficient_aal`. The native SDK email change (`/rest/v1/auth/change-email`) needs an `aal2` session or a fresh second factor in the body (`mfaCode`, or `recoveryCode`), else `403` `insufficient_aal`; a change requested before this check passes it at `change-email/verify`, and its mailed link is refused. Other fields, and users without a verified factor, are not affected. `off` restores the earlier behaviour. |
| `UNPROVEN_PASSWORD_DROP` | on | no / no | When a magic link (native SDK or `/auth/v1`) is the first proof of an unconfirmed address, a password set on that account before the proof is removed and the account's sessions end; the user signs in with the link and can set a new password. Accounts without a password, and confirmed ones, are not affected. `off` keeps the password. |
| `ANON_SIGNIN_PER_IP_HOURLY` | `30` | no / no | Anonymous accounts one client IP may create per project per hour; `0` disables the limit. |
| `ANON_SIGNIN_PER_PROJECT_DAILY` | `5000` | no / no | Anonymous accounts a project may create per day; `0` disables the limit. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | unset (check off) | no / pass-through | Cloudflare Turnstile human check on the platform sign-up form, and on dashboard sign-in once an account has 4 failed sign-ins in a row: from then on the API checks no password until a fresh token from the sign-in widget (Turnstile action `login`; a token from another form is refused) passes verification on the server, and a missing or refused token is not counted as a failed attempt. 10 failed attempts lock the account for 30 minutes; a successful sign-in or a password reset clears both counters. Without these keys (self-hosted) sign-in asks a single-use arithmetic question instead after 4 failures, also checked on the server. Both must be set to switch Turnstile on; the site key is public and served to the page by `GET /auth/config`. If Cloudflare cannot be reached from the API, the request is let through (the per-IP rate limit and the sign-in lock still apply); 3 such fail-opens within 10 minutes on one API process raise the warning alert `turnstile_fail_open` in the console alert feed. A token Cloudflare refuses answers `400` with `code` `captcha_failed`, or `captcha_expired` for a spent token (the page then shows a fresh check). Every token is spent by the submit that carries it, so the sign-up page renders a fresh check after any failed submit, for example when the email already has an account. A secret Cloudflare rejects (`invalid-input-secret`) answers `503` `captcha_unavailable` and logs an error naming the variable. The client address is sent as `remoteip` only when it is a public address; behind a load balancer that hides client IPs it is left out. |

Anonymous sign-in itself is switched on per project in the dashboard, not here. See
[auth-api.md](./auth-api.md).

## Realtime

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `REALTIME_FANOUT` | `redis` | no / no | `redis` delivers events through Redis pub/sub to every API process; `off` keeps delivery process-local. |
| `REALTIME_RLS_FILTER` | `all` | no / no | Row-level security on the stream: `all` filters every subscriber, public key included; `jwt` filters only subscribers that sent a user token; `off` disables filtering. |
| `REALTIME_GRANT_FILTER` | `on` | no / no | Table and column SELECT grants on the stream for `anon` / `authenticated` subscribers; `off` delivers regardless of grants. |
| `REALTIME_RLS_META_TTL_MS` | `60000` | no / no | Cache lifetime of the per-table "RLS enabled + primary key + grants" lookup. |
| `REALTIME_PRESENCE_TTL_SEC` | `90` | no / no | A presence member expires this long after its last heartbeat (heartbeats every 25 s). |
| `REALTIME_BROADCAST_MAX_BYTES` | `65536` | no / no | Largest broadcast payload. |
| `REALTIME_BROADCAST_RATE_PER_MIN` | `600` | no / no | Broadcasts per sender per minute (the service key is exempt). |
| `REALTIME_BROADCAST_PROJECT_RATE_PER_MIN` | `6000` | no / no | Broadcasts per project per minute. |
| `REALTIME_BROADCAST_REQUIRE_JWT` | `0` | no / no | `1` = only a signed-in user (or the service key) may broadcast. |
| `REALTIME_WAL_MODE` | `off` | no / no | Realtime from the database log. `off` (default) reads no log at all: changes come from API writes only. `inline` runs the log reader in the API process that holds the `basefyio:wal-decoder` lease; `worker` is for a separate reader deployment. Also needs Postgres `wal_level=logical`, the runtime flag `realtime_wal`, the project switch `modules.realtime_wal` and a plan that grants `realtime_wal`. |
| (self-host) | `wal_level=replica` | no / no | A self-hosted Postgres keeps its default `wal_level=replica`; realtime from the database log stays off and nothing changes. To opt in, set `wal_level=logical` (needs a Postgres restart), `max_replication_slots` and `max_wal_senders` above your use, then set `REALTIME_WAL_MODE=inline`, turn on the runtime flag and the project switch. Delivery is best effort with announced gaps. |
| `REALTIME_WAL_MAX_STREAMS` | `4` | no / no | Most projects read from the log at once (each holds one replication connection and one slot). Never set it above `max_wal_senders - 4`. |
| `REALTIME_WAL_SLOT_SOFT_MB` | `256` | no / no | WAL a slot may hold back before a `wal_slot_lagging` warning. |
| `REALTIME_WAL_SLOT_HARD_MB` | `1024` | no / no | WAL a slot may hold back before the guard drops it (the stream restarts and announces a gap). |
| `REALTIME_WAL_DISK_BREAKER_PCT` | `80` | no / no | Database volume use at which the guard drops every log slot and closes the feature until a root user reopens it (needs `REALTIME_WAL_VOLUME_BYTES`). |
| `REALTIME_WAL_VOLUME_BYTES` | unset | no / no | Size of the Postgres data volume in bytes, for the breaker above. Unset: the volume check is skipped; the WAL-directory check (20 GB) still applies. |
| `KB_REALTIME_DISABLE` | unset | no / no | `1` turns off the dashboard's own live updates (it then polls). Does not affect the project stream. |

Details: [REALTIME_API.md](realtime-api.md).

## Mail

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `TSMART_SEND_API_KEY` | unset | no / yes | Mail provider key, read before `RESEND_API_KEY`. A key set here (or any key starting `ts_`) also selects `https://send.tsmart.ai` as the API base. |
| `RESEND_API_KEY` | unset | yes / yes | Mail provider key. Without any key no mail is sent (verification, password reset and magic-link mails are skipped with a warning) and `/api/health` reports mail as `not-configured`. |
| `RESEND_BASE_URL` | the provider's own (`https://api.resend.com`) | no / yes | API base of a provider that speaks the same HTTP contract; wins over the key-prefix rule. |
| `TSMART_SEND_BASE_URL` | `https://send.tsmart.ai` | no / no | API base the per-project tsmartsend provider sends to (project settings > Auth > Email). Platform mail uses `RESEND_BASE_URL`. |
| `RESEND_FROM_EMAIL` | `basefyio <noreply@basefyio.com>` | yes / yes | Sender. The value contains `<` and `>`: quote it in any file a shell will `source`. |
| `RESEND_REPLY_TO` | `support@basefyio.com` | yes / yes | Reply-To header. |
| `MAIL_TRANSPORT` | `resend` | yes / yes | How platform mail leaves: `tsmartsend` (the tsmartsend HTTP API at `https://send.tsmart.ai`; set `TSMART_SEND_API_KEY`), `resend` (the Resend API) or `smtp`. `resend` is read as `tsmartsend` when the key is a tsmartsend key (`TSMART_SEND_API_KEY` or a `ts_` key) or `RESEND_BASE_URL` is on `send.tsmart.ai`. On tsmartsend the startup probe reads the sender domain: a domain that is not `verified` (SPF and DKIM found) reports mail as failing. The startup probe and `/api/health` (`checks.email`) report every transport. |
| `MAIL_TRACKING` | `off` | no / yes | tsmartsend only. `off`: at startup the API switches open and click tracking off for the sender domain (tracking is a per-domain switch in tsmartsend; a tracking pixel and links rewritten through `send.tsmart.ai/t/c/` hurt inbox placement). Needs a full-access key whose creator has the Domains right; otherwise it logs a warning and mail still sends. `keep`: leave the domain's setting alone. |
| `MAIL_FROM` | unset (`RESEND_FROM_EMAIL`) | yes / yes | Sender for SMTP, as `Name <address>` (quote it in env files). |
| `SMTP_HOST`, `SMTP_PORT` | unset, `587` | yes / yes | SMTP server for `MAIL_TRANSPORT=smtp`; no host means mail is not configured. |
| `SMTP_USER`, `SMTP_PASSWORD` | unset | yes / yes | Login; no user means no authentication. |
| `SMTP_SECURE` | `starttls` | yes / yes | `starttls` (upgrade required, usually 587), `tls` (implicit, 465), `none` (plain text; a trusted relay only). |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | `true` | yes / yes | `false` accepts a self-signed server certificate. |
| `FEEDBACK_NOTIFY_EMAILS` | `support@basefyio.com` | no / no | Comma-separated recipients of new-feedback notifications. |
| `CAREERS_NOTIFY_EMAILS` | `support@basefyio.com` | no / yes | Comma-separated recipients of the new-application mail (role, name, e-mail, location, links, reference, a console link; never the CV or any attachment). The public form refuses applications with `404` `careers_closed` until the runtime flag `features.careers` is on (the "Accepting applications" switch on the console Careers page); CVs are kept in the private bucket `bf-platform-careers`. |
| `CAREERS_RETENTION_DAYS` | `180` | no / yes | Days a job application is kept when the applicant did not opt into the talent pool; sets `retain_until` at intake. Expired applications are deleted only when ROOT presses "Delete expired" in the console (`POST /api/admin/careers/applications/purge-expired`); there is no scheduled purge. |
| `CAREERS_TALENT_POOL_DAYS` | `730` | no / yes | Days a job application is kept when the applicant consented to the talent pool. |
| `CAREERS_IP_HASH_SECRET` | unset (derived from `DB_CRED_ENC_KEY`) | no / yes | HMAC key of the client-address hash stored with an application (the raw address is never stored). With neither set, no hash is stored. |
| `ENTERPRISE_NOTIFY_EMAILS` | `support@basefyio.com` | no / yes | Comma-separated recipients of the Enterprise inquiry mail sent by the public website form (`POST /api/enterprise/inquiries`: name, e-mail, company, what they are building, stack, sizing answers, compliance needs, reference). Nothing is stored; the request answers `502` `inquiry_not_delivered` when none of the recipients got the mail. The requester gets a copy with the reference only. |
| `BILLING_SUMMARY_RECIPIENT` | `support@basefyio.com` | no / no | Recipient of the scheduled billing summary mail. |

Every platform mail is sent with an HTML part and a plain-text part made from it (links keep
their address), from `RESEND_FROM_EMAIL` (or `MAIL_FROM`) with `RESEND_REPLY_TO` as Reply-To.
Names that users choose (an inviter, an organization) are HTML-escaped in the mail. A password
reset asked for an account that signs in with Google or GitHub sends a mail saying so (it has
no password to reset); the page's answer stays the same for every address. Inbox placement also
depends on things outside the code: the sending domain's SPF, DKIM and DMARC records, and
whether the mail provider rewrites links for open and click tracking (switch tracking off for
the sending domain: transactional mail should link straight to the product).

### Product news mail

A weekly digest (Tuesday 10:00 Europe/Istanbul) of the changelog's `feature` and `improvement`
entries, sent through the same mail path. **Off by default**: nothing is sent unless
`ANNOUNCEMENT_MAIL_ENABLED=true` and `ANNOUNCEMENT_MAIL_MODE` is `preview` or `live`. None of
these variables is passed by the compose files; set them on the API deployment.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `ANNOUNCEMENT_MAIL_ENABLED` | `false` | no / no | `true` lets the weekly job run. |
| `ANNOUNCEMENT_MAIL_MODE` | `off` | no / no | `off`, `preview` (the digest goes only to `ANNOUNCEMENT_MAIL_PREVIEW_TO`, nothing is logged) or `live` (customers). |
| `ANNOUNCEMENT_MAIL_PREVIEW_TO` | unset | no / no | The single address that receives the digest in `preview` mode. |
| `ANNOUNCEMENT_MAIL_FROM` | `basefyio <noreply@basefyio.com>` | no / no | Sender of the digest; independent of `RESEND_FROM_EMAIL` / `MAIL_FROM`. |
| `ANNOUNCEMENT_MAIL_MAX_PER_RUN` | `200` | no / no | Most digests one run sends; the rest go out on the next run. |
| `ANNOUNCEMENT_MAIL_PACE_MS` | `700` | no / no | Pause between two sends. |
| `ANNOUNCEMENT_MAIL_LOOKBACK_DAYS` | `14` | no / no | Only changelog entries dated within this many days are announced. |
| `ANNOUNCEMENT_MAIL_EXCLUDE` | unset | no / no | Comma-separated addresses or `@domain` suffixes never mailed. Built in: `@asd.com`, `@fxc.oij`, `@basefyio.local` and addresses starting `e2e`. |
| `ANNOUNCEMENT_CHANGELOG_URL` | `${APP_URL}/api/changelog` | no / no | Where the API reads the changelog list (the dashboard serves it). |
| `ANNOUNCEMENT_UNSUBSCRIBE_SECRET` | unset (derived from `DB_CRED_ENC_KEY`) | no / no | HMAC key of the unsubscribe links. Changing it (or `DB_CRED_ENC_KEY` while this is unset) invalidates every link already sent. With neither set, no digest is sent. |

Recipients are platform users (a row exists only after the sign-up code was verified or an
OAuth sign-in) whose `users.marketing_opt_out_at` is NULL, minus the exclusions. An entry is
not announced to a user whose account is newer than the entry. Every (user, entry) pair that
was mailed is stored in `announcement_mail_log`, so a re-run, a second replica or a manual
trigger never repeats it; a Redis lock keeps two runs from overlapping.

Every digest carries `List-Unsubscribe: <${PUBLIC_API_URL}/api/mail/unsubscribe?token=…>` and
`List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), and a footer link to the
dashboard's `/unsubscribe?token=…` page, which works signed out. The token is
`v1.<user id>.<HMAC-SHA256>` and does not expire. `GET /api/mail/unsubscribe` only shows a
confirmation button (mail scanners open every link); `POST` sets the opt-out;
`POST /api/mail/resubscribe?token=` undoes it. Signed-in users switch it under Account >
Email notifications (`GET`/`PATCH /api/auth/profile/product-news`, body `{ "productNews": bool }`).

Before the first live send, the owner (root role) can call `POST /api/admin/announcement-mail/dry-run`:
it returns the entries, recipient counts and the rendered HTML of the first recipient's mail and
sends nothing, in any mode. `POST /api/admin/announcement-mail/run` runs the job now, exactly as
the schedule would (it respects `ANNOUNCEMENT_MAIL_ENABLED` and `ANNOUNCEMENT_MAIL_MODE`).

## Billing

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | empty | yes / yes | Stripe API key. Without it the Stripe client is not created ("billing features disabled" at start-up) and checkout, portal and payment calls fail; plans and usage still read from the database. |
| `STRIPE_WEBHOOK_SECRET` | empty | yes / yes | Verifies Stripe webhook signatures. |
| `PAYPAL_CLIENT_ID` | empty | yes / yes | PayPal REST app client id. With the secret it adds "Pay with PayPal" next to "Pay now" on unpaid invoices; either one empty switches PayPal off. |
| `PAYPAL_CLIENT_SECRET` | empty | yes / yes | PayPal REST app secret; server side only. |
| `PAYPAL_MODE` | live | yes / yes | `sandbox` uses the PayPal sandbox; anything else uses live. |
| `SHEERID_API_KEY` / `SHEERID_PROGRAM_ID` | unset | no / no | Student-plan eligibility through SheerID; without both, eligibility falls back to an academic e-mail domain check. |

The dashboard's Stripe publishable key is a build argument of the UI image — see [Admin UI](#admin-ui).

## Data engine (document collections and entities)

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `DATA_ENGINE_PROVIDER` | `disabled` | yes / yes | Backend of the collections and data-engine APIs: `disabled`, `postgres` (uses `DATABASE_URL`), `nosql` (Couchbase), `couchdb` or `mongodb`. |
| `NOSQL_CONNSTR` | empty | yes (`couchbase://nosql`) / yes (`couchbase://nosql`) | Connection string of the document store. For the dev file's CouchDB profile: `http://couchdb:5984`. |
| `NOSQL_USERNAME` / `NOSQL_PASSWORD` | empty | yes / yes | Its credentials. The dev file also initialises its Couchbase and CouchDB containers with them; the prod file initialises MongoDB with them. |
| `DATA_ENGINE_CONTAINER` | `basefyio-apps` | yes / yes | Bucket / database that holds the documents. |
| `DATA_ENGINE_NAMESPACE` | `projects` | yes / yes | Scope inside it. |
| `DATA_ENGINE_MAX_DOC_KB` | `1024` | yes / yes | Largest document. |
| `DATA_ENGINE_MAX_NESTING_DEPTH` | `8` | yes / yes | Deepest nesting. |
| `DATA_ENGINE_MAX_ARRAY_ITEMS` | `1000` | yes / yes | Longest array. |
| `DATA_ENGINE_VECTOR_MAX_SCAN` | `10000` | yes / yes | Most vectors one Data Engine vector search compares; above it the search answers `422 VECTOR_SCAN_LIMIT`. |
| `DATA_ENGINE_VECTOR_TIMEOUT_MS` | `5000` | yes / yes | Server-side time limit of one Data Engine vector search. |
| `DATA_IMPORT_DOCUMENT_HEAP_MB` | `1024` | no / no | Memory limit in MB of the process that reads an Excel or JSON import. A file that needs more ends the import with the advice to use CSV; the API is not affected. |
| `DATA_ENGINE_ENTITY_RENAME` | `off` | no / no | `on` enables `POST /entities/:entity/rename`; `off` answers `403 Entity rename is not enabled for this installation yet.` and writes nothing. Off by default because the rename re-keys documents and is not atomic on MongoDB and CouchDB. |

The dev file starts the Couchbase `nosql` and `nosql-init` containers by default even though
the provider defaults to `disabled`; start the stack with explicit service names to skip them.

## Embeddings and AI

| Variable | Default | Dev / prod | Meaning |
|---|---|---|---|
| `AI_ENABLED` | `true` | yes / yes | `false` switches off every feature that sends data to a hosted model: the dashboard assistant, project agents, platform and per-project embeddings, SQL statement embedding, retrieval, recommendations and the marketing tools. Every hosted-model key reads as empty and every embedding provider refuses, so nothing reaches OpenAI, Anthropic, Cohere, OpenRouter, Google, Voyage, Mistral, fal.ai, ElevenLabs or a remote Ollama. |
| `REST_SUPABASE_COMPAT` | `auto` | yes / yes | Whether `/api/rest/v1` answers PostgREST clients (supabase-js, postgrest-js) in their wire format. `auto` detects them by their headers, `off` gives every caller the basefyio envelope, `always` gives everyone the PostgREST format. |
| `STORAGE_URL_SIGNING_SECRET` | unset | yes / yes | Key for the signed download and upload URLs of `/api/storage/v1`. Unset, each project signs with a key derived from its service key and a warning is logged. Changing it invalidates every signed URL already handed out. |
| `STORAGE_SIGNED_URL_MAX_SECONDS` | `31536000` | yes / yes | Longest lifetime a signed storage URL may be given. |

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `OPENAI_API_KEY` | unset | yes / yes | Platform OpenAI key: embeddings with the default `openai` provider, and the agent runner. With the default provider and no key, platform embedding features are disabled (logged at start-up); a project may still store its own key. |
| `AI_PLATFORM_METERING_ENABLED` | `false` | no / no | Turns on metering and spend caps for dashboard-assistant calls that run on the platform's own OpenAI key. Off: the assistant behaves as before and nothing is recorded. On: each call is checked against the team's monthly cap and a price list before it runs (HTTP 402 when refused) and recorded with the provider's token counts. A project's own key is never metered. Metering only measures: putting the amount on an invoice is a separate step. |
| `AI_PLATFORM_PROVIDER` | `openai` | no / no | Which provider's platform key serves the assistant for projects without a key of their own: `openai` (uses `OPENAI_API_KEY`, model `gpt-4o-mini`) or `claude` (uses `AI_PLATFORM_CLAUDE_KEY`, model `claude-haiku-5-5`). `claude` with no key set falls back to `openai`. |
| `AI_PLATFORM_CLAUDE_KEY` | unset | yes / yes | Anthropic API key for the platform-served assistant; when unset `ANTHROPIC_API_KEY` is used. Never returned or logged. |
| `AI_PLATFORM_MARKUP` | `2` | no / no | Multiplier on the provider's price for the amount billed per platform-key call (clamped to 1–10). |
| `AI_PLATFORM_TEAM_MONTHLY_CAP_USD` | `20` | no / no | Billed USD a team may use on platform-key AI per calendar month (UTC). At the cap platform calls are refused with HTTP 402; `0` refuses all of them. |
| `EMBEDDING_ENABLED` | on | no / no | `false` disables all embedding and vector search without removing the module. |
| `EMBEDDING_PROVIDER` | `openai` | yes / yes | Provider for the platform vector store: `openai`, `ollama`, `cohere`, `openrouter`, `google`, `voyage` or `mistral`. |
| `EMBEDDING_MODEL` | provider default (`text-embedding-3-small`, `nomic-embed-text`, `embed-v4.0`) | yes / yes | Model id at the provider. |
| `EMBEDDING_BASE_URL` | provider default | yes / yes | Custom endpoint (an OpenAI-compatible gateway, a remote Ollama). |
| `EMBEDDING_DIMENSIONS` | model default | yes / yes | Request-side output width for models that support it. Stores are `vector(1536)`: narrower vectors are zero-padded, wider models refused. |
| `EMBEDDING_MAX_DAILY_TOKENS` | `1000000` | no / no | Daily cap on platform embedding tokens. |
| `EMBEDDING_PROJECT_MAX_DAILY_TOKENS` | `1000000` | yes / yes | Daily embedding tokens one project may use on the platform's key (UTC day): pgvector store, search and re-embed, and Data Engine platform vectors. Above it requests answer `429 EMBEDDING_DAILY_LIMIT`. A project on its own key is never limited. `0` or negative = unlimited. The counter lives in Redis; when Redis cannot be reached the limit is not enforced (one warning in the log). |
| `EMBEDDING_FALLBACK_PROVIDER` / `_MODEL` / `_BASE_URL` | unset (no failover) | yes / yes | Provider used when the primary rejects the key, hits its quota or is unreachable. |
| `EMBEDDING_FALLBACK_DIMENSIONS` | unset | no / no | Output width for the fallback provider. |
| `EMBEDDING_FAILOVER_COOLDOWN_SEC` | `60` | yes / yes | How long a failed primary is skipped. |
| `EMBEDDING_ALLOW_PRIVATE_BASE_URL` | off | yes / yes | Allow per-project endpoints on private or plain-HTTP hosts (a LAN Ollama). |
| `EMBEDDING_BASEURL_GUARD` | on | no / no | While private endpoints are not allowed, a per-project endpoint is resolved and must answer at a public address; the connection is pinned to that address and redirects are not followed. `off` keeps only the host-name check. |
| `EMBEDDING_REEMBED_MAX_ROWS` | `200000` | yes / yes | Largest store a project may re-embed in place after a model change. |
| `PLATFORM_REGION` | unset → "not specified" | yes / yes | ISO country code of this server, shown to customers as the data and storage region in the AI disclosure. |
| `OLLAMA_BASE_URL` | unset (agent runner: `http://localhost:11434/v1`) | yes / yes | Ollama host; a trailing `/v1` is tolerated. |
| `OLLAMA_API_KEY` | unset | yes / yes | Bearer token for an Ollama behind an authenticating proxy. |
| `COHERE_API_KEY` | unset | yes / yes | Platform Cohere key. |
| `OPENROUTER_API_KEY` | unset | yes / yes | Platform OpenRouter key (embeddings; default model `openai/text-embedding-3-small`). |
| `GOOGLE_API_KEY` (or `GEMINI_API_KEY`) | unset | yes / yes | Platform Google Gemini key (embeddings; default model `gemini-embedding-001`, requested at 1536 dimensions). |
| `VOYAGE_API_KEY` | unset | yes / yes | Platform Voyage AI key (embeddings; default model `voyage-3.5`). |
| `MISTRAL_API_KEY` | unset | yes / yes | Platform Mistral AI key (embeddings; default model `mistral-embed`). |
| `NEBIUS_API_BASE_URL` | unset | no / no | Base URL for agents configured with the `nebius-private` provider. |

See [embeddings-api.md](./embeddings-api.md).

## Audit forwarding

Off until a target is set. Records are forwarded by the API process that created them.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `AUDIT_FORWARD_URL` | unset | yes / yes | HTTPS endpoint that receives batches of audit records. |
| `AUDIT_FORWARD_TOKEN` | unset | yes / yes | Bearer token sent to it. |
| `AUDIT_FORWARD_FORMAT` | `ndjson` | yes / yes | `ndjson` or `json`. |
| `AUDIT_FORWARD_ALLOW_HTTP` | off | no / no | `true` accepts a plain-`http` URL (a local collector). |
| `AUDIT_FORWARD_TIMEOUT_MS` | `5000` | no / no | Request timeout (500–60000). |
| `AUDIT_SYSLOG_HOST` | unset | yes / yes | Syslog receiver (RFC 5424). |
| `AUDIT_SYSLOG_PORT` | `514` | yes / yes | Its port. |
| `AUDIT_SYSLOG_PROTOCOL` | `udp` | yes / yes | `udp` or `tcp`. |
| `AUDIT_SYSLOG_FACILITY` | `13` (log audit) | no / no | Syslog facility 0–23. |
| `AUDIT_SYSLOG_APP_NAME` | `basefyio-api` | no / no | APP-NAME field. |
| `AUDIT_SYSLOG_MAX_BYTES` | `8192` | no / no | Largest message (480–65535). |
| `AUDIT_QUEUE_MAX` | `10000` | no / no | In-memory queue length before the oldest records are dropped. |
| `AUDIT_BATCH_SIZE` | `100` | no / no | Records per webhook batch. |
| `AUDIT_FLUSH_MS` | `2000` | no / no | Flush interval. |
| `AUDIT_RETRIES` | `3` | no / no | Retries per batch (0–10). |

## Deployment and scale

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `GHCR_OWNER` | — | — / compose | Registry owner in the production image names `ghcr.io/<owner>/basefyio-*`. |
| `IMAGE_TAG` | `latest` | yes / compose + yes | Tag of the `basefyio-api`, `basefyio-ui` and `basefyio-website` images in the prod file; also passed to the API, which reports it in `/api/health` and `/api/metrics` (`unknown` when unset). |
| `API_REPLICAS` | `1` | — / compose | Number of `platform-api` containers. Raise it only with `PGBOUNCER_ADMIN_PASSWORD` set and memory to spare. |
| `API_DB_CONNECTION_LIMIT` | `20` | — / compose | Prisma pool per API replica (part of the derived `DATABASE_URL`); multiplies by the replica count. |
| `CRON_LEADER_ELECTION` | on | no / no | One replica runs the scheduled jobs, chosen through a Redis lease. `false` = every process runs them. |
| `CRON_LEADER_TTL_MS` | `30000` | no / no | Lease lifetime. |
| `CRON_LEADER_RENEW_MS` | `10000` | no / no | Renewal interval. |
| `CRON_LEADER_WHEN_REDIS_DOWN` | `run` | no / no | When Redis is unreachable for a whole lease: `run` the jobs anyway or `pause` them. |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | `./docker/traefik/certs/tls.crt` / `.key` | compose / — | Certificate (PEM, full chain) and key for the dev file's `tls` profile. See [SELF_HOSTING_OFFLINE.md](../guides/self-hosting-offline.md). |
| `ACME_EMAIL` | — | — / compose | Let's Encrypt account address for the production proxy. |
| `TRAEFIK_DASHBOARD_AUTH` | — | — / compose | `user:hash` basic-auth line protecting the proxy dashboard at `traefik.${DOMAIN}`. |
| `NODE_OPTIONS` | Node default | — / fixed `--max-old-space-size=1536` | Heap limit of the API process. |

Published host ports in the dev file are also compose variables: `POSTGRES_PORT` (5433),
`KEYCLOAK_PORT` (8080), `REDIS_PORT` (6379), `MINIO_API_PORT` (9000), `MINIO_CONSOLE_PORT`
(9001), `PGBOUNCER_PORT` (6432), `PLATFORM_API_PORT` (4000), `ADMIN_UI_PORT` (3000),
`WEBSITE_PORT` (3002), `COUCHDB_PORT` (5984), `NOSQL_MGMT_PORT` (8091), `NOSQL_N1QL_PORT`
(8093), `NOSQL_KV_PORT` (11210) and `CB_BUCKET_RAM_MB` (256, the Couchbase bucket quota).

## Backups, point-in-time recovery and disk

Point-in-time recovery uses volumes only the production file defines; see
[POINT_IN_TIME_RECOVERY.md](../ops/point-in-time-recovery.md).

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `PITR_POSTGRES_IMAGE` | `pgvector/pgvector:pg16` | no / derived `ghcr.io/${GHCR_OWNER}/basefyio-postgres:latest` | Image of the throwaway Postgres that replays WAL. It must match the running cluster, extensions included. |
| `PITR_SCRATCH_VOLUME` | `kolaybase_pitr_scratch` | no / no | Docker volume handed to that container (and to the schema-dump step of Supabase imports). Compose names the volume `<project>_pitr_scratch`; the default matches a checkout in a directory named `kolaybase`, so set it (through an override) when your compose project has another name. |
| `PITR_RESTORE_ENABLED` | `true` | no / yes | `false` refuses new point-in-time restores with a 503 (running ones finish). |
| `PG_STANDBY_SLOTS` | empty | no / yes | Physical replication slots of a Postgres standby, comma separated (e.g. `bf_standby_1`). Write `a\|b` for one standby whose slot can have either name, as with CloudNativePG after a failover (`_cnpg_pg_1\|_cnpg_pg_2`; the backslash is only for this table). Every 5 minutes the API checks each slot exists, is connected and holds back less than 8 GB of WAL; two failing checks raise the critical alert `pg_standby_unhealthy`. When set, the API also reads the primary's timeline and start time every minute: a new timeline (a standby was promoted) raises the critical alert `pg_primary_changed`, a new start time on the same timeline the warning `pg_restarted`; both are also mailed once to every ROOT user (`[ROOT Alert] …`); the last reading is kept in `system_settings` (`platform_alerts.pg_primary`). Empty = no check. |
| `PITR_RESTORE_MAX_CONCURRENT` | `1` | no / yes | Restores running at once, cluster-wide. Each one unpacks a full copy of the cluster. |
| `PITR_RESTORE_MAX_QUEUED` | `5` | no / no | Restores waiting for a slot, cluster-wide; more answer 503. |
| `PITR_RESTORE_MAX_PER_HOUR` | `3` | no / no | Restores one project may request per hour; more answer 429. |
| `PITR_RESTORE_QUEUE_MAX_MINUTES` | `120` | no / no | A restore still waiting after this is cancelled. |
| `PITR_RESTORE_TIMEOUT_MINUTES` | `60` | no / yes | Hard deadline for one restore job. |
| `PITR_RECOVERY_WAIT_MINUTES` | `15` | no / no | How long WAL replay in the throwaway may take. |
| `PITR_RECOVERY_MEMORY_MB` / `PITR_RECOVERY_CPU_MILLIS` | `1024` / `1000` | no / no | Memory cap and CPU share (1000 = one core) of the throwaway recovery container. |
| `PITR_ATOMIC_MAX_OBJECTS` | `4000` | no / no | Dumps up to this many objects are loaded in one transaction (all or nothing); larger ones object by object. |
| `POSTGRES_WAL_ARCHIVE_DIR` | `/var/lib/postgresql/wal_archive` | no / no | Where Postgres archives finished WAL segments (the prod file mounts a volume there). |

**On Kubernetes** (CloudNativePG archives WAL and daily base backups of the whole server) the compose
loops above (WAL spool shipping, nightly `pg_basebackup` and per-project dumps, Docker scratch sweep)
do not run, and the "run a cluster base backup" action is refused. Exact per-project recovery there
uses one Kubernetes Job on a reused volume and is **off unless `PITR_CLUSTER_MODE=on`**.

| Variable | Default | Purpose |
|---|---|---|
| `PITR_PLATFORM` | detected | `kubernetes` or `docker` forces the platform; otherwise a pod is recognised by `KUBERNETES_SERVICE_HOST`. |
| `PITR_CLUSTER_MODE` | `off` | `on` turns on the Kubernetes restore driver. Off: the dashboard says exact recovery is not available and restores answer 503. |
| `PITR_JOB_IMAGE` | empty | Image of the restore Job: the cluster's CNPG operand image (PostgreSQL 16, the same extensions, barman-cloud). Empty refuses restores. |
| `PITR_CLUSTER_NAMESPACE` | `basefyio-restore` | Namespace of the Job, its volume, its Service and its quota. |
| `PITR_CLUSTER_SCRATCH_CLAIM` / `PITR_CLUSTER_SCRATCH_GI` | `pitr-restore-scratch` / `120` | The reused volume and its size. A server that would not fit (total size x 1.15 + 5 GiB) is refused before anything starts. |
| `PITR_CLUSTER_SERVICE` | `pitr-restore` | Service in front of the Job's pod; ready only once recovery has promoted. |
| `PITR_ARCHIVE_ENDPOINT` / `PITR_ARCHIVE_BUCKET` / `PITR_ARCHIVE_SERVER` | in-cluster MinIO / `basefyio-pg-backups` / `pg` | The barman object store and server folder. The API lists `<server>/base/` to compute the window. |
| `PITR_ARCHIVE_SECRET` | `pitr-archive-readonly` | Secret in the restore namespace with `PITR_ARCHIVE_ACCESS_KEY` / `PITR_ARCHIVE_SECRET_KEY` of a read-only archive user. |
| `PITR_ARCHIVE_RETENTION_DAYS` | `7` | Retention shown in the dashboard (CNPG's `retentionPolicy`). |
| `PITR_JOB_CPU_REQUEST` / `PITR_JOB_CPU_LIMIT` / `PITR_JOB_MEMORY_REQUEST` / `PITR_JOB_MEMORY_LIMIT` | `500m` / `2` / `1Gi` / `3Gi` | Resources of the restore Job. |
| `PITR_CLUSTER_RECOVERY_WAIT_MINUTES` | `150` | How long restoring the base and replaying WAL may take. With this driver `PITR_RESTORE_TIMEOUT_MINUTES` defaults to `240`. |
| `PITR_CLUSTER_MAX_AGE_HOURS` | `6` | The sweeper deletes any restore Job older than this, and earlier any Job whose run is not running. |
| `PITR_CLUSTER_DB_USER` / `PITR_CLUSTER_DB_PASSWORD` | `POSTGRES_USER` / `POSTGRES_PASSWORD` | Login for the recovered server (the role and password restored from the archive). |
| `PITR_ROLLBACK_RETENTION_DAYS` | `7` | How long the copy of a database taken just before a restore is kept (`bf-platform-pitr/<project>/pre-restore/`). |
| `DISK_PROBE_DATA_PATH` | `/` | no / no | Path whose filesystem carries Docker's data (Admin console → server disk). |
| `DISK_PROBE_SYSTEM_PATH` | `/host/system` | no / no | Bind-mounted empty host directory used to measure the system disk. |
| `DISK_WARN_PERCENT` / `DISK_CRITICAL_PERCENT` | `80` / `90` | no / no | Disk usage thresholds for the warning and critical states. |
| `DOCSTORE_BACKUP_ENABLED` | `true` | no / no | Nightly backup of the MongoDB document store (02:30 UTC) and its hourly freshness check; `false` turns both off, manual runs still work. Only active with `DATA_ENGINE_PROVIDER=mongodb`. See [DOCUMENT_STORE_BACKUP.md](../ops/document-store-backup.md). |
| `DOCSTORE_BACKUP_RETENTION_DAYS` | `7` | no / no | Days a complete document-store backup is kept (at least 1); the newest complete one is always kept. |

**Added in this release** — off-site copies, restore verification and preview branches. Full
explanation in [BACKUP_OFFSITE_AND_VERIFICATION.md](../ops/backup-offsite-and-verification.md). None of
these is passed by either compose file today; use an override.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `BACKUP_ENC_KEY` | unset | no / no | 32 bytes (base64 or 64 hex). Encrypts off-site copies and, with `BACKUP_ENCRYPT_LOCAL`, the nightly archive. Keep a copy off the server. Separate from `DB_CRED_ENC_KEY` so each can rotate alone. |
| `BACKUP_ENCRYPT_LOCAL` | off | no / no | Also store the nightly archive encrypted (`.enc`) in the local object store. |
| `BACKUP_S3_ENDPOINT` | unset | no / no | S3-compatible endpoint for off-site copies. With `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY` and `BACKUP_S3_SECRET_KEY` it turns copies on; a partial set is reported as misconfigured. The `BACKUP_S3_*` settings, `BACKUP_ENC_KEY` and `BACKUP_OFFSITE_ALLOW_PLAINTEXT` also cover the document-store backups (under `<prefix>docstore/`, with retention there; see [DOCUMENT_STORE_BACKUP.md](../ops/document-store-backup.md#off-site-copy)). |
| `BACKUP_S3_BUCKET` | unset | no / no | Remote bucket. |
| `BACKUP_S3_ACCESS_KEY` / `BACKUP_S3_SECRET_KEY` | unset | no / no | Its credentials. |
| `BACKUP_S3_REGION` | `us-east-1` | no / no | Signing region. |
| `BACKUP_S3_PATH_STYLE` | on | no / no | `false` for virtual-host addressing (AWS). |
| `BACKUP_S3_PREFIX` | `basefyio/` | no / no | Key prefix inside the bucket. |
| `BACKUP_S3_TIMEOUT_MS` | `600000` | no / no | Per-object upload timeout (WAL segments: at most 120 s). |
| `BACKUP_OFFSITE_ALLOW_PLAINTEXT` | off | no / no | Allow copies without `BACKUP_ENC_KEY`; otherwise copies stay off until a key exists. |
| `BACKUP_TABLE_COUNTS` | on | no / no | Record per-table row counts, taken from the dump's own snapshot, in each archive. |
| `BACKUP_COUNT_MAX_TABLES` | `300` | no / no | Tables counted per archive. |
| `BACKUP_COUNT_TIMEOUT_MS` | `20000` | no / no | Time allowed per table count. |
| `BACKUP_VERIFY_ENABLED` | on | no / no | Daily restore drill (05:00, server time); manual runs work regardless. |
| `BACKUP_VERIFY_PROJECTS_PER_RUN` | `4` | no / no | Projects drilled per daily run. |
| `BACKUP_VERIFY_PROJECT_IDS` | unset | no / no | Comma-separated project ids to drill instead of the rotation. |
| `BACKUP_VERIFY_MAX_ARCHIVE_MB` | `1024` | no / no | Larger archives are skipped. |
| `BACKUP_VERIFY_TIMEOUT_MS` | `1800000` | no / no | Time allowed per drill. |
| `BACKUP_VERIFY_REPLAY_USER` | unset | no / no | Restricted login role the drill replays the dump as (no superuser, CREATEROLE, REPLICATION or BYPASSRLS). Unset or not restricted: the drill is skipped. |
| `BACKUP_VERIFY_REPLAY_PASSWORD` | unset | no / no | Password of `BACKUP_VERIFY_REPLAY_USER`. |
| `BRANCH_LIMIT_PER_PROJECT` | `3` | no / no | Live preview branches per project. |
| `BRANCH_MAX_DB_MB` | `2048` | no / no | Largest parent database a full-data branch may copy; larger ones need a schema-only branch. |
| `BRANCH_COPY_TIMEOUT_MS` | `1800000` | no / no | Time allowed for each of `pg_dump` and `pg_restore` when a branch is copied; past it the copy is marked failed. |

## Integrations

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `QUICKBOOKS_CLIENT_ID` / `QUICKBOOKS_CLIENT_SECRET` | empty | no / yes | QuickBooks Online OAuth app (operator accounting). |
| `QUICKBOOKS_REDIRECT_URI` | empty | no / yes | Its OAuth redirect URI, e.g. `<PUBLIC_API_URL>/api/admin/quickbooks/callback`. |
| `QUICKBOOKS_ENVIRONMENT` | `production` | no / yes (`production`) | `sandbox` or `production`. |
| `QB_ENCRYPTION_KEY` | unset | no / yes | At least 16 characters; encrypts the stored QuickBooks tokens. Without it the integration answers 503. Never derive it from another credential. |
| `QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN` | — | no / yes | Passed by the prod file, but no code reads it today. |
| `TSMART_INTEGRATION_TOKEN_SHA256` | unset (feed off, 404) | no / yes | sha256 (hex) of the bearer token of the tsmart project feed. See [integrations/tsmart.md](../integrations/tsmart.md). |
| `CODEFYIO_*` | — | no / no | The Codefyio IDE adapter; its variables are listed in [CODEFYIO_ADAPTER.md](../integrations/codefyio-adapter.md). Inert until a verifier is configured. |
| `GITHUB_INSIGHTS_REPO` | `talyaglobal/basefyio` | no / yes | Repository whose stars, forks and traffic the operator's analytics page reports. |
| `GITHUB_INSIGHTS_TOKEN` | unset | no / yes | GitHub token with repo scope for clones/views; stars and forks work without it. |
| `NPM_INSIGHTS_PACKAGES` | `basefyio-cli` | no / yes | Comma-separated npm packages to report downloads for. |

The operator's marketing tooling reads `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`
(`claude-opus-5`), `FAL_KEY`, `FAL_IMAGE_MODEL` (`fal-ai/flux/dev`), `FAL_VIDEO_MODEL`
(`fal-ai/kling-video/v1/standard/text-to-video`), `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`,
`ELEVENLABS_MODEL` (`eleven_multilingual_v2`), `PUBBLER_API_URL`, `PUBBLER_API_KEY`,
`PUBBLER_DEFAULT_INTEGRATION_ID` and the Google Search Console / Analytics settings
`GOOGLE_MARKETING_SERVICE_ACCOUNT_JSON`, `GOOGLE_MARKETING_SA_JSON_B64`,
`GOOGLE_SEARCH_CONSOLE_SITE_URL`, `GOOGLE_SEARCH_CONSOLE_INSPECT_URL`,
`GOOGLE_ANALYTICS_PROPERTY_ID`, `GOOGLE_MARKETING_IMPERSONATE_EMAIL` (all passed by both compose
files; every one optional — the admin page reports which legs are unconfigured). None of them
affects customer projects.

## Dedicated provisioning

Placing a project on its own Postgres container instead of the shared cluster. Off by default.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `DEDICATED_DB_ENABLED` | off | no / no | `true` allows new projects on a dedicated container. Turn it on only on a host with capacity for another database. |
| `DOCKER_HOST` | unset (= `DOCKER_SOCKET_PATH`) | `tcp://docker-proxy:2375` / same | Where the API reaches the Docker Engine API. Both compose files run `docker-proxy` (tecnativa/docker-socket-proxy, pinned by digest) on the internal-only `docker-api` network and no longer mount the socket into the API; the proxy forwards only containers, volumes, exec, images, info, system, ping and version and refuses everything else with 403. `unix:///path` or unset means a mounted socket. A value the API cannot parse stops it at boot. |
| `DOCKER_SOCKET_PATH` | `/var/run/docker.sock` | fixed / fixed | The socket used when `DOCKER_HOST` is unset or `unix://`. To mount the socket into the API instead of using the proxy, add `deploy/compose/docker-socket-direct.yml` to the compose files (it sets `DOCKER_HOST=unix:///var/run/docker.sock`); the allow-list then no longer applies. |
| `DOCKER_PROXY_IMAGE` | `tecnativa/docker-socket-proxy:v0.5.0@sha256:1f5038b5…` | compose only | Image of the `docker-proxy` service. |
| `DOCKER_NETWORK` | `v0-kolaybase_default` | fixed `v0-kolaybase_default` / yes (`kolaybase_default`) | Network dedicated containers join. Compose names a project's network `<project>_default`; the dev file's literal is stale and only matters if you enable dedicated provisioning in development. |
| `DOCKER_PG_IMAGE` | `pgvector/pgvector:pg16` | no / no | Image of a dedicated Postgres. |
| `DOCKER_MINIO_IMAGE` | `minio/minio:latest` | no / no | Image of a dedicated MinIO. |
| `DOCKER_LABEL_PREFIX` | `com.kolaybase` | no / no | Reverse-DNS prefix of the labels on managed containers. Keep the default on an existing install so earlier resources stay recognised. (`.env.example` shows `com.basefyio`.) |
| `OPENBAO_URL` / `OPENBAO_VAULT_TOKEN` | unset | no / no | Where the infrastructure provisioning module fetches its cloud credentials. Without `OPENBAO_URL` that module runs against an in-memory mock. |
| `HETZNER_API_TOKEN` | `dev-placeholder-token` | no / no | Handed only to that mock; real cloud calls take their token from OpenBao. |

## Admin UI

Variables prefixed `NEXT_PUBLIC_` are compiled into the dashboard when the image is built;
setting them on a running container changes nothing. The others are read at request time by
the dashboard's server routes.

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `API_INTERNAL_URL` | `http://localhost:4000` | fixed `http://platform-api:4000` / fixed | Where the dashboard's server-side proxy (`/api/proxy/...`) and SSE relays reach the API. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | unset | build arg + yes / yes (runtime only) | Stripe publishable key for the billing page; without it the page cannot load Stripe's card form. Takes effect only as a build argument: the dev file passes it as one, the production image receives it from the build workflow. |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | no / yes (runtime only) | Initial API origin shown on the embeddings page before the API reports its own. |
| `NEXT_PUBLIC_APP_URL` | `https://app.basefyio.com` | no / no | Canonical dashboard URL in page metadata, `robots.txt` and the sitemap. |
| `NEXT_PUBLIC_SITE_URL` | `https://basefyio.com` | no / no | Website URL in page metadata. |
| `NEXT_PUBLIC_DOCS_URL` | `https://docs.basefyio.com` | no / no | Origin of the documentation site the dashboard's Docs menu links to; it reads `<value>/api/docs-nav` for the page list. |
| `NEXT_PUBLIC_BASEFYIO_REALTIME_DISABLE` | unset | no / no | `1` turns off the dashboard's live updates in the browser. |
| `CSP_MODE` | enforce | yes / yes | Content-Security-Policy of the dashboard pages. By default it is enforced: scripts run only with the request's nonce, and the browser may call only this installation's own hosts and the payment providers. `report-only` stops blocking and only reports what would be blocked (`[csp-report]` lines in the dashboard's log); framing, plug-in and base-address rules stay enforced. Read at run time: restart the dashboard, no rebuild. |
| `CSP_CONNECT_SRC` | unset | yes / yes | Further origins the dashboard pages may call, separated by spaces or commas, for example `https://s3.example.net`. Allowed without it: `api.`, `storage.` and `docs.` beside `app.<domain>`, every port of the same host on any other address (`localhost:3000`), and `NEXT_PUBLIC_API_URL`. Set it when `MINIO_PUBLIC_ENDPOINT` or `PUBLIC_API_URL` is on another domain: large file imports upload straight to the store, and the function tester calls the public API. |
| `MOBILE_IOS_APP_ID` | unset | no / no | `<TeamID>.<bundle id>` of the iOS app. With it the dashboard serves `/.well-known/apple-app-site-association`; without it that address answers 404. Read at request time. |
| `MOBILE_ANDROID_PACKAGE`, `MOBILE_ANDROID_CERT_SHA256` | unset | no / no | Package name of the Android app and the SHA-256 fingerprint of its signing certificate (several separated by commas, for example the Play signing key and an upload key). With both the dashboard serves `/.well-known/assetlinks.json`; otherwise 404. Read at request time. |
| `MOBILE_CUSTOM_SCHEME_FALLBACK` | `false` | no / no | `true` shows an "Open the app" button on `/mobile-callback` that uses the `basefyio://` scheme. For simulators and local work only: any app can claim that scheme and take part in a sign-in ([why](mobile-api.md#what-protects-the-sign-in-and-what-does-not)). Read at request time. |
| `SEO_AUDIT_SITE_URL` | `https://basefyio.com` | no / no | Site the operator's SEO audit page checks. |

## Website

| Variable | Default | Compose (dev / prod) | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | build arg default `https://basefyio.com`; outside a production build `http://localhost:3002` | build arg + yes (`http://localhost:3002`) / no | Canonical URL for metadata, sitemap and Open Graph. |
| `NEXT_PUBLIC_DOCS_URL` | `https://docs.<site host>` in a production build; unset on localhost (the docs stay under `/docs`) | no / no | Origin the docs are served from. The website's middleware maps `docs.<apex>` to the `/docs` pages and forwards `<apex>/docs/*` there permanently. |
| `NEXT_PUBLIC_STATUS_URL` | `https://status.<site host>` in a production build; unset on localhost | no / no | Origin of the status page, mapped to `/status` the same way. |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | `support@basefyio.com` | no / no | Address behind "Report a problem" on the status page. |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | `G-99MKTVXWZV` (basefyio's own property) | build arg / no | Google Analytics tag. Set it to an empty value at build time to leave the tag out of your build. |
| `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION` | unset | no / no | Search Console verification meta tag. |
| `NEXT_PUBLIC_APP_URL` | `https://app.basefyio.com` | no / no | Dashboard link target (sign-up, sign-in). |
| `NEXT_PUBLIC_API_BASE_URL`, then `NEXT_PUBLIC_API_URL` | `https://api.basefyio.com` | no / no | Public API origin shown on the site. |
| `NEXT_PUBLIC_BILLING_API_URL` | unset | fixed `http://platform-api:4000` (runtime) / no | First origin tried when the home page loads plans and rates; the code then tries `NEXT_PUBLIC_API_BASE_URL`, `http://platform-api:4000` and `http://localhost:4000` (an installation's own API), the public API origin and the dashboard's `/api/proxy`, with one 1.5 s budget for all of them, and asks the origin that answered last first. The status page uses the same order without this variable, with a 2.5 s budget. |
| `VERCEL_URL` | unset | no / no | Used for the site URL when deployed on Vercel and `NEXT_PUBLIC_SITE_URL` is unset. |

### Build arguments of both Next.js images (admin-ui and website)

| Build argument | Default | Purpose |
|---|---|---|
| `BUILD_SHA` | a one-off `local-…` id | Becomes the Next.js build id and the `buildId` that the `/api/version` route of both Next apps returns. The image workflow passes the commit sha. Both apps compare it with the build an open tab runs and reload once on a mismatch. |
| `PREVIOUS_IMAGE` | `no-previous-image` (empty history) | Image whose `/_next/static` files this image carries forward, so a tab still running an earlier release finds its chunks after a release. The workflow passes the current `:latest` pinned by digest. Retention: the last 5 builds or 7 days, whichever keeps more (`SKEW_KEEP_BUILDS`, `SKEW_KEEP_DAYS`, cap `SKEW_MAX_BUILDS`=250). See [docs/ops/next-skew-protection.md](../ops/next-skew-protection.md). |

Neither app uses server actions, so `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is not needed. If an action is ever added, that key must be the same for every release (a Secret, not generated per build).

## Client libraries

The JavaScript SDK falls back to `BASEFYIO_API_URL`, `BASEFYIO_PROJECT_ID` and
`BASEFYIO_ANON_KEY` when `createClient()` is called without them — see
[js-sdk.md](./js-sdk.md). The CLI honours `BASEFYIO_NO_UPDATE_NOTIFIER=1` and
`BASEFYIO_NO_AUTO_UPDATE=1` — see [cli.md](./cli.md).

## Development and CI

| Variable | Default | Purpose |
|---|---|---|
| `DOCS_STRICT` | unset (off) | Test-only. With `DOCS_STRICT=1`, `apps/platform-api/src/docs/route-coverage.spec.ts` fails when a controller route is missing from the reference manual; without it the missing routes are only printed as a warning. A documented route that no longer exists fails the spec either way. |

Source: `apps/platform-api/src/config/configuration.ts`, `apps/platform-api/src/main.ts`,
`apps/platform-api/src/mail-provider-env.ts`, `common/crypto/field-crypto.ts`,
`common/guards/api-key.guard.ts`, `common/audit/audit-sink.config.ts`,
`common/realtime/realtime-events.service.ts`, `modules/cluster/cron-leader.service.ts`,
`modules/health/metrics.controller.ts`, `modules/pgbouncer/pgbouncer.service.ts`,
`modules/realtime-data/realtime-{broadcast,fanout,policy,presence}.service.ts`,
`modules/projects/project-mfa.service.ts`, `modules/projects/project-anonymous-auth.service.ts`,
`modules/projects/project-pitr.service.ts`, `modules/projects/backups/*.ts`,
`modules/projects/branches/project-branch.service.ts`, `modules/queue/export.processor.ts`,
`modules/data-engine/data-engine.service.ts`, `modules/provisioning/provisioning.module.ts`,
`modules/quickbooks/quickbooks.service.ts`, `modules/integrations/tsmart/tsmart-integration.guard.ts`,
`modules/agent/agent-runner.service.ts`, `modules/billing/billing.service.ts`,
`modules/email/email.service.ts`; `apps/admin-ui` (`app/api/**`, `app/layout.tsx`,
`lib/basefyio-realtime.ts`, `Dockerfile`); `apps/website/src/lib/site-url.ts`,
`apps/website/src/components/google-analytics.tsx`, `apps/website/Dockerfile`;
`docker-compose.yml`, `docker-compose.prod.yml`, `.env.example`.

## Self-hosting installer (scripts/install.sh)

`scripts/install.sh` writes these into the env file; see `docs/guides/self-hosting-offline.md`.

| Variable | Meaning |
|---|---|
| `BASEFYIO_BASE` | `selfhost` (`docker-compose.yml`) or `prod` (`docker-compose.prod.yml`) |
| `BASEFYIO_VERSION`, `BASEFYIO_PREVIOUS_VERSION`, `BASEFYIO_LAST_BACKUP` | the release running, the one before the last upgrade, and that upgrade's backup |
| `BASEFYIO_IMAGES`, `BASEFYIO_BUNDLE` | `build`, `pull` or `bundle`, and the bundle path |
| `BASEFYIO_KEYCLOAK` | `24`, `26` or `external` |
| `BASEFYIO_DB_ADMIN_ROLE`, `POSTGRES_APP_ADMIN_USER`, `POSTGRES_APP_ADMIN_PASSWORD`, `POSTGRES_DIRECT_BIND`, `POSTGRES_DIRECT_PORT` | the direct Postgres role (`CREATEDB`, `CREATEROLE`, not a superuser) and where Postgres is published |
| `BASEFYIO_PGBOUNCER_BIND` | `all`, `local` or `closed` |
| `BASEFYIO_DOCSTORE` | `yes` or `no` (then `DATA_ENGINE_PROVIDER=postgres`) |
| `BASEFYIO_AI`, `BASEFYIO_MAIL`, `BASEFYIO_OFFLINE`, `BASEFYIO_PIN_COMPONENTS` | AI on/off (`AI_ENABLED`), `resend`/`smtp` (`MAIL_TRANSPORT`), offline host, component pins |
| `BASEFYIO_COMPOSE_FILES`, `BASEFYIO_PROJECT` | the overlays in use and the compose project name |
| `POSTGRES_IMAGE`, `MINIO_IMAGE`, `PGBOUNCER_IMAGE`, `REDIS_IMAGE`, `RABBITMQ_IMAGE`, `MONGO_IMAGE`, `TRAEFIK_IMAGE`, `CURL_IMAGE`, `COUCHBASE_IMAGE`, `COUCHDB_IMAGE` | component images; each defaults in the compose files to the historical floating tag (except `MINIO_IMAGE` and `PGBOUNCER_IMAGE` in `docker-compose.prod.yml`, which are pinned), and the installer pins them to `deploy/components.env` on a new installation |
