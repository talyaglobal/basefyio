import type { MetadataRoute } from "next";
import { getDocsOrigin, getStatusOrigin } from "../public-hosts.ts";
import { pageAddresses } from "./alternates.ts";
import { ADDRESS_MODE, type AddressMode } from "./href.ts";
import { hasTranslation, type HasTranslation } from "./translations.ts";

type Entry = MetadataRoute.Sitemap[number];

/** The app path of a sitemap address: docs.<apex>/auth is "/docs/auth", status.<apex>/ is "/status". */
function appPath(address: string): string {
  const url = new URL(address);
  if (url.origin === getDocsOrigin()) return url.pathname === "/" ? "/docs" : `/docs${url.pathname}`;
  if (url.origin === getStatusOrigin()) return "/status";
  return url.pathname;
}

/** One entry per address the page has, each with the full list of alternates. Unchanged when there is only one: one language, or plain mode. */
export function sitemapLanguages(entry: Entry, enabled: ReadonlyArray<string>, has: HasTranslation = hasTranslation, mode: AddressMode = ADDRESS_MODE): Entry[] {
  const { languages } = pageAddresses({ url: entry.url, path: appPath(entry.url), locale: "en", enabled, has, mode });
  if (!languages) return [entry];
  return Object.entries(languages)
    .filter(([code]) => code !== "x-default")
    .map(([, url]) => ({ ...entry, url, alternates: { languages } }));
}
