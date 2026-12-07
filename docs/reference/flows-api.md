# Flows API (`/api/projects/:projectId/flows`)

A flow is a named trigger plus an ordered list of actions, run on the platform's background
job queue. Flows can be started manually, on a cron schedule, or by an external webhook.
Each run is recorded with the result of every step.

## Authentication

Management routes require a service key (`apikey`) or a dashboard session. The anon key is
refused with 403. The public webhook ingress (`/api/webhooks/flows/:flowId`) uses per-flow
HMAC-SHA256 — no API key needed.

## Management routes

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/projects/:projectId/flows` | service | list flows |
| POST | `/api/projects/:projectId/flows` | service | create |
| GET | `/api/projects/:projectId/flows/:id` | service | one flow |
| PATCH | `/api/projects/:projectId/flows/:id` | service | replace the definition |
| DELETE | `/api/projects/:projectId/flows/:id` | service | delete → `{ deleted: true }` |
| POST | `/api/projects/:projectId/flows/:id/enable` | service | enable |
| POST | `/api/projects/:projectId/flows/:id/disable` | service | disable |
| POST | `/api/projects/:projectId/flows/:id/trigger` | service | run now — body `{ "input": … }` optional → `{ runId, status }` |
| POST | `/api/projects/:projectId/flows/:id/rotate-webhook-secret` | service | rotate the HMAC secret → `{ webhookSecret }` |
| GET | `/api/projects/:projectId/flows/:id/runs` | service | the last 50 runs, newest first |

## Webhook ingress

External systems (GitHub, Stripe, custom scripts) fire a webhook flow by calling:

```
POST /api/webhooks/flows/:flowId
x-basefyio-webhook-signature: t=<unix seconds>,v1=<HMAC-SHA256 hex over "<t>.<raw request body>">
Content-Type: application/json

{ ...your payload... }
```

No API key is required. Authentication is the per-flow HMAC secret.

**Verification (since #316).** The server recomputes `HMAC-SHA256(secret, "<t>." + raw body)` and
compares it in constant time with each `v1=` value (send several while rotating secrets; any match
counts). A request is refused with `401` when:

- `t` is more than **300 seconds** away from the server's clock, in either direction (the
  tolerance window; an operator can set `FLOW_WEBHOOK_TOLERANCE_SECONDS` between 30 and 3600). A
  captured request therefore stops working after five minutes;
- the same signed request (same flow, same `v1`) was already accepted inside the window: the
  replay is refused (`Webhook request already received (replay)`). Send a fresh `t` for a retry;
- the header is malformed, or no `v1` matches.

Keep your clock in sync (NTP); the window allows for small skew.

**Signing example (Node.js):**

```js
const crypto = require('crypto');
const t = Math.floor(Date.now() / 1000);
const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET)
  .update(`${t}.`)
  .update(rawBody) // the exact bytes you send
  .digest('hex');
