/**
 * What a read of one release means. The dashboard app answers with the entry, or does not answer in time; from
 * outside, a missing entry and a slow server look the same. The release list tells them apart: a release is
 * missing only when the list was read and does not name it.
 */
export type ReleaseRead<E, L> = { state: "found"; entry: E } | { state: "missing" } | { state: "unanswered"; listed: L | null };

export function readRelease<E, L extends { slug: string }>(slug: string, entry: E | null, list: L[] | null): ReleaseRead<E, L> {
  if (entry) return { state: "found", entry };
  if (!list) return { state: "unanswered", listed: null };
  const listed = list.find((e) => e.slug === slug);
  return listed ? { state: "unanswered", listed } : { state: "missing" };
}

/** The list with the entries of `translated` in the place of their English ones. Only those that say they are in `locale` count. */
export function withTranslatedReleases<E extends { slug: string; lang?: string }>(entries: E[], translated: E[] | null, locale: string): E[] {
  const bySlug = new Map((translated ?? []).filter((e) => e.lang === locale).map((e) => [e.slug, e]));
  return bySlug.size ? entries.map((e) => bySlug.get(e.slug) ?? e) : entries;
}
