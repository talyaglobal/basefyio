"use client";

import { useEffect, useState } from "react";
import { DataFastAnalytics } from "@/components/datafast-analytics";
import { GoogleAnalytics } from "@/components/google-analytics";
import {
  CONSENT_KEY,
  OPEN_SETTINGS_EVENT,
  analyticsAllowed,
  needsOptIn,
  type ConsentChoice,
} from "@/lib/consent";
import { Button } from "@/ui/button";
import { linkClass } from "@/ui/link";
import { LocaleAnchor, LocaleLink } from "@/ui/locale-link";
import { regionForTimeZone, type PrivacyRegion } from "@/lib/privacy-region";

/** In the reader's language (shell.cookies). */
export type CookieConsentText = Record<"label" | "body" | "gpc" | "policy" | "kvkkNotice" | "accept" | "reject" | "close", string>;

type State = { region: PrivacyRegion | null; choice: ConsentChoice | null; gpc: boolean };

function readChoice(): ConsentChoice | null {
  try {
    const v = window.localStorage.getItem(CONSENT_KEY);
    return v === "granted" || v === "denied" ? v : null;
  } catch {
    return null;
  }
}

/** Removes what the two tools stored, for a visitor who withdraws. */
function clearAnalyticsCookies() {
  const host = window.location.hostname;
  const parent = host.split(".").slice(-2).join(".");
  for (const pair of document.cookie.split(";")) {
    const name = pair.split("=")[0].trim();
    if (!/^(_ga|_gid|_gat|datafast_)/.test(name)) continue;
    for (const domain of ["", `; domain=${host}`, `; domain=.${parent}`]) {
      document.cookie = `${name}=; Max-Age=0; path=/${domain}`;
    }
  }
}

/** Loads analytics only when allowed, and asks where a yes is required. */
export function CookieConsent({ text }: { text: CookieConsentText }) {
  const [state, setState] = useState<State | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    setState({
      region: regionForTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone),
      choice: readChoice(),
      gpc: (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true,
    });
    const open = () => setSettingsOpen(true);
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
  }, []);

  const allowed = state ? analyticsAllowed(state.region, state.choice, state.gpc) : null;

  // Whenever analytics are not allowed, drop the cookies an earlier visit or an earlier choice left behind
  // (not only at the moment of withdrawing: a visitor who denied before this code ran still had them).
  useEffect(() => {
    if (allowed === false) clearAnalyticsCookies();
  }, [allowed]);

  // Nothing on the server and on the first render: no script before the choice is known.
  if (!state || allowed === null) return null;

  const asking = !state.gpc && !state.choice && needsOptIn(state.region);
  // Visitors in Türkiye get the KVKK notice, the one Turkish page the law asks for, whatever the interface language.
  const notice = state.region === "tr" ? { href: "/kvkk", label: text.kvkkNotice } : { href: "/privacy", label: text.policy };

  // The docs and status hosts redirect the notice's address to the apex (lib/i18n/routing.ts): no next/link
  // there, its prefetch would cross origins. The banner only renders in the browser, so the host is known.
  const NoticeLink = /^(docs|status)\./.test(window.location.hostname) ? LocaleAnchor : LocaleLink;

  const choose = (choice: ConsentChoice) => {
    try {
      window.localStorage.setItem(CONSENT_KEY, choice);
    } catch {
      /* storage blocked: the choice lasts for this page only */
    }
    setSettingsOpen(false);
    setState({ ...state, choice });
    if (choice === "denied" && allowed) {
      clearAnalyticsCookies();
      // A script already running cannot be unloaded; a fresh page starts without it.
      window.location.reload();
    }
  };

  return (
    <>
      {allowed && (
        <>
          <GoogleAnalytics />
          <DataFastAnalytics />
        </>
      )}
      {(asking || settingsOpen) && (
        <div
          role="dialog"
          aria-label={text.label}
          data-testid="cookie-banner"
          className="fixed inset-x-3 bottom-3 z-[900] mx-auto flex max-w-2xl flex-col gap-3 rounded-[8px] border border-border bg-popover p-4 shadow-float sm:flex-row sm:items-center [html[data-site-menu=open]_&]:hidden"
        >
          <p className="flex-1 text-body text-muted-foreground">
            {state.gpc ? text.gpc : text.body}{" "}
            <NoticeLink href={notice.href} className={linkClass}>
              {notice.label}
            </NoticeLink>
          </p>
          <div className="flex gap-2">
            {state.gpc ? (
              <Button variant="secondary" onClick={() => setSettingsOpen(false)}>
                {text.close}
              </Button>
            ) : (
              <>
                <Button variant="secondary" onClick={() => choose("denied")}>
                  {text.reject}
                </Button>
                <Button variant="secondary" onClick={() => choose("granted")}>
                  {text.accept}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
