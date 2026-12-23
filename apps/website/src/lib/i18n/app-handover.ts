import { getLocale, serializeSiteLocaleCookie } from "@basefyio/i18n";

/**
 * The language goes with the reader from the site to the dashboard. The dashboard's hosts do not know the
 * visitor's country, so a page that is Turkish because of the country would lead to an English sign-in page.
 * At a click on a link to the dashboard the site writes the language on screen into a session cookie; the
 * address of the link says nothing about it. The cookie and its rules: packages/i18n/README.md.
 */

/** True for an address on the dashboard's own origin. A relative address is one of the site's. */
export function isAppAddress(href: string | null | undefined, appUrl: string): boolean {
  if (!href) return false;
  try {
    return new URL(href).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

/** What the browser shows: <html lang>, <html data-locale-source>, and where. */
export interface ShownPage {
  lang: string;
  source: string | null;
  hostname: string;
  protocol: string;
}

/** The cookie to write, or null on a page whose language was not negotiated: it says nothing about the reader. */
export function handOverCookie(page: ShownPage): string | null {
  if (!page.source || page.source === "none") return null;
  const code = getLocale(page.lang)?.code;
  return code ? serializeSiteLocaleCookie(code, { hostname: page.hostname, secure: page.protocol === "https:" }) : null;
}

/** Writes it. Call it at the moment the reader leaves for the dashboard, never on load. */
export function handOverLanguage(): void {
  try {
    const html = document.documentElement;
    const { hostname, protocol } = window.location;
    const cookie = handOverCookie({ lang: html.lang, source: html.getAttribute("data-locale-source"), hostname, protocol });
    if (cookie) document.cookie = cookie;
  } catch {
    // Cookies are blocked: the link still works, and the dashboard asks the browser for its language.
  }
}

/** The handler of `click` and `auxclick` for the whole document. The right button follows no link. */
export function onLinkClick(event: Pick<MouseEvent, "button" | "target">, appUrl: string, handOver: () => void = handOverLanguage): void {
  if (event.button !== 0 && event.button !== 1) return;
  const target = event.target as { closest?: (selector: string) => { href?: unknown } | null } | null;
  const href = target?.closest?.("a[href]")?.href;
  if (typeof href === "string" && isAppAddress(href, appUrl)) handOver();
}
