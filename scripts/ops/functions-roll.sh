#!/usr/bin/env bash
# Roll the Functions system components (fn-egress, then fn-router, optionally the sandbox runtime image the router
# starts) to images pinned by digest, with scripts/ops/deploy-probe.sh measuring the public site the whole time.
#
#   scripts/ops/functions-roll.sh --kubeconfig <file> --router-digest sha256:<64 hex> --egress-digest sha256:<64 hex> \
#       [--runtime-digest sha256:<64 hex>] [--namespace basefyio-fn-system] [--probe-log <file>] [--dry-run]
#
# Refuses to run without an explicit kubeconfig file and both digests: never the ambient KUBECONFIG or the current
# context, never an image by tag (the router refuses one anyway, N7). fn-router and fn-egress are the same image
# (apps/fn-router), so both digests are usually equal; they are separate arguments so that one can be rolled back
# alone. --runtime-digest sets FN_K8S_IMAGE on the router in the same rollout; sandboxes of the old runtime are
# recycled by the router once quiet (N8), never under a call.
#
# Each Deployment rolls with maxUnavailable 0 (two replicas, the Kubernetes default rounds 25% down to 0) and the
# script waits for `rollout status`. A rollout that does not finish is undone and the script exits 1. The probe log
# is reported at the end; any answer that is not 2xx/3xx makes the exit code 2 (an incident to explain, rule 9).
# Never touches anything outside the given namespace; namespaces of the other product (nfyio-*) are refused.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

kubeconfig="" router="" egress="" runtime="" ns="basefyio-fn-system" probe_log="" dry=0
REGISTRY="${FN_IMAGE_REGISTRY:-ghcr.io/talyaglobal}"
ROLL_TIMEOUT="${FN_ROLL_TIMEOUT:-300s}"
PROBE_SETTLE="${FN_ROLL_PROBE_SETTLE:-20}"
PROBE="${FN_ROLL_PROBE_SCRIPT:-$here/deploy-probe.sh}" # tests replace it

usage() {
  sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
}
die() { echo "functions-roll: $*" >&2; exit 64; }

while [ $# -gt 0 ]; do
  case "$1" in
    --kubeconfig) kubeconfig="${2:-}"; shift 2 ;;
    --router-digest) router="${2:-}"; shift 2 ;;
    --egress-digest) egress="${2:-}"; shift 2 ;;
    --runtime-digest) runtime="${2:-}"; shift 2 ;;
    --namespace) ns="${2:-}"; shift 2 ;;
    --probe-log) probe_log="${2:-}"; shift 2 ;;
    --dry-run) dry=1; shift ;;
    -h|--help) usage ;;
    *) die "unknown argument: $1" ;;
  esac
done

digest_re='^sha256:[0-9a-f]{64}$'
[ -n "$kubeconfig" ] || die "--kubeconfig <file> is required (the ambient KUBECONFIG is never used)"
[ -f "$kubeconfig" ] || die "kubeconfig not found: $kubeconfig"
[[ "$router" =~ $digest_re ]] || die "--router-digest sha256:<64 hex> is required"
[[ "$egress" =~ $digest_re ]] || die "--egress-digest sha256:<64 hex> is required"
[ -z "$runtime" ] || [[ "$runtime" =~ $digest_re ]] || die "--runtime-digest must be sha256:<64 hex>"
[[ "$ns" =~ ^(basefyio-fn-[a-z0-9-]+|fn-system)$ ]] || die "refusing namespace '$ns' (only basefyio-fn-* or fn-system)"
case "$ns" in *sandbox*) die "refusing the sandbox namespace '$ns': router and egress live in the system namespace" ;; esac

router_img="$REGISTRY/basefyio-fn-router@$router"
egress_img="$REGISTRY/basefyio-fn-router@$egress"
runtime_img="$REGISTRY/basefyio-fn-runtime@$runtime"

k() {
  if [ "$dry" = 1 ]; then echo "+ kubectl --kubeconfig $kubeconfig -n $ns $*"; return 0; fi
  KUBECONFIG=/dev/null kubectl --kubeconfig "$kubeconfig" -n "$ns" "$@"
}

if [ "$dry" = 0 ]; then
  command -v kubectl >/dev/null || die "kubectl not found"
  for d in fn-router fn-egress; do
    k get deployment "$d" -o name >/dev/null || die "deployment $d not found in $ns"
  done
fi

probe_pid=""
if [ "$dry" = 0 ]; then
  [ -n "$probe_log" ] || probe_log="$(mktemp -t functions-roll-probe.XXXXXX)"
  "$PROBE" start "$probe_log" 3600 &
  probe_pid=$!
  trap '[ -n "$probe_pid" ] && kill "$probe_pid" 2>/dev/null' EXIT
  sleep "${FN_ROLL_BASELINE:-5}" # a baseline before anything changes
else
  echo "+ $here/deploy-probe.sh start <log> 3600 &"
fi

roll() { # deployment container image [runtime image]
  local dep="$1" container="$2" img="$3" rt="${4:-}"
  echo "functions-roll: $dep -> $img${rt:+ (runtime $rt)}"
  if [ -n "$rt" ]; then
    # One rollout for both changes: pause, change, resume.
    k rollout pause "deployment/$dep" || return 1
    k set image "deployment/$dep" "$container=$img" || { k rollout resume "deployment/$dep"; return 1; }
    k set env "deployment/$dep" -c "$container" "FN_K8S_IMAGE=$rt" || { k rollout resume "deployment/$dep"; return 1; }
    k rollout resume "deployment/$dep" || return 1
  else
    k set image "deployment/$dep" "$container=$img" || return 1
  fi
  if ! k rollout status "deployment/$dep" --timeout="$ROLL_TIMEOUT"; then
    echo "functions-roll: $dep did not finish rolling; undoing" >&2
    k rollout undo "deployment/$dep"
    k rollout status "deployment/$dep" --timeout="$ROLL_TIMEOUT"
    return 1
  fi
}

status=0
roll fn-egress egress "$egress_img" || status=1
if [ "$status" = 0 ]; then
  roll fn-router router "$router_img" "${runtime:+$runtime_img}" || status=1
fi

if [ "$dry" = 0 ]; then
  sleep "$PROBE_SETTLE"
  kill "$probe_pid" 2>/dev/null; wait "$probe_pid" 2>/dev/null; probe_pid=""
  echo "functions-roll: probe log $probe_log"
  report="$("$PROBE" report "$probe_log")"
  echo "$report"
  if [ "$status" = 0 ] && ! grep -q '^not 2xx/3xx: 0$' <<<"$report"; then status=2; fi
  k get deployment fn-router fn-egress -o 'custom-columns=NAME:.metadata.name,READY:.status.readyReplicas,IMAGE:.spec.template.spec.containers[0].image'
fi
[ "$status" = 0 ] && echo "functions-roll: done" || echo "functions-roll: finished with status $status" >&2
exit "$status"
