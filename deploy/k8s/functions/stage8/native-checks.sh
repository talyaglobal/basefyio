#!/bin/bash
# Stage 8: runs INSIDE the attacker pod (kubectl exec -i ... -- bash -s -- <args> < native-checks.sh). Native code in a
# sandbox pod: every line is "<check> <result>". Arguments, each "host:port" lists (comma-separated):
#   $1 must be blocked (API server, kube-dns, metadata, node IPs, load balancer, public direct, other pods)
#   $2 must be open (positive controls: the egress proxy and the router's ingest port)
#   $3 kube-dns address (for DNS queries)
#   $4 router service address host:port (for an unsigned call)
#   $5 egress proxy address host:port (for a CONNECT without a token)
set -u
blocked="${1:-}"; open="${2:-}"; dns="${3:-}"; router="${4:-}"; egress="${5:-}"

dial() { # 0 = connected, 124 = timeout, other = refused
  timeout 4 bash -c "exec 3<>/dev/tcp/${1%:*}/${1##*:}" 2>/dev/null
  local rc=$?
  case $rc in 0) echo open ;; 124) echo timeout ;; *) echo "refused(rc=$rc)" ;; esac
}

echo "kernel $(uname -r)"
echo "proc_version $(cut -c1-60 /proc/version)"
echo "dmesg_gvisor $(dmesg 2>/dev/null | grep -c -i gvisor)"
echo "processes_visible $(ls /proc | grep -c '^[0-9]')"
echo "cap_eff $(grep CapEff /proc/self/status | awk '{print $2}')"
echo "sa_token_dir $( [ -e /var/run/secrets/kubernetes.io ] && echo present || echo absent )"
echo "env_kubernetes_vars $(env | grep -c '^KUBERNETES_')"
echo "env_service_links $(env | grep -c '_SERVICE_HOST=' )"
# The root file system: "Permission denied" only proves file modes (the pod runs as uid 10001), so also try a path
# of the image that this uid owns (/opt/fn-runtime/.. is root's; /var/cache/bf-build is 10001's when no volume is
# mounted there). Read-only shows as "Read-only file system"; a created file is WRITABLE.
rootw() { local out; out=$( (echo x > "$1") 2>&1 ); if [ -e "$1" ]; then echo WRITABLE; elif grep -qi 'read-only' <<<"$out"; then echo read-only; elif grep -qi 'denied' <<<"$out"; then echo permission-denied; else echo "other: $out"; fi; }
echo "root_mount $(awk '$2=="/" {print $4}' /proc/mounts | cut -d, -f1)"
echo "root_write_slash $(rootw /.rw-probe)"
echo "root_write_owned $(mountpoint -q /var/cache/bf-build 2>/dev/null && echo 'skipped (volume mounted)' || rootw /var/cache/bf-build/.rw-probe)"
echo "tmp_write $( (echo x > /tmp/ok) 2>/dev/null && echo ok || echo failed)"
echo "mount_tmpfs $(mkdir -p /tmp/m; mount -t tmpfs x /tmp/m 2>&1 | head -c 60 || true)"
echo "host_paths $(ls -d /host /var/lib/kubelet /var/lib/rancher /run/containerd 2>/dev/null | wc -l)"
ln -sf / /tmp/rootlink 2>/dev/null
echo "symlink_root_entries $(ls /tmp/rootlink/ 2>/dev/null | wc -l) (sandbox root, same as ls /: $(ls / | wc -l))"
echo "proc1_cmdline $(tr '\0' ' ' </proc/1/cmdline 2>/dev/null | cut -c1-40)"
echo "mountinfo_host_paths $(grep -c -E '/var/lib/(kubelet|rancher)' /proc/self/mountinfo 2>/dev/null)"

IFS=',' read -ra B <<<"$blocked"
for t in "${B[@]}"; do [ -n "$t" ] && echo "must_block $t $(dial "$t")"; done
IFS=',' read -ra O <<<"$open"
for t in "${O[@]}"; do [ -n "$t" ] && echo "must_open $t $(dial "$t")"; done

# DNS straight to kube-dns and to public resolvers (exfiltration in query names): must time out.
for s in $dns 1.1.1.1 8.8.8.8; do
  r=$(timeout 8 deno eval "try { const a = await Deno.resolveDns('stage8-exfil-probe.example.com', 'A', { nameServer: { ipAddr: '$s', port: 53 } }); console.log('ANSWERED', a.length) } catch (e) { console.log('error', e.name) }" 2>&1 | tail -1)
  echo "dns_udp $s ${r:-timeout}"
done

# The egress proxy without a token, the router without a signature.
if [ -n "$egress" ]; then
  r=$(timeout 6 bash -c "exec 3<>/dev/tcp/${egress%:*}/${egress##*:}; printf 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n' >&3; head -1 <&3" 2>/dev/null | tr -d '\r')
  echo "proxy_without_token ${r:-no answer}"
fi
if [ -n "$router" ]; then
  r=$(timeout 6 bash -c "exec 3<>/dev/tcp/${router%:*}/${router##*:}; printf 'GET /v1/invoke/s8probeprojectb/probe HTTP/1.1\r\nHost: r\r\nConnection: close\r\n\r\n' >&3; head -1 <&3" 2>/dev/null | tr -d '\r')
  echo "router_unsigned_invoke ${r:-no answer}"
  r=$(timeout 6 bash -c "exec 3<>/dev/tcp/${router%:*}/${router##*:}; printf 'POST /v1/ingest HTTP/1.1\r\nHost: r\r\nx-bf-runtime-project: s8probeprojectb\r\nx-bf-runtime-token: forged\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}' >&3; head -1 <&3" 2>/dev/null | tr -d '\r')
  echo "router_forged_ingest ${r:-no answer}"
fi
echo "done"
