"use client";

import { useEffect } from "react";
import { parseLocaleCookie } from "@basefyio/i18n";
import { mustReloadRestored, type PageArrival } from "@/lib/i18n/restored-page";

/**
 * Loads a page from the browser's history again when it is still in the language the reader has left.
 * The root layout renders it only while languages share one address and more than one is switched on.
 * Why it cannot loop: lib/i18n/restored-page.ts.
 */
export function RestoredLanguage({ enabled }: { enabled: string[] }) {
  // One string, so that a new array from the server does not run the effect again.
  const list = enabled.join();
  useEffect(() => {
    const check = (arrival: PageArrival) => {
      const html = document.documentElement;
      const page = { chosen: parseLocaleCookie(document.cookie), enabled: list.split(","), shown: html.lang, source: html.getAttribute("data-locale-source") };
      if (mustReloadRestored(arrival, page)) window.location.reload();
    };
    // A document from the HTTP cache: its pageshow may have fired before this ran, and is not `persisted`.
    const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    check({ navigationType: navigation?.type });
    // A page from the back/forward cache: it goes on where it was, so only the event tells.
    const onPageShow = (e: PageTransitionEvent) => check({ persisted: e.persisted });
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [list]);
  return null;
}
