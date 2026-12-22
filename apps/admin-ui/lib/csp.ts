/**
 * The dashboard's Content-Security-Policy (feedback #623), built per request by middleware.ts.
 *
 * Scripts run only with the request's nonce ('strict-dynamic': what a trusted script loads is
 * trusted too, which is how Stripe.js, Turnstile and the Payfyio checkout are added). There is no
 * 'unsafe-inline' and no 'unsafe-eval' for scripts. The hosts next to the nonce are the fallback
 * for browsers that do not know 'strict-dynamic'; the others ignore them.
 *
 * Next.js puts the nonce on its own scripts only when a page is rendered per request, so the root
 * layout reads the request headers and no page may be `force-static`: a prerendered page would
 * carry no nonce and none of its scripts would run.
 */

/** Set by middleware.ts on the request; the root layout reads it for the theme script. */
export const NONCE_HEADER = 'x-nonce';

/** The part that is enforced whatever the mode is (it was enforced before #623 as well). */
export const BASE_POLICY = ["frame-ancestors 'self'", "object-src 'none'", "base-uri 'self'"];

export interface CspEnv {
  /** `report-only` sends the script/connect/frame rules as Report-Only; anything else enforces them. */
  CSP_MODE?: string;
  /** Extra origins the browser may call, separated by spaces or commas (a store on another domain). */
  CSP_CONNECT_SRC?: string;
  NEXT_PUBLIC_API_URL?: string;
  NEXT_PUBLIC_DOCS_URL?: string;
  NODE_ENV?: string;
}

export interface CspRequest {
  nonce: string;
  /** The host the browser asked for, with or without a port. */
  host: string;
  /** `http` or `https`. */
  protocol: string;
}

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
const ORIGIN = /^(?:https?|wss?):\/\/(?:\*\.)?[a-z0-9.-]+(?::(?:\d{1,5}|\*))?$/i;

/** The host without its port, or null when it is not a plain host name (it goes into a header). */
function hostname(host: string): string | null {
  const name = host.trim().toLowerCase().replace(/:\d+$/, '');
  return HOSTNAME.test(name) ? name : null;
}

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { origin } = new URL(url);
    return ORIGIN.test(origin) ? origin : null;
  } catch {
    return null;
  }
}

const isLocal = (name: string) => name === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(name);

/**
 * What the installation itself answers on, from the address the dashboard is served on:
 * `app.<domain>` and `admin.<domain>` have `api.`, `storage.` and `docs.` beside them; a local or
 * single-host installation has the API and the store on other ports of the same host.
 */
function installationOrigins(host: string, protocol: string): string[] {
  const name = hostname(host);
  if (!name) return [];
  // In CSP an http/ws source also matches https/wss.
  const [web, socket] = protocol === 'http' ? ['http', 'ws'] : ['https', 'wss'];
  const site = /^(?:app|admin)\.(.+\..+)$/.exec(name)?.[1];
  if (!site || isLocal(name)) return [`${web}://${name}:*`, `${socket}://${name}:*`];
  return [
    `${web}://api.${site}`,
    `${web}://storage.${site}`,
    `${web}://docs.${site}`,
    `${socket}://api.${site}`,
    `${socket}://storage.${site}`,
  ];
}

export function connectSources(req: Pick<CspRequest, 'host' | 'protocol'>, env: CspEnv): string[] {
  const extra = (env.CSP_CONNECT_SRC ?? '').split(/[\s,]+/).filter((o) => ORIGIN.test(o));
  return [
    ...new Set(
      [
        "'self'",
        ...installationOrigins(req.host, req.protocol),
        originOf(env.NEXT_PUBLIC_API_URL),
        // The Docs menu reads its page list from the docs site (components/header.tsx).
        originOf(env.NEXT_PUBLIC_DOCS_URL) ?? 'https://docs.basefyio.com',
        'https://api.stripe.com',
        'https://api.payfyio.com',
        // Avatar lookup on the profile page.
        'https://api.github.com',
        ...extra,
      ].filter((o): o is string => !!o),
    ),
  ];
}

export function buildCsp(req: CspRequest, env: CspEnv): string {
  const dev = env.NODE_ENV === 'development';
  const name = hostname(req.host);
  // A local installation serves stored files over plain http.
  const httpFiles = name && isLocal(name) ? ' http:' : '';
  return [
    "default-src 'self'",
    [
      `script-src 'nonce-${req.nonce}' 'strict-dynamic' 'self'`,
      'https://js.stripe.com https://*.js.stripe.com https://api.payfyio.com https://challenges.cloudflare.com',
      // React's development build and hot reload use eval; a production build never does.
      ...(dev ? ["'unsafe-eval'"] : []),
    ].join(' '),
    // React style attributes, toasts and the editor overlays set inline styles.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https:${httpFiles}`,
    "font-src 'self' data:",
    `media-src 'self' blob: data: https:${httpFiles}`,
    "worker-src 'self' blob:",
    `connect-src ${connectSources(req, env).join(' ')}${dev ? ' ws: http://localhost:*' : ''}`,
    // blob: is the PDF preview in Storage. Any https frame is allowed on purpose: a checkout frame
    // may move to the card holder's bank (3-D Secure), whose address nobody can list beforehand.
    // A frame cannot read or script the dashboard.
    "frame-src 'self' blob: https:",
    ...BASE_POLICY,
    'report-uri /api/csp-report',
  ].join('; ');
}

export function isReportOnly(env: CspEnv): boolean {
  return (env.CSP_MODE ?? '').trim().toLowerCase() === 'report-only';
}

/**
 * The response header for a policy. In report-only mode the base policy stays enforced through
 * next.config.js; do not add it here: Next.js copies the middleware's response headers over the
 * request's, and a Content-Security-Policy without the nonce would leave the scripts without one.
 */
export function cspHeader(policy: string, env: CspEnv): [name: string, value: string] {
  return [isReportOnly(env) ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy', policy];
}

export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}
