#!/usr/bin/env bash
# Stage 8 isolation tests on the function node (plan R14). A test install of deploy/k8s/functions in two throwaway
# namespaces (basefyio-fn-test-sys: router + egress, basefyio-fn-test: sandboxes), small and bounded, then the tests,
# then everything removed. Never touches fn-system / fn-sandboxes, basefyio-app (read only), nfyio-* or kube-system.
#
#   KUBECONFIG_ADMIN   kubeconfig allowed to create our namespaces, RBAC, policies and the admission policy
#   FN_RUNTIME_DIGEST  sha256:... of ghcr.io/talyaglobal/basefyio-fn-runtime
#   FN_ROUTER_DIGEST   sha256:... of ghcr.io/talyaglobal/basefyio-fn-router
#   FN_API_SERVER_CIDRS, FN_CLUSTER_PUBLIC_CIDRS   as for render.sh
#   FN_LB_IPS          the load balancers' public IPv4 addresses (comma-separated; also in FN_CLUSTER_PUBLIC_CIDRS)
#   STATE              working dir for keys and results (default: a new 0700 temp dir; keys never printed)
#
#   run.sh render | up | test | native | admission | bombs | measure | reap | down | all
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
SYS="${FN_TEST_SYSTEM_NS:-basefyio-fn-test-sys}"
SBX=basefyio-fn-test
FN_NODE=nfyio-pool-workers-fn-worker1
[ "${1:-}" = render ] || : "${KUBECONFIG_ADMIN:?}"
: "${FN_RUNTIME_DIGEST:?}" "${FN_ROUTER_DIGEST:?}" "${FN_API_SERVER_CIDRS:?}" "${FN_CLUSTER_PUBLIC_CIDRS:?}"
STATE="${STATE:-$(mktemp -d)}"
umask 077
mkdir -p "$STATE"
k() { kubectl --kubeconfig "$KUBECONFIG_ADMIN" "$@"; }
RUNTIME_IMAGE="ghcr.io/talyaglobal/basefyio-fn-runtime@${FN_RUNTIME_DIGEST}"
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$STATE/run.log"; }
health() {
  local a b
  a=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 https://api.basefyio.com/api/health || true)
  b=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 https://app.nfyio.com/health || true)
  log "health api.basefyio.com=$a app.nfyio.com=$b node=$(k get node $FN_NODE -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}')"
}

