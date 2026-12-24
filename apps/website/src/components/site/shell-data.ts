import { cookies } from "next/headers";
import { getLocale, getTranslations } from "next-intl/server";
import { hasSignedInMarker } from "@/lib/signed-in";
import { padVersion } from "@/lib/version-format";
import { getChangelog, getStatusSummary, latestRelease, releaseLanguage } from "@/lib/platform-data";
import type { TextLanguage } from "@/lib/i18n/text-language";
import type { ComponentState, PublicStatus } from "@/lib/status-types";
import type { ServiceState } from "@/ui/status-pill";

export async function isSignedIn(): Promise<boolean> {
  const store = await cookies();
  return hasSignedInMarker((name) => store.get(name)?.value);
}

/** The newest release, as the menus and the footer show it. */
export interface ShellRelease {
  version: string;
  title: string;
  /** Marks a title that has no translation. */
  titleLanguage: TextLanguage;
  /** ISO date of the release. */
  date: string;
  href: string;
}

export async function getShellRelease(changelogUrl: string): Promise<ShellRelease | null> {
  const locale = await getLocale();
  const entry = latestRelease(await getChangelog(locale));
  if (!entry?.version) return null;
  return {
    version: padVersion(entry.version),
    title: entry.title,
    titleLanguage: releaseLanguage(entry, locale),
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
