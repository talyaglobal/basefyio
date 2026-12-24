import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import createNextIntlPlugin from 'next-intl/plugin';

const { version: RELEASE_VERSION } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// One id per build, shared by Next.js (generateBuildId: the App Router hard-navigates
// when the server's id differs from the page's) and by the version check
// (src/app/api/version, src/components/version-skew-guard.tsx). CI passes the commit
// sha as BUILD_SHA; a local build gets a one-off id, kept in process.env so every
// worker of the same build sees the same value. See docs/ops/next-skew-protection.md.
if (!process.env.BUILD_SHA) process.env.BUILD_SHA = `local-${Date.now().toString(36)}`;
const BUILD_ID = process.env.BUILD_SHA.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'local';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Do not announce the framework in an x-powered-by response header.
  poweredByHeader: false,
  output: 'standalone',
  generateBuildId: async () => BUILD_ID,
  env: {
    NEXT_PUBLIC_BUILD_ID: BUILD_ID,
    NEXT_PUBLIC_RELEASE_VERSION: RELEASE_VERSION,
  },
  // Title, description, canonical and Open Graph tags are always in the first <head>. By default Next.js sends them
  // later, inside <body>, to every reader but the crawlers on its own list, which lacks Googlebot and the AI crawlers.
  htmlLimitedBots: /.*/,
  // The docs pages, their Markdown twins and llms-full.txt read content/docs at request time. The translations
  // (content/i18n) are read by every page with a long text; one route that names them puts them in the server's folder.
  outputFileTracingIncludes: {
    '/docs/[[...slug]]': ['./content/docs/**/*', './content/i18n/**/*'],
    '/api/docs-md/[slug]': ['./content/docs/**/*'],
    '/api/docs-search': ['./content/docs/**/*'],
    '/llms-full.txt': ['./content/docs/**/*'],
  },
  // Reading a message on the server must not put next-intl's browser provider, and with it the
  // message formatter (13 kB gzipped), on the page: only the subtrees of ClientMessages load it.
  experimental: { optimizePackageImports: ['next-intl'] },
  // A React hydration bug in the react-dom that Next.js 15.5 carries; the loader explains it and when to delete it.
  webpack(config) {
    config.module.rules.push({
      test: /[\\/]next[\\/]dist[\\/]compiled[\\/]react-dom(-experimental)?[\\/]cjs[\\/]react-dom-client\.(production|development)\.js$/,
      use: fileURLToPath(new URL('./scripts/react-hydration-replay.cjs', import.meta.url)),
    });
    return config;
  },
  // No page uses next/image, so the optimizer (/_next/image) stays off.
  images: { unoptimized: true },
  async headers() {
    // HTML and RSC payloads are revalidated on every load so a browser never keeps the
    // HTML of an older release (version skew). Files with an extension (public/,
    // llms.txt), the generated icon and social images, /_next/* and /api/* keep their
    // own caching; hashed /_next/static files get Next's `public, max-age=31536000, immutable`.
    return [
      {
        source: '/((?!_next/|api/|.*\\..*|.*opengraph-image|.*twitter-image|apple-icon|icon$).*)',
        headers: [{ key: 'Cache-Control', value: 'private, no-cache, must-revalidate' }],
      },
      // No other site may frame these pages (clickjacking), and nothing is content-sniffed.
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
  // Browsers and crawlers ask for these fixed addresses regardless of the <link> tags.
  async rewrites() {
    return [
      { source: '/favicon.ico', destination: '/favicon.svg' },
      { source: '/apple-touch-icon.png', destination: '/apple-icon' },
      // The Markdown twin of a docs page: /docs/auth.md, and on the docs host /auth.md (the
      // middleware leaves paths with a dot alone, so the host is matched here).
      { source: '/docs/:slug([a-z0-9-]+).md', destination: '/api/docs-md/:slug' },
      { source: '/:slug([a-z0-9-]+).md', has: [{ type: 'host', value: 'docs\\..+' }], destination: '/api/docs-md/:slug' },
    ];
  },
  async redirects() {
    // Two posts lost "postgresql" from their slugs (feedback #140); old links and search results must keep working.
    return [
      { source: '/docs/embeddings', destination: '/docs/ai', permanent: true },
      { source: '/blog/postgresql-row-level-security-guide', destination: '/blog/row-level-security-guide', permanent: true },
      { source: '/blog/rest-api-on-postgresql-without-boilerplate', destination: '/blog/rest-api-without-boilerplate', permanent: true },
    ];
  },
};

// Languages: messages and the request's locale come from src/i18n/request.ts. next-intl's own
// routing middleware is not used (src/middleware.ts routes the three hosts and the languages).
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

export default withNextIntl(nextConfig);
