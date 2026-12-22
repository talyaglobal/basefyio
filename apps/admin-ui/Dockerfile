# Build from the repository root (context "."), like the website and the API:
#   docker build -f apps/admin-ui/Dockerfile .
# The dashboard depends on packages/ui and packages/i18n through "file:../../packages/*",
# and a file outside the build context cannot be copied.
#
# The image this release follows (normally :latest pinned by digest, passed by
# .github/workflows/build-app-images.yml). Its .next/static, which already holds the
# chunks of the builds before it, is merged into this image so browsers still running
# an older release find their chunks (docs/ops/next-skew-protection.md). A local build
# without the argument starts an empty history.
ARG PREVIOUS_IMAGE=no-previous-image

FROM node:20-alpine AS base
WORKDIR /app

FROM base AS no-previous-image
RUN mkdir -p /app/.next/static

FROM ${PREVIOUS_IMAGE} AS previous

FROM base AS deps
# Install exactly what package-lock.json pins (npm ci, no fallback to npm install).
# The stage mirrors the repo layout so the lockfile's "file:../../packages/*" entries
# match; npm links them, and the links are replaced by real copies so the next stage does
# not carry dangling symlinks. Both are plain CSS, JSON and CommonJS: no build step.
WORKDIR /repo/apps/admin-ui
COPY packages/ui /repo/packages/ui
COPY packages/i18n /repo/packages/i18n
COPY vendor /repo/vendor
COPY apps/admin-ui/package.json apps/admin-ui/package-lock.json ./
RUN npm ci \
  && rm -rf node_modules/@basefyio/ui node_modules/@basefyio/i18n \
  && cp -R /repo/packages/ui node_modules/@basefyio/ui \
  && cp -R /repo/packages/i18n node_modules/@basefyio/i18n

FROM base AS build
COPY --from=deps /repo/apps/admin-ui/node_modules ./node_modules
COPY apps/admin-ui/ .
ENV NEXT_TELEMETRY_DISABLED=1
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
# Which stage the product is in; "beta" shows the badge next to every mark.
ARG NEXT_PUBLIC_RELEASE_STAGE=ga
ENV NEXT_PUBLIC_RELEASE_STAGE=$NEXT_PUBLIC_RELEASE_STAGE
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
# The commit being built: becomes the Next.js build id and what /api/version reports.
ARG BUILD_SHA=
ENV BUILD_SHA=$BUILD_SHA
RUN mkdir -p public
# npm run build runs the prebuild checks (English UI, tours, a11y names, contrast classes) first.
RUN npm run build
# Keep the previous releases' hashed assets (last 5 builds or 7 days, whichever is more).
COPY --from=previous /app/.next/static /tmp/previous-static
RUN node scripts/merge-static-history.mjs --previous /tmp/previous-static --current .next/static \
      --build-id "$(cat .next/BUILD_ID)" \
  && rm -rf /tmp/previous-static

FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=build --chown=nextjs:nodejs /app/public ./public
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
CMD ["node", "server.js"]
