# Pinned to an Alpine release that still ships postgresql16-client in its main repository:
# the floating node:22-alpine tag moved to a release without it and the image stopped building.
FROM node:22-alpine3.22 AS base
# Two PostgreSQL clients side by side (both in 3.22 main): 16 stays the default on PATH, so every existing use
# (the Supabase import, psql, pg_restore) runs exactly the binary it ran before. 17 lives in
# /usr/libexec/postgresql17 for the PostgreSQL migration source, which picks the oldest client at least as new
# as the source (pg_dump refuses a newer server). Installing both makes the newer one the default, hence
# set-default 16; the checks stop the build if either client is not where the code looks.
RUN apk add --no-cache openssl postgresql16-client postgresql17-client \
 && pg_versions set-default 16 \
 && pg_dump --version | grep -q ' 16\.' \
 && /usr/libexec/postgresql17/pg_dump --version | grep -q ' 17\.'
WORKDIR /app

# Build the data-engine package first
FROM base AS data-engine-build
WORKDIR /packages/data-engine
COPY packages/data-engine/package.json packages/data-engine/package-lock.json* ./
RUN npm install
COPY packages/data-engine/ .
RUN npm run build

FROM base AS deps
# Install exactly what package-lock.json pins, so the image runs the versions CI tested. The stage mirrors the
# repository layout so the lockfile's "file:../../…" entries match; npm links data-engine, and the link is replaced
# by an absolute one that also holds in the later stages. packages/i18n is plain JSON and CommonJS without
# dependencies: its link is replaced by a real copy, so it travels with node_modules.
WORKDIR /repo/apps/platform-api
COPY --from=data-engine-build /packages/data-engine /repo/packages/data-engine
COPY --from=data-engine-build /packages/data-engine /packages/data-engine
COPY packages/i18n /repo/packages/i18n
COPY vendor /repo/vendor
COPY apps/platform-api/package.json apps/platform-api/package-lock.json ./
RUN npm ci \
 && rm -rf node_modules/@basefyio/data-engine \
 && ln -s /packages/data-engine node_modules/@basefyio/data-engine \
 && rm -rf node_modules/@basefyio/i18n \
 && cp -R /repo/packages/i18n node_modules/@basefyio/i18n

FROM base AS build
COPY --from=deps /repo/apps/platform-api/node_modules ./node_modules
COPY --from=deps /packages/data-engine /packages/data-engine
COPY apps/platform-api/ .
RUN sed -i 's|file:../../packages/data-engine|file:/packages/data-engine|g' package.json
# The type-check needs ~2.1 GB; V8's default limit on the build host is ~2 GB,
# so `nest build` ran out of heap (v3.1.4 deploy). Build stage only.
RUN NODE_OPTIONS=--max-old-space-size=3072 npm run build

FROM base AS runner
ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=1536"
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /packages/data-engine /packages/data-engine
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/scripts/migrate.mjs ./scripts/migrate.mjs
# Ensure peer dependencies (pg, mongodb) are resolvable from the data-engine
# package — it lives outside /app, so Node's upward walk never reaches
# /app/node_modules without these links.
RUN mkdir -p /packages/data-engine/node_modules && \
    ln -sf /app/node_modules/pg /packages/data-engine/node_modules/pg && \
    ln -sf /app/node_modules/pg-protocol /packages/data-engine/node_modules/pg-protocol && \
    ln -sf /app/node_modules/pg-pool /packages/data-engine/node_modules/pg-pool && \
    ln -sf /app/node_modules/pg-types /packages/data-engine/node_modules/pg-types && \
    ln -sf /app/node_modules/mongodb /packages/data-engine/node_modules/mongodb && \
    ln -sf /app/node_modules/bson /packages/data-engine/node_modules/bson

EXPOSE 4000
# Versioned migrations (prisma/migrations) at every start: a database built by
# the old `db push` start command is baselined once, then `migrate deploy`
# applies only committed SQL. A failed migration stops the container instead of
# starting the API on a half-applied schema. Nothing is dropped implicitly.
CMD ["sh", "-c", "node scripts/migrate.mjs && exec node dist/main"]
