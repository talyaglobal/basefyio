/**
 * Database sizes for the project list. Every open of the list measured each database over a new admin connection;
 * sizes move slowly, so a measured one is reused for a minute and concurrent opens share one measurement.
 */
export class DbSizeCache {
  private readonly sizes = new Map<string, { bytes: number; until: number }>();
  private readonly pending = new Map<string, Promise<Map<string, number>>>();

  constructor(
    private readonly measure: (names: string[]) => Promise<Map<string, number>>,
    private readonly ttlMs = 60_000,
    private readonly maxEntries = 5_000,
  ) {}

  /** Sizes by database name; a database the server does not know is left out. Rejects when measuring fails. */
  async get(names: string[], now = Date.now()): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const waits = new Set<Promise<Map<string, number>>>();
    const missing: string[] = [];
    for (const name of names) {
      const hit = this.sizes.get(name);
      if (hit && hit.until > now) out.set(name, hit.bytes);
      else if (this.pending.has(name)) waits.add(this.pending.get(name)!);
      else missing.push(name);
    }
    if (missing.length) waits.add(this.start(missing, now));
    const wanted = new Set(names);
    for (const found of await Promise.all(waits)) for (const [n, b] of found) if (wanted.has(n)) out.set(n, b);
    return out;
  }

  private start(names: string[], now: number): Promise<Map<string, number>> {
    const run = this.measure(names)
      .then((found) => {
        if (this.sizes.size + found.size > this.maxEntries) this.sizes.clear();
        for (const [name, bytes] of found) this.sizes.set(name, { bytes, until: now + this.ttlMs });
        return found;
      })
      .finally(() => names.forEach((n) => this.pending.delete(n)));
    names.forEach((n) => this.pending.set(n, run));
    return run;
  }
}
