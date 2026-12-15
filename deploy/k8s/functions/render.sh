#!/usr/bin/env bash
# Renders deploy/k8s/functions with the cluster's own addresses and prints the manifests (L5, M2). Refuses, and prints
# nothing, while an address is missing or malformed or any placeholder (zeros digest, TEST-NET address) is left.
#   FN_API_SERVER_CIDRS       the Kubernetes API server addresses the router may reach (comma-separated CIDRs)
#   FN_CLUSTER_PUBLIC_CIDRS   the cluster's own public node and load-balancer addresses functions must never reach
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
public_list="$(printf '%s' "$FN_CLUSTER_PUBLIC_CIDRS" | sed 's/,/, /g')"
sed -i.bak "s#192\.0\.2\.2/32\]#${public_list}]#" "$work/networkpolicies.yaml"
sed -i.bak "s#value: \"192\.0\.2\.2/32\"#value: \"${FN_CLUSTER_PUBLIC_CIDRS}\"#" "$work/egress.yaml"
rm -f "$work"/*.bak

out="$(kubectl kustomize "$work")"
if grep -Eq '192\.0\.2\.[12]/32|sha256:0{64}' <<<"$out"; then
  echo "render.sh: a placeholder is left (API server or public addresses, or an image digest of zeros); set the image digests in kustomization.yaml and router.yaml" >&2
  exit 1
fi
printf '%s\n' "$out"
