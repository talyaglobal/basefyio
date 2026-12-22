# Custom domains for a project's API

A project can serve its API on a hostname of its own, for example `api.example.com`, or, where the
deployment offers it, a name under the platform's zone such as `technoplatz.basefyio.com`. Each hostname
gets its own certificate from Let's Encrypt. It is meant as a paid add-on, but the price is not decided, so
the entitlement is **default deny**: no plan includes it until an operator grants it (see Entitlement).

Everything is off until an operator turns it on, and nothing is served on a hostname until the cluster
has an Ingress and a certificate for it.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `CUSTOM_DOMAINS_ENABLED` | off | Turns the feature on. Off: the dashboard hides the card, the write routes answer 404, the API-key guard does no lookup |
| `CUSTOM_DOMAINS_CNAME_TARGET` | host of `PUBLIC_API_URL` | The name customers point their CNAME at. Use a DNS-only record that follows the ingress load balancer, e.g. `domains.basefyio.com` |
| `CUSTOM_DOMAINS_PLATFORM_SUFFIX` | empty | When set (e.g. `basefyio.com`), a project may take `<name>.<suffix>` without a TXT record. Needs a wildcard DNS record `*.<suffix>` to the ingress |
| `CUSTOM_DOMAINS_RESERVED_ZONES` | `basefyio.com,basefyio.io,nfyio.com,kolaybase.com` | Zones nobody may claim (the platform suffix names are the only exception) |
| `CUSTOM_DOMAINS_MAX_PER_PROJECT` | 5 | Domains per project |
| `CUSTOM_DOMAINS_PLATFORM_PER_PROJECT` | 1 | Names under `CUSTOM_DOMAINS_PLATFORM_SUFFIX` per project (they need no ownership proof); counted within `CUSTOM_DOMAINS_MAX_PER_PROJECT` |
| `CUSTOM_DOMAINS_ALLOWED_TEAMS` | empty | Team ids (comma separated) granted the add-on whatever their plan: the pilot switch |
| `CUSTOM_DOMAINS_ADDS_PER_DAY` | 10 | Adds per project in 24 hours (removed domains still count); a user may add twice this many across projects |
| `CUSTOM_DOMAINS_PROVISIONER` | `manual` | `manual`: a verified domain waits for an operator to apply its manifest. `kubernetes`: the API creates the Certificate and Ingress itself |
| `CUSTOM_DOMAINS_NAMESPACE` | `basefyio-app` | Namespace of those objects |
| `CUSTOM_DOMAINS_ISSUER_KIND` / `CUSTOM_DOMAINS_ISSUER` | `Issuer` / `basefyio-custom-domains` | cert-manager issuer for customer domains (HTTP-01) |
| `CUSTOM_DOMAINS_PLATFORM_ISSUER` | `letsencrypt-production` | ClusterIssuer for platform-suffix names (DNS-01 on the platform's zone) |
| `CUSTOM_DOMAINS_SERVICE` / `CUSTOM_DOMAINS_SERVICE_PORT` | `api` / 4000 | Backend of the Ingress |
| `CUSTOM_DOMAINS_RECONCILE_SECONDS` | 0 | Background re-check of moving domains (minimum 60). 0 = only when someone presses Verify |
| `CUSTOM_DOMAINS_PRICE_MONTHLY_CENTS` | 0 | Price per domain per month. 0 = not charged and no price shown. The price is an owner decision that is still open, and no billing is attached yet |

## Entitlement

`customDomainEntitlement` in `apps/platform-api/src/modules/custom-domains/plan-gate.ts` is the only decision.
A team may add domains when:

- its team id is in `CUSTOM_DOMAINS_ALLOWED_TEAMS`, or
- its plan's `features` JSON has `customDomains: true` (exactly `true`; a string or any other value does not count).

Everything else is denied, including Pro, Enterprise and the retired Business plan: the price is an open owner decision, and
granting the add-on by plan name would give it away. When the price is decided, wire it here: either set
`customDomains: true` on the plan that carries the price, or extend the function to read an add-on row. The
module never creates a billing object. A verified domain whose team loses the grant stays where it is: no new
certificate is requested, but an Ingress that already exists keeps serving (see What is not built yet).

## Abuse limits

- Adds: `CUSTOM_DOMAINS_ADDS_PER_DAY` per project and twice that per user in 24 hours, counted from the audit
  log so both API replicas share the count (429 `CUSTOM_DOMAIN_RATE_LIMITED`). The add route also allows 10 calls
  a minute per client IP, the verify route 30.
- Verify: a press within 10 seconds of the last DNS check reuses its answer.
- Squatting: a claim that never proved ownership does not hold a hostname forever. After 24 hours waiting for DNS,
  or once failed before verification, another project may add the same name; the old claim's records are checked
  once more and it is released only if they still do not verify (`custom_domain.released` in the audit log).

## How a domain becomes active

1. The project owner adds `api.example.com`. The platform checks the name: plain ASCII, at least three
   labels, no wildcard, no IP, no `xn--` label, nothing at or below a reserved zone.
2. The dashboard shows two records:
   - `CNAME api.example.com → <CUSTOM_DOMAINS_CNAME_TARGET>`;
   - `TXT _basefyio-challenge.api.example.com = basefyio-domain-verification=<token>`.
3. **Verify** (or the background pass) looks both up through public resolvers (1.1.1.1, 8.8.8.8). A
   flattened record counts as routed when every address it returns is also an address of the target.
   Both found → `verified`. Not found within seven days → `failed`. Verify again restarts the wait.
4. `verified` → `issuing`. Only now is a certificate requested, so the platform never asks Let's Encrypt for a
   name whose owner has not proven control. With `kubernetes` the API applies a Certificate and an Ingress
   named `custom-domain-<id>` (server-side apply). With `manual` an operator fetches
   `GET /api/projects/:id/custom-domains/:domainId/manifest` and applies it.
5. cert-manager solves HTTP-01 through ingress-nginx (the CNAME already points there). Once the Certificate
   is Ready → `active`. Three failed issuance attempts → `failed`.

Removing a domain deletes the Ingress, the Certificate and its Secret first, then the row.

## What an active domain changes

- The Ingress sends the hostname to the `api` Service with the same nginx settings as `api.basefyio.com`.
- `ApiKeyGuard` looks up the Host header (cached for 60 s). From the moment a domain is verified (an Ingress can
  exist from then on), a key of any other project is refused with 403 on that hostname, so one project's
  hostname cannot serve another project's data. An unverified claim never binds or routes anything.
- Every add, status change and removal is written to the audit log (`resourceType = custom_domain`) and to
  the project's activity feed.

## Cluster prerequisites (ts_cluster)

Ready-to-apply manifests and the order of steps are kept with the operator notes
(`custom-domains-ts-cluster-manifests/README.md`). In short:

1. the namespaced HTTP-01 Issuer `basefyio-custom-domains` in `basefyio-app`, on the platform's existing
   ACME account;
2. a NetworkPolicy that lets ingress-nginx reach cert-manager's solver pods (port 8089), because
   `basefyio-app` denies incoming traffic by default;
3. a DNS-only record for the CNAME target, and, for platform-suffix names, a wildcard record;
4. for `CUSTOM_DOMAINS_PROVISIONER=kubernetes` only: a ServiceAccount, Role and RoleBinding, and
   `serviceAccountName` + `automountServiceAccountToken: true` on the api Deployment.

## Rolling it out

1. Ship with `CUSTOM_DOMAINS_ENABLED` unset (nothing changes; the migration only adds a table).
2. Apply the Issuer, the NetworkPolicy and the DNS-only target record. Test with the staging issuer first.
3. Set `CUSTOM_DOMAINS_ENABLED=true` and `CUSTOM_DOMAINS_CNAME_TARGET`, roll the API, add a test domain on a
   paid project, apply its manifest by hand, and check `curl -v https://<host>/api/health`.
4. Only then consider `CUSTOM_DOMAINS_PROVISIONER=kubernetes` and `CUSTOM_DOMAINS_RECONCILE_SECONDS=300`. With
   both set, each background pass also sweeps orphans: Ingress and Certificate objects labelled
   `app.kubernetes.io/managed-by=basefyio-platform-api,basefyio.com/custom-domain=true` whose domain row no longer
   exists (a permanently deleted project cascades its rows away) and that are older than 10 minutes are deleted.
   A failed cluster list stops the sweep; the Role must allow `list` on both kinds.
5. Rollback: unset `CUSTOM_DOMAINS_ENABLED`. Existing Ingress objects keep serving until deleted
   (`kubectl -n basefyio-app delete ingress,certificate -l basefyio.com/custom-domain=true`).

## Limits

- Let's Encrypt allows 50 certificates per registered domain per week and 300 new orders per account every
  three hours. That is far above the per-project limit, but a mass import of domains must be paced.
- The ACME account is shared with the platform's other certificates; its contact email gets the expiry notices.
- Client certificates (mutual TLS) for database connections are a later phase.

## What is not built yet

Verified only by unit tests (`custom-domains.pure.spec.ts`, `custom-domains.service.spec.ts`); nothing below has
run against the cluster.

- **Price and billing.** Owner decision: the monthly price per domain, which plans include it, and whether a
  domain is billed as an add-on line. Until then the entitlement is default deny and nothing is charged.
- **Cluster prerequisites** are not applied: the HTTP-01 Issuer, the solver NetworkPolicy, the DNS-only target
  record (and the wildcard for platform-suffix names), and for the kubernetes provisioner the ServiceAccount,
  Role (`get`, `list`, `create`, `patch`, `delete` on ingresses and certificates; the prepared operator Role
  lacks `list`, which the orphan sweep needs) and RoleBinding.
- **Losing the grant.** A downgraded team keeps its existing Ingress. Whether it gets a grace period and is then
  removed is an owner decision.
- **Re-checking ownership after activation.** An active domain whose TXT record is later deleted keeps serving.
- **Trashed projects.** A project in the trash keeps its domains (it can be restored); only the permanent delete
  frees them, through the orphan sweep.
- **Database endpoint on the custom name, client certificates and the IP allowlist** asked for in feedback #1
  are separate phases (see `docs/ops/network-restrictions.md`).

