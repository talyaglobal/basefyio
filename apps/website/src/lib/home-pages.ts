/**
 * The way of a kept home page (home-cache.ts) from the middleware to the route that sends it
 * (pages/api/home-page.ts). The middleware cannot send it: Next.js takes the Content-Encoding off a middleware's
 * answer, and compressing the page again for every visit costs ten times as much as all the rest of the answer.
 *
 * The two are bundled apart, so the pages lie on globalThis. A page is named by a random id that only the
 * middleware knows. MAX is far above what home-cache.ts keeps: the page of an answer on its way is always here.
 */
import { randomUUID } from "node:crypto";
import type { CachedPage } from "./page-cache.ts";

export const PAGE_HEADER = "x-bf-home-page";
const MAX = 64;

const place = globalThis as { [key: symbol]: Map<string, CachedPage> | undefined };
const NAME = Symbol.for("basefyio.home-pages");
const pages = (place[NAME] ??= new Map());

export function putPage(page: CachedPage): string {
  const id = randomUUID();
  pages.set(id, page);
  if (pages.size > MAX) pages.delete(pages.keys().next().value as string);
  return id;
}

export function pageById(id: string | string[] | undefined): CachedPage | undefined {
  return typeof id === "string" ? pages.get(id) : undefined;
}

/** False for "gzip;q=0" and for a client that does not name gzip. */
export function acceptsGzip(acceptEncoding: string | string[] | undefined): boolean {
  return String(acceptEncoding ?? "").split(",").some((part) => /^\s*(gzip|\*)\s*(;\s*q=(?!0(\.0*)?\s*$).*)?$/i.test(part));
}
