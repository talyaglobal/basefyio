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

1. reads the client's address from the PROXY header, and refuses a connection that has none. A header is believed
   only from a peer in `PG_GATE_PROXY_TRUSTED_CIDRS` (the balancer's and the nodes' addresses). Unset, no peer is
   trusted: a connection that starts with a PROXY header is refused, and `PG_GATE_REQUIRE_PROXY=true` refuses to
   start. **The NodePorts must be reachable only from the balancer**: anyone who reaches a NodePort from inside a
   trusted range can name any client address;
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

Each client connection owns every socket opened for it. Whichever one closes or fails first, and in whatever order
(a client reset while the gate is still connecting upstream included), all of them are closed and every slot is
released; an upstream connection that completes after the client has gone is closed at once and never joined.
Names a client sends (user, database) appear in log lines quoted and cut to 80 characters.

The API writes `gate-rules.json` next to `pgbouncer.ini` when `PGBOUNCER_GATE_RULES=true`. The gate re-reads
it every 5 seconds and keeps the previous rules if a file is damaged. With the switch off nothing is
written, and the pooler config is unchanged.

The second way, a node port with `externalTrafficPolicy: Local` reached directly (no balancer), also keeps
addresses. It gives up the balancer's health checks and failover, so it is not used.

## Per-project hosts and certificates

With `DB_TLS_HOST_SUFFIX` set (for example `db.basefyio.com`) every project gets its own CA and the host
`<projectId>.<suffix>`; unset, nothing below exists. The pooler serves one certificate and picks it before the
client names a database, so the gate terminates TLS and picks the certificate by SNI.

- **CA**: ECDSA P-256, 10 years, `pathlen:0`, with a critical name constraint permitting only the project's host and
  excluding every IP address. Made with the image's `openssl` in a private temporary directory that is always
  removed. Stored in `project_db_certificates`, the key encrypted with `DB_CRED_ENC_KEY`; it never leaves the API.
- **Server certificate**: SAN = the host, `serverAuth`, one year, reissued under the same CA 30 days before it ends
  (daily at 03:20 on the cron leader). The customer's downloaded CA keeps working.
- **Issuance**: at project creation in the background (a failure never fails the creation), and a backfill of ACTIVE
  projects every 10 minutes, `DB_TLS_BACKFILL_BATCH` (default 20) at a time. Two replicas issuing at once end with
  one CA: the row's primary key is the project id.
- **Alerts**: `db_tls_renewal_failed` and `db_tls_certificate_expiring` (under 14 days left), both critical;
  `db_direct_unavailable` (warning) while the gate refuses new direct sessions.
- **Download**: `GET /api/public/projects/:id/database-ca.crt`, no session, rate limited.
- A certificate issued under another suffix is never served or renewed; replacing a CA changes what customers pinned
  and is an operator decision.

With `PGBOUNCER_GATE_RULES=true` as well, the API writes `gate-tls.json` next to `gate-rules.json`: per host the server
certificate and its decrypted key, the project's database and its login roles. Never a CA key. Mode 0600 from the
first byte, so the gate container must run as the same user as the API container. The gate re-reads it every 5
seconds. A file that is not JSON keeps the previous certificates; one bad host entry (or a key that does not load)
is skipped and logged by host name, and the others load. A host whose certificate and key did not change keeps its
TLS context.

- **Platform roles and databases are never listed**, whatever a project row says: `postgres`, `streaming_replica`,
  `keycloak`, `basefyio`, `kolaybase`, `pgbouncer`, `pgbouncer_admin`, `app`, every `pg_*` and `cnpg_*` role, the
  databases `postgres`, `template0`, `template1`, `keycloak`, `basefyio`, `kolaybase`, `app`, and the platform's own
  role and database from `POSTGRES_USER` / `POSTGRES_DB`. The gate applies the same list again when it loads the file
  (`PG_GATE_DENY_ROLES` / `PG_GATE_DENY_DATABASES` add more).
- A project on a dedicated database gets no host in the file and no verified or direct URI: the gate's upstream is
  the shared PostgreSQL.
