#!/usr/bin/env bash
# Renders deploy/k8s/functions with the cluster's own addresses and prints the manifests (L5, M2). Refuses, and prints
# nothing, while an address is missing or malformed or any placeholder (zeros digest, TEST-NET address) is left.
#   FN_API_SERVER_CIDRS       the Kubernetes API server addresses the router may reach (comma-separated CIDRs)
#   FN_CLUSTER_PUBLIC_CIDRS   the cluster's own public node and load-balancer addresses functions must never reach
#                             (IPv4 ones go into the fn-egress NetworkPolicy `except` list, which must stay inside its
#                             0.0.0.0/0 block; every one, IPv6 too, goes into the proxy's deny list)
# Optional, for a test install beside the real one (Stage 8 isolation tests):
#   FN_SYSTEM_NAMESPACE       namespace of router and egress proxy (default fn-system)
#   FN_SANDBOX_NAMESPACE      namespace of sandbox and build pods (default fn-sandboxes); the admission policy and its
#                             binding get the suffix -<namespace> when it is not the default, so two installs never share one
#   FN_SKIP_RUNTIMECLASS=1    leave the cluster-scoped RuntimeClass gvisor-fn out (it already exists)
#   FN_INGEST_URL             the router's FN_INGEST_URL; "none" = log batches are dropped (no call to any api)
#   FN_PLATFORM_UPSTREAM      the egress proxy's platform route to the API (M2); "none" = no platform route (functions
#                             then cannot call their project's API), default http://api.basefyio-app.svc:4000
#   FN_DB_UPSTREAM            the egress proxy's project database route (Stage 17), host:port of the pooler, e.g.
#                             pgbouncer.basefyio-app.svc:6432; unset or "none" = no route (default)
#   FN_DB_CA_SECRET           optional: a Secret in the system namespace with key ca.crt; the proxy then verifies the
#                             pooler's certificate against it (FN_EGRESS_DB_CA). Without it the hop is encrypted only,
#                             NOT verified (the proxy logs a warning at start); set it wherever FN_DB_UPSTREAM is set.
#   FN_DB_SERVERNAME          optional: the name the pooler's certificate carries (FN_EGRESS_DB_SERVERNAME)
# Needs kubectl (kustomize built in).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cidr_re='^[0-9a-fA-F:.]+/[0-9]{1,3}$'
check() {
  local name="$1" value="${2:-}"
  if [ -z "$value" ]; then echo "render.sh: $name is required" >&2; exit 1; fi
  IFS=',' read -ra parts <<<"$value"
  for c in "${parts[@]}"; do
    if ! [[ "$c" =~ $cidr_re ]]; then echo "render.sh: $name: not a CIDR: $c" >&2; exit 1; fi
  done
}
check FN_API_SERVER_CIDRS "${FN_API_SERVER_CIDRS:-}"
check FN_CLUSTER_PUBLIC_CIDRS "${FN_CLUSTER_PUBLIC_CIDRS:-}"
sys_ns="${FN_SYSTEM_NAMESPACE:-fn-system}"
sbx_ns="${FN_SANDBOX_NAMESPACE:-fn-sandboxes}"
ns_re='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
for n in "$sys_ns" "$sbx_ns"; do
  if ! [[ "$n" =~ $ns_re ]]; then echo "render.sh: not a namespace name: $n" >&2; exit 1; fi
