/**
 * Numbers the requests of one list. Only the answer to the newest is shown: an older one that
 * arrives late may belong to another collection, page or filter.
 */
export function latestRequest(): { next(): () => boolean } {
  let newest = 0;
  return {
    /** Starts a request; the returned check says whether it is still the newest. */
    next() {
      const mine = ++newest;
      return () => mine === newest;
    },
  };
}

/** The page to show instead when the asked one is empty because rows were deleted (zero based), or null. */
export function lastFilledPage(page: number, shown: number, total: number, limit: number): number | null {
  if (page <= 0 || shown > 0 || total <= 0) return null;
  const last = Math.ceil(total / limit) - 1;
  return last < page ? last : null;
}

/** The ticks whose item is still listed. */
export function keepListed(ticked: ReadonlySet<string>, listed: readonly string[]): Set<string> {
  const here = new Set(listed);
  return new Set([...ticked].filter((key) => here.has(key)));
}

/** Pages loaded at different moments can overlap; every item is listed once, at its first place. */
export function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(item.id) && seen.add(item.id));
}
