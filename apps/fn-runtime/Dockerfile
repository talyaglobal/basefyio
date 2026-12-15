# basefyio functions runtime: the pinned deno engine plus the supervisor (plan 3.1; Stage 0 chose plain deno).
# The engine is pinned by digest; deploy/components.env records the same pin.
FROM denoland/deno:debian-2.9.9@sha256:e67caa938875cd44bfa65eb1eca61b5a3f8468da63180d0bdbec293523af3458

WORKDIR /opt/fn-runtime
COPY supervisor.ts build.ts bundler.ts tar.ts artefact.ts ./
COPY shim ./shim

# Runs as an unprivileged user with a read-only root. Function code, scratch files and sockets go to /tmp (a
# size-capped, noexec emptyDir or tmpfs). The build cache holds the bundler's native helper, so it lives on its own
# mount that allows exec (/var/cache/bf-build); function processes cannot write there.
RUN mkdir -p /var/cache/bf-build && chown 10001:10001 /var/cache/bf-build
USER 10001:10001
ENV DENO_DIR=/tmp/deno-supervisor \
    FN_WORK_DIR=/tmp/bf-fn \
    FN_SOCK_DIR=/tmp/bff \
    FN_BUILD_DENO_DIR=/var/cache/bf-build/deno \
    FN_BUILD_WORK_DIR=/var/cache/bf-build/work \
    FN_RUNTIME_PORT=9000 \
    DENO_NO_UPDATE_CHECK=1 \
    NO_COLOR=1
EXPOSE 9000
HEALTHCHECK --interval=10s --timeout=3s CMD ["deno", "eval", "const r = await fetch('http://127.0.0.1:9000/healthz'); Deno.exit(r.ok ? 0 : 1)"]
ENTRYPOINT ["deno", "run", "--allow-all", "--no-prompt", "/opt/fn-runtime/supervisor.ts"]
