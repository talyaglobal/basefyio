type Row = Record<string, unknown>;

/**
 * Ticked rows are kept by their position in the grid. When the rows load again (somebody inserted
 * one, or a live refresh ran), the same position can hold another row, so the ticks move with the
 * rows they were put on; a row that is no longer on the page loses its tick.
 */
export function followSelection(
  selected: ReadonlySet<number>,
  before: readonly Row[],
  after: readonly Row[],
  identify: (row: Row) => Row,
): Set<number> {
  const next = new Set<number>();
  if (selected.size === 0) return next;
  const key = (row: Row) => JSON.stringify(identify(row));
  const ticked = new Set<string>();
  for (const i of selected) if (before[i]) ticked.add(key(before[i]));
  after.forEach((row, i) => {
    if (ticked.has(key(row))) next.add(i);
  });
  return next;
}

/** Which object the editor shows after its list was loaded. */
export function itemToOpen(input: {
  /** ?open= of the address, used once. */
  deepLink: string | null;
  /** What this editor shows now. */
  current: string | null;
  /** What the browser remembered; another tab may have written it since. */
  remembered: string | null;
  first: string | null;
}): string | null {
  return input.deepLink ?? input.current ?? input.remembered ?? input.first;
}
