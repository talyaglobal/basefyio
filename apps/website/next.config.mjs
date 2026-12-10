import { readFileSync } from 'node:fs';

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
  output: 'standalone',
  transpilePackages: ['three'],
  generateBuildId: async () => BUILD_ID,
  env: {
    NEXT_PUBLIC_BUILD_ID: BUILD_ID,
    NEXT_PUBLIC_RELEASE_VERSION: RELEASE_VERSION,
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
    ];
  },
  async redirects() {
    // Two posts lost "postgresql" from their slugs (feedback #140); old links and search results must keep working.
    return [
      { source: '/docs/embeddings', destination: '/docs/ai', permanent: true },
      { source: '/pricing', destination: '/#pricing', permanent: true },
      { source: '/blog/postgresql-row-level-security-guide', destination: '/blog/row-level-security-guide', permanent: true },
      { source: '/blog/rest-api-on-postgresql-without-boilerplate', destination: '/blog/rest-api-without-boilerplate', permanent: true },
    ];
  },
};

export default nextConfig;
