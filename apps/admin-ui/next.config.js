const fs = require('node:fs');
const path = require('node:path');
const createNextIntlPlugin = require('next-intl/plugin');
const { version: RELEASE_VERSION } = require('./package.json');

// @basefyio/ui and @basefyio/i18n are "file:../../packages/*" dependencies. A local
// `npm install` links them (symlinks into the repository), and Turbopack only reads files
// under its root, so a linked install moves the root up to the repository. The Docker image
// replaces the links with real copies and keeps the default root, so its standalone
// output stays at .next/standalone/server.js.
const hasLinkedPackages = ['ui', 'i18n'].some((name) => {
  try {
    return fs.lstatSync(path.join(__dirname, 'node_modules/@basefyio', name)).isSymbolicLink();
  } catch {
    return false;
  }
});

// One id per build, shared by Next.js (generateBuildId: the App Router hard-navigates
// when the server's id differs from the page's) and by the version check
// (app/api/version, components/version-skew-guard.tsx). CI passes the commit sha as
// BUILD_SHA; a local build gets a one-off id, kept in process.env so every worker of
// the same build sees the same value. See docs/ops/next-skew-protection.md.
if (!process.env.BUILD_SHA) process.env.BUILD_SHA = `local-${Date.now().toString(36)}`;
const BUILD_ID = process.env.BUILD_SHA.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'local';

// Powerful browser features the dashboard never uses are switched off, so injected code cannot
// ask for them either. Left out on purpose: payment (card checkout is an external iframe), the
// clipboard (copy buttons) and display-capture (the feedback form's screen capture), which keep
// their browser defaults.
const PERMISSIONS_POLICY = [
  'camera=()',
  'microphone=()',
  'geolocation=()',
  'usb=()',
  'bluetooth=()',
  'serial=()',
  'hid=()',
  'midi=()',
  'magnetometer=()',
  'gyroscope=()',
  'accelerometer=()',
  'browsing-topics=()',
].join(', ');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Do not announce the framework in an x-powered-by response header.
  poweredByHeader: false,
  output: 'standalone',
  ...(hasLinkedPackages ? { turbopack: { root: path.join(__dirname, '../..') } } : {}),
  generateBuildId: async () => BUILD_ID,
  env: {
    NEXT_PUBLIC_BUILD_ID: BUILD_ID,
    NEXT_PUBLIC_RELEASE_VERSION: RELEASE_VERSION,
  },
  serverExternalPackages: [],
  // No server actions exist in this app (no "use server" anywhere); the limit only
  // applies if one is added. See docs/ops/next-skew-protection.md before adding one.
  experimental: {
    serverActions: {
      bodySizeLimit: '10mb',
    },
  },
  // No page uses next/image, so the optimizer (/_next/image) stays off.
  images: { unoptimized: true },
  async headers() {
    const noCache = { key: 'Cache-Control', value: 'private, no-cache, must-revalidate' };
    // Signed-in pages and the password flows are an app shell for one visitor: keep them out
    // of shared caches and search indexes (feedback #143). Next's default for a static page
    // is s-maxage=31536000, which a CDN would honour. The session itself lives in the browser
    // (see middleware.ts), so there is deliberately no server-side redirect to /login.
    const privatePages = ['/dashboard/:path*', '/forgot-password', '/reset-password', '/set-new-password'].map(
      (source) => ({ source, headers: [noCache, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }] }),
    );
    return [
      // Every HTML page and RSC payload (same paths, RSC header) is revalidated on each
      // load, so a browser never keeps the HTML of an older release, whose chunks a newer
      // image might not hold (version skew). Hashed /_next/static files keep Next's own
      // `public, max-age=31536000, immutable`; route handlers under /api set their own.
      { source: '/((?!_next/static|_next/image|api/).*)', headers: [noCache] },
      ...privatePages,
      // No other site may frame these pages (clickjacking), and nothing is content-sniffed.
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          // The short policy. On pages middleware.ts replaces it with the full one, which carries a
          // nonce per request (lib/csp.ts); the key is lower case because that is how Next.js names
          // the middleware's header, so the two are one entry and never sent side by side.
          { key: 'content-security-policy', value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
          { key: 'Permissions-Policy', value: PERMISSIONS_POLICY },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      // The sign-in of the mobile app has its request or a one-time code in the address: these pages are never
      // stored and name themselves to no other address. Last, so it wins over the rules above.
      ...['/mobile-authorize', '/mobile-callback'].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      })),
    ];
  },
  // The root-only area was renamed from "Management" to "Admin". Old links
  // (bookmarks, emails already sent, OAuth callbacks) must keep working.
  async redirects() {
    return [
      { source: '/dashboard/management', destination: '/dashboard/admin', permanent: false },
      {
        source: '/dashboard/management/:path*',
        destination: '/dashboard/admin/:path*',
        permanent: false,
      },
    ];
  },
};

// next-intl only needs to know where the per-request configuration is; URLs carry no language.
module.exports = createNextIntlPlugin('./i18n/request.ts')(nextConfig);
