# The image this release follows (normally :latest pinned by digest, passed by
# .github/workflows/build-app-images.yml). Its .next/static, which already holds the
# chunks of the builds before it, is merged into this image so browsers still running
# an older release find their chunks (docs/ops/next-skew-protection.md). A local build
# without the argument starts an empty history.
ARG PREVIOUS_IMAGE=no-previous-image

FROM node:20-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

FROM base AS no-previous-image
RUN mkdir -p /app/.next/static

FROM ${PREVIOUS_IMAGE} AS previous

# Build the @basefyio/geo workspace package
FROM base AS geo
COPY packages/geo /geo
RUN cd /geo && npm ci && npm run build

FROM base AS deps
# Install exactly what package-lock.json pins (npm ci). `npm install` without the
# lockfile resolved the newest versions on every build, and a package published
# minutes earlier once failed the deploy with a registry 404.
# The stage mirrors the repo layout so the lockfile's "file:../../packages/geo",
# "file:../../packages/ui" and "file:../../packages/i18n" entries match; npm links them,
# and each link is replaced by a real copy so the next stage does not carry a dangling
# symlink. packages/ui and packages/i18n are plain CSS, JSON and CommonJS: no build step.
WORKDIR /repo/apps/website
COPY --from=geo /geo /repo/packages/geo
COPY packages/ui /repo/packages/ui
COPY packages/i18n /repo/packages/i18n
COPY apps/website/package.json apps/website/package-lock.json ./
RUN npm ci --ignore-scripts \
  && rm -rf node_modules/@basefyio/geo node_modules/@basefyio/ui node_modules/@basefyio/i18n \
  && cp -R /repo/packages/geo node_modules/@basefyio/geo \
  && cp -R /repo/packages/ui node_modules/@basefyio/ui \
  && cp -R /repo/packages/i18n node_modules/@basefyio/i18n

FROM base AS build
COPY --from=deps /repo/apps/website/node_modules ./node_modules
COPY apps/website/ .

ARG NEXT_PUBLIC_SITE_URL=https://basefyio.com
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}

ARG NEXT_PUBLIC_GA_MEASUREMENT_ID=G-99MKTVXWZV

# Which stage the product is in; "beta" shows the badge next to every mark.
ARG NEXT_PUBLIC_RELEASE_STAGE=ga
ENV NEXT_PUBLIC_RELEASE_STAGE=${NEXT_PUBLIC_RELEASE_STAGE}
ENV NEXT_PUBLIC_GA_MEASUREMENT_ID=${NEXT_PUBLIC_GA_MEASUREMENT_ID}

# The commit being built: becomes the Next.js build id and what /api/version reports.
ARG BUILD_SHA=
ENV BUILD_SHA=${BUILD_SHA}

RUN npm run build
# Keep the previous releases' hashed assets (last 5 builds or 7 days, whichever is more).
COPY --from=previous /app/.next/static /tmp/previous-static
RUN node scripts/merge-static-history.mjs --previous /tmp/previous-static --current .next/static \
      --build-id "$(cat .next/BUILD_ID)" \
  && rm -rf /tmp/previous-static

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=build /app/public ./public
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

CMD ["node", "server.js"]
