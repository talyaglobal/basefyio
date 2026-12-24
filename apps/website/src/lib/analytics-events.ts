/**
 * Custom events for the two analytics tools the site already runs: Google Analytics 4 and
 * DataFast. They exist only after the visitor allowed analytics (components/cookie-consent.tsx
 * renders their scripts only then; a refusal or a Global Privacy Control signal loads neither).
 * So this does nothing but call what is there: no `window.gtag` / `window.datafast` means the
 * event goes nowhere, and nothing is queued for later.
 *
 * Never put anything personal in `params`: no account, no address, no free text beyond
 * `safeQuery`. Names are lower case and at most 64 characters, values at most 255 (DataFast's limits).
 */
import { splitLocalePrefix } from "./i18n/href.ts";

type Params = Record<string, string | number>;

declare global {
  interface Window {
    gtag?: (command: "event", name: string, params?: Params) => void;
    datafast?: (name: string, params?: Params) => void;
  }
}

/** Sends the event to whichever of the two tools is loaded. Never throws. */
export function trackEvent(name: string, params: Params = {}): void {
  if (typeof window === "undefined") return;
  const clean: Params = {};
  // At most ten parameters: the caller's first, then the rendered language if a place is left. The address
  // does not carry it. ("language" is the code language in docs_code_copy.)
  const all: Array<[string, string | number]> = [...Object.entries(params), ["page_language", document.documentElement.lang || "en"]];
  for (const [k, v] of all.slice(0, 10)) clean[k] = typeof v === "string" ? v.slice(0, 255) : v;
  try {
    if (typeof window.gtag === "function") window.gtag("event", name.slice(0, 64), clean);
    if (typeof window.datafast === "function") window.datafast(name.slice(0, 64), clean);
  } catch {
    /* analytics must never break a page */
  }
}

/** The docs page a visitor is on, as a short slug: "/api", "/docs/api" and a prefixed "/tr/api" are all "api"; the home is "index". */
export function docsPageSlug(pathname: string): string {
  const slug = splitLocalePrefix(pathname).path.replace(/^\/docs(?=\/|$)/, "").replace(/^\/+|\/+$/g, "");
  return slug || "index";
}

/**
 * A search query that is safe to record: lower case, trimmed, at most 64 characters, and null when
 * it looks like something personal or secret (an e-mail address, a long number, a key or token).
 * A query is free text, so the event for an empty result sends it only through this.
 */
export function safeQuery(query: string): string | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (q.length < 2) return null;
  if (/@|https?:\/\//.test(q)) return null;
  if (/\d{6,}/.test(q.replace(/[\s-]/g, ""))) return null;
  if (/\b(bf_|sk_|pk_|eyj|ghp_|xox)/.test(q)) return null;
  if (/[a-z0-9_-]{24,}/.test(q)) return null;
  return q.slice(0, 64);
}

/** Sends a docs event with the page slug added. */
export function trackDocsEvent(name: string, params: Params = {}): void {
  if (typeof window === "undefined") return;
  trackEvent(name, { page: docsPageSlug(window.location.pathname), ...params });
}
