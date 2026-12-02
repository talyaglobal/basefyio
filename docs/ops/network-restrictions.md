# Network restrictions for direct database connections

Each project can limit which addresses may open a direct database connection and can require TLS. This page says what the platform enforces, what it cannot, and what an operator must do before an allowlist means anything.

## What a project owner sets

In the project settings, **Network access**: a list of IPv4 or IPv6 ranges (up to 50) and a **Require TLS** switch. The list is stored per project (`project_network_restrictions`). Saving a list that does not contain your own current address asks for confirmation first.

## What the pooler does

With `PGBOUNCER_NETWORK_RESTRICTIONS=true` the pooler switches from `auth_type = plain` to `auth_type = hba` and reads a generated `pgbouncer-hba.conf` (first match wins):

1. the platform's own sources (`PGBOUNCER_PLATFORM_CIDRS`, by default the loopback of the API's pooler sidecar) reach every database;
2. for each project with rules switched on: plaintext is refused when TLS is required, then only the listed ranges may connect and everyone else is rejected;
3. everyone else is unchanged.

Every rule that lets someone in uses the `password` method, which checks the cleartext password against `userlist.txt` as before. With the switch off no rule file is written and `pgbouncer.ini` is byte-identical to the previous release.

## What it cannot do yet: real client addresses

The pooler can only filter on the address it sees. On the Kubernetes cluster, public traffic reaches the pooler through the load balancer and then the shared ingress-nginx TCP proxy, so the pooler sees the proxy's pod address, not the client's. In that setup an allowlist does not distinguish clients, and it must not be sold as protection. Two ways to fix it, both cluster changes:

- enable the PROXY protocol on the shared TCP service and on the pooler (`proxy_protocol` in PgBouncer), or
- give the pooler its own load balancer Service with `externalTrafficPolicy: Local`.

Until one of them is in place, leave `PGBOUNCER_NETWORK_RESTRICTIONS` off, or turn it on knowing it only enforces the TLS requirement. Set `PGBOUNCER_CLIENT_ADDRESSES_VERIFIED=true` once the pooler is confirmed to see real addresses; the dashboard marks the allowlist as unverified until then.

## TLS

Production already refuses plaintext on the public pooler endpoint (`PGBOUNCER_CLIENT_TLS_MODE=require`, certificate from the `pgbouncer-tls` Secret). The per-project TLS switch matters where the platform-wide mode is `allow`, for example self-hosted installs.

## Rolling it out

1. Deploy the release with the switch off (nothing changes).
2. Change the cluster so the pooler sees real client addresses; verify by connecting from a known address and reading the pooler log.
3. Set `PGBOUNCER_CLIENT_ADDRESSES_VERIFIED=true` and `PGBOUNCER_NETWORK_RESTRICTIONS=true`, restart one API replica, and check `SHOW` output and a connection from an allowed and a blocked address.
4. Rollback: unset `PGBOUNCER_NETWORK_RESTRICTIONS`; the next config write restores `auth_type = plain`.
