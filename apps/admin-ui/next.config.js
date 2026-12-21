const fs = require('node:fs');
const path = require('node:path');
const { version: RELEASE_VERSION } = require('./package.json');

// @basefyio/ui is a "file:../../packages/ui" dependency. A local `npm install` links it
// (a symlink to the repository's packages/ui), and Turbopack only reads files under its
// root, so a linked install moves the root up to the repository. The Docker image
// replaces the link with a real copy and keeps the default root, so its standalone
// output stays at .next/standalone/server.js.
const uiIsLinked = (() => {
  try {
    return fs.lstatSync(path.join(__dirname, 'node_modules/@basefyio/ui')).isSymbolicLink();
  } catch {
    return false;
  }
})();

// One id per build, shared by Next.js (generateBuildId: the App Router hard-navigates
// when the server's id differs from the page's) and by the version check
// (app/api/version, components/version-skew-guard.tsx). CI passes the commit sha as
// BUILD_SHA; a local build gets a one-off id, kept in process.env so every worker of
// the same build sees the same value. See docs/ops/next-skew-protection.md.
if (!process.env.BUILD_SHA) process.env.BUILD_SHA = `local-${Date.now().toString(36)}`;
const BUILD_ID = process.env.BUILD_SHA.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'local';

// Content-Security-Policy-Report-Only (feedback #623): REPORT-ONLY, nothing is blocked by it.
// Violations are posted to /api/csp-report and read in the pod logs ("[csp-report]"); once they
// stay clean the policy can be enforced. The enforced policy (frame-ancestors, object-src,
// base-uri) is the separate header below and is not part of this one.
// Origins, and where each one comes from:
//  - js.stripe.com, hooks.stripe.com, m.stripe.network, api.stripe.com: card form
//    (@stripe/stripe-js, app/dashboard/billing/page.tsx)
//  - api.payfyio.com: hosted checkout script and its iframe (lib/payfyio-checkout.ts)
//  - challenges.cloudflare.com: Turnstile on the signup page (components/turnstile-widget.tsx)
//  - api.github.com: profile page avatar lookup (app/dashboard/profile/page.tsx)
//  - api.basefyio.com, storage.basefyio.com: the platform API and storage; the app itself talks
//    to /api/proxy on its own origin, but pages show and call these addresses directly
//  - realtime, SSE and API calls go through /api/proxy (same origin), so 'self' covers them
// script-src keeps 'unsafe-inline' because Next.js inlines its bootstrap scripts. The next step
// is a per-request nonce with 'strict-dynamic' (middleware), then dropping 'unsafe-inline'.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://js.stripe.com https://api.payfyio.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' blob: data: https:",
  "worker-src 'self' blob:",
  "connect-src 'self' https://api.basefyio.com https://storage.basefyio.com https://api.payfyio.com https://api.stripe.com https://api.github.com wss://api.basefyio.com wss://storage.basefyio.com",
  "frame-src 'self' https://js.stripe.com https://hooks.stripe.com https://m.stripe.network https://api.payfyio.com https://challenges.cloudflare.com",
  'report-uri /api/csp-report',
].join('; ');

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
  ...(uiIsLinked ? { turbopack: { root: path.join(__dirname, '../..') } } : {}),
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
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
          { key: 'Content-Security-Policy-Report-Only', value: CSP_REPORT_ONLY },
          { key: 'Permissions-Policy', value: PERMISSIONS_POLICY },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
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

module.exports = nextConfig;
