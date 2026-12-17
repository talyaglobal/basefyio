# Functions acceptance suite (v1)

One command that proves, through the real HTTP API, that Functions does what the reference page says. It deploys the
scenario functions in `scenarios/` and the customer templates in `templates/`, calls them through `/functions/v1`, and
prints a red/green table. The templates are what the dashboard picker, the website docs and `basefyio functions new
--template` hand out, and the `templates` suite deploys and calls every one of them (T0-T11), so no sample ships unrun.

No dependencies (Node 22+). No secrets in the repo: credentials come from the environment.

## Run

```bash
export ACC_EMAIL=...  ACC_PASSWORD=...        # a dashboard login (E2E_EMAIL / E2E_PASSWORD work too), or
export ACC_TOKEN=bf_pat_...                   # an API token with functions:read/write and secrets:read/write
export ACC_PROJECT=e2e-nav-v2                 # project name or id (default e2e-nav-v2); Functions must be enabled on it
# optional: ACC_API_URL (default https://api.basefyio.com/api), ACC_SERVICE_KEY, ACC_USER_TOKEN, ACC_OTHER_ANON_KEY

npm run test:safe      # no heavy or destructive cases; this is the form to point at production
npm test               # everything, including the limit hits (memory/CPU/wall clock), 10 MB bodies and the 10 s stream cut
npm run test:ci        # safe + JSON in results/latest.json + exit code 1 on any red
npm run latency        # warm and cold-start percentiles, deploy duration (about 60 calls, 8 deploys)
npm run packages       # 30-package compatibility list (about 30 deploys; run it alone, deploys are limited to 60 per hour)
npm run load           # small, production-safe load form (at most 30 calls); heavy forms: staging only, see load.mjs
npm run drill -- crash # failure drills; cluster drills are staging only, see drill.mjs
```

Results: `results/latest.md` (table), `--json <file>`. Exit code 1 with `--fail-on-red`.

## Targets

| Target | How |
|---|---|
| T1 compose in CI | `ACC_API_URL=http://localhost:4000/api npm run test:ci` against a stack with `EDGE_FUNCTIONS_ENABLED` and a project switched on |
| T2 cluster test install | same, with the staging API URL; heavy runs and cluster drills belong here ("run on staging / after node 2") |
| T3 production, internal project | `npm run test:safe` with the E2E account; never `load.mjs` beyond its 30-call cap |

## Things to know

- The plan allows 3 functions per project and the project may already hold others (the canary `hello`). The runner reads the
  limit from the usage route, never touches functions it did not create (all are named `acc-*`), and evicts the least recently
  used `acc-*` function when full. Leftovers of an aborted run are removed at the start.
- Deploys are limited to 60 per hour per project; a safe run uses about 25 (eviction redeploys included).
- Cases that cannot run without something the suite does not have are reported as skipped with the reason: a second
  project's key (`ACC_OTHER_ANON_KEY`), an end-user token (`ACC_USER_TOKEN`, anonymous sign-in is off in the fixture project),
  a service key (`ACC_SERVICE_KEY`), real device / store / mail credentials (M3, M4, M10, M11 prove the signing, the
  request shape and the egress path with throw-away keys, and say "unproven" for the real delivery).
- A red row is a defect in the stage that owns the row, never a reason to loosen the test. Known reds are listed in
  `.claude/notes/functions-acceptance-results.md` with the owning stage.

## Layout

```
run.mjs            runner and results table
latency.mjs        6.3 latency harness (warm percentiles, gateway-only baseline, cold start, deploy time)
load.mjs           6.4 load / burst / soak (small form on production, heavy on staging)
drill.mjs          6.4 failure drills
packages.mjs       package compatibility list
lib/               tar writer, API client, assertions
suites/            conformance, auth (24 cases + 3 bare-path rows), deploy + archive attacks, secrets, limits, streaming, egress,
                   schedules, M1-M11, stage15 (per-function CORS, per-address limit, work after the response),
                   events (Stage 16: row triggers, M12, retries, dead events and run again, async calls; skipped while
                   EDGE_FUNCTION_TRIGGERS_ENABLED is off; creates and drops public.acc_events)
                   egress-ports (Stage 17 host:port grants; ACC_TCP_TARGET, default portquiz.net), db (Stage 17 database
                   path; heavy, it creates the project's function role); both skip where the server does not offer them
scenarios/         the functions: echo, webhook-signature, push-fcm, push-apns, stream, oauth-callback, image-thumbnail,
                   receipt, mail-api, account, cron-cleanup, egress, limits, ping, form-fn, form-serve, events, net-tcp, db-path
templates/         the customer templates (<id>/index.ts + templates.json); suites/templates.mjs runs them
templates.mjs      --write regenerates the dashboard, website and CLI copies; --check fails when they differ
```

The templates suite sets its provider secrets (throw-away keys made at run time, public echo endpoints as stand-ins)
before the first deploy and removes them at the end; it skips itself when the project already holds one of those names.
