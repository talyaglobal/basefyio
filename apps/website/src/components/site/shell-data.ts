import { getLocale } from "@basefyio/i18n";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { padVersion } from "@/lib/version-format";
import { getChangelog, getStatusSummary, latestRelease } from "@/lib/platform-data";
import type { ComponentState, PublicStatus } from "@/lib/status-types";
import type { ServiceState } from "@/ui/status-pill";

/**
 * The dashboard writes `basefyio_logged_in` on the parent domain; `bf_logged_in` is the older
 * name of the same marker. Either one set to "1" means the visitor has a session there.
 */
const SIGNED_IN_MARKERS = ["bf_logged_in", "basefyio_logged_in"];

export async function isSignedIn(): Promise<boolean> {
  const store = await cookies();
  return SIGNED_IN_MARKERS.some((key) => store.get(key)?.value === "1");
}

/** The newest release, as the menus and the footer show it. */
export interface ShellRelease {
  version: string;
  title: string;
  /** ISO date of the release. */
  date: string;
  href: string;
}

export async function getShellRelease(changelogUrl: string): Promise<ShellRelease | null> {
  const entry = latestRelease(await getChangelog());
  if (!entry?.version) return null;
  return {
    version: padVersion(entry.version),
    title: entry.title,
    date: entry.date,
    href: `${changelogUrl}/${entry.slug}`,
  };
}

/** The live service state for a status pill; null when the status API did not answer. */
export interface ShellStatus {
  state: ServiceState;
  label: string;
}

/**
 * The same rule as the status page (app/status/page.tsx): the overall state counts only while the
 * summary is live; otherwise nothing is claimed. The words are the status page's headlines
 * (shell.status.<state>).
 */
function overallState(data: PublicStatus | null): "operational" | "degraded" | "outage" | null {
  const overall: ComponentState = data ? (data.live ? data.overall : "unknown") : "unknown";
  switch (overall) {
    case "operational":
      return "operational";
    case "degraded":
      return "degraded";
    case "down":
      return "outage";
    default:
      return null;
  }
}

export async function getShellStatus(): Promise<ShellStatus | null> {
  const [t, summary] = await Promise.all([getTranslations("shell.status"), getStatusSummary()]);
  const state = overallState(summary);
  return state && { state, label: t(state) };
}

/** "14 Dec 2026", in UTC so the server and the reader agree. English dates are day first. */
export function formatShortDate(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : (getLocale(locale)?.intl ?? locale), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
}
