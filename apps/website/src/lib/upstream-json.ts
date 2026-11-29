/**
 * Server-side read of a small JSON payload from the first candidate endpoint
 * that answers, for the pages that show platform data (plans, rates, status).
 *
 * - One time budget covers all candidates, so a hung upstream cannot hold a
 *   render open.
 * - A response that is not used is released, so its body and socket do not
 *   wait for the garbage collector.
 * - The candidate that answered last is tried first next time, so a normal
 *   render makes one upstream request per loader.
 */

/** Index of the candidate that answered last, per loader name (a few fixed names). */
const preferred = new Map<string, number>();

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
  const first = preferred.get(loader);
  const order = urls.map((_, i) => i);
  if (first !== undefined && first < urls.length) {
    order.splice(first, 1);
    order.unshift(first);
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
      preferred.set(loader, i);
      return data;
    } catch {
      // Unreachable, timed out or not JSON: try the next candidate.
    }
  }
  return null;
}
