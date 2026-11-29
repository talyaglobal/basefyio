/**
 * Server-side read of a small JSON payload from the first candidate endpoint
 * that answers, for the pages that show platform data (plans, rates, status).
 *
 * - One time budget covers all candidates, so a hung upstream cannot hold a
 *   render open.
 * - A response that is not used is released, so its body and socket do not
 *   wait for the garbage collector.
 * - The candidate that answered last is tried first for the next minute, so
 *   a normal render makes one upstream request per loader. After that the
 *   list is walked from the top again: a fallback (for example the public API
 *   answering while an installation's own API restarts) must not stick.
 */

/** How long the candidate that answered is tried first before the order is re-learned. */
const PREFERRED_TTL_MS = 60_000;

/** The candidate that answered last, per loader name (a few fixed names). */
const preferred = new Map<string, { index: number; at: number }>();

async function release(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Already consumed or errored: nothing left to release.
  }
}

export async function fetchFirstJson<T>(
  loader: string,
  urls: string[],
  init: RequestInit,
  budgetMs: number,
  accept: (value: T) => boolean,
): Promise<T | null> {
  const signal = AbortSignal.timeout(budgetMs);
  const known = preferred.get(loader);
  const order = urls.map((_, i) => i);
  if (known && known.index < urls.length && Date.now() - known.at < PREFERRED_TTL_MS) {
    order.splice(known.index, 1);
    order.unshift(known.index);
  }
  for (const i of order) {
    try {
      const res = await fetch(urls[i], { ...init, signal });
      if (!res.ok) {
        await release(res);
        continue;
      }
      const data = (await res.json()) as T;
      if (!data || !accept(data)) continue;
      // Keep the learning time while the same candidate keeps answering, so the order is re-walked once a minute.
      if (!known || known.index !== i || Date.now() - known.at >= PREFERRED_TTL_MS) preferred.set(loader, { index: i, at: Date.now() });
      return data;
    } catch {
      // Unreachable, timed out or not JSON: try the next candidate.
    }
  }
  return null;
}
