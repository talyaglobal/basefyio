# basefyio functions runtime: the pinned deno engine plus the supervisor (plan 3.1; Stage 0 chose plain deno).
# The engine is pinned by digest; deploy/components.env records the same pin.
FROM denoland/deno:debian-2.9.9@sha256:e67caa938875cd44bfa65eb1eca61b5a3f8468da63180d0bdbec293523af3458

WORKDIR /opt/fn-runtime
COPY supervisor.ts build.ts tar.ts ./
COPY shim ./shim

# Runs as an unprivileged user with a read-only root; everything it writes goes to /tmp (a size-capped
# emptyDir or tmpfs): loaded bundles, function sockets, the build cache.
USER 10001:10001
ENV DENO_DIR=/tmp/deno-supervisor \
    FN_WORK_DIR=/tmp/bf-fn \
    FN_SOCK_DIR=/tmp/bff \
    FN_BUILD_DENO_DIR=/tmp/bf-fn-build-cache \
    FN_RUNTIME_PORT=9000 \
    DENO_NO_UPDATE_CHECK=1 \
    NO_COLOR=1
EXPOSE 9000
HEALTHCHECK --interval=10s --timeout=3s CMD ["deno", "eval", "const r = await fetch('http://127.0.0.1:9000/healthz'); Deno.exit(r.ok ? 0 : 1)"]
ENTRYPOINT ["deno", "run", "--allow-all", "--no-prompt", "/opt/fn-runtime/supervisor.ts"]