- **Every replica converges.** Each API replica writes its own pod's file. Passes run one after another in a process,
  so an older read of the database is never written last, and a pass whose write failed is written again on the
  next one. While this file is written the reconcile pass always runs, at least every 60 seconds, even with
  `PGBOUNCER_RECONCILE_SECONDS=0` (larger values are lowered to 60): a certificate issued or a role added through one
  replica reaches every pod within a minute.
- Renewal and the expiry alert only look at certificates for the current suffix, so rows left from an earlier suffix
  cannot fill the renewal batch.

Clients with no SNI, or with `db.basefyio.com`, keep getting the shared certificate exactly as before. On a project
host the pooled listener only accepts that project's database.

## Direct (unpooled) connections

```
client --TLS, SNI <projectId>.db.basefyio.com--> load balancer :5432 --> pg-gate :6434 --plain TCP, same node--> PostgreSQL :5432
```

The second hop is plain TCP on purpose: across two TLS legs PostgreSQL would offer SCRAM-SHA-256-PLUS and the
client's channel binding would fail. PostgreSQL offers SCRAM-SHA-256; `channel_binding=require` fails, the default
`prefer` works. CNPG's `host all all all scram-sha-256` lets the gate's pod address in, which is why the gate itself
restricts who may try:

1. TLS only (`sslmode=disable` gets `28000`); `sslnegotiation=direct` is refused, GSSAPI declined;
2. the SNI must be a known project host;
3. `replication` is refused;
4. the project's network rules from `gate-rules.json`, exactly as on the pooled listener;
5. the caps below;
6. the startup database must be that project's, the user one of its login roles (owner, read-only, extra login
   roles), and neither may be on the platform list above. A pair that fails this never reaches PostgreSQL: the gate
   runs PostgreSQL's mock SCRAM exchange itself and answers `28P01 password authentication failed for user "<name>"`,
   the same answer, through the same messages, as a wrong password for a real role: the same mechanism list
   (`SCRAM-SHA-256`), PostgreSQL's nonce length, a 16-byte salt that is stable per host and user (an HMAC under
   `PG_GATE_MOCK_SECRET`, so the same on every replica and after a restart, as a real role's salt is), the iteration
   count (`PG_GATE_SCRAM_ITERATIONS`, 4096), and the error fields PostgreSQL sends (file, line and routine included;
   the gate starts from PostgreSQL 16's and copies those of the first real failure it relays). The mock answers
   after the time PostgreSQL took for the same step on recent valid sign-ins. Every SCRAM message a client sends is
   checked by the gate with one parser on both paths, so a malformed message gets the gate's own answer whether the
   pair is valid or not, and PostgreSQL only ever sees well-formed ones. `postgres`, `keycloak` and every other
   platform role can never be signed in as from outside, and the answers to a sign-in do not tell valid
   user/database pairs from invalid ones (but see the known limits below). The gate keeps its answer times close
   to PostgreSQL's: it waits for the median time PostgreSQL took for the same step on its last 15 valid sign-ins
   (±25%), timed to a fraction of a millisecond; measured on one host, a wrong password took 0.50 ms after the final
   message for a real role and 0.53 ms for an unknown one. User names are not secret, so the gate does nothing more
   elaborate. (On the pooled listener PgBouncer answers as it always has.)

**Caps.** A session counts as *signing in* from its startup packet until PostgreSQL's first ReadyForQuery, and as
*signed in* after it. Per gate process (one per API pod):

| Variable | Default | What it bounds |
|---|---|---|
| `PG_GATE_DIRECT_MAX_PER_PROJECT` | 3 | signed-in sessions of one project |
| `PG_GATE_DIRECT_MAX_PER_TEAM` | 6 | signed-in sessions of all projects of one team |
| `PG_GATE_DIRECT_MAX_TOTAL` | 12 | signed-in sessions of all projects |
| `PG_GATE_DIRECT_MAX_PENDING_PER_HOST` | 2 | sessions signing in on one project host |
| `PG_GATE_DIRECT_MAX_PENDING_PER_TEAM` | 4 | sessions signing in on all hosts of one team |
| `PG_GATE_DIRECT_MAX_PENDING` | 12 | sessions signing in, all clients (each holds a PostgreSQL backend) |
| `PG_GATE_DIRECT_MAX_PENDING_PER_ADDRESS` | 2 | sessions signing in from one client address, only when the address came from a trusted PROXY header |
| `PG_GATE_DIRECT_MAX_MOCK` | 1024 | sign-ins of pairs that are not the project's, answered by the gate (no backend; about 80 KB each) |
| `PG_GATE_DIRECT_AUTH_TIMEOUT_MS` | 5000 | time to sign in (2000 to 15000); then the session is closed |
| `PG_GATE_DIRECT_MAX_HANDSHAKES` | 256 | connections on the direct and peer ports that have not finished the TLS handshake and sent their startup packet; one more closes the oldest of them (the pooled listener has no such cap) |
| `PG_GATE_DIRECT_HANDSHAKE_TIMEOUT_MS` | 3000 | time from accepting a connection to its startup packet (1000 to 10000); then it is closed |

The team comes from `gate-tls.json` (`teamId` per host, written by the API); a file from an older API has none, and
each of its projects then counts as its own team. A session that is signing in never uses a project's signed-in
slots, so silent connections cannot lock a project out. A pair that is not the project's is admitted exactly when a
valid pair would be (the same checks, the same answer) and is then held in the mock pool, without a backend and
without a sign-in slot. Measured with the defaults under `--max-old-space-size=160`: a full mock pool (1024) plus
256 unfinished handshakes keep the gate process at 147 MB resident (15 MB of heap), inside a 256 Mi limit. Only when the mock pool is full does such an attempt take the sign-in slot a valid one would
have taken. So filling the mock pool changes no answer (further invalid attempts only cost what valid ones cost),
and a full host, team or total refuses valid and invalid pairs alike: no pool tells a client which pairs are valid.
What filling the team's sign-in slots does reveal is which hosts share a team (only after the mock pool is full).
Beyond a cap the client gets `53300`. Two sessions that sign in at once for a project's last slot: the second gets
`53300` instead of its ReadyForQuery. Without a trusted PROXY header every client arrives from the balancer's or a
node's address, so no per-address cap applies then (it would refuse everyone together). Measured: a client with a
300 ms round trip signs in through the gate in about 1.9 s, well inside the 5 s deadline. Set
`DB_TLS_DIRECT_MAX_PER_PROJECT` on the API to the same value as `PG_GATE_DIRECT_MAX_PER_PROJECT`: the dashboard
shows it as the project's limit.

**Known limits until PROXY is on.** Without a trusted PROXY header the gate cannot tell clients apart, so the
per-host sign-in cap (2) is shared by everyone:
- anyone who knows a project's database user name can block new Direct sign-ins to that project with 2 connections
  that start signing in with that name and then go silent (each is closed after `PG_GATE_DIRECT_AUTH_TIMEOUT_MS`,
  and can be reopened). Sessions already signed in and the pooled listener are not affected;
- the same 2 connections tell whether a user name exists on a host: with a real name the next sign-in on that host
  gets `53300`, with an unknown name (held in the mock pool) it does not.
Guessed names only fill the mock pool and block nobody. `PG_GATE_DIRECT_MAX_PENDING_PER_ADDRESS` ends both once
PROXY gives the gate each client's address.

**Clients that leave.** The caps count PostgreSQL backends, not sockets. When a signed-in client goes away (or a
reload ends its session), the gate ends its side of the connection to PostgreSQL and, if the backend has not closed
within 250 ms (it is running a statement), sends a CancelRequest for it, again after 1, 2, 4 … seconds (at most every
30 seconds) until PostgreSQL closes the connection. Every slot of the session stays counted until then, never less.
The gate also sets `client_connection_check_interval` (`PG_GATE_DIRECT_CONNECTION_CHECK_MS`, 5000; PostgreSQL 14+; `0`
leaves it unset; a value the client sends itself, as a parameter or in `options`, is kept), so a backend running a
long statement notices the closed connection within seconds. A tenant can catch `query_canceled` or set that GUC to 0;
its backend then lives on and keeps the slot, so it only uses up its own project's and team's caps (and its share of
the total). Measured: `select pg_sleep(120)` and a reset, 15 times with a cap of 3, used to leave 15 backends; now
none are left and never more than 3 exist.

The arithmetic: PostgreSQL has `max_connections` 300, 3 of them reserved for superusers, so 297 for everyone else.
Measured live (2026-12-17): 109, later 151 in use. Each signed-in slot and each sign-in slot stands for at most one
PostgreSQL backend (mock sign-ins have none; a slot is kept until PostgreSQL has closed its backend), so one gate
process holds at most 12 + 12 = 24 backends. The count lives in that process: after a restart (a deploy, a crash)
the new process starts at 0 and does not count backends a tenant left running (a statement that ignores cancels,
with `client_connection_check_interval` set to 0), so for a while PostgreSQL can hold more than 24 for one gate. Only gates on PostgreSQL's node dial PostgreSQL (the others pass connections on
and hold none), so normally 24 in all (plus such leftovers after a restart); even if all 4 API replicas (the HPA maximum) ran on PostgreSQL's node,
4 × 24 = 96, and 151 + 96 = 247 leaves 50 free. One tenant can hold at most its project's 3 and its team's 6 of a
gate's 12 signed-in slots, and 2 of its 12 sign-in slots per host (4 per team). The old
defaults (5 and 40, nothing for signing in) allowed 4 × 40 = 160 signed-in sessions plus an unbounded number signing
in.

