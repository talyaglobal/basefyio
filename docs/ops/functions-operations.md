# Functions operations

How the Functions system components are rolled, watched and cleaned up on the Kubernetes install
(`deploy/k8s/functions`). Functions run in two namespaces: the system namespace (`fn-router` and `fn-egress`,
two replicas each) and the sandbox namespace (one gVisor pod per project, one short-lived pod per build).

## Rolling the router, the egress proxy and the runtime

`scripts/ops/functions-roll.sh` is the only supported way to change the images of a running install. It is the
Functions counterpart of `scripts/ops/rolling-up.sh` (docs/ops/zero-downtime-deploys.md):

```sh
scripts/ops/functions-roll.sh --kubeconfig <file> \
  --router-digest sha256:<64 hex> --egress-digest sha256:<64 hex> \
  [--runtime-digest sha256:<64 hex>] [--namespace basefyio-fn-system] [--probe-log <file>] [--dry-run]
```

1. Refuses to start without an explicit kubeconfig file and both digests. The ambient `KUBECONFIG` and the current
   context are never used, an image by tag is refused, and only `basefyio-fn-*` (or `fn-system`) system namespaces
   are accepted.
2. Starts `scripts/ops/deploy-probe.sh` (sign-in page, dashboard, API health and the website's version route every few seconds, its home page every 15 s) and waits a few
   seconds for a baseline.
3. Rolls `fn-egress`, then `fn-router` (`kubectl set image` by digest, then `kubectl rollout status`). Both run two
   replicas with the default rolling update, which keeps both old pods until a new one is ready. With
   `--runtime-digest` the router's `FN_K8S_IMAGE` changes in the same rollout (pause, set image, set env, resume).
   Sandboxes of the old runtime image are recycled by the router once quiet, never under a call.
4. A rollout that does not finish within `FN_ROLL_TIMEOUT` (default `300s`) is undone (`kubectl rollout undo`) and
   the script exits 1; the router is not touched when the egress proxy failed.
5. Reports the probe log. Any answer that is not 2xx/3xx makes the exit code 2: an incident to explain (99.99%
   floor). The last lines show the images both Deployments run.

`--dry-run` prints every command and changes nothing. fn-router and fn-egress are the same image
(`apps/fn-router`); the two digests are separate so one can be rolled back alone. Build the images with
`gh workflow run build-app-images.yml -f ref=<ref> -f images=fn-runtime,fn-router`, then pin the same digests in
`deploy/k8s/functions/{kustomization,router}.yaml` so the next render matches what runs. API, router and runtime
images that change the wire between them ship together: roll the router first only when the change is backward
compatible with the API that is live.

## Canary probe

`FunctionsProbeService` (platform-api, scheduler leader only) calls one function of an internal project every
5 minutes through the public path (`/api/p/<project>/functions/v1/<name>`: ingress, API gateway, router, sandbox).
Two failing runs in a row raise the critical console alert `functions_probe_failed`; the next passing run clears
it. Configure it with `FUNCTIONS_PROBE_PROJECT_ID`, `FUNCTIONS_PROBE_FUNCTION`, `FUNCTIONS_PROBE_KEY` and optionally
`FUNCTIONS_PROBE_URL` (docs/reference/configuration.md). Unset, or with any Functions switch closed for that
project, it does nothing. The key is sent only as the `apikey` header and never appears in logs, alerts or metrics.

## Metrics

No series carries a project, function or team id. The API (`GET /api/metrics`, per replica):

| Series | Labels | Meaning |
|---|---|---|
| `basefyio_functions_calls_total` | `trigger` (http, cron), `status` (ok, error, timeout, crashed, rejected) | Calls through the gateway. |
| `basefyio_functions_call_duration_seconds` | same | Histogram of call duration at the gateway, relay included. |
| `basefyio_functions_relay_errors_total` | `code` | Relay answers by machine code (unknown codes are `other`). |
| `basefyio_functions_capacity_refusals_total` | `status` (429, 503), `code` | Calls refused for lack of room (gateway pool, team sandboxes, runtime); a monthly quota is not counted here. |
| `basefyio_functions_cold_starts_total` | `trigger` | Calls the runtime answered after loading the function. |
| `basefyio_functions_probe_ok`, `basefyio_functions_probe_duration_seconds` | none | Last canary run (scheduler leader only). |

The router (`GET /metrics` on port 8080 of each replica, bearer `FN_METRICS_TOKEN`; without that token the route answers 404, as sandbox pods can reach this port for log ingest):

| Series | Labels | Meaning |
|---|---|---|
| `basefyio_fn_router_calls_total` | `status_class` | Invocations relayed. |
| `basefyio_fn_router_call_duration_seconds` | `status_class` | Histogram, sandbox start included. |
| `basefyio_fn_router_cold_starts_total` | none | Invocations answered after a load. |
| `basefyio_fn_router_relay_errors_total` | `code` | The router's own relay answers. |
| `basefyio_fn_router_capacity_refusals_total` | `status` | Sandboxes or builds refused for lack of room (429 team share, 503 platform full). |
| `basefyio_fn_router_pods` | `role` (sandbox, build) | Pods in the sandbox namespace at the last sweep (cluster-wide; every replica reports the same value, use `max`). |

The router's NetworkPolicy admits the API and the sandbox pods only; a scraper needs its own ingress rule to port 8080.

## Clean-up of deleted projects and teams

- Project delete (the hourly trash purge): `EdgeFunctionsCleanupService` unloads the project's sandbox and build pods
  at the router, then removes artefacts, then rows. An unreachable router does not hold up the delete.
- Team delete: the soft-deleted projects the team delete purges get the same clean-up first, best effort.
- Orphan sweep (hourly, scheduler leader, only while `EDGE_FUNCTIONS_ENABLED` is on): Functions rows whose project
  row no longer exists are cleaned, and pods the router holds for a missing, deleted or switched-off project are
  unloaded (at most 50 projects per run).
- The router itself reaps idle sandboxes (`FN_K8S_IDLE_MS`, 10 minutes), stale build pods (15 minutes), pods of an
  older image once quiet, and sandboxes older than `FN_K8S_SANDBOX_MAX_AGE_MS` (24 hours) once quiet.
