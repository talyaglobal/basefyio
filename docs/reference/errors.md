# Error reference

Every error the API returns is JSON with the same three fields, produced by one global filter
(`apps/platform-api/src/common/filters/all-exceptions.filter.ts`):

```json
{
  "statusCode": 401,
  "message": "Missing apikey",
  "timestamp": "2026-10-20T12:00:00.000Z"
}
```

`message` is a string, or an **array of strings** when the request body failed validation.
Some handlers attach a stable, machine-readable `code` next to the message
(for example `"code": "invalid_code"` on a wrong second-factor code, or an MFA challenge
that expired); when present, branch on `code` rather than on the English text.
Routes of the dashboard (`/api/projects/…`, `/api/teams/…`, `/api/billing/…` and so on) add an upper-case `code` to
most refusals, and `details` with the variable parts of the sentence:
`{"statusCode":404,"message":"Table \"orders\" not found","code":"TABLE_NOT_FOUND","details":{"table":"orders"}}`.
The message stays English and does not change with the code. The project's REST API (`/api/rest/v1` with an API key) and
the Supabase-compatible APIs do not send these codes.
Unexpected failures (anything that is not a deliberate HTTP exception) are logged on the
server and reported as `500` with the message `Internal server error` and nothing else — the
API never leaks a stack trace or a database error it did not choose to surface.

## Status codes

