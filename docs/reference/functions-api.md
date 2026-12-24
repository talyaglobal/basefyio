# Functions API (`/api/projects/:projectId/functions`, `/api/functions/v1`)

> **Functions is not generally available yet.** It is enabled per project, and only on plans
> that include it. A project that does not have it answers the control-plane routes below with
> 403 (`FUNCTIONS_NOT_ENABLED` or `FUNCTIONS_PLAN_REQUIRED`) and the invocation path with a
> relay error (`functions_disabled`). On a server where Functions is switched off these
> routes answer the API's ordinary 404, as if they did not exist. `GET .../functions/capability`
> tells you which case you are in.

A function is a piece of TypeScript or JavaScript that runs on the platform and answers HTTP
calls at `/api/functions/v1/<name>`. You upload it as a `.tar.gz` of its directory; the
platform bundles it, keeps every upload as an immutable version, and runs the active version.
Secrets and the project's keys reach the function as environment variables.

For everyday use prefer the tools: [`bf.functions`](./js-sdk.md#functions--bffunctions) in the
JavaScript SDK calls a function, and [`basefyio functions`](./cli.md#functions) creates,
deploys, rolls back, reads logs and manages secrets. This page is the HTTP contract behind both.

## Writing a function

Put the code in a directory (the CLI uses `basefyio/functions/<name>/`) with one of these files
at its root as the entrypoint, first match wins: `index.ts`, `index.js`, `index.mjs`,
`index.tsx`, `index.jsx`. Three forms are supported:

```ts
// 1. An object with fetch(request, env, ctx) — the form `basefyio functions new` writes
export default {
  // ctx also has asUser(req) and asService(); see "As the caller, or as the service role" below
  async fetch(req: Request, env: Record<string, string>, ctx: { waitUntil(p: Promise<unknown>): void }) {
    return Response.json({ hello: env.BASEFYIO_FUNCTION_NAME });
  },
};

// 2. A default-exported function (req, info)
export default async (req: Request) => new Response('ok');

// 3. Deno.serve(handler) — captured; no port is opened
Deno.serve((req) => new Response('ok'));
```

`env` is a frozen snapshot of the function's environment; `Deno.env.get(...)` reads the same
values.

**Work after the response.** `ctx.waitUntil(promise)` (also available as
`EdgeRuntime.waitUntil(promise)`) keeps the function's process running after the response is
sent, for at most the plan's wall-clock time per call. Past that budget, and whenever the
platform stops an idle or replaced process, the function receives a `beforeunload` event
(`event.detail.reason` is `"shutdown"`) and has 5 seconds to finish before the process is
stopped:

```ts
addEventListener('beforeunload', () => { /* flush buffered work */ });
export default {
  fetch(req: Request) {
    EdgeRuntime.waitUntil(fetch('https://hooks.example.com/audit', { method: 'POST', body: req.url }));
    return new Response('accepted', { status: 202 });
  },
};
```

**Calling the project's own API.** `BASEFYIO_URL` (and `SUPABASE_URL` where set) is the
project's public API address. A `fetch` from a function to that address is carried inside the
platform rather than out to the internet and back, so it works whatever the egress list says;
the client libraries use `fetch` and need nothing extra. Other HTTP clients go out through the
egress proxy like any other call.

**As the caller, or as the service role.** A function receives both the anon key and the
service key, and **the service key bypasses row-level security**: a query made with it returns
every row, whoever called the function. For data read or written on a caller's behalf use
`ctx.asUser(req)` (in the `Deno.serve` and `(req) => Response` forms, which get no `ctx`, the
global `basefyio.asUser(req)`):

```ts
import { createClient } from 'npm:basefyio-js';
export default {
  async fetch(req: Request, env: Record<string, string>, ctx: any) {
    const caller = ctx.asUser(req); // anon key + the caller's token: row-level security applies
    const bf = createClient({ apiUrl: caller.url, projectId: caller.projectId, apiKey: caller.apiKey, headers: caller.headers });
    const { data, error } = await bf.from('todos').select('*');
    return error ? Response.json({ error: error.message }, { status: 400 }) : Response.json(data);
  },
};
```

| Helper | Key | Token in `Authorization` | Row-level security |
|---|---|---|---|
| `ctx.asUser(req)` | anon key | the caller's `Authorization: Bearer …` token; the anon key when there is none (or it is the anon key) | applies, as the caller |
| `ctx.asService()` | service key | the service key | **bypassed** |

Both return `{ url, projectId, apiKey, accessToken, headers, fetch }`: `url` is `BASEFYIO_URL`,
`headers` is `{ apikey, Authorization }` for any client library (`@supabase/supabase-js`:
`createClient(caller.url, caller.apiKey, { global: { headers: caller.headers } })`), and
`fetch(pathOrUrl, init)` calls the project's API with those headers (a relative path is resolved
against `url`). That `fetch` refuses any other host, so the caller's token never leaves the
platform. The API verifies the token: a forged or expired one is refused there. A caller that
sent the service key as its token (a schedule does) keeps the service role through `asUser`.
To accept only signed-in callers, use the `user` [auth mode](#auth-modes). Keep `asService()`
and `BASEFYIO_SERVICE_ROLE_KEY` for work not done on a caller's behalf (webhooks, schedules,
admin tasks), and never return their results to a caller unfiltered. A function that exports no handler answers 500 `no_handler`; one that throws answers
500 `function_error` and the error goes to its logs. `console.log`, `info`, `warn`, `error` and
`debug` are collected as the function's logs.

Dependencies come in as `npm:` and `jsr:` specifiers (`import { z } from 'npm:zod@3'`) or from a
`deno.json` (or `deno.jsonc`, comments and trailing commas allowed; not both) import map in the
directory. They are resolved when you deploy, not on each call. Only the import map (`imports`,
`scopes`), the JSX compiler options and `minimumDependencyAge` are read; other keys are dropped. A
`package.json` is read for its registry `dependencies` and `devDependencies` (a `file:`, `link:`,
`git`, `http(s):` or path version is refused).
The build sets `minimumDependencyAge` to one day (`P1D`) unless your config sets a longer one, so
a package version published in the last day is not picked up. No dependency lifecycle scripts
run. The names `_bf_*` and `out/` are reserved at the top level of the archive.

**Lockfile.** A `deno.lock` (lockfile version 4 or 5) at the function's root is used **frozen**:
the build installs exactly the versions it pins and fails with `deno.lock does not match the
function's imports` when the lockfile and the imports disagree (the message also says to update
the file locally with `deno install --entrypoint index.ts` and deploy again, or to remove
`deno.lock`). A failed integrity check fails the same way. Integrity hashes are checked when a
package is downloaded. A lockfile may only name the package registries: an entry with a local
path, a tarball or redirect outside the registries, or workspace members, links or patches
fails the build, and only lockfile versions 4 and 5 are read. Without a `deno.lock` the build
resolves the newest matching versions, still subject to `minimumDependencyAge` (one day, or the
longer `PnD` your `deno.json` sets).

**Shared code.** Put code used by several functions in `functions/_shared/` beside the function
directories and import it as `../_shared/<file>` (or through an import map entry such as
`"@shared/": "../_shared/"`). `basefyio functions deploy` packs that directory into the archive
under `_bf_shared/`, and the build places it next to the function, so each deploy carries its
own copy. An import may reach the function's own files and `../_shared/`, nothing else.
`_shared` holds code only: its non-code files are bundled when imported, never shipped as files.

**Static files.** Every non-code file of the function (for example `.json`, `.txt`, `.html`,
images, `.wasm`), except the config files above, `.npmrc` and hidden files (names starting with
`.`), ships beside the bundle, **read-only**. Read them relative to the entrypoint:

```ts
const html = await Deno.readTextFile(new URL('./page.html', import.meta.url));
const { instance } = await WebAssembly.instantiate(await Deno.readFile(new URL('./lib.wasm', import.meta.url)));
```

Paths resolve against the function's root folder (the bundle sits there), also from code in a
sub-folder. A function can never write next to its files. Bundle and static files together
count against the 20 MB bundle limit.

What a function cannot do:

- Open UDP sockets, or TCP to a host and port the project has not granted. TCP to other ports
  needs an exact `host:port` grant (see [TCP to other ports](#tcp-to-other-ports)); the project's
  own database is reached through the [database path](#database-path).
- Reach a mail port (25, 465, 587, 2525) under any grant, or any private, loopback or
  link-local address. Send mail through an HTTPS mail API.
- Read files outside its own files, or write anywhere but its private scratch directory (the
  working directory), which may be discarded between calls: do not keep state on disk.
- Run beyond its [limits](#limits).

## Authentication and scopes

The control-plane routes take a dashboard session or an [API token](./api-tokens.md). The
caller must be a member of the project's team. Reads need any member; every route that changes
anything also needs the team's credentials permission (the one that guards S3 keys and the
database password), because deployed code receives the project's service key and every secret.

| Routes | Token scopes |
|---|---|
| `GET` capability, list, one function, versions, source, usage, egress, invocations, logs, metrics, function alerts | `functions:read` |
| `POST` create, `PATCH` update, `POST` deploy, `POST` activate a version | `functions:write` + `secrets:write` |
| `DELETE` a function | `functions:write` |
| `PUT .../functions/egress` | `functions:write` + `secrets:write` |
| `PUT .../function-alerts`, `POST .../function-alerts/rotate-secret`, `POST .../function-alerts/test` | `functions:write` |
| `GET .../function-secrets` | `secrets:read` |
| `PUT`, `DELETE .../function-secrets` | `secrets:write` |
| schedules (below) | `functions:read` to list; `functions:write` + `secrets:write` to create, change and run now; `functions:write` to delete |

A token that lacks a scope gets 403 `API token is missing required scope(s): …`.

The same operations are available to AI agents as MCP tools (`list_functions`, `deploy_function`,
`invoke_function`, `get_function_logs`, `set_function_secrets`, schedules, triggers and events),
with the same scopes, gates and team permission; see [mcp.md](mcp.md#functions-tools).

## Functions

A function has a **name** (its `slug`, the URL segment) and a display `name`. A slug is 1 to 63
characters: lower-case letters, digits, `-` and `_`, starting with a letter or digit. The slugs
`capability`, `secrets`, `versions`, `v1`, `usage` and `egress` are reserved.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/functions/capability` | `{ available, blockedBy, runtime }`; `blockedBy` is `server`, `kill_switch`, `project`, `plan` or `null`. Answers even when Functions is closed |
| GET | `/api/projects/:projectId/functions` | list, ordered by slug |
| POST | `/api/projects/:projectId/functions` | create — `{ slug, name?, authMode? }` (`authMode` default `key`); 409 if the slug exists |
| GET | `/api/projects/:projectId/functions/:slug` | one function |
| PATCH | `/api/projects/:projectId/functions/:slug` | `{ name?, authMode?, enabled?, cors?, rateLimit?, redirectSchemes? }`; `enabled: false` makes the function answer 404 until it is switched on; see [Invoke options](#invoke-options) |
| DELETE | `/api/projects/:projectId/functions/:slug` | stops it at once and removes its versions → `{ deleted: true, versionsRemoved }` |

A function is `{ id, slug, name, authMode, enabled, activeVersion, path, cors, rateLimit, redirectSchemes, createdAt, updatedAt }`;
`path` is `/functions/v1/<slug>` and `activeVersion` is a version number or `null`. A project
can hold at most 100 functions, and no more than its plan allows (see [Limits](#limits)):
creating one past the plan's number answers 403 `FUNCTIONS_PLAN_LIMIT`.

### Auth modes

| `authMode` | A call must carry |
|---|---|
| `key` (default) | the project's `apikey` header: anon or service key |
| `user` | the anon key plus the signed-in user's access token as `Authorization: Bearer …`, or the service key |
| `public` | nothing; the function decides who may call it |

A dashboard session token or an API token (`bf_pat_…`) is never accepted on the invocation path
and never forwarded to function code.

A call without a key must name its project in the URL: call a `public` function at
`/api/p/<projectId>/functions/v1/<name>` or on the project's custom domain. On the shared host,
`/api/functions/v1/<name>` without an `apikey` has no project to resolve and answers 401
`unauthorized`.

### Invoke options

Three optional settings per function, set with `PATCH`. Leave a key out to keep its value; send
`null` to remove it. Without them the platform's defaults apply.

**`cors`** — how browsers may call the function.

```json
{ "cors": { "origins": ["https://app.example.com", "https://*.example.com", "capacitor://localhost"],
            "headers": ["x-custom"], "methods": ["GET", "POST"], "exposeHeaders": ["x-request-id"], "maxAge": 600 } }
```

- Default (no `cors`): the platform answers the browser's preflight for any origin and allows the
  headers the browser asks for; no request carries cookies.
- `mode: "custom"` (the default mode): the platform answers the preflight from your list. An
  origin not on `origins` (default `["*"]`) gets no allow headers. `headers` adds to the client
  library headers (`authorization`, `apikey`, `content-type`, `x-client-info`, `x-region`, trace
  headers); `["*"]` allows whatever the browser asks for. `methods` defaults to all; `maxAge` is
  0 to 86400 seconds. On the actual response, `Access-Control-*` headers your code sets are
  replaced by the list's verdict. At most 50 entries per list.
- `mode: "function"`: the preflight (`OPTIONS` with `Origin` and
  `Access-Control-Request-Method`) is passed to your code, without a key check, and your
  response is returned as it is. Use it only when the function answers `OPTIONS` itself.
  Because no key is checked, the platform hands the preflight over **anonymous**: `Authorization`,
  `apikey` and `Cookie` are removed, the body is never read or passed, and the request carries
  `x-bf-preflight: 1` (which a caller cannot set). Treat it as a preflight only: answer with
  `Access-Control-*` headers and no data, never act on it. Preflights handed to a function are
  limited to 120 a minute per caller address (429 `rate_limited` with `Retry-After` past it)
  and do not count toward the month's call quota. Only a `public` function answers its own
  preflight: for a function that needs a key (`key` or `user`), the platform answers the
  preflight with its default (any origin, any requested header) and your code does not run;
  your own `Access-Control-*` headers still apply to the actual response. Self-hosted
  installs can set `FUNCTIONS_PREFLIGHT_PRIVATE=function` to restore the former rule.

A preflight carries no key, so the platform knows the function only on the project-scoped URL
(`/api/p/<projectId>/functions/v1/<name>`) or a custom domain; on the bare path the default
answer applies.

**`rateLimit`** — `{ "perMinute": 1…100000 }`, only for `public` functions (a key already
identifies the caller). Calls past the limit from one address in a minute answer 429
`rate_limited` with `Retry-After`, and do not count toward the month's quota.

**`redirectSchemes`** — the custom URL schemes of your own app that a redirect (3xx) of the
function may send on the shared API origin, for example an OAuth callback handing over to a
mobile app:

```json
{ "redirectSchemes": ["myapp", "com.example.app"] }
```

Give the scheme name only (`"myapp"`, not `"myapp://"`); at most 10. Nothing is allowed by
default, a dotted (reverse-DNS) scheme included. Schemes a browser or the operating system
handles itself are refused with 400 and never pass, whatever is stored: web and script schemes
(`http`, `https`, `javascript`, `data`, `file`, …), browser launchers (`x-safari-https`,
`googlechromes`, `microsoft-edge`, `firefox`, `opera-http`, …) and OS handlers (`ms-*`,
`search-ms`, `x-apple.*`, `microsoft.*`, `tel`, `mailto`, `shortcuts`, `itms-services`, …).

## Versions and deploys

Every deploy is a new immutable version, numbered from 1. The newest 10 versions are kept
(never the active one); older ones are removed with their stored code.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/projects/:projectId/functions/:slug/deploy` | upload a version; query `activate=false`, `authMode`, `name`; creates the function on the first deploy |
| GET | `/api/projects/:projectId/functions/:slug/versions` | versions, newest first |
| POST | `/api/projects/:projectId/functions/:slug/versions/:version/activate` | make a READY version active (this is also the rollback) |
| GET | `/api/projects/:projectId/functions/:slug/versions/:version/source` | download the stored `.tar.gz` of that version |

`:version` is the version number. Deploy takes the archive as the **raw request body** with
`Content-Type: application/gzip` (`application/x-gzip`, `application/x-tar+gzip`,
`application/x-compressed-tar` and `application/octet-stream` are accepted too). It answers
`{ function, version }`; a version is `{ id, number, status, active, sourceSha256, sourceSize,
fileCount, unpackedSize, entrypoint, bundleSha256, buildLog, createdAt, builtAt }`. `status` is
`READY` or `FAILED`; a failed build is **not** an HTTP error: the version is stored as `FAILED`
with its `buildLog`, and the active version is unchanged. A READY version becomes active unless
`activate=false`. Only a READY version can be activated (409 otherwise).

```bash
tar -czf fn.tar.gz -C basefyio/functions/hello .
curl -X POST "https://api.basefyio.com/api/projects/$PROJECT/functions/hello/deploy?authMode=key" \
  -H "Authorization: Bearer $BF_PAT" -H "Content-Type: application/gzip" --data-binary @fn.tar.gz
```

### Archive rules

The upload is validated in memory and re-packed from the accepted entries; what is stored is
never your original bytes. The source download returns that stored archive, shared code
included (under `_bf_shared/`); `basefyio functions download` writes it back to
`functions/<name>/` and `functions/_shared/`.

| Rule | Limit |
|---|---|
| packed size | 10 MB |
| unpacked size | 50 MB |
| files | 1,000 |
| unpacked / packed ratio | 200 (archives under 1 MB are exempt) |
| path length | 255 |
| entries | regular files and directories only: no symlinks, hard links, devices or FIFOs |
| paths | relative, no `..`, no backslashes, no duplicates |
| entrypoint | one of `index.ts`, `index.js`, `index.mjs`, `index.tsx`, `index.jsx` at the root |
| shared code | entries under `_bf_shared/` are the shared directory (see [Shared code](#writing-a-function)); counted in every limit above |
| built bundle | 20 MB, static files included |
| code stored per project | 256 MB (sources plus bundles, counting versions of deleted functions not yet purged) |

Archive errors carry a `code`: 413 `ARCHIVE_TOO_LARGE`, `ARCHIVE_UNPACKED_TOO_LARGE`,
`FUNCTIONS_STORAGE_QUOTA`; 415 `ARCHIVE_MEDIA_TYPE`; 400 `ARCHIVE_NOT_GZIP`, `ARCHIVE_CORRUPT`,
`ARCHIVE_RATIO`, `ARCHIVE_TOO_MANY_FILES`, `ARCHIVE_ENTRY_TYPE`, `ARCHIVE_PATH`,
`ARCHIVE_DUPLICATE`, `ARCHIVE_NO_ENTRYPOINT`, `ARCHIVE_EMPTY`, `ARCHIVE_UNSUPPORTED_HEADER`.

### Deploy limits

A project deploys one version at a time and at most **60 times an hour**. A second deploy while
one runs answers 409 `DEPLOY_IN_PROGRESS`; the 61st in an hour answers 429
`DEPLOY_RATE_LIMITED`. Retry after the running deploy finishes or in the next hour.

## Calling a function

```
<any method> /api/functions/v1/<name>[/sub/path][?query]
```

Any method, any sub-path and query string reach the function (`/hello/a/b?x=1` arrives with that
path and query). The caller sends the project key the way it does for any data route:

```bash
curl https://api.basefyio.com/api/functions/v1/hello \
  -H "apikey: $ANON_KEY" -H "Content-Type: application/json" -d '{"name":"Ada"}'
```

The base URL `/api/p/<projectId>` and a project's custom domain work as well. `?apikey=` is
removed before the request reaches the function, and `?forceFunctionRegion=` is accepted and
ignored (there is one region). The function receives the request headers except hop-by-hop
ones and platform headers (`x-bf-*`, `x-forwarded-*`, `forwarded`, `x-real-ip`); it can read
`x-bf-invocation-id`, `x-bf-version-id`, the original host as `x-bf-forwarded-host` and
`x-bf-forwarded-proto`, and the caller's address as the platform saw it as `x-bf-client-ip`. A
caller cannot set any `x-bf-*` header, so these are safe to trust; `x-forwarded-for` from a
client never reaches the function. A request body is read in full up to the plan's body cap; the response
streams, so Server-Sent Events and chunked bodies work.

### What the response looks like

The function's status, headers and body are passed through, with these changes on the shared API
origin (`api.basefyio.com`), where a function must not be able to act as a page on the platform's
own origin:

- `Set-Cookie` from the function is dropped, and `Cookie` request headers are not forwarded.
  Both pass through on a project's custom domain.
- A response whose type a browser would render or run (`text/html`, XHTML, SVG, XML, JavaScript,
  XSL) is served as `text/plain; charset=utf-8`.
- Every response carries `Content-Security-Policy: sandbox; default-src 'none'`.
- Headers that act on the whole origin are dropped: `Strict-Transport-Security`, `Alt-Svc`,
  `Clear-Site-Data`, `Refresh`, `Link`, `Report-To`, `NEL` and the like. A `Location` header is
  kept only when it is a path on the same origin (`/functions/v1/next`), never another site. On a
  redirect (3xx), an app link (`myapp://auth/callback?code=…`, `com.example.app:/oauth2redirect`)
  is kept too when its scheme is in the function's [`redirectSchemes`](#invoke-options), so an
  OAuth callback can hand over to a mobile app; web, script and local schemes, browser launchers
  and OS handlers never are.

A response body is capped at the plan's body size (10 MB): a larger declared size answers 502
`response_too_large`, and a stream past it is cut. Every response carries
`X-Content-Type-Options: nosniff`. Return JSON or binary from a function,
not pages; serve a page from your own domain.

### Relay errors

When the platform, not your code, ends the call, the body is `{ "code": "…", "message": "…" }`
and three headers mark it so a client can tell it from the function's own error response:
`x-bf-relay-error: true`, `x-relay-error: true` and `sb-error-code: <CODE in upper case>`. A
function cannot set these headers; any it sends are dropped.

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `bad_request` | the key or token was malformed |
| 401 | `unauthorized` | no or invalid key; the function needs a signed-in user; a platform token or dashboard session was sent |
| 403 | `forbidden` | the key belongs to another project, or the domain serves another project |
| 403 | `functions_disabled` | Functions is not enabled for the project or not in the team's plan |
| 404 | `function_not_found` | no such function, it is disabled, or it has no active version |
| 413 | `payload_too_large` | the request body is over the plan's cap |
| 429 | `rate_limited` | too many calls in flight for the project, the gateway is saturated, or a `public` function's per-address limit was passed (with `Retry-After`) |
| 423 | `project_deactivated` | the project is deactivated and this request could not activate it (see [errors.md](./errors.md)) |
| 429 | `quota_exceeded` | the month's call quota is used |
| 429 | `team_capacity` | the team's projects already use their share of function sandboxes or build slots; retry shortly |
| 502 | `function_crashed` | the function failed to start, died, or ran past its memory or CPU limit |
| 502 | `response_too_large` | the function's response is larger than the plan's body cap |
| 503 | `project_activating` | the request is activating a deactivated project that is not ready yet; retry after `Retry-After` |
| 503 | `runtime_unavailable` | the runtime is not reachable; retry shortly |
| 504 | `function_timeout` | the call ran past its wall-clock limit |

A 5xx or 4xx **without** these headers came from your function. The SDK reports the two as
`FunctionsRelayError` and `FunctionsHttpError`. A project that is deactivated or asleep follows
the same rules as the rest of the API (see [errors.md](./errors.md)).

## Environment

A function sees the project's secrets plus these variables, which a secret cannot override:

| Variable | Value |
|---|---|
| `BASEFYIO_URL` | the project's API base URL |
| `BASEFYIO_ANON_KEY` | the anon key |
| `BASEFYIO_SERVICE_ROLE_KEY` | the service key: server side only, never return it; it **bypasses row-level security** (see [As the caller, or as the service role](#writing-a-function)) |
| `BASEFYIO_PROJECT_ID` | the project id |
| `BASEFYIO_FUNCTION_NAME` | the function's slug |
| `BASEFYIO_REGION` | the region |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | the same values, set only when the project has Supabase compatibility on |
| `HTTP_PROXY`, `HTTPS_PROXY` (and lower case) | the egress proxy, with a credential scoped to the project |
| `BASEFYIO_DB_URL` | the project's database, set only while the [database path](#database-path) is on; `SUPABASE_DB_URL` too with Supabase compatibility on |

Secret names starting with `BASEFYIO_`, `BF_`, `SUPABASE_`, `DENO_`, `NODE_`, `NPM_`, `LD_`, `DYLD_`, `RUST_`, `MALLOC_`, `GLIBC_` or `SSL_CERT_`, and process names such as `PATH`, `HOME`, `TMPDIR` and `HTTP_PROXY`, are reserved. A change to
a secret, a key or the egress list reaches the function on its next call.

## Secrets

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/function-secrets` | `[{ name, digest, createdAt, updatedAt }]` |
| PUT | `/api/projects/:projectId/function-secrets` | create or replace, in one transaction |
| DELETE | `/api/projects/:projectId/function-secrets/:name` | remove → `{ deleted: true }`; 404 if unknown |

`PUT` takes `{ "secrets": [{ "name": "STRIPE_KEY", "value": "…" }] }` or
`{ "secrets": { "STRIPE_KEY": "…" } }` and answers with the new list. A value is written once and
**never read back**; `digest` is a keyed digest you can compare, not the value. Names are 1 to 64
characters of `A-Z`, `0-9` and `_`, not starting with a digit; a value is at most 32 KB; a
project holds at most 100. Values are stored encrypted; if the server has no encryption key the
write is refused with 503 `FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE` rather than stored in clear.
Setting and removing secrets is audited (names only). A change is seen by the next call of every
function of the project.

## Egress

A function reaches the internet only through the platform's egress proxy: HTTP and HTTPS on
ports 80 and 443, and TCP to other ports by exact grant where the server offers it. Private,
loopback, link-local, metadata and cluster addresses are never reachable, whatever the list says.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/functions/egress` | `{ hosts, tcp: { available, ports } }` |
| PUT | `/api/projects/:projectId/functions/egress` | `{ hosts: ["api.example.com", "*.example.org", "db.example.com:5432"] }` → `{ hosts }` |

The default list is `["*"]`: any public host. Narrow it to name the hosts your functions may
call; a pattern is a host name or `*.domain`, at most 50. `["*"]` opens it again. Changing the
list needs `functions:write` and `secrets:write` and is audited.

`fetch`, `node:http`, `node:https`, `node:http2` clients, WebSockets and the client libraries go
through the proxy with nothing to configure. HTTP/2 works both through `fetch` and through
`node:http2` (`http2.connect("https://…")`), so push-notification libraries that use it run
unchanged.

**Outbound address.** Calls leave from the public address of the node that runs the egress
proxy. That address is not reserved for one project, may change when the platform moves the
proxy, and is not a promise: do not rely on allow-listing it at the other end.

### TCP to other ports

Where the server offers it (`tcp.available` in the GET answer), an entry `host:port` grants
TCP to exactly that host and port: `db.example.com:5432`, `203.0.113.7:6379`,
`[2001:db8::7]:3306`. The port must be one of `tcp.ports`:

| Port | Typical use |
|---|---|
| 1433 | SQL Server |
| 2197 | push-notification gateways |
| 3306 | MySQL, MariaDB |
| 5432, 6432, 6543 | PostgreSQL and its poolers |
| 6379, 6380 | Redis (plain and TLS) |
| 27017 | MongoDB |

Mail ports (25, 465, 587, 2525) are never granted. A grant names one host, never a wildcard; it
does not open the host's other ports or other hosts on the same port, and `*` does not grant any
TCP port. Ports 80 and 443 need no grant (use a host name pattern). At most 20 `host:port`
entries. The proxy resolves the host itself, checks every address it resolves to and connects to
the address it checked, so a DNS answer that changes between the check and the connection cannot
reach a private address.

`node:net` sockets, `tls.connect()`, `Deno.connect()`, `Deno.connectTls()` and `Deno.startTls()`
are carried through the proxy for you, however `node:net`, `node:tls` or `node:http2` is
imported (default, named such as `import { connect } from "node:tls"`, namespace, `require`, or
inside a package), so database drivers (`npm:pg`, `npm:postgres`, `npm:mysql2`, `npm:ioredis`,
`npm:mongodb` with a plain `mongodb://` URL) work unchanged. The one form that is not carried, a
TLS socket that connects by itself (`new tls.TLSSocket().connect()`, or `node:tls` loaded by a
computed `import()`), fails with a message saying so; it never opens past the proxy. A
connection the proxy refuses fails with `ECONNREFUSED` and the reason, for example
`The egress proxy refused db.example.com:3306 (403: db.example.com:3306 is not granted (grant
the exact host:port)).`

Caps per project: 16 open TCP connections, 1 GiB per connection and 4 GiB an hour (per proxy
replica); beyond them a new connection is refused (`EAGAIN`) or the open one is closed. Every
TCP connection is counted and recorded with its host, port, bytes and duration, never its
content. Functions deployed before TCP grants were available need one new deploy to use them; so
does a function that imports `node:tls` or `node:http2` by name and was deployed before such imports were carried.

### Database path

A project can let its functions open a Postgres connection to the project's own database. It is
off by default; where the server offers it, an owner turns it on per project.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/functions/egress/database` | `{ available, enabled, access, role, maxConnections }` |
| PUT | `/api/projects/:projectId/functions/egress/database` | `{ "enabled": true, "access": "rls" }`, `{ "enabled": true, "access": "service" }` or `{ "enabled": false }` |

Changing it needs `functions:write` and `secrets:write`, like the egress list, and is audited.
Turning it on creates one login role for the project's functions (`kb_fn_…`). The role is never
a superuser, cannot bypass row-level security, and holds at most `maxConnections` connections
(default 5); statements stop after 60 s, idle transactions after 30 s. With `access: "rls"`
(the default) each session starts as `anon` and may switch to `authenticated`; row-level
security applies as it does to the REST API. `access: "service"` starts as `service_role`, which
bypasses row-level security the same way the service key does: use it only for trusted
server-side work. Turning the path off ends the role's open sessions and drops the role; changing
`access` from `service` back to `rls` ends the role's open sessions too, so no pooled connection
keeps `service_role`. For up to a minute after turning it on, a connection may be refused while
every pooler learns the new role.

`rls` is row-level security for the code you deploy, not a wall against it: like any client of
the REST API, a session may `SET ROLE authenticated` and set `request.jwt.claims` itself, so
function code can act as any user of the project. Your policies protect the project's data from
callers of your function, not from the function's own code.

While it is on, every function gets `BASEFYIO_DB_URL`
(`postgresql://kb_fn_…:…@basefyio-db.internal:6432/<database>?sslmode=disable`). The address is
inside the platform: the URL works only from a function. The connection goes through the egress
proxy, which allows exactly this role and this database and nothing else (no other database, no
other user, no replication or startup options), and speaks TLS to the project's pooler; the hop
inside the sandbox needs no TLS, hence `sslmode=disable`. The password is never written to the
function's logs.

```ts
import postgres from 'npm:postgres@3';
const sql = postgres(Deno.env.get('BASEFYIO_DB_URL')!, { prepare: false });

export default {
  async fetch(req: Request) {
    const user = await verifiedUserId(req); // your own check of the caller's token
    // The pooler runs in transaction mode: set the role and claims inside the transaction.
    const rows = await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE authenticated`;
      // The claims row-level security policies read (auth.uid(), auth.jwt()), for this transaction only.
      await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: user, role: 'authenticated' })}, true),
                      set_config('request.jwt.claim.sub', ${user}, true),
                      set_config('request.jwt.claim.role', 'authenticated', true)`;
      return tx`SELECT id, title FROM todos`;
    });
    return Response.json(rows);
  },
};
```

The pooler runs in transaction mode: keep `SET` inside a transaction as `SET LOCAL`, turn
prepared statements off (`prepare: false` in `postgres`, the default in `pg`), and keep pools
small (`max: 1` to `3`). An ORM that runs on these drivers (for example Drizzle) works the same
way. Projects on a dedicated database host cannot turn the path on yet.

## Limits

Hard limits per plan (table v2); there is no overage billing. A plan whose name is not listed gets
the `free` values and `legacy` gets `pro`.

| | Free | Pro | Business (retired) | Enterprise |
|---|---|---|---|---|
| wall-clock time per call | 30 s | 150 s | 150 s | 150 s |
| CPU time per call | 1 s | 2 s | 2 s | 2 s |
| memory | 128 MB | 256 MB | 256 MB | 256 MB |
| calls in flight per project | 2 | 10 | 30 | 30 |
| functions per project | 10 | 50 | 100 | 100 |
| calls per month | 100,000 | 2,000,000 | 10,000,000 | 50,000,000 |
| request and response body | 10 MB | 10 MB | 10 MB | 10 MB |
| shortest schedule interval | 5 min | 1 min | 1 min | 1 min |

The Enterprise column shows the defaults; a plan may override single values, never past the
server's own caps. Wall-clock time covers the whole call, response body included: a stream still
open at the limit is cut, and an AI answer streamed through a function counts against it for its
whole length. `GET /api/projects/:projectId/functions/usage` returns
`{ invocationsMonth, computeMsMonth, limits }` for the current calendar month (UTC). The quota is checked before the call and the counter is incremented first, so a call refused
with `quota_exceeded` is counted too.

Limits that do not depend on the plan: 60 deploys an hour per project, the archive limits above,
100 secrets, 100 schedules per project (10 per function), 14 days of call history and 7 days of
logs.

## Invocations and logs

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/functions/:slug/invocations` | `?limit` (1 to 200, default 50), `?before` (ISO time), `?status=ok\|error` → `{ items, nextBefore }` |
| GET | `/api/projects/:projectId/functions/:slug/invocations/:invocationId` | one invocation with up to 2,000 of its log lines |
| GET | `/api/projects/:projectId/functions/:slug/logs` | see below → `{ items, dropped, nextAfter }` |

An invocation is `{ id, status, httpStatus, durationMs, cpuMs, trigger, startedAt, error }`.
`status` is `ok`, `error`, `timeout`, `crashed` or `rejected` (refused before the function ran);
`trigger` is `http`, `cron`, `event` (an [event trigger](#event-triggers)) or `async` (an
[asynchronous call](#asynchronous-calls)). A log line is `{ id, ts, level, invocationId, message }` with
`level` one of `debug`, `info`, `log`, `warn`, `error`; a message is cut at 10,000 characters.
Every call answer carries the invocation's id in `x-bf-invocation-id`.

Query parameters of the logs route:

| Parameter | Meaning |
|---|---|
| `limit` | 1 to 1,000, default 200 |
| `since` | ISO time; default the last hour |
| `invocationId` | only the lines of one call |
| `level` | comma list of `debug`, `info`, `log`, `warn`, `error` |
| `q` | text to find: at most 200 characters, case-insensitive substring |
| `after` | a log line id, for a **live tail**: returns the lines with a larger id from the last 15 minutes, oldest first, and so also catches lines that arrive late |

The answer's `nextAfter` is the highest id returned, or the `after` that was sent when nothing is
new: send it as `after` on the next poll. `dropped` is today's count of lines the daily cap
discarded.

Invocations are kept **14 days** and logs **7 days**. A project stores at most **100,000 log
lines a day**; lines past it are dropped and counted in `dropped` (today's count). Log lines can
arrive a moment after the call ends.

## Metrics

```
GET /api/projects/:projectId/functions/:slug/metrics?range=1h|24h|7d|14d
```

Scope `functions:read`. `range` defaults to `24h`. The answer:

```json
{
  "range": "24h",
  "bucketSeconds": 900,
  "from": "2026-12-16T09:30:00.000Z",
  "to": "2026-12-17T09:30:00.000Z",
  "totals": { "calls": 0, "errors": 0, "serverErrors": 0, "rejected": 0, "coldStarts": 0, "p50Ms": 0, "p95Ms": 0, "avgCpuMs": 0 },
  "series": [{ "t": "2026-12-17T09:15:00.000Z", "calls": 0, "errors": 0, "rejected": 0, "coldStarts": 0, "p50Ms": 0, "p95Ms": 0, "avgCpuMs": 0 }]
}
```

Buckets are 1 minute for `1h`, 15 minutes for `24h`, 2 hours for `7d` and 4 hours for `14d`;
empty buckets are omitted from `series`. Definitions, the same in `totals` and in each bucket:

| Field | Meaning |
|---|---|
| `calls` | calls made |
| `errors` | calls where the function failed: status `error`, `timeout` or `crashed`; includes the 4xx answers of your own code |
| `serverErrors` | the part of `errors` that is a 5xx answer, a timeout or a crash (`totals` only) |
| `rejected` | calls refused before the code ran |
| `coldStarts` | calls that waited for the function to load (counted from the gateway's per-call record; 0 where the gateway does not record it yet) |
| `p50Ms`, `p95Ms` | median and 95th percentile duration in milliseconds |
| `avgCpuMs` | average CPU time per call in milliseconds |

The figures are computed from the 14-day call history (no extra storage or cost) and the answer
is cached for up to 30 seconds. Another `range` answers 400 `INVALID_RANGE`.

## Alerts

One set of alert settings per project.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/function-alerts` | read the settings (`functions:read`) |
| PUT | `/api/projects/:projectId/function-alerts` | change them (`functions:write`) |
| POST | `/api/projects/:projectId/function-alerts/rotate-secret` | new webhook signing secret → `{ webhookSecret }`, shown once |
| POST | `/api/projects/:projectId/function-alerts/test` | send a test alert → `{ emails, webhook: { status, error } \| null }`: `emails` is the number of addresses mailed, `webhook` the delivery result (`null` without a webhook) |

Settings:

```json
{
  "notifyOwners": true,
  "emails": [],
  "webhookUrl": null,
  "webhookSecretSet": false,
  "errorRate": { "enabled": true, "thresholdPct": 10, "minCalls": 20 },
  "failedSchedules": true,
  "quota": true,
  "updatedAt": "2026-12-17T09:30:00.000Z"
}
```

| Field | Meaning |
|---|---|
| `notifyOwners` | mail the team's owners (default `true`) |
| `emails` | up to 5 extra addresses |
| `webhookUrl` | an `https` address on a public host; `null` for none |
| `webhookSecretSet` | whether a signing secret exists; the secret is never read back |
| `errorRate.enabled` | default `true` |
| `errorRate.thresholdPct` | 1 to 100, default 10 |
| `errorRate.minCalls` | 1 to 10,000, default 20 |
| `failedSchedules` | default `true` |
| `quota` | default `true` |

The PUT that first sets or changes a webhook address returns `webhookSecret` once, in its answer
(format `whsec_` and 48 hex characters). Clearing the address removes the secret.
Errors: 400 `INVALID_EMAIL`, `INVALID_WEBHOOK_URL`, `INVALID_THRESHOLD`; rotate-secret without a
webhook address answers 400 `NO_WEBHOOK`; more than 10 test alerts in an hour answer 429
`TOO_MANY_TESTS`; 503 `FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE` when the server cannot store a
signing secret.

**When an alert is sent**

- **Error rate.** Every 5 minutes, for each function, over the last 15 minutes: 5xx answers, timeouts
  and crashes divided by calls. An alert (`function.error_rate`) is sent once when a function crosses
  the threshold with at least `minCalls` calls, and once when it recovers
  (`function.error_rate_resolved`: below half the threshold, or no calls in the window); after
  that it can fire again.
- **Failed schedule** (`function.schedule_failed`). A run that still failed after its last retry;
  at most one alert per schedule per hour.
- **Quota** (`function.quota`). At 80% and at 100% of the monthly calls. The team's owners always
  get the quota mail; the `quota` switch adds the extra addresses and the webhook.

**Webhook.** A `POST` with a JSON body

```json
{ "type": "function.error_rate", "project": { "id": "…", "name": "…" }, "function": "hello", "at": "2026-12-17T09:30:00.000Z", "details": {} }
```

`type` is one of `function.error_rate`, `function.error_rate_resolved`, `function.schedule_failed`,
`function.quota`, `test`; `function` is the slug, or `null` when the alert is not about one
function. `details` by type:

| `type` | `details` |
|---|---|
| `function.error_rate` | `{ calls, serverErrors, errorRatePct, thresholdPct, windowMinutes }` |
| `function.error_rate_resolved` | `{ calls, serverErrors, thresholdPct, windowMinutes }` |
| `function.schedule_failed` | `{ scheduleId, status, httpStatus, error, attempts }` |
| `function.quota` | `{ threshold, used, limit }` (`threshold` is 80 or 100) |
| `test` | `{}` |
 The header `x-basefyio-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`
is made with the signing secret. The call has a 10 s timeout, redirects are not followed and a
failed delivery is not retried. The payment-webhook template checks this exact scheme.

## Schedules

A schedule calls a function on a cron timetable.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/functions/:slug/schedules` | list |
| POST | `/api/projects/:projectId/functions/:slug/schedules` | create |
| PATCH | `/api/projects/:projectId/functions/:slug/schedules/:id` | change |
| DELETE | `/api/projects/:projectId/functions/:slug/schedules/:id` | remove |
| POST | `/api/projects/:projectId/functions/:slug/schedules/:id/run` | run now → 202 `{ started: true, scheduleId }` |

The body of create and change is `{ cron, timezone?, maxRetries?, payload?, enabled? }`.
A schedule as listed also has `timezone`, `maxRetries`, `attempt`, `retryAt` and `lastError`.

- `cron` is a 5-field expression (minute, hour, day of month, month, day of week), read in the
  schedule's **time zone**.
- `timezone` is an IANA name; default `UTC`. Daylight-saving changes follow the zone: a local time
  that is skipped does not run, and one that is repeated runs once.
- `maxRetries` is 0 to 3, default 0. Only 5xx answers, timeouts, crashes and 503 refusals (such as
  `runtime_unavailable`) are retried; a 4xx answer of the function's own code is not. A failed run is tried
  again after 1, 2 and 4 minutes, up to `maxRetries`; a pending retry is dropped when the next
  regular run starts. `attempt`, `retryAt` and `lastError` describe the state.
- The shortest interval between runs is **5 minutes on Free** and **1 minute on paid plans**.
- A function can have at most **10** schedules, a project at most **100**.
- Each run calls the function with `POST`; the JSON body is `payload`, the header
  `x-bf-trigger: cron` is set, and the call runs as the service role: the request carries the
  project's service key in `apikey` and `Authorization`. A function in `key` or `user` mode
  therefore accepts it; check `x-bf-trigger` if a function must tell a schedule from a caller.
- A run is **skipped** while the previous run of the same schedule is still active.
- A paused project is not woken by a schedule.
- Runs appear in the invocations list with `trigger: "cron"` and count toward the monthly quota
  and the limits above.
- `payload` is at most **64 KiB** of JSON.
- Deleting a function deletes its schedules.

**Run now** starts one run at once with the schedule's payload, recorded with trigger `cron`. It
is tried once: a failure sets `lastError` but is not retried, sends no failed-schedule alert and
leaves the regular timetable as it was. It answers 409 `SCHEDULE_RUNNING` while the previous run
of that schedule is still going. It needs
`functions:write` and `secrets:write`, because it runs code with the service key.

Errors are 400 `INVALID_CRON`, `INVALID_TIMEZONE`, `INVALID_RETRIES`, `SCHEDULE_INTERVAL_TOO_SHORT`,
`TOO_MANY_SCHEDULES` and `PAYLOAD_TOO_LARGE`, and 409 `SCHEDULE_RUNNING`.

## Event triggers

> **Not switched on yet.** Event triggers and asynchronous calls need the server switch
> `EDGE_FUNCTION_TRIGGERS_ENABLED` on top of everything Functions needs. While it is off the
> routes below answer 404 and `Prefer: respond-async` is ignored (the call runs synchronously).

A trigger runs a function when something happens in the project. There are three sources:

| `source` | Events | Event type the function sees | `data` |
|---|---|---|---|
| `database` | `insert`, `update`, `delete` on one table | `db.insert`, `db.update`, `db.delete` | `{ schema, table, op, key }` |
| `storage` | `object.created`, `object.deleted` in one bucket or all | `storage.object.created`, `storage.object.deleted` | `{ bucket, name, size?, contentType? }` |
| `auth` | `user.created`, `user.signed_in`, `user.deleted` | `auth.user.created`, `auth.user.signed_in`, `auth.user.deleted` | `{ userId }` |

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:projectId/functions/:slug/triggers` | list |
| POST | `/api/projects/:projectId/functions/:slug/triggers` | create (201) |
| PATCH | `/api/projects/:projectId/functions/:slug/triggers/:id` | change `events`, `enabled`, `maxAttempts` |
| DELETE | `/api/projects/:projectId/functions/:slug/triggers/:id` | remove |
| GET | `/api/projects/:projectId/functions/:slug/events` | `?status=pending\|running\|delivered\|dead` (`failed` = `dead`), `?trigger`, `?limit` (1 to 200, default 50), `?before` (ISO time); newest first |
| GET | `/api/projects/:projectId/functions/:slug/events/:id` | one event |
| POST | `/api/projects/:projectId/functions/:slug/events/:id/retry` | run a delivered or dead event again → `{ retried }` |
| POST | `/api/projects/:projectId/functions/:slug/events/retry-dead` | run every dead event of the function again (500 at a time) → `{ retried }` |

Reading needs `functions:read`; creating needs `functions:write` and `secrets:write` (the function
runs with the service key); changing, removing and "run again" need `functions:write`.

The body of create is `{ source, events?, schema?, table?, bucket?, maxAttempts?, enabled? }`:
`events` defaults to every event of the source; `schema` defaults to `public`; `table` is required
for `database`; `bucket` is optional for `storage` (all buckets without it); `maxAttempts` is 1 to
10 (default 5). A trigger reads back as
`{ id, source, events, schema, table, bucket, keyColumns, enabled, state, stateReason, maxAttempts, installedAt, lastEventAt, createdAt, updatedAt, circuit: { open, until } }`;
`state` is `active`, `paused` (switched off, or paused by the platform), `pending` or `error`
(`stateReason` says why).

**Database triggers.** Creating one installs a small row trigger on the table in the project
database: a schema `bf_hooks` with an outbox table and one trigger function, owned by the
project's own role, `SECURITY DEFINER` with a fixed `search_path`, and not executable by the API
roles. The trigger writes only the event kind and the row's primary key into the outbox, in the
writer's transaction, so a rolled-back write sends nothing and a write is never blocked by
delivery. The platform moves outbox rows out about once a second and deletes them. Removing
the last trigger removes the schema. Other tables are never touched.

- The table must have a **primary key**; `key` holds its columns (`{ "id": 42 }`). Read the row
  itself with the service key if the function needs more. Tables in platform schemas (`auth`,
  `storage`, `bf_hooks`, `pg_*` and similar) cannot have triggers.
- One trigger per function and table (or bucket, or auth); change its `events` instead
  (409 `TRIGGER_EXISTS`).
- While a trigger is switched off its rows are not captured. When a project's outbox holds more
  than 100,000 rows waiting, its database triggers pause and resume below 50,000.
- Errors: 400 `INVALID_SOURCE`, `INVALID_EVENTS`, `INVALID_MAX_ATTEMPTS`, `INVALID_BUCKET`,
  `RESERVED_SCHEMA`, `TABLE_NOT_FOUND`, `NOT_A_TABLE`, `PRIMARY_KEY_REQUIRED`, `PERMISSION_DENIED`,
  `TOO_MANY_TRIGGERS`; 409 `TRIGGER_EXISTS`, `TABLE_BUSY` (the table was locked for 3 s; try again),
  `EVENT_NOT_FINISHED` (run again on a waiting event); 503 `DATABASE_UNREACHABLE` (the project
  database cannot be reached; nothing changed).

**Storage triggers** fire for uploads and deletes made through the platform's storage routes
(dashboard, SDK, storage API). Uploads and deletes made directly over the S3 protocol, and moves
and copies, do not send events. **Auth triggers**: `user.created` fires for users created through
sign-up, the admin API and anonymous sign-in; `user.signed_in` for each password and social
sign-in (a second factor counts as another sign-in; a token refresh does not);
`user.deleted` when a user is deleted.

### Delivery

Each event is delivered at least once: a `POST` to the function as the service role (the
project's service key in `apikey` and `Authorization`, like a schedule) with this JSON body:

```json
{ "id": "…", "type": "db.insert", "project": "…", "trigger": "…", "attempt": 1,
  "createdAt": "2026-12-17T10:00:00.000Z", "data": { "schema": "public", "table": "orders", "op": "insert", "key": { "id": 42 } } }
```

and these headers: `x-bf-trigger: event`, `x-bf-event-id`, `x-bf-event-type`, `x-bf-event-attempt`,
`x-bf-event-project`, `x-bf-event-table` (database events, `schema.table`) and
`x-bf-event-signature: t=<unix seconds>,v1=<hex>` where `v1` is HMAC-SHA256 of `"<t>.<raw body>"`
keyed with the project's service role key. A caller can never send these headers to a function
(every inbound `x-bf-*` header is dropped), but check the signature when the function also takes
calls from elsewhere:

```ts
const enc = new TextEncoder();
async function verify(req: Request, raw: string, key: string): Promise<boolean> {
  const parts = Object.fromEntries((req.headers.get('x-bf-event-signature') ?? '').split(',').map((p) => p.split('=', 2)));
  if (!parts.t || !parts.v1 || Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = new Uint8Array(parts.v1.match(/../g)!.map((h: string) => parseInt(h, 16)));
  return crypto.subtle.verify('HMAC', k, sig, enc.encode(`${parts.t}.${raw}`));
}
// in fetch(req, env): const raw = await req.text(); if (!(await verify(req, raw, env.BASEFYIO_SERVICE_ROLE_KEY))) return new Response('', { status: 401 });
```

- A 2xx or 3xx answer delivers the event. A 5xx, 408 or 429, a timeout or a crash is retried
  after 10 s, 20 s, 40 s and so on (at most 1 hour, ±20%), up to `maxAttempts` attempts in all;
  any other 4xx, or a function that cannot run (switched off, no active version, quota used up),
  ends the event as `dead` at once. Dead events stay listed for **14 days** and can be run
  again; delivered events are kept **3 days**.
- Delivery is at least once and in no particular order: use `x-bf-event-id` to drop a repeat.
  An event is claimed with a 180 s lease, so an API restart during a delivery leads to one more
  delivery of that event, never to a lost one.
- Fairness: at most 2 deliveries of one project run at once on an API process. A function that
  fails 10 times in a row is paused for 60 s, then longer (doubling, at most 30 minutes);
  `circuit.open` shows it, and its events wait meanwhile.
- Every delivery is an invocation (`trigger: "event"`) and counts toward the monthly quota and
  the limits above.

Limits per project: **5 triggers on Free, 50 on paid plans**, at most **10 per function**; at
most **300 events a minute on Free, 3,000 on paid plans** and **10,000 / 100,000 events
waiting**. Storage and auth events past these limits are dropped; database rows wait in the
project's outbox until there is room again. Deleting a function deletes its triggers and their database hooks.

## Asynchronous calls

Send `Prefer: respond-async` with a call to run it in the background:

```bash
curl -i https://api.basefyio.com/api/functions/v1/report -X POST \
  -H "apikey: $ANON_KEY" -H "Prefer: respond-async" -d '{"month":"2026-11"}'
# HTTP/1.1 202 Accepted
# Location: /api/functions/v1/_invocations/6f1c…
# Preference-Applied: respond-async
# {"id":"6f1c…","status":"queued","statusUrl":"/api/functions/v1/_invocations/6f1c…"}
```

The call is checked like a synchronous one (key, access mode, rate and quota) and then queued; it
runs with the same method, path, query and body, and `x-bf-trigger: async`, and is retried like
an event (5 attempts). The body may be at most **256 KiB** (413 `payload_too_large`). A queued call
is stored until it runs (up to 14 days when it ends as failed), so only these request headers are
kept: `content-type`, `content-encoding`, `accept`, `accept-language`, `traceparent`,
`tracestate`, `x-request-id` and `user-agent`, plus the caller's address as `x-bf-client-ip`.
Custom headers are not stored: put what the function needs in the body. The key is kept as its
role only (the current key of that role is sent), a user token encrypted and only until the call
ends; cookies are never kept.

`GET /api/functions/v1/_invocations/:id` with the same key returns
`{ id, status, attempts, maxAttempts, lastHttpStatus, lastError, createdAt, updatedAt, nextAttemptAt, deliveredAt }`,
`status` one of `queued`, `running`, `retrying`, `succeeded`, `failed`. The function's response
is not stored. An unknown id, or an id of another project, answers 404 `invocation_not_found`.

## Errors on the control plane

Beyond the envelope in [errors.md](./errors.md):

| HTTP | `code` | When |
|---|---|---|
| 404 | — | Functions is switched off on the server |
| 403 | `FUNCTIONS_NOT_ENABLED` | the project does not have Functions enabled |
| 403 | `FUNCTIONS_PLAN_REQUIRED` | the team's plan does not include Functions |
| 403 | — | not a member of the team, or a role without the credentials permission on a changing route |
| 409 | `DEPLOY_IN_PROGRESS` | another deploy of the project is running |
| 429 | `DEPLOY_RATE_LIMITED` | more than 60 deploys in an hour |
| 413 / 415 / 400 | `ARCHIVE_*`, `FUNCTIONS_STORAGE_QUOTA` | the upload was refused, see [Archive rules](#archive-rules) |
| 503 | `FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE` | the server cannot encrypt secrets |
| 403 | `FUNCTIONS_PLAN_LIMIT` | the plan's number of functions per project is reached |
| 400 | `INVALID_CRON`, `INVALID_TIMEZONE`, `INVALID_RETRIES`, `SCHEDULE_INTERVAL_TOO_SHORT`, `TOO_MANY_SCHEDULES`, `PAYLOAD_TOO_LARGE` | a schedule was refused, see [Schedules](#schedules) |
| 409 | `SCHEDULE_RUNNING` | Run now while the previous run of that schedule is still going |
| 400 | `INVALID_EMAIL`, `INVALID_WEBHOOK_URL`, `INVALID_THRESHOLD`, `NO_WEBHOOK` | an alert setting was refused, see [Alerts](#alerts) |
| 429 | `TOO_MANY_TESTS` | more than 10 test alerts in an hour |
| 400 | `INVALID_RANGE` | metrics `range` is not `1h`, `24h`, `7d` or `14d` |

Source: `apps/platform-api/src/modules/edge-functions/` (controllers, `function-limits.ts`,
`function-archive.ts`, `function-egress.ts`, `deploy-guard.ts`, `function-triggers*.ts`, `function-events.service.ts`),
`apps/fn-runtime/`.