done
if [ "$sys_ns" = "$sbx_ns" ]; then echo "render.sh: the system and sandbox namespaces must differ" >&2; exit 1; fi
ingest="${FN_INGEST_URL:-}"
if [ -n "$ingest" ] && [ "$ingest" != none ] && ! [[ "$ingest" =~ ^https?://[A-Za-z0-9.:-]+(/[A-Za-z0-9/._-]*)?$ ]]; then
  echo "render.sh: FN_INGEST_URL is not a plain http(s) URL: $ingest" >&2; exit 1
fi

platform="${FN_PLATFORM_UPSTREAM:-}"
if [ -n "$platform" ] && [ "$platform" != none ] && ! [[ "$platform" =~ ^https?://[A-Za-z0-9.:-]+(/[A-Za-z0-9/._-]*)?$ ]]; then
  echo "render.sh: FN_PLATFORM_UPSTREAM is not a plain http(s) URL: $platform" >&2; exit 1
fi

db_upstream="${FN_DB_UPSTREAM:-none}"
if [ "$db_upstream" != none ] && ! [[ "$db_upstream" =~ ^[A-Za-z0-9.-]+:[0-9]{1,5}$ ]]; then
  echo "render.sh: FN_DB_UPSTREAM is not host:port: $db_upstream" >&2; exit 1
fi
db_ca="${FN_DB_CA_SECRET:-}"
if [ -n "$db_ca" ] && ! [[ "$db_ca" =~ $ns_re ]]; then echo "render.sh: FN_DB_CA_SECRET is not a Secret name: $db_ca" >&2; exit 1; fi
db_sni="${FN_DB_SERVERNAME:-}"
if [ -n "$db_sni" ] && ! [[ "$db_sni" =~ ^[A-Za-z0-9.-]+$ ]]; then echo "render.sh: FN_DB_SERVERNAME is not a host name: $db_sni" >&2; exit 1; fi
if [ "$db_upstream" = none ] && { [ -n "$db_ca" ] || [ -n "$db_sni" ]; }; then
  echo "render.sh: FN_DB_CA_SECRET and FN_DB_SERVERNAME need FN_DB_UPSTREAM" >&2; exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp "$here"/*.yaml "$work"/

# One ipBlock line per API server address, in place of the placeholder line.
awk -v cidrs="$FN_API_SERVER_CIDRS" '
  /# @API_SERVER_CIDRS@/ {
    indent = substr($0, 1, index($0, "-") - 1)
    n = split(cidrs, a, ",")
    for (i = 1; i <= n; i++) printf "%s- ipBlock: { cidr: %s }\n", indent, a[i]
    next
  }
  { print }' "$work/networkpolicies.yaml" >"$work/np.tmp" && mv "$work/np.tmp" "$work/networkpolicies.yaml"
# A NetworkPolicy `except` entry must lie inside its block (0.0.0.0/0): IPv4 only there. The pod network is IPv4 only
# (flannel, single stack), so IPv6 has no route out of a pod; the proxy's deny list below still carries IPv6 too.
v4_list="$(printf '%s' "$FN_CLUSTER_PUBLIC_CIDRS" | tr ',' '\n' | grep -v ':' | paste -sd, - | sed 's/,/, /g' || true)"
if [ -n "$v4_list" ]; then
  sed -i.bak "s#, 192\.0\.2\.2/32\]#, ${v4_list}]#" "$work/networkpolicies.yaml"
else
  sed -i.bak "s#, 192\.0\.2\.2/32\]#]#" "$work/networkpolicies.yaml"
fi
sed -i.bak "s#value: \"192\.0\.2\.2/32\"#value: \"${FN_CLUSTER_PUBLIC_CIDRS}\"#" "$work/egress.yaml"
if [ -n "$ingest" ]; then
  [ "$ingest" = none ] && ingest=""
  sed -i.bak "s#{ name: FN_INGEST_URL, value: [^}]*}#{ name: FN_INGEST_URL, value: \"${ingest}\" }#" "$work/router.yaml"
fi
if [ "$platform" = none ]; then
  sed -i.bak '/{ name: FN_EGRESS_PLATFORM_HOST, /d; /{ name: FN_EGRESS_PLATFORM_UPSTREAM, /d' "$work/egress.yaml"
elif [ -n "$platform" ]; then
  sed -i.bak "s#{ name: FN_EGRESS_PLATFORM_UPSTREAM, value: [^}]*}#{ name: FN_EGRESS_PLATFORM_UPSTREAM, value: \"${platform}\" }#" "$work/egress.yaml"
fi
if [ "$db_upstream" != none ]; then
  # The route, and its optional certificate name and CA file, in place of the "none" line.
  UP="$db_upstream" SNI="$db_sni" CA="$db_ca" perl -pi -e '
    if (/^(\s*)- \{ name: FN_EGRESS_DB_UPSTREAM, value: [^}]*\}$/) {
      my $i = $1;
      $_ = "$i- { name: FN_EGRESS_DB_UPSTREAM, value: \"$ENV{UP}\" }\n";
      $_ .= "$i- { name: FN_EGRESS_DB_SERVERNAME, value: \"$ENV{SNI}\" }\n" if $ENV{SNI} ne "";
      $_ .= "$i- { name: FN_EGRESS_DB_CA, value: /etc/fn-db-ca/ca.crt }\n" if $ENV{CA} ne "";
    }' "$work/egress.yaml"
  if [ -n "$db_ca" ]; then
    # The CA file: a read-only Secret volume on the egress container.
    awk -v secret="$db_ca" '
      /^          readinessProbe:/ {
        print "          volumeMounts: [{ name: db-ca, mountPath: /etc/fn-db-ca, readOnly: true }]"
      }
      { print }
      /^      automountServiceAccountToken: false$/ {
        print "      volumes: [{ name: db-ca, secret: { secretName: " secret ", defaultMode: 0444 } }]"
      }' "$work/egress.yaml" >"$work/eg.tmp" && mv "$work/eg.tmp" "$work/egress.yaml"
  fi
fi
if [ "${FN_SKIP_RUNTIMECLASS:-}" = 1 ]; then
  sed -i.bak '/^  - runtimeclass\.yaml$/d' "$work/kustomization.yaml"
fi
if [ "$sys_ns" != fn-system ] || [ "$sbx_ns" != fn-sandboxes ]; then
  for f in "$work"/*.yaml; do
    # Namespace names, namespace selectors and service DNS names (fn-router.fn-system.svc ...).
    SYS="$sys_ns" SBX="$sbx_ns" perl -pi -e 's/(?<![\w-])fn-system(?![\w-])/$ENV{SYS}/g; s/(?<![\w-])fn-sandboxes(?![\w-])/$ENV{SBX}/g' "$f"
  done
  SBX="$sbx_ns" perl -pi -e 's/^(\s*(?:name|policyName): fn-sandbox-pods)$/$1-$ENV{SBX}/' "$work/admission.yaml"
fi
rm -f "$work"/*.bak

out="$(kubectl kustomize "$work")"
if grep -Eq '192\.0\.2\.[12]/32|sha256:0{64}' <<<"$out"; then
  echo "render.sh: a placeholder is left (API server or public addresses, or an image digest of zeros); set the image digests in kustomization.yaml and router.yaml" >&2
  exit 1
fi
printf '%s\n' "$out"
