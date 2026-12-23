# Blue/green releases on Kubernetes

The hosted platform does not replace the running version in place. A release starts the new version
beside the live one, tests it through its own address, and then moves all traffic to it in one step.
The old version stays up for a rollback window; moving traffic back is the rollback.

The goal is the same as for [deploys without a gap](zero-downtime-deploys.md): no answer that a
customer sees may be a 4xx or 5xx because of a release.

## The model

Each stateless service (`api`, `ui`, `website`) runs as two Deployments, `<app>-blue` and
`<app>-green`. Both render from one template; a `color` label is added to the Deployment selector and
to the pod labels, and each color has its own image pin, so the two colors can run different commits.

| Service | Selects | Used by |
|---|---|---|
| `<app>` | `app: <app>, color: <live color>` | the Ingress, other services (live traffic) |
| `<app>-blue`, `<app>-green` | one color each | smoke tests before a switch (preview); no Ingress |
| `pgbouncer`, `pgbouncer-public` | `app: api` only (both colors) | customer database connections |

The HorizontalPodAutoscaler of each app targets only the live color's Deployment. The idle color is
scaled by the release script: to the live size before a switch, to one warm pod during the rollback
window, and to zero afterwards. It is never deleted.

## One release, per service (api first, then ui, then website)

1. **Pre-warm.** Set the idle color's image to the new commit and scale it to the live replica count
   (at least the HPA minimum, at most what the namespace CPU quota still admits). Wait until every pod
   is Ready. The API applies its database migrations when it starts, which is why the API goes first.
2. **Smoke test through the preview Service** (port-forward): `/api/health/ready`, a protected route
   answers 401, a real login and `/api/auth/me`, the pooler refuses non-TLS and completes a TLS
   handshake; for the dashboard `/login`, the admin host and one `_next/static` asset from the page;
   for the website the site, docs and status hosts. Red: the idle color goes back to zero, nothing
   was switched, the release stops.
3. **Switch.** One `kubectl patch` of the live Service's `spec.selector` (`color: <new>`), then the HPA
   target. The release waits until the Service's EndpointSlices hold exactly the new pods.
4. **Verify over HTTPS** for 30 seconds through the public entry, and check that the API reports the
   version the preview reported. Red: the selector is patched back at once (the old color is still at
   full size), the release stops.
5. **Shrink the old color** to one warm pod. A timer scales it to zero after the rollback window
   (30 minutes by default). A rollback inside the window is one selector patch; after it, the old color
   is first scaled up and waited for.

After all services, the full smoke test runs through the public entry; red switches every service
back. The cluster repository then gets a pull request that records, for each app, the image of each
color and the live color, so a later apply of the overlay cannot switch production back.

The script refuses a short commit SHA: images are tagged with the full 40-character SHA, and a short
one would wait for a build that will never appear.

## Why the switch shows no errors

- **No pod stops at the switch.** A rolling update makes old pods terminate while the proxy may still
  send them requests; a selector switch only changes which running, Ready pods the Service lists.
  Requests that the ingress controller sends to the old pods in the second before it picks up the new
  endpoints are answered by the old pods, which are healthy.
- **ingress-nginx balances to pod IPs from EndpointSlices** and updates its upstream list without a
  reload. Idle upstream keep-alive connections to the old pods expire after the upstream keep-alive
  timeout (60 s by default); the API keeps connections open 65 s, so the proxy, not the API, closes
  them, which avoids the race that shows as random 502s.
- **Draining happens much later**, when the old color goes to zero: readiness turns 503 at once, a
  `preStop` wait keeps the pod serving while it leaves the endpoints, in-flight requests finish, and
  realtime (SSE) streams receive a reconnect event before they close. The dashboard's stream client
  reconnects to a dropped stream, which now lands on the new color. Dashboard and website pods wait
  up to 40 s for their open connections to finish.