| Status | Meaning | Typical messages |
|---|---|---|
| 400 | the request is malformed or refused by a rule | validation (below); `Invalid table name`; `Invalid function name`; `Invalid ${what}: "…"` from the PostgREST parser; `Empty body`; `No columns provided` (an upsert, or an array mixing `{}` with filled rows); `Expiry must be between 60 and 604800 seconds`; `Bucket name must be 1-63 characters: …`; `Bucket name "<name>" is too long for this project: …`; a refused SQL pattern; `Password must be at least N characters`; `Invalid or expired verification code` |
| 401 | no usable credential | `Missing apikey`; `Invalid API key`; `The service key must be sent in the apikey header, not the query string`; `Invalid or expired access token`; `Invalid email or password`; `Invalid or expired refresh token`; `Invalid or expired API token`; `Unauthorized` (dashboard session missing or expired) |
| 403 | the credential is valid but not allowed here | `This route requires the service key and must be called from your server, never from a browser. The anon key is public and cannot be used here.`; `This route requires a signed-in user. Send the end user's access token as a Bearer token alongside the anon key, or call it with the service key from your server.`; `This API key does not belong to the requested project`; `API token is missing required scope(s): …`; `API tokens are not accepted on this route; it needs a dashboard session.`; `This API token is limited to another team.`; `Function "<fn>" is SECURITY DEFINER …`; `Not a member of this team`; `Self-signup is disabled for this project`; `Invite requires service_role key`; `Missing Authorization header` (a route that needs the end user's token) |
| 404 | the named thing does not exist for this caller | `Project not found`; `Bucket "<name>" not found`; `Object "<key>" not found`; `Document "<id>" not found`; `Flow not found`; `User not found` |
| 409 | conflict with existing state | `Email already registered`; `Email already in use`; `Bucket "<name>" already exists`; `User already exists in this project` |
| 413 | body too large | JSON bodies above 10 MB (`code` `payload_too_large`); uploads above the storage limit are reported as 400 by the file validator |
| 429 | rate limit | 300 requests per minute per IP on non-data routes (`ThrottlerException: Too Many Requests`) |
| 500 | unexpected | `Internal server error` |
| 503 | `database_unavailable`: the database cannot be reached, or the connection was lost during the request | `The database cannot be reached right now. Please try again shortly.` A read carries `Retry-After`. A write does not: it may have been saved, so check before you send it again |
| 503 | a dependency is down or a module is off | `Data Engine is temporarily unavailable …`; `Codefyio adapter is not configured` |

## Malformed JSON

A body sent as `Content-Type: application/json` that is not valid JSON is answered before
any route runs: `400`, `{"statusCode":400,"message":"Request body is not valid JSON","code":"invalid_json"}`.
Every error response, this one included, carries the CORS headers, so a browser sees the
status and the body instead of a network error.

## Dashboard session

The dashboard never ends a session on its own. On a `401` it refreshes the session silently and
sends the request once more, with the same 65-second bound as the first try; only a refresh the
server rejects (`400`/`401`) signs the user out. A `5xx`, a timeout or a network failure keeps
the session and shows the error with a retry. The account profile (`GET /api/auth/profile`)
answers within about four seconds even when the identity server is slow (the sign-in method
fields then fall back to `local`), and the dashboard retries a failed profile load in the
background instead of waiting on it.

## Validation errors

Request bodies are validated with a whitelist (`ValidationPipe({ whitelist, forbidNonWhitelisted })`
in `main.ts`). Two consequences:

- A property the route does not declare is an error, not ignored:
  `"message": ["property foo should not exist"]`.
- Type and range rules produce one message per failing rule:
  `"message": ["projectId must be a UUID", "limit must not be greater than 1000"]`.
- `details.fields` holds the same rules as data, in the same order, so a form can mark the field:
  `"details": {"fields": [{"field": "projectId", "code": "FIELD_NOT_UUID"}, {"field": "limit", "code": "FIELD_TOO_BIG", "params": {"max": 1000}}]}`.
  A rule with a text of its own may have no `code`.

Routes whose body is typed inline (for example `{ email, password }` on sign-in) are not
validated this way; they fail inside the handler with a 400 or 401 of their own.

## Key and tier errors

These come from the key guard (`common/guards/api-key.guard.ts`) and are the ones to look at
first when a call "should work":

| You sent | On a route that is | Result |
|---|---|---|
| anon key | `service` | 403 "This route requires the service key …" |
| anon key, no Bearer | `anon + user` | 403 "This route requires a signed-in user …" |
| anon key + Bearer that is not a valid token of this project's realm | anything | 401 "Invalid or expired access token" (the guard never silently downgrades a bad token to anon) |
| anon key + Bearer equal to the key itself | anything | treated as anon (many clients mirror the key into `Authorization`) |
| service key in `?apikey=` | anything | 401 "The service key must be sent in the apikey header, not the query string" |
| a key of project A | a route naming project B in the path, body or query | 403 "This API key does not belong to the requested project" |

Two environment switches relax the last two rules to *log-only* for an operator who knows
they depend on the old behaviour: `ANON_WRITE_BINDING=log` and
`SERVICE_KEY_PROJECT_BINDING=log` (see [configuration.md](./configuration.md)). The default
refuses.

## Row-level security "errors"

A statement blocked by a policy is not an error: a `SELECT` returns fewer rows (often none),
and an `INSERT`/`UPDATE`/`DELETE` reports `count: 0` or fails with Postgres
`new row violates row-level security policy` (Postgres code `42501`, surfaced as 403 for a signed-in user and 401 for the anon key, with that message). A table
that is readable to the anon key is a table without `ENABLE ROW LEVEL SECURITY` — see
[../concepts/security-model.md](../concepts/security-model.md).

## Realtime stream

The SSE route (`GET /api/realtime/v1/stream`) answers 401 before the stream opens for a
missing or invalid key and for the service key in the URL; once open, errors are delivered as
connection closes, and the SDK reconnects with exponential backoff.

Source: `apps/platform-api/src/common/filters/all-exceptions.filter.ts`, `main.ts`,
`common/guards/api-key.guard.ts`, `modules/api-tokens/scopes.guard.ts`, `app.module.ts`
(throttler), and the message strings in each module's service.

## Admission errors

| HTTP | `code` | Meaning | What to do |
|---|---|---|---|
| 429 | `rate_limited` | The project used its plan's request rate (token bucket). `RateLimit-*` headers say how much is left and when it refills. | Retry after `Retry-After` seconds with jitter; raise the plan or spread the load. |
| 429 | `rate_limited` | One client address exceeded its per-project budget on the data API or the auth routes (only where the operator turned `PROJECT_RATE_LIMIT` on; see configuration.md). Sign-ups and sign-in attempts have small budgets of their own. | Wait `Retry-After` seconds. For bulk work from your own server use the service key, which is not counted. |
| 503 | `overloaded` | The API process is at its concurrency limit and the wait line is full, or the instance is restarting. | Retry after `Retry-After` (1 s) with jitter; idempotent requests only. |

**Two header families.** Responses can carry two kinds of rate headers, and they count different things (#453):

- `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (and `Retry-After` on a refusal) come from the
  project limiters: the plan's request rate for the project as a whole, and, where the operator turned
  `PROJECT_RATE_LIMIT` on, the per-address budget of one project (for example 120 requests per 60 s on the
  auth routes, with smaller budgets for sign-ups and sign-in attempts).
- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` come from the platform-wide limiter on the
  dashboard API host: 300 requests per 60 seconds per client address, counted across all routes of that host.

`/auth/v1/health` is not counted against the per-address auth budget, so a monitor polling it does not use
up the sign-in budget of the same address.

A project that went to sleep after a quiet spell is not an error: its first keyed request wakes it
and is served.

A project a team member **deactivated** (Settings → Danger zone, or `POST /projects/:id/deactivate`)
is opened by the same requests, and the first one is answered: a keyed request (REST, RPC, auth,
storage, realtime, functions), a public file that exists, or a signed URL that is valid. It then
counts toward the plan's project limit again. An unknown key, a missing file, an expired signature,
a schedule, an S3 key, a database connection and a dashboard session do not open it.

It stays closed, and the request answers `423` with
`{ "code": "project_deactivated", "message": "…", "details": { "reason": "…" } }`, when:

| `details.reason` | Why | What opens it |
|---|---|---|
| `plan_limit` | every project slot of the plan is in use | a free slot (deactivate or delete another project, upgrade), then the next request |
| `downgrade_scheduled` | the organization moves to a smaller plan at the end of its paid period | **Activate** in the dashboard (`POST /projects/:id/reactivate`), or undoing the move and then the next request |
| `organization_suspended` | the organization is suspended (`accountStatus` is not `ACTIVE`) | lifting the suspension, then the next request |
| `sign_in_missing` | the project's sign-in realm is gone | **Activate** in the dashboard (`POST /projects/:id/reactivate`), which builds a new one with new keys |

A refusal is remembered for 30 seconds per project and API process, so steady refused traffic does
not repeat the check. While a request is still opening the project, waiting requests
get `503` with `code: "project_activating"` and `Retry-After: 5` after 5 seconds.

`GET /auth/v1/authorize` (OAuth sign-in start) opens the project when it carries the anon key; with
only the project in the path it answers `423`. An open realtime stream receives an `event: closed`
frame (`{ "reason": "project_deactivated" }`) when the project is deactivated and ends within about 30
seconds; a client that reconnects with its key opens the project again. S3 access keys lose their
bucket access within about 10 minutes (deny-only policy) and get it back within about 10 minutes of
activation. The dashboard keeps working while the project is closed. A project in the legacy status
`DEACTIVATED` is not opened by a request; a team member activates it.

## End-user authentication errors

| HTTP | `code` | Meaning | What to do |
|---|---|---|---|
| 429 | `too_many_attempts` | Too many failed sign-ins (brute-force protection locked the account; `Retry-After` holds the wait, 60 s by default, also for the right password), too many wrong one-time codes for one address, or too many verification mails. A sign-in challenge with too many wrong second-factor codes ends with `401` and the same code; more than 10 wrong codes in 15 minutes on `mfa/disable` or `mfa/recovery-codes` answer `403`. | Wait, then retry; the limits are under Authentication → Policies (see auth-api.md). |
| 400 | `weak_password` | `POST /api/rest/v1/auth/signup` refused the password because it breaks the project's password policy (minimum length, uppercase, lowercase, digit, special character, history); the message names the rule. The Supabase-compatible API answers `422` with the same code. | Ask for a stronger password. |

## Public website forms

The Enterprise inquiry form (`POST /api/enterprise/inquiries`, no session or key, JSON body)
answers `201` `{ "reference": "EQ-XXXXXX", "receivedAt": "<ISO time>" }` and these errors:

| HTTP | `code` | Meaning | What to do |
|---|---|---|---|
| 400 | `validation_failed` | One or more answers are missing, too long, not text, or not one of the listed options. `details` maps each field to a sentence for the form. | Fix the named fields and send again. |
| 400 | `captcha_required`, `captcha_failed`, `captcha_expired` | The human check (Cloudflare Turnstile, only while its keys are set) is missing or was refused. | Complete the check again and resend. |
| 429 | `rate_limited` | More than 5 requests from one client address in an hour, or more than 3 for one e-mail address in a day. `details.retryAfterSeconds` says how long to wait. | Wait and try again. |
| 502 | `inquiry_not_delivered` | The request could not be mailed to the sales inbox (`ENTERPRISE_NOTIFY_EMAILS`); nothing was kept. | Try again in a few minutes, or write to support@basefyio.com. |
| 503 | `captcha_unavailable` | The human check is misconfigured on our side. | Try again later. |

## Function relay errors

A call to `/api/functions/v1/<name>` that the platform (not the function) ends answers
`{ "code", "message" }` with the headers `x-bf-relay-error: true`, `x-relay-error: true` and
`sb-error-code`. Codes: `unauthorized` (401), `forbidden` and `functions_disabled` (403),
`function_not_found` (404), `payload_too_large` (413), `rate_limited` and `quota_exceeded` (429),
`function_crashed` (502), `runtime_unavailable` (503), `function_timeout` (504). Details and the
control-plane codes (`DEPLOY_IN_PROGRESS`, `ARCHIVE_*`, …) are in [functions-api.md](./functions-api.md).