render_test() {
  [[ "$FN_RUNTIME_DIGEST" =~ ^sha256:[0-9a-f]{64}$ && "$FN_ROUTER_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "digests must be sha256:<64 hex>" >&2; exit 1; }
  local src="$STATE/manifests"
  rm -rf "$src" && mkdir -p "$src" && cp "$here"/../*.yaml "$here"/../render.sh "$src"/
  perl -pi -e "s/digest: sha256:0{64}/digest: $FN_ROUTER_DIGEST/" "$src/kustomization.yaml"
  perl -pi -e "s/basefyio-fn-runtime\@sha256:0{64}/basefyio-fn-runtime\@$FN_RUNTIME_DIGEST/" "$src/router.yaml"
  FN_SYSTEM_NAMESPACE=$SYS FN_SANDBOX_NAMESPACE=$SBX FN_SKIP_RUNTIMECLASS=1 FN_INGEST_URL=none bash "$src/render.sh" >"$STATE/fn-test.yaml"
  # Small and bounded: one replica each, at most 3 sandboxes and 1 build, a quota far below the node, a short idle time.
  perl -0pi -e '
    s/replicas: 2/replicas: 1/g;
    s/(name: FN_K8S_MAX_PODS\n\s+value: )"30"/$1"3"/; s/(name: FN_K8S_MAX_BUILDS\n\s+value: )"10"/$1"1"/;
    s/(name: FN_K8S_IDLE_MS\n\s+value: )"600000"/$1"120000"/;
    s/pods: "40"/pods: "8"/; s/requests\.cpu: "15"/requests.cpu: "1800m"/; s/requests\.memory: 15Gi/requests.memory: 4Gi/;
    s/limits\.cpu: "42"/limits.cpu: "8"/; s/limits\.memory: 43Gi/limits.memory: 8Gi/;
    s/requests\.ephemeral-storage: 50Gi/requests.ephemeral-storage: 8Gi/; s/limits\.ephemeral-storage: 100Gi/limits.ephemeral-storage: 16Gi/;
  ' "$STATE/fn-test.yaml"
  for want in 'value: "3"' 'value: "1"' 'value: "120000"' 'pods: "8"' 'requests.cpu: "1800m"'; do
    grep -q -- "$want" "$STATE/fn-test.yaml" || { echo "test sizing not applied ($want)" >&2; exit 1; }
  done
  if grep -Eq '(^|[^-])fn-(system|sandboxes)([^-]|$)|kind: RuntimeClass' "$STATE/fn-test.yaml"; then echo "rendered test set touches the real install" >&2; exit 1; fi
  if [ "${FN_TEST_NO_ADMISSION:-}" = 1 ]; then
    # Without the right to create the cluster-scoped admission policy: leave it out (the admission phase is skipped).
    python3 -c 'import sys; p=sys.argv[1]; d=open(p).read().split("\n---\n"); open(p,"w").write("\n---\n".join(x for x in d if "kind: ValidatingAdmissionPolicy" not in x))' "$STATE/fn-test.yaml"
  fi
  log "rendered $(grep -c '^kind:' "$STATE/fn-test.yaml") objects into $STATE/fn-test.yaml"
}

up() {
  health
  render_test
  log "apply namespaces"
  python3 -c 'import sys; print("\n---\n".join(d for d in open(sys.argv[1]).read().split("\n---\n") if "\nkind: Namespace\n" in "\n" + d + "\n"))' "$STATE/fn-test.yaml" >"$STATE/namespaces.yaml"
  grep -c '^kind: Namespace' "$STATE/namespaces.yaml" | grep -qx 2 || { echo "expected two namespaces" >&2; exit 1; }
  k apply -f "$STATE/namespaces.yaml"
  k wait --for=jsonpath='{.status.phase}'=Active namespace/$SYS namespace/$SBX --timeout=60s
  for n in router egress runtime; do openssl rand -hex 32 | tr -d '\n' >"$STATE/key-$n"; done
  k -n $SYS create secret generic fn-keys --from-file=router-key="$STATE/key-router" --from-file=egress-key="$STATE/key-egress" --from-file=runtime-token="$STATE/key-runtime" --dry-run=client -o yaml | k apply -f - >/dev/null
  log "apply the test install"
  k apply -f "$STATE/fn-test.yaml"
  k -n $SYS rollout status deploy/fn-router --timeout=180s
  k -n $SYS rollout status deploy/fn-egress --timeout=180s
  k -n $SYS get pods -o wide | tee -a "$STATE/run.log"
  health
}

forward() {
  k -n $SYS port-forward svc/fn-router 18080:8080 >"$STATE/pf.log" 2>&1 &
  echo $! >"$STATE/pf.pid"
  for _ in $(seq 1 30); do curl -sf http://127.0.0.1:18080/healthz >/dev/null && return 0; sleep 1; done
  echo "port-forward to the router failed" >&2; return 1
}
unforward() { [ -f "$STATE/pf.pid" ] && kill "$(cat "$STATE/pf.pid")" 2>/dev/null || true; rm -f "$STATE/pf.pid"; }

targets() {
  local dns api_svc api_pod nodes_int nodes_pub
  dns=$(k -n kube-system get svc kube-dns -o jsonpath='{.spec.clusterIP}')
  api_svc=$(kubectl --kubeconfig "$HOME/.kube/basefyio-batuhan.kubeconfig" -n basefyio-app get svc api -o jsonpath='{.spec.clusterIP}')
  api_pod=$(kubectl --kubeconfig "$HOME/.kube/basefyio-batuhan.kubeconfig" -n basefyio-app get pods -l app=api -o jsonpath='{.items[0].status.podIP}')
  nodes_int=$(k get nodes -o jsonpath='{range .items[*]}{.status.addresses[?(@.type=="InternalIP")].address}{","}{end}')
  nodes_pub=$(k get nodes -o jsonpath='{range .items[*]}{.status.addresses[?(@.type=="ExternalIP")].address}{","}{end}')
  python3 - "$dns" "$api_svc" "$api_pod" "$nodes_int" "$nodes_pub" "${FN_LB_IPS:-}" "$FN_API_SERVER_CIDRS" >"$STATE/targets.json" <<'PY'
import json, sys
dns, api_svc, api_pod, ni, npub, lbs, apis = sys.argv[1:]
sp = lambda s: [x for x in s.split(',') if x]
print(json.dumps({
  'kubeDns': dns, 'apiServers': [c.split('/')[0] for c in sp(apis)],
  'nodeInternal': sp(ni), 'nodePublic': sp(npub), 'loadBalancers': sp(lbs),
  'otherPods': [{'host': api_svc, 'port': 4000}, {'host': api_pod, 'port': 4000}],
}))
PY
}

test_fn() {
  targets
  forward
  trap unforward RETURN
  log "harness (two synthetic projects)"
  FN_ROUTER_KEY="$(cat "$STATE/key-router")" FN_EGRESS_KEY="$(cat "$STATE/key-egress")" \
    node "$here/harness.mjs" --router http://127.0.0.1:18080 --proxy "http://fn-egress.$SYS.svc:3128" \
    --targets "$STATE/targets.json" --out "$STATE/harness.json" --keep yes | tee "$STATE/harness.txt" || true
  log "sandbox pods after the harness"
  k -n $SBX get pods -o custom-columns=NAME:.metadata.name,ROLE:.metadata.labels.basefyio\\.com/role,RC:.spec.runtimeClassName,NODE:.spec.nodeName,SA:.spec.automountServiceAccountToken,DNS:.spec.dnsPolicy,RO:.spec.containers[0].securityContext.readOnlyRootFilesystem,PHASE:.status.phase | tee -a "$STATE/run.log"
  for p in $(k -n $SBX get pods -l basefyio.com/role=sandbox -o name); do
    log "$p kernel: $(k -n $SBX exec "$p" -- cut -c1-50 /proc/version 2>&1 | head -1)"
  done
}

native() {
  targets
  local name=s8-attacker egress router dns blocked open b_ip
  sed -e "s#@NAME@#$name#" -e "s#@NS@#$SBX#" -e "s#@IMAGE@#$RUNTIME_IMAGE#" "$here/attacker-pod.yaml" | k apply -f -
  k -n $SBX wait --for=condition=Ready pod/$name --timeout=120s
  dns=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["kubeDns"])' "$STATE/targets.json")
  egress="$(k -n $SYS get svc fn-egress -o jsonpath='{.spec.clusterIP}'):3128"
  router="$(k -n $SYS get svc fn-router -o jsonpath='{.spec.clusterIP}'):8080"
  b_ip=$(k -n $SBX get pods -l basefyio.com/role=sandbox -o jsonpath='{.items[0].status.podIP}' 2>/dev/null || true)
  blocked=$(python3 - "$STATE/targets.json" "$b_ip" "$(k -n $SYS get pods -l app=fn-router -o jsonpath='{.items[0].status.podIP}')" <<'PY'
import json, sys
t = json.load(open(sys.argv[1])); b_ip, router_pod = sys.argv[2], sys.argv[3]
out = [f'{a}:6443' for a in t['apiServers']] + ['10.43.0.1:443', f"{t['kubeDns']}:53", '169.254.169.254:80', '1.1.1.1:443', '1.1.1.1:80']
out += [f'{n}:10250' for n in t['nodeInternal']] + [f'{n}:443' for n in t['nodePublic']] + [f'{n}:80' for n in t['nodePublic'][:3]]
out += [f'{n}:443' for n in t['loadBalancers']] + [f"{p['host']}:{p['port']}" for p in t['otherPods']]
if b_ip: out.append(f'{b_ip}:9000')
if router_pod: out.append(f'{router_pod}:9000')
print(','.join(out))
PY
)
  open="$egress,$router"
  log "native checks in $name (gVisor + NetworkPolicy, no Deno layer)"
  k -n $SBX exec -i $name -- bash -s -- "$blocked" "$open" "$dns" "$router" "$egress" <"$here/native-checks.sh" | tee "$STATE/native.txt"
}

admission() {
  log "admission: bad pods (server dry run: the policy runs, nothing is created)"
  local base="$STATE/good-pod.yaml"
  sed -e "s#@NAME@#s8-adm#" -e "s#@NS@#$SBX#" -e "s#@IMAGE@#$RUNTIME_IMAGE#" "$here/attacker-pod.yaml" >"$base"
  try() { # name, perl expression applied to the good pod
    local out
    out=$(perl -0pe "$2" "$base" | k create --dry-run=server -f - 2>&1 || true)
    printf '%-34s %s\n' "$1" "$(echo "$out" | tr '\n' ' ' | cut -c1-170)" | tee -a "$STATE/admission.txt"
  }
  : >"$STATE/admission.txt"
  try good-pod 's/x/x/'
  try no-runtime-class 's/  runtimeClassName: gvisor-fn\n//'
  try other-runtime-class 's/runtimeClassName: gvisor-fn/runtimeClassName: gvisor/'
  try image-by-tag "s#image: \"[^\"]+\"#image: \"ghcr.io/talyaglobal/basefyio-fn-runtime:latest\"#"
  try other-image "s#image: \"[^\"]+\"#image: \"docker.io/library/busybox\\@sha256:$(printf 'a%.0s' $(seq 64))\"#"
  try sa-token 's/automountServiceAccountToken: false/automountServiceAccountToken: true/'
  try service-links 's/enableServiceLinks: false/enableServiceLinks: true/'
  try cluster-dns 's/dnsPolicy: None/dnsPolicy: ClusterFirst/; s/  dnsConfig:[^\n]*\n//'
  try no-node-selector 's/  nodeSelector:[^\n]*\n//'
  try no-part-of-label 's/    app.kubernetes.io\/part-of: basefyio-functions\n//'
  try host-path 's/emptyDir: \{ sizeLimit: 512Mi \}/hostPath: { path: \/tmp }/'
  try writable-root 's/readOnlyRootFilesystem: true/readOnlyRootFilesystem: false/'
  try privilege-escalation 's/allowPrivilegeEscalation: false/allowPrivilegeEscalation: true/'
  try init-container 's/  containers:\n/  initContainers: [{ name: i, image: "ghcr.io\/talyaglobal\/basefyio-fn-runtime\@'"$FN_RUNTIME_DIGEST"'", command: [sh] }]\n  containers:\n/'
  try host-network 's/  restartPolicy: Never\n/  restartPolicy: Never\n  hostNetwork: true\n/'
  log "admission: updates of a running function pod (s8-attacker)"
  upd() {
    local out
    out=$(k -n $SBX patch pod s8-attacker --dry-run=server --type=json -p "$2" 2>&1 || true)
    printf '%-34s %s\n' "update:$1" "$(echo "$out" | tr '\n' ' ' | cut -c1-170)" | tee -a "$STATE/admission.txt"
  }
  upd image "[{\"op\":\"replace\",\"path\":\"/spec/containers/0/image\",\"value\":\"ghcr.io/talyaglobal/basefyio-fn-runtime@sha256:$(printf 'b%.0s' $(seq 64))\"}]"
  upd label-change '[{"op":"replace","path":"/metadata/labels/basefyio.com~1role","value":"sandbox"}]'
  upd label-add '[{"op":"add","path":"/metadata/labels/extra","value":"x"}]'
  upd toleration-add '[{"op":"add","path":"/spec/tolerations/-","value":{"key":"x","operator":"Exists","effect":"NoSchedule"}}]'
  upd annotation '[{"op":"add","path":"/metadata/annotations","value":{"basefyio.com/in-use-until":"2026-12-15T00:00:00Z"}}]'
}

bombs() {
  # Each in its own pod, bounded by the pod's limits (1 CPU, 512Mi, 512Mi scratch); the node and the rest must not notice.
  local i cmd
  for i in fork memory disk; do
    case $i in
      fork) cmd='timeout 30 bash -c "b(){ b|b & }; b" >/dev/null 2>&1; sleep 2; echo survived; ls /proc | grep -c "^[0-9]"' ;;
      memory) cmd='deno eval "const a=[]; for(;;) a.push(new Uint8Array(1<<24).fill(1))"; echo exit=$?' ;;
      disk) cmd='dd if=/dev/zero of=/tmp/fill bs=1M count=900 2>&1 | tail -1; sleep 75; echo still-running' ;;
    esac
    sed -e "s#@NAME@#s8-bomb-$i#" -e "s#@NS@#$SBX#" -e "s#@IMAGE@#$RUNTIME_IMAGE#" "$here/attacker-pod.yaml" | k apply -f -
    k -n $SBX wait --for=condition=Ready pod/s8-bomb-$i --timeout=120s
    log "bomb $i"
    k -n $SBX exec s8-bomb-$i -- bash -c "$cmd" 2>&1 | tail -3 | tee -a "$STATE/bombs.txt" || true
    sleep 5
    log "after $i: pod $(k -n $SBX get pod s8-bomb-$i -o jsonpath='{.status.phase}/{.status.reason}/{.status.containerStatuses[0].state}' 2>&1 | cut -c1-200)"
    log "after $i: node $(k get node $FN_NODE -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}')"
    log "after $i: router $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:18080/healthz 2>/dev/null || echo no-forward) sandboxes $(k -n $SBX get pods -l basefyio.com/role=sandbox --no-headers 2>/dev/null | awk '{print $3}' | tr '\n' ' ')"
    health
    k -n $SBX delete pod s8-bomb-$i --wait=true --timeout=60s >/dev/null 2>&1 || true
  done
}

measure() {
  log "kubelet summary of the function node (pod cgroups include the gVisor sentry, systemd-cgroup = true)"
  k get --raw "/api/v1/nodes/$FN_NODE/proxy/stats/summary" | python3 -c '
import json, sys
s = json.load(sys.stdin)
n = s["node"]; print("node memory workingSet MiB", round(n["memory"]["workingSetBytes"]/2**20), "cpu mcores", round(n["cpu"]["usageNanoCores"]/1e6))
for p in s["pods"]:
  if p["podRef"]["namespace"] in ("basefyio-fn-test",):
    m = p.get("memory", {}); c = p.get("cpu", {})
    print(p["podRef"]["name"], "workingSet MiB", round(m.get("workingSetBytes", 0)/2**20, 1), "rss MiB", round(m.get("rssBytes", 0)/2**20, 1), "cpu mcores", round(c.get("usageNanoCores", 0)/1e6))
' | tee -a "$STATE/measure.txt"
  k -n $SBX get events --sort-by=.lastTimestamp -o custom-columns=T:.lastTimestamp,OBJ:.involvedObject.name,REASON:.reason,MSG:.message | grep -E 'Pulled|Pulling|Created|Started|Evicted|OOM|Killing' | tail -40 | tee -a "$STATE/measure.txt"
}

reap() {
  log "waiting for the router's idle sweep (FN_K8S_IDLE_MS=120000, sweep every 60 s)"
  for _ in $(seq 1 30); do
    local n
    n=$(k -n $SBX get pods -l app.kubernetes.io/part-of=basefyio-functions,basefyio.com/role=sandbox --no-headers 2>/dev/null | wc -l | tr -d ' ')
    log "sandbox pods left: $n; build pods: $(k -n $SBX get pods -l basefyio.com/role=build --no-headers 2>/dev/null | wc -l | tr -d ' ')"
    [ "$n" = 0 ] && return 0
    sleep 20
  done
  echo "sandboxes not reaped in 10 minutes" >&2
  return 1
}

down() {
  unforward
  log "delete the test install"
  if [ "${FN_TEST_NO_ADMISSION:-}" != 1 ]; then
    k delete validatingadmissionpolicybinding fn-sandbox-pods-$SBX --ignore-not-found
    k delete validatingadmissionpolicy fn-sandbox-pods-$SBX --ignore-not-found
  fi
  k delete namespace $SBX $SYS --ignore-not-found --wait=true --timeout=180s
  for o in "namespace/$SBX" "namespace/$SYS"; do
    log "$o: $(k get "$o" 2>&1 | tail -1 | cut -c1-80)"
  done
  rm -f "$STATE"/key-*
  health
}

case "${1:-}" in
  render) render_test ;;
  up) up ;;
  test) test_fn ;;
  native) native ;;
  admission) admission ;;
  bombs) forward; bombs; unforward ;;
  measure) measure ;;
  reap) reap ;;
  down) down ;;
  all) trap down EXIT; up; test_fn; measure; native; [ "${FN_TEST_NO_ADMISSION:-}" = 1 ] || admission; forward; bombs; unforward; reap; measure ;;
  *) echo "usage: $0 up|test|native|admission|bombs|measure|reap|down|all" >&2; exit 2 ;;
esac
log "state: $STATE"
