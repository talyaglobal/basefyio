import { cookies } from "next/headers";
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
 * summary is live; otherwise nothing is claimed. The words are the status page's headlines.
 */
export function overallStatus(data: PublicStatus | null): ShellStatus | null {
  const overall: ComponentState = data ? (data.live ? data.overall : "unknown") : "unknown";
  switch (overall) {
    case "operational":
      return { state: "operational", label: "All systems operational" };
    case "degraded":
      return { state: "degraded", label: "Some systems are degraded" };
    case "down":
      return { state: "outage", label: "Service disruption" };
    default:
      return null;
  }
}

export async function getShellStatus(): Promise<ShellStatus | null> {
  return overallStatus(await getStatusSummary());
}

/** "14 Dec 2026", in UTC so the server and the reader agree. */
export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
}
