# Keycloak with its build step already done: the official image after `kc.sh build`, nothing added.
#
# The stock image, started with plain `start`, runs that build at every boot, which takes most of the start-up time
# (minutes on a busy host). Here it happens once, so a pod starts with `start --optimized`.
#
# Built in: the database vendor, health and metrics. `--optimized` does not change build-time options at start, so a
# deployment must not set other values for KC_DB, KC_HEALTH_ENABLED or KC_METRICS_ENABLED. Everything else
# (KC_DB_URL, KC_DB_USERNAME, KC_DB_PASSWORD, KC_HOSTNAME, KC_PROXY_HEADERS, KC_HTTP_ENABLED) is given at run time.
#
# - KC_HOSTNAME must be a full URL (https://auth.example.com). With a bare name Keycloak 26 takes the scheme from each
#   request, and a token fetched over an internal http address then names another issuer.
# - Health and metrics are on the management port 9000, not on 8080.
# - The cache is left at its default: `ispn` with the `jdbc-ping` stack. Pods that share the database find
#   each other through it and talk on port 7800.
#
# The tag names the version, the digest fixes the build: a release tag on quay.io is sometimes rebuilt. Move both together,
# with KEYCLOAK_IMAGE_26 in deploy/components.env. CI (job keycloak-upgrade) builds this file and upgrades a
# 24.0.5 database with it; .github/workflows/build-keycloak-image.yml publishes it.
ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.4@sha256:d6fa62cdbf02f731d58ecc23d26dc90d3696a7bd839d6452189ad19b454bb165

FROM ${KEYCLOAK_IMAGE} AS builder
ENV KC_DB=postgres
ENV KC_HEALTH_ENABLED=true
ENV KC_METRICS_ENABLED=true
RUN /opt/keycloak/bin/kc.sh build

FROM ${KEYCLOAK_IMAGE}
COPY --from=builder /opt/keycloak/ /opt/keycloak/
ENV KC_DB=postgres
ENV KC_HEALTH_ENABLED=true
ENV KC_METRICS_ENABLED=true
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