**Reloads.** After the rules or the certificate file change, the gate ends every open direct session whose host is
gone, whose role or database is no longer the project's, or whose address the project's rules no longer allow.

The password is checked by PostgreSQL. A CancelRequest (plain, or inside TLS as PostgreSQL 17+ libpq sends it) goes to the
PostgreSQL of the session whose key this gate saw; an unknown key is dropped. With more than one API replica a
cancel that the balancer sends to the other pod is therefore lost, as it already is on the pooled path.

**Same node, fail closed; every gate listens.** The gate only dials PostgreSQL while PostgreSQL's primary runs on its
own node. Nothing on the pod's network says which node a ClusterIP leads to, so the gate asks the Kubernetes API every
30 seconds: its own node (`PG_GATE_NODE_NAME`, from the Downward API `spec.nodeName`) against the `spec.nodeName` of
the single running pod matching `PG_GATE_PG_SELECTOR` in `PG_GATE_PG_NAMESPACE`. No answer, a failed or a stale (90 s)
answer counts as "not on the node". `PG_GATE_DIRECT_NODE_CHECK=off` skips the check, for a single host only (then
nothing below applies and nothing changed).

The balancer Service has `externalTrafficPolicy: Cluster`, so any node, and through it any api pod, may receive a
direct connection. Every gate therefore always listens on 6434. A gate that is not on PostgreSQL's node reads nothing
from a new connection and passes it on, byte for byte and still encrypted, to the peer port (`PG_GATE_DIRECT_PEER_PORT`,
6435) of a gate that is: TLS ends only on PostgreSQL's node. The peer port is the same direct listener, except that it
never passes a connection on again (so there are no loops) and, off PostgreSQL's node (a failover between two
checks), closes the connection before TLS. Peers are found like the primary: the api pods (`PG_GATE_PEER_SELECTOR`,
`app=api`) in the gate's own namespace that run on the primary's node, are Running and Ready and not terminating,
never the gate's own pod (`PG_GATE_POD_NAME`); refreshed every 15 seconds and matched against the primary's node at
each connection, tried in random order (2 s connect timeout each). A connection is passed on only after the client
has sent its first byte: until then it does not count as a tunnel and no peer is dialled; a client that sends nothing
within `PG_GATE_DIRECT_TUNNEL_WAIT_MS` (2000) is closed, and at most `PG_GATE_DIRECT_MAX_TUNNEL_WAITING` (1024)
connections may wait for their first byte (more are closed at once), so idle connections cannot use up the tunnels. With no peer the connection is closed with a FIN
(the client sees "server closed the connection"), never refused, and logged at a limited rate. A gate keeps at most
`PG_GATE_DIRECT_MAX_TUNNELS` (256) tunnels; more are closed the same way. A tunnel owns both sockets: a reset, a FIN
or an error on either side closes both; a peer that sends nothing for 15 seconds is given up; TCP keepalive (30 s)
finds a client or peer that vanished. A cancel request that lands on an off-node gate is passed on too, and reaches
the session's gate when one api pod runs on PostgreSQL's node; with two there, a cancel can still land on the other
one and is then dropped, as on the pooled path. Sessions already open are never cut by the check. After a failover
the check and the peer list follow within 30 seconds.

