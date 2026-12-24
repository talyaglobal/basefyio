#!/usr/bin/env bash
# Measure a deploy from the outside: every few seconds, the sign-in page, the dashboard, the API health
# route and the website are requested; every answer is logged with its time.
#
# The website is asked for its version route (`site`) in every round and for the home page (`home`) every
# HOME_EVERY seconds (default 15): the home page is rendered for each request, and asking for it in every round
# was most of the website's CPU load during a release (measured 2026-12-23).
#
#   scripts/ops/deploy-probe.sh start <logfile> [seconds]   run it in the background BEFORE pushing to production
#   scripts/ops/deploy-probe.sh report <logfile>            count the answers; list every failure and slow answer, and where it was lost
#
# Set E2E_EMAIL and E2E_PASSWORD (our own test account) to measure a signed-in request too: during a roll those can
# fail while every public address answers.
#
# The uptime target is 99.99% (docs/ops/zero-downtime-deploys.md): any answer in the report is an
# incident to explain. Hosts default to basefyio.com; set DOMAIN for another install.
set -uo pipefail
DOMAIN="${DOMAIN:-basefyio.com}"
CONTROL="${CONTROL:-https://one.one.one.one/}"
HOME_EVERY="${HOME_EVERY:-15}"

case "${1:-}" in
  start)
    out="${2:?logfile}"; secs="${3:-900}"; : > "$out"
    end=$((SECONDS + secs))
    # An unrelated host, asked at the same time: when it stalls too, the network of this machine did it, not the platform.
    ( while [ "$SECONDS" -lt "$end" ]; do
        at=$(date +%s); r=$(curl -s -o /dev/null -m 10 -w '%{http_code} %{time_connect} %{time_total}' "$CONTROL" 2>/dev/null); rc=$?
        set -- ${r:-000 0 0}; echo "$at $1 control $2 $3 $rc" >> "$out"; sleep 1
      done ) &
    # With the test account's E2E_EMAIL and E2E_PASSWORD set, a signed-in request as well.
    if [ -n "${E2E_EMAIL:-}" ] && [ -n "${E2E_PASSWORD:-}" ]; then
      node "$(dirname "$0")/signed-in-probe.mjs" "$out" "$secs" &
    fi
    next_home=$SECONDS
    while [ "$SECONDS" -lt "$end" ]; do
      targets=("app https://app.$DOMAIN/login" "dash https://app.$DOMAIN/dashboard" "api https://api.$DOMAIN/api/health" "site https://$DOMAIN/api/version")
      if [ "$SECONDS" -ge "$next_home" ]; then targets+=("home https://$DOMAIN/"); next_home=$((SECONDS + HOME_EVERY)); fi
      for t in "${targets[@]}"; do
        set -- $t
        # time sent, code, host, seconds to connect, seconds in all, curl exit code
        at=$(date +%s)
        r=$(curl -s -o /dev/null -m 10 -w '%{http_code} %{time_connect} %{time_total}' "$2" 2>/dev/null); rc=$?
        set -- "$1" ${r:-000 0 0}
        echo "$at $2 $1 $3 $4 $rc" >> "$out"
      done
      sleep 0.6
    done
    wait
    ;;
  report)
    out="${2:?logfile}"
    python3 - "$out" <<'PY'
import collections, datetime, sys
rows = [r for r in (l.split() for l in open(sys.argv[1])) if len(r) in (3, 6)]  # 3: logs of the older format
control = [r for r in rows if r[2] == 'control']
rows = [r for r in rows if r[2] != 'control']
if not rows:
    sys.exit("no answers logged")
t = lambda e: datetime.datetime.fromtimestamp(int(e), datetime.timezone.utc).strftime('%H:%M:%S')
print(f"{len(rows)} requests, {t(rows[0][0])} to {t(rows[-1][0])} UTC")
c = collections.Counter((r[2], r[1]) for r in rows)
for k in sorted(c):
    print(f"  {k[0]:6} {k[1]} x{c[k]}")

def span(r):
    return int(r[0]), int(r[0]) + float(r[4])

# When the control host was slow to connect or did not answer.
stalls = [span(r) for r in control if r[1] == '000' or float(r[3]) > 1]

def local(r):
    if len(r) == 3:
        return False
    a, b = span(r)
    return any(a <= e + 1 and s <= b + 1 for s, e in stalls)

def why(r):
    return detail(r) + ('  [the control host stalled too: local network]' if local(r) else '')

def detail(r):
    if len(r) == 3:
        return ''
    connect, total, rc = float(r[3]), float(r[4]), r[5]
    if r[1] == '000':
        # curl reports a connect time of 0 when the TCP connection never opened: no pod was involved yet.
        where = 'no TCP connection (network or load balancer)' if connect == 0 else f'connected in {connect:.1f}s, then no answer (ingress or pod)'
        return f'  after {total:.1f}s, curl {rc}: {where}'
    return f'  {total:.1f}s in all, {connect:.1f}s to connect'

bad = [r for r in rows if r[1][0] not in '23']
print(f"not 2xx/3xx: {len(bad)}")
if control:
    print(f"  of these while the control host stalled too: {sum(map(local, bad))} ({len(control)} control requests, {len(stalls)} stalled)")
for r in bad:
    print(f"  {t(r[0])} {r[1]} {r[2]}{why(r)}")
slow = [r for r in rows if r not in bad and len(r) == 6 and float(r[4]) > 2]
print(f"answered, but slower than 2s: {len(slow)}")
for r in slow:
    print(f"  {t(r[0])} {r[1]} {r[2]}{why(r)}")
PY
    ;;
  *)
    echo "usage: $0 start <logfile> [seconds] | report <logfile>" >&2; exit 64 ;;
esac
