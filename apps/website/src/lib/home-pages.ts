/**
 * The way of a kept home page (home-cache.ts) from the middleware to the route that sends it
 * (pages/api/home-page.ts, send-home-page.ts). The middleware cannot send it: Next.js takes the Content-Encoding off
 * a middleware's answer, and compressing the page again for every visit costs ten times as much as all the rest of
 * the answer.
 *
 * The middleware hands over the page it is about to send, once per answer, and the route takes it. A page lies here
 * as long as an answer is waiting for it, whatever the cache has done with it since: nothing makes room by dropping a
 * page that was promised. When there is no room, handOver() says so and the visit is rendered the usual way.
 *
 * The two are bundled apart, so what they share lies on globalThis.
 */
import { randomUUID } from "node:crypto";
import { LOCALE_CODES } from "@basefyio/i18n";
import type { CachedPage } from "./page-cache.ts";

/** Names the page for the route. Set by the middleware, which replaces a client's own. */
export const PAGE_HEADER = "x-bf-home-page";

/** Marks our own request for the home page: it is rendered, never answered from the cache. */
export const FILL_HEADER = "x-bf-home-fill";

/** What an answer takes over from the rendered page; the rest is set by next.config.mjs. */
export const KEPT_HEADERS = ["content-type", "link", "vary"];

/**
 * Every variant of the page there can be, for all languages of the registry, switched on or not: from the cookie, the
 * country and Accept-Language, and English by default; signed in or not; https or http. So no visitor and no caller
 * can push a page out of the cache. The one number behind both limits: pages in the cache, pages waiting to be sent.
 */
export const MAX_PAGES = (LOCALE_CODES.length * 3 + 1) * 2 * 2;

/** An answer that has not come for its page by then never will: the visitor left in between. */
const WAIT_MS = 60_000;

interface Waiting {
  page: CachedPage;
  answers: number;
  /** When the page was last handed over. */
  at: number;
}
interface Shared {
  /** Proves to the route that a request comes from the middleware. */
  secret: string;
  waiting: Map<string, Waiting>;
}
const place = globalThis as { [key: symbol]: Shared | undefined };
const { secret, waiting } = (place[Symbol.for("basefyio.home-pages")] ??= { secret: randomUUID(), waiting: new Map() });

/** Keeps the page for one answer. Gives the value of PAGE_HEADER, or null when too many pages are waiting. */
export function handOver(page: CachedPage, now = performance.now()): string | null {
  const known = waiting.get(page.id);
  if (known) {
    known.answers++;
    known.at = now;
  } else {
    if (waiting.size >= MAX_PAGES) for (const [id, { at }] of waiting) if (now - at > WAIT_MS) waiting.delete(id);
    if (waiting.size >= MAX_PAGES) return null;
    waiting.set(page.id, { page, answers: 1, at: now });
  }
  return `${secret} ${page.id}`;
}

/** The page handed over for this answer; "lost" if it is not here, "stranger" if the middleware did not send the request. */
export function takePage(header: string | string[] | undefined): CachedPage | "lost" | "stranger" {
  if (typeof header !== "string" || !header.startsWith(`${secret} `)) return "stranger";
  const id = header.slice(secret.length + 1);
  const found = waiting.get(id);
  if (!found) return "lost";
  if (--found.answers === 0) waiting.delete(id);
  return found.page;
}

/** False for "gzip;q=0" and for a client that does not name gzip. */
export function acceptsGzip(acceptEncoding: string | string[] | undefined): boolean {
  return String(acceptEncoding ?? "").split(",").some((part) => /^\s*(gzip|\*)\s*(;\s*q=(?!0(\.0*)?\s*$).*)?$/i.test(part));
}
