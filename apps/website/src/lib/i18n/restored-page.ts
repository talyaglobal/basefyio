/**
 * When a page that came back from the browser's history has to be loaded again, because the reader has
 * chosen another language since. All languages share one address, so the browser cannot know: the
 * back/forward cache restores the page as it was, and a history navigation may be answered from the
 * HTTP cache without asking the server. Pure; components/i18n/restored-language.tsx reads the browser.
 */

/** How the document on screen got there. */
export type PageArrival =
  /** The navigation type of the document (PerformanceNavigationTiming.type), read once when it starts. */
  | { navigationType: string | undefined }
  /** `persisted` of a pageshow event: true when the back/forward cache restored the page. */
  | { persisted: boolean };

export interface RestoredPage {
  /** The bf_locale cookie as parseLocaleCookie() reads it: explicit choices only. */
  chosen: string | undefined;
  /** The languages switched on for the site. */
  enabled: ReadonlyArray<string>;
  /** <html lang>. */
  shown: string;
  /** <html data-locale-source>: "none" for a page whose language was not negotiated. */
  source: string | null;
}

/**
 * INVARIANT: reloading on this answer cannot loop. It is true only for a page restored from history,
 * and the document that reload() loads is not one: its navigation type is "reload" and it was not
 * persisted. That holds whatever language the server answers in, so nothing but the arrival may ever
 * make this function look at the languages.
 */
export function mustReloadRestored(arrival: PageArrival, page: RestoredPage): boolean {
  const restored = "persisted" in arrival ? arrival.persisted : arrival.navigationType === "back_forward";
  if (!restored) return false;
  if (page.source === null || page.source === "none") return false;
  return page.chosen !== undefined && page.enabled.includes(page.chosen) && page.chosen !== page.shown;
}
