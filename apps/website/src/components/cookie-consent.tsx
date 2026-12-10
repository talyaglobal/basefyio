"use client";

import Link from "next/link";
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
import { regionForTimeZone, type PrivacyRegion } from "@/lib/privacy-region";

const TEXT = {
  en: {
    label: "Cookie settings",
    body: "We use analytics cookies (Google Analytics and DataFast) to measure visits.",
    accept: "Accept",
    reject: "Reject",
    more: "Privacy policy",
    gpc: "Your browser sends a Global Privacy Control signal, so analytics stay off.",
    close: "Close",
    href: "/privacy",
  },
  tr: {
    label: "Çerez ayarları",
    body: "Ziyaretleri ölçmek için analitik çerezler (Google Analytics ve DataFast) kullanıyoruz.",
    accept: "Kabul et",
    reject: "Reddet",
    more: "Aydınlatma metni",
    gpc: "Tarayıcınız Global Privacy Control sinyali gönderdiği için analitik kapalı.",
    close: "Kapat",
    href: "/kvkk",
  },
} as const;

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
export function CookieConsent() {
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

  // Nothing on the server and on the first render: no script before the choice is known.
  if (!state) return null;

  const allowed = analyticsAllowed(state.region, state.choice, state.gpc);
  const asking = !state.gpc && !state.choice && needsOptIn(state.region);
  const text = TEXT[state.region === "tr" ? "tr" : "en"];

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

  const button =
    "rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted";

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
          className="fixed inset-x-3 bottom-3 z-[900] mx-auto flex max-w-2xl flex-col gap-3 rounded-lg border border-border bg-background p-4 shadow-lg sm:flex-row sm:items-center"
        >
          <p className="flex-1 text-sm text-muted-foreground">
            {state.gpc ? text.gpc : text.body}{" "}
            <Link href={text.href} className="text-primary underline">
              {text.more}
            </Link>
          </p>
          <div className="flex gap-2">
            {state.gpc ? (
              <button type="button" className={button} onClick={() => setSettingsOpen(false)}>
                {text.close}
              </button>
            ) : (
              <>
                <button type="button" className={button} onClick={() => choose("denied")}>
                  {text.reject}
                </button>
                <button type="button" className={button} onClick={() => choose("granted")}>
                  {text.accept}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
