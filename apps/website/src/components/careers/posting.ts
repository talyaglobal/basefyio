import type { PublicPosting } from "@/lib/platform-data";

export const WORK_MODE_LABEL = { REMOTE: "Remote", HYBRID: "Hybrid", ONSITE: "On-site" } as const;
export const EMPLOYMENT_LABEL = {
  FULL_TIME: "Full-time",
  PART_TIME: "Part-time",
  CONTRACT: "Contract",
  INTERNSHIP: "Internship",
} as const;

/** The location as the posting words it, with the work mode when it adds something ("Istanbul · Hybrid"). */
export function locationLine(p: PublicPosting): string | null {
  const mode = p.workMode ? WORK_MODE_LABEL[p.workMode] : null;
  if (p.location && mode) return `${p.location} (${mode})`;
  return p.location ?? mode;
}

/** The short meta line of a row: team, location, type. Parts the posting does not state are left out. */
export function metaParts(p: PublicPosting): string[] {
  return [p.team, locationLine(p), p.employmentType ? EMPLOYMENT_LABEL[p.employmentType] : null].filter(
    (v): v is string => !!v,
  );
}

/** Postings grouped by team, teams in the order of their first posting. */
export function groupByTeam(items: PublicPosting[]): Array<{ team: string; items: PublicPosting[] }> {
  const groups = new Map<string, PublicPosting[]>();
  for (const item of items) groups.set(item.team, [...(groups.get(item.team) ?? []), item]);
  return Array.from(groups, ([team, list]) => ({ team, items: list }));
}

/** "15 December 2026" in a fixed locale and zone, so server and browser agree. */
export function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/** The Markdown marks removed: for the JSON-LD description and the page's meta description. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Angle brackets out of a string that goes into JSON-LD (the script element would end at "</script>"). */
export function noAngles(text: string): string {
  return text.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
}