The gate writes `gate-status.json` every 30 seconds (`peers`, `tunnels`, `tunnelsWaiting` and `handshakes` included); the API raises
`db_direct_unavailable` from it when the check cannot answer (not configured, failing, stale), or when the pod is off
PostgreSQL's node and knows no gate on that node to pass connections to; not when the pod is simply on another node.

Clients verified against PostgreSQL 16 through the gate with the project CA (name constraints included): psql with
libpq 14 and 16, psycopg 3 with libpq 18, node-postgres 8, postgres.js 3 (with `ssl: { ca }`; it does not read
`sslrootcert`), pgx 5, Prisma 5. **Prisma ignores `sslmode=verify-full&sslrootcert=`** and does not verify the server
with it: Prisma users write `?sslmode=require&sslcert=basefyio-ca.crt&sslaccept=strict` (the path is relative to
`schema.prisma`). The dashboard's Prisma example must use that form.

### What the cluster must provide

- `api` pod, `pg-gate` container (same image, `node dist/pg-gate`, same user as the API container): env
  `PG_GATE_DIRECT_LISTEN_PORT=6434`, `PG_GATE_DIRECT_PEER_PORT=6435`, `PG_GATE_DIRECT_UPSTREAM=<CNPG -rw service>:5432`,
  `PG_GATE_NODE_NAME` from `fieldRef: spec.nodeName`, `PG_GATE_POD_NAME` from `fieldRef: metadata.name`,
  `PG_GATE_PG_NAMESPACE=<PostgreSQL namespace>`, `PG_GATE_PG_SELECTOR=cnpg.io/cluster=<name>,cnpg.io/instanceRole=primary`,
  `PG_GATE_MOCK_SECRET` from a Secret (any long random value, the same for every replica, kept across releases;
  without it the mock salts follow the shared server key and change when that key is rotated). Optional:
  `PG_GATE_POD_NAMESPACE` (default: the service account's namespace) and `PG_GATE_PEER_SELECTOR` (default `app=api`;
  it must match only pods that run the gate). Container ports 6434 and 6435; the shared `/etc/pgbouncer` volume
  writable for `gate-status.json`.