// header: x-basefyio-webhook-signature: t=${t},v1=${v1}
```

**Deprecated: `x-basefyio-signature`.** The older header,
`x-basefyio-signature: sha256=<HMAC-SHA256 hex over the raw body>`, signs only the body, so a
captured request can be replayed. It is still accepted during a deprecation period; answers to it
carry `Deprecation: true` and a `Warning` header. When both headers are sent, only
`x-basefyio-webhook-signature` is checked. Move senders to the new header.

The secret is returned once when the flow is created (`webhookSecret` in the response body).
Rotate it at any time with `POST .../rotate-webhook-secret`. The response body is forwarded
as `input` to the flow run.

## Definition

```json
{
  "name": "Notify on signup",
  "trigger": { "type": "webhook" },
  "actions": [
    { "type": "log", "message": "new signup" },
    { "type": "http.request", "method": "POST", "url": "https://hooks.example.com/signup",
      "headers": { "Content-Type": "application/json" }, "body": { "source": "basefyio" },
      "continueOnError": false }
  ],
  "enabled": true
}
```

| Field | Rules |
|---|---|
| `name` | required |
| `trigger.type` | `manual`, `webhook` or `schedule` |
| `trigger.cron` | required when `type` is `schedule`; standard 5-field cron |
| `actions` | at least one; each `type` is `log` (`message`), `http.request` (`method`, `url`, `headers?`, `body?`) or `sql.read` (`query`) |
| `continueOnError` | per action; otherwise a failing action stops the run |

A webhook flow is assigned a random 32-byte HMAC secret on creation.
The secret is returned once in the create response (`webhookSecret`); subsequent reads return
`webhookSecretConfigured: true` without exposing the value.
Header values whose key matches `Authorization`, `X-Api-Key` or similar sensitive patterns
are masked as `***` in read responses.

A `sql.read` action ("Run SQL (read-only)" in the dashboard) runs one `SELECT`, `WITH`, `VALUES`,
`TABLE` or `EXPLAIN` statement on the project's own database, through the SQL editor's guard, inside a
`READ ONLY` transaction that is rolled back; the query is checked when the flow is saved and again
when it runs. The step result is the row count and the first rows (at most 100 are fetched). It
never writes: there is no write action.

An `http.request` URL is checked when it runs: loopback, private and link-local addresses and
the platform's own container names are refused, so a flow cannot be used to reach internal
services. A flow that is disabled cannot be triggered (400 `Flow is disabled`).

A flow row: `{ id, projectId, name, enabled, trigger, actions, webhookSecretConfigured, createdAt, updatedAt }`.
A run records its status, the input it was given and one `{ type, ok, status?, detail? }` per action.

What a flow does not do (today, checked against `flows.service.ts`):

- **No templating.** Action fields (`message`, `url`, `headers`, `body`) are sent as written;
  `{{…}}` is not replaced. The run's `input` is stored and shown, never passed to the actions.
- **Retry.** A failing run (an action fails without `continueOnError`) is retried once from the
  first action, after about 3 s (BullMQ `attempts: 2`, exponential backoff 3000 ms); `attempt`
  on the run says which try it is. Not configurable per flow or per action.
- **HTTP.** `http.request` has a fixed 10 s timeout and follows no redirects (a 3xx counts as
  success, below 400). No retry or backoff setting per action.
- **Triggers / actions.** Only `manual`, `webhook`, `schedule`; only `log`, `http.request`.
  The dashboard's Run button sends no input; `POST …/flows/:id/trigger` with `{ "input": … }` does.

## Example

```bash
# Create a webhook flow
FLOW=$(curl -s $API/projects/$PROJECT_ID/flows -H "apikey: $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"gh-push","trigger":{"type":"webhook"},"actions":[{"type":"log","message":"push received"}]}')
FLOW_ID=$(echo $FLOW | jq -r .id)
SECRET=$(echo $FLOW | jq -r .webhookSecret)

# Fire from an external system
RAW_BODY='{"ref":"refs/heads/main"}'
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$RAW_BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $2}')
curl -s -X POST $API/webhooks/flows/$FLOW_ID \
  -H "x-basefyio-webhook-signature: t=$T,v1=$SIG" \
  -H "Content-Type: application/json" \
  -d "$RAW_BODY"

# Rotate the secret
curl -s -X POST $API/projects/$PROJECT_ID/flows/$FLOW_ID/rotate-webhook-secret \
  -H "apikey: $SERVICE_KEY"
```

## Errors

| Status | When |
|---|---|
| 400 | `name is required`; `trigger.type must be one of manual, webhook, schedule`; `at least one action is required`; `action.type must be one of log, http.request, sql.read`; `A sql.read action needs a query`; `A sql.read action runs one SELECT, WITH, VALUES, TABLE or EXPLAIN statement (found …)`; `Forbidden SQL operation: …`; `http.request action requires a url`; `Flow is disabled`; `Flow is not a webhook-triggered flow` |
| 401 | Missing or invalid signature; timestamp outside the tolerance window; a replay of an accepted request |
| 403 | anon key; not a member of the project's team |
| 404 | `Flow not found` |

Source: `apps/platform-api/src/modules/flows/flows.controller.ts`, `flow-webhook.controller.ts`,
`flows.service.ts`, `flow.types.ts`, `flow-url-guard.ts`, `flow-execute.processor.ts`;
Prisma models `Flow`, `FlowRun`.
