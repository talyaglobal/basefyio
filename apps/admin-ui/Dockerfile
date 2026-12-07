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
COPY package.json package-lock.json* ./
RUN npm ci || npm install

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
# Which stage the product is in; "beta" shows the badge next to every mark.
ARG NEXT_PUBLIC_RELEASE_STAGE=beta
ENV NEXT_PUBLIC_RELEASE_STAGE=$NEXT_PUBLIC_RELEASE_STAGE
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
# The commit being built: becomes the Next.js build id and what /api/version reports.
ARG BUILD_SHA=
ENV BUILD_SHA=$BUILD_SHA
RUN mkdir -p public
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
