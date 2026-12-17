# Network restrictions for direct database connections

Each project can limit which addresses may open a direct database connection and can require TLS. This page says what the platform enforces, what it cannot, and what an operator must do before an allowlist means anything.

## What a project owner sets

In the project settings, **Network access**: a list of IPv4 or IPv6 ranges (up to 50) with its own switch, and, separately, TLS. The two are independent: `enabled` governs the address list only, `tlsRequired` governs TLS only. The rule is stored per project (`project_network_restrictions`). Saving a list that does not contain your own current address asks for confirmation first.

Where the platform-wide mode is `PGBOUNCER_CLIENT_TLS_MODE=require` (the hosted service) the card shows a locked **TLS: Enforced** status instead of the **Require TLS** switch, because plaintext is refused for every project anyway; the API view carries `tlsEnforcedByPlatform` for this. In mode `allow` (the default, for example self-hosted installs) the switch stays. A new project is created with `tlsRequired = true` and the address list off; existing projects and the column default are not changed, so an upgrade never cuts off a plaintext client.

## What the pooler does

With `PGBOUNCER_NETWORK_RESTRICTIONS=true` the pooler switches from `auth_type = plain` to `auth_type = hba` and reads a generated `pgbouncer-hba.conf` (first match wins):

1. the platform's own sources (`PGBOUNCER_PLATFORM_CIDRS`, by default the loopback of the API's pooler sidecar) reach every database;
2. for each project with a rule: plaintext is refused when TLS is required (whether or not the address list is switched on), then, only while the address list is on, just the listed ranges may connect and everyone else is rejected;
3. everyone else is unchanged.

Every rule that lets someone in uses the `password` method, which checks the cleartext password against `userlist.txt` as before. With the switch off no rule file is written and `pgbouncer.ini` is byte-identical to the previous release.

## Real client addresses: the database gate

The pooler can only filter on the address it sees. The public database endpoint is a Hetzner load balancer,
which proxies TCP and does not keep the client's address. `externalTrafficPolicy: Local` does not change
that, because the balancer still opens its own connection. PgBouncer has no documented PROXY protocol support.
A pooler-level allowlist therefore cannot be enforced on that path. The fix is a small gate in front of the
pooler:

```
client --TLS--> load balancer (PROXY protocol v2) --> pg-gate :6433 --loopback TLS--> pgbouncer :6432
```

`pg-gate` (`node dist/pg-gate`, the API image as a second sidecar) does the following:

1. reads the client's address from the PROXY header, and refuses a connection that has none;
2. answers the client's SSLRequest and terminates TLS with the pooler's own certificate (`pgbouncer-tls`).
   `sslnegotiation=direct` (PostgreSQL 17, opt-in) is refused. GSSAPI encryption is declined with `N`, as the pooler does;
3. reads the StartupMessage to learn the database, and applies the project's rules from `gate-rules.json`:
   plaintext refused when TLS is required, then only the listed ranges, and an unknown address is refused
   for a restricted database;
4. replays the startup to the pooler over loopback TLS and joins the two streams. The pooler checks the
   password exactly as before. It sees 127.0.0.1, which its rules always let through.

A refused client gets a normal PostgreSQL error (`28000`) that says which address was refused. CancelRequests
are passed on unchanged. With no rules file loaded yet, the gate refuses connections (fail closed) instead
of letting everyone in.

The API writes `gate-rules.json` next to `pgbouncer.ini` when `PGBOUNCER_GATE_RULES=true`. The gate re-reads
it every 5 seconds and keeps the previous rules if a file is damaged. With the switch off nothing is
written, and the pooler config is unchanged.

The second way, a node port with `externalTrafficPolicy: Local` reached directly (no balancer), also keeps
addresses. It gives up the balancer's health checks and failover, so it is not used.

## TLS

Production already refuses plaintext on the public pooler endpoint (`PGBOUNCER_CLIENT_TLS_MODE=require`, certificate from the `pgbouncer-tls` Secret), and the dashboard says so (**TLS: Enforced**, not switchable). The per-project TLS switch matters where the platform-wide mode is `allow`, for example self-hosted installs. Its rule applies whether or not the address list is on, but only while `PGBOUNCER_NETWORK_RESTRICTIONS` or `PGBOUNCER_GATE_RULES` is on.

## Rolling it out

1. Deploy the release with every switch off (nothing changes).
2. Set `PGBOUNCER_GATE_RULES=true` on the API and check that `/etc/pgbouncer/gate-rules.json` appears in the pod.
3. Add the `pg-gate` container (port 6433) and a second load-balancer Service with
   `load-balancer.hetzner.cloud/uses-proxyprotocol: "true"`, port 6432 to target port 6433. Keep the existing
   balancer as it is. Test the new one by IP from an allowed and from a refused address. The gate logs each refusal.
4. Move `db.basefyio.com` to the new balancer. Then set `PGBOUNCER_CLIENT_ADDRESSES_VERIFIED=true`; the
   dashboard stops calling the allowlist unverified.
5. Rollback: point `db.basefyio.com` back at the old balancer. The gate is then out of the path. Remove the
   sidecar later.

`PGBOUNCER_NETWORK_RESTRICTIONS` (the pooler's own hba rules) stays off on the cluster: behind the gate every
client arrives from loopback, so those rules would never refuse anyone. It is for installs where clients
reach the pooler directly.
