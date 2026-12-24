#!/usr/bin/env bash
# The Keycloak servers of apps/platform-api/test/keycloak-upgrade.test.mjs, as containers. The test calls this
# script (KEYCLOAK_SERVERS) between its steps and does the waiting itself; every command returns at once.
#
#   start-old        24.0.5 in production mode, one node, sessions in memory only
#   stop-old         stops and removes it
#   start-new a|b    a node of the new image on the same database (a: 8080/9000, b: 8081/9001)
#   stop-new         stops both nodes, keeps the containers
#   resume-new       starts them again
#   start-bare       one node, with the bare host name 24 was configured with (removes a and b)
#   logs             the last lines of every server (never contain tokens or passwords)
#
# Needs: NEW_IMAGE (built from docker/keycloak), DB_NETWORK (docker network where "postgres" resolves).
set -euo pipefail

OLD_IMAGE="${OLD_IMAGE:-quay.io/keycloak/keycloak:24.0.5}"
HOST=auth.example.test
COMMON=(-d --network "${DB_NETWORK:?}"
  -e KC_DB=postgres -e KC_DB_URL=jdbc:postgresql://postgres:5432/keycloak
  -e KC_DB_USERNAME=keycloak -e KC_DB_PASSWORD=keycloak
  -e KC_HEALTH_ENABLED=true -e KC_METRICS_ENABLED=true
  -e KC_HTTP_ENABLED=true -e KC_PROXY_HEADERS=xforwarded)

case "${1:-}" in
  start-old)
    docker run "${COMMON[@]}" --name kc-old -p 8080:8080 \
      -e KC_CACHE=local -e KC_HOSTNAME="$HOST" -e KC_HOSTNAME_STRICT=true \
      -e KEYCLOAK_ADMIN=admin -e KEYCLOAK_ADMIN_PASSWORD=admin \
      "$OLD_IMAGE" start ;;
  stop-old)
    docker logs --tail 40 kc-old
    docker stop -t 30 kc-old && docker rm kc-old ;;
  start-new)
    case "${2:-}" in
      a) ports=(-p 8080:8080 -p 9000:9000) ;;
      b) ports=(-p 8081:8080 -p 9001:9000) ;;
      *) echo "start-new a|b" >&2; exit 2 ;;
    esac
    docker run "${COMMON[@]}" --name "kc-new-$2" "${ports[@]}" -e KC_HOSTNAME="https://$HOST" "${NEW_IMAGE:?}" ;;
  stop-new) docker stop -t 30 kc-new-a kc-new-b ;;
  resume-new) docker start kc-new-a kc-new-b ;;
  start-bare)
    docker rm -f kc-new-a kc-new-b
    docker run "${COMMON[@]}" --name kc-bare -p 8080:8080 -p 9000:9000 -e KC_HOSTNAME="$HOST" "${NEW_IMAGE:?}" ;;
  logs)
    for c in kc-old kc-new-a kc-new-b kc-bare; do
      docker inspect "$c" >/dev/null 2>&1 || continue
      echo "::group::$c ($(docker inspect -f '{{.State.Status}}, exit {{.State.ExitCode}}' "$c"))"
      docker logs --tail 150 "$c" 2>&1
      echo "::endgroup::"
    done ;;
  *) sed -n '2,15p' "$0"; exit 2 ;;
esac