- **Database pooler sessions are drained, never cut.** The pooler Services select both colors, so there
  is always a pooler endpoint. Customer sessions pass through the `pg-gate` sidecar to PgBouncer. When an
  API pod stops, the gate stops accepting after 20 s and waits for its open sessions; PgBouncer keeps
  accepting for 30 s (longer than the gate), then waits for its clients to leave (PgBouncer 1.23+: SIGTERM
  is `SHUTDOWN WAIT_FOR_CLIENTS`) for up to 4 minutes, and finally closes the remaining sessions between
  transactions (SIGINT, `WAIT_FOR_SERVERS`). The pod's termination grace period is 330 s to allow this.
  Direct sessions (port 5432) also end when the grace period does.

## The migration worker

`migration-worker` runs the API image without a color: it has no Service and no customer traffic. The
release moves it to the new image after the API switch is verified, and a rollback of the API moves it back.

## Configuration changes

A changed ConfigMap or Secret reaches a pod only when the pod starts. Release the commit that is already
live again with `--force`: the idle color starts with the new configuration, is tested and takes over.
Never restart the live color's Deployment by hand.

## Capacity

Draining pods count in the namespace quota until they are gone. The release waits for them (up to 400 s)
before it starts the next color, and stops without a switch when fewer pods than the HPA minimum fit.
Only one release, rollback or `finish` can run at a time.

## Migrations: expand, then contract

The old and the new API run side by side for the whole rollback window, both against the same
database, and the new API migrates the database when it starts. A rollback runs the old code against
the migrated database. Every migration in a release must therefore keep the previous release working:

| Change | Blue/green-safe way |
|---|---|
| New table, new nullable column, column with a default | ship it (expand) |
| Drop a column or table | stop using it in release N; drop it in release N+1 or later (contract) |
| Rename a column or table | add the new one, write both, backfill, switch reads; drop the old one later |
| Change a column type | add a new column of the new type, as for a rename |
| `NOT NULL` on an existing column | backfill and make every writer set it first; add the constraint later |
| New `NOT NULL` column | give it a default |
| Remove a default | only after no released code relies on it |
| Delete rows, truncate | not in a migration that ships with code that still needs them |

`scripts/ops/migration-guard.mjs <live-sha> <target-sha>` reads the migration files added between the
live API commit and the release commit and refuses the release when it finds a destructive statement:
dropping a table, column, type or schema, a rename, a type change, `SET NOT NULL`, `DROP DEFAULT`, a
new `NOT NULL` column without a default, `TRUNCATE`, `DELETE FROM`, or any change to a migration file
that already existed. Index drops, new constraints on existing tables, unique indexes, backfills and
procedural blocks are printed as warnings. The checker reads SQL text and is deliberately cautious: a
type change that only widens a column is still refused. `--allow-destructive` (the deploy script's
`--allow-destructive-migrations`) proceeds anyway; it is an explicit owner decision for that release.

```bash
node scripts/ops/migration-guard.mjs <live-sha> <target-sha>
node scripts/ops/migration-guard.mjs --file apps/platform-api/prisma/migrations/<name>/migration.sql
node --test scripts/ops/test/*.test.mjs
```

## Version skew in the dashboard and the website

A browser that loaded a page from the old version asks for that version's `_next/static` files. The
selector switch does not by itself keep those files available after the old color goes to zero; that
is what [version skew protection](next-skew-protection.md) does: every image carries the static files of
the builds of the last week, HTML is never cached across versions, and the client reloads once on a
failed chunk. The other half of the skew, a new page asking an old pod for a new file during a rolling
update, cannot happen here: the live Service never lists two versions.

## Measuring it

Every release runs `scripts/ops/deploy-probe.sh` for its whole duration plus a pooler probe, and
prints both reports. Any answer that is not 2xx or 3xx is an incident.

Before the first production use, the switch is rehearsed with a toy service on the same cluster path
(ingress controller, Service selector, EndpointSlices, the production `preStop` and the PgBouncer
sidecar) under constant load of 50 requests a second with long-lived SSE streams: switch, drain, a
pooler session held open while its pod terminates, and a rollback drill. The pass criterion is zero
non-2xx answers, every stream ending with a reconnect hint, and the pooler session surviving at least
30 seconds into its pod's termination.
