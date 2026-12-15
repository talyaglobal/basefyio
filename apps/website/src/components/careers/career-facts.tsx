import type { ChangelogReading } from "@/lib/platform-data";
import { latestRelease } from "@/lib/platform-data";
import type { PublicStatus } from "@/lib/status-types";
import { Fact, type FactProps } from "@/ui/fact";
import { GITHUB_URL, REGION_LINE } from "@/components/site/nav";
import { statusUrl } from "@/lib/public-hosts";

const DAY_MS = 24 * 3600 * 1000;

/** Entries of the changelog dated within the last 30 days. */
export function releasesInLast30Days(reading: ChangelogReading, now = Date.now()): number {
  return reading.entries.filter((e) => {
    const t = Date.parse(e.date);
    return Number.isFinite(t) && now - t <= 30 * DAY_MS && t <= now + DAY_MS;
  }).length;
}

/**
 * The facts row of /careers. Every figure is read live and carries its source; a fact whose
 * source did not answer is left out, and with none left the row is not drawn at all.
 */
export function CareerFacts({
  changelog,
  changelogUrl,
  status,
}: {
  changelog: ChangelogReading | null;
  changelogUrl: string;
  status: PublicStatus | null;
}) {
  const facts: Array<Pick<FactProps, "value" | "unit" | "label" | "source" | "date">> = [];
  const readDate = changelog?.readAt;

  if (changelog) {
    facts.push({
      value: releasesInLast30Days(changelog),
      unit: "releases",
      label: "in the last 30 days",
      source: { label: "Changelog", href: changelogUrl },
      date: readDate,
    });
    const release = latestRelease(changelog);
    if (release?.version) {
      facts.push({
        value: release.version.startsWith("v") ? release.version : `v${release.version}`,
        label: "current version",
        source: { label: "Changelog", href: changelogUrl },
        date: readDate,
      });
    }
  }
  // Licence: stated in the repository, so its source is the repository's LICENSE file.
  facts.push({
    value: "AGPL-3.0",
    label: "for the server; the client libraries are MIT",
    source: { label: "LICENSE on GitHub", href: `${GITHUB_URL}/blob/main/LICENSE` },
  });
  if (status) {
    const [region, place] = REGION_LINE.replace(")", "").split(" (");
    facts.push({
      value: region,
      label: place ? `hosted in ${place}` : "hosting region",
      source: { label: "Status page", href: statusUrl() },
      date: new Date().toISOString(),
    });
  }

  return (
    <ul className="grid grid-cols-1 gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
      {facts.map((fact, i) => (
        <li key={i} className="border-t border-border pt-4">
          <Fact layout="block" {...fact} />
        </li>
      ))}
    </ul>
  );
}
