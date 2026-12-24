type Values = Record<string, string | number>;
type Loose = ((key: string, values?: Values) => string) & { has(key: string): boolean };

/** The text of a key that is only known at run time (a code of the server), or `english` when the catalog has none. */
export function known(t: unknown, group: string, key: string | null | undefined, english: string, values?: Values): string {
  const path = `${group}.${key}`;
  const loose = t as Loose;
  if (!key || !/^\w+$/.test(key) || !loose.has(path)) return english;
  const shown = loose(path, values);
  // A message whose value is missing answers with its key.
  return shown && !shown.endsWith(path) ? shown : english;
}