- The pod's service account, with its token mounted (`automountServiceAccountToken` not false): a Role in PostgreSQL's
  namespace with `get`, `list` on `pods` (the primary's node), and a Role in the api pods' own namespace
  (`basefyio-app`) with `get`, `list` on `pods` (the peers), each bound to it.
- API env: `DB_TLS_HOST_SUFFIX`, `PGBOUNCER_GATE_RULES=true`; `DB_TLS_DIRECT_LIVE=true` only once the path below works.
  The API now writes each project's `teamId` into `gate-tls.json`; a gate reading an older file treats each project
  as its own team.
- `pgbouncer-public` Service: port 5432 to target port 6434. Every gate listens, so the balancer's TCP health check on
  that port keeps every pod in the pool; a pod off PostgreSQL's node passes connections on. PROXY protocol per the
  balancer's setting: the gate believes a header only from `PG_GATE_PROXY_TRUSTED_CIDRS` (set it to the balancer's
  private address and the nodes' range before turning PROXY on); with `PG_GATE_REQUIRE_PROXY=false` it also accepts
  connections without one. A connection passed on to the peer port arrives from the other pod's address, with the
  balancer's header (if any) unchanged; turning PROXY on is a later stage that must decide how the peer port trusts
  that header.
- The NodePorts of both public gate ports reachable only from the balancer (Hetzner Cloud firewall on the nodes: the
  NodePort range from the balancer's private network only). Port 6435 gets no Service and no NodePort.
- NetworkPolicy for the api pods: ingress on 6434 (and 6433) from the balancer path (with `externalTrafficPolicy:
  Cluster` the source is a node address after SNAT, so the nodes' range); ingress on 6435 only from pods with
  `app=api` in the same namespace; egress to pods with `app=api` on 6435, to PostgreSQL on 5432 (already there for the
  API) and to the Kubernetes API on 443/6443.
- DNS: `*.db.basefyio.com` CNAME `db.basefyio.com`, DNS only.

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
