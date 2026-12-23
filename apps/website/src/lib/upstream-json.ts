/**
 * Server-side read of a small JSON payload from the first candidate endpoint
 * that answers, for the pages that show platform data (plans, rates, status).
 *
 * - One time budget covers all candidates, and it is enforced here: every wait
 *   (headers, body) is raced against the budget's abort signal, so a caller is
 *   never held longer than the budget, whatever the runtime's fetch does.
 * - The request goes out with `cache: "no-store"`, so it never enters Next.js'
 *   fetch cache. That cache (`next: { revalidate }`) takes a lock per URL and
 *   tees the response body to write the entry; with next@15.5 a call can wait
 *   there past its abort signal, and every other render that asks for the same
 *   URL queues behind the lock, which is never released. In `next build` that is
 *   a page that "took more than 180 seconds" (a random `/`, `/docs/*` or
 *   `/design`); on a running server it would be a hung page. The short-lived
 *   cache is kept here instead (`init.next.revalidate` is its lifetime in
 *   seconds), with one read in flight per loader.
 * - Past its lifetime an answer is shown once more, up to twice the lifetime, while the next one is read in
 *   the background: a visitor does not wait for the refresh. A loader that never shows an old answer
 *   (`staleOnErrorMs` 0) waits instead.
 * - `next build` makes no request at all: every page that reads this data is
 *   rendered per request, and nothing a build run learns from the live API ends
 *   up in a file it writes. A build must not depend on the network.
 * - A response that is not used is released, so its body and socket do not
 *   wait for the garbage collector.
 * - The candidate that answered last is tried first for the next minute, so
 *   a normal render makes one upstream request per loader. After that the
 *   list is walked from the top again: a fallback (for example the public API
 *   answering while an installation's own API restarts) must not stick.
 */

/** How long the candidate that answered is tried first before the order is re-learned. */
const PREFERRED_TTL_MS = 60_000;

/**
 * The last good answer is still shown this long past its lifetime when the upstream stops answering. Status data
 * passes 0: an old "operational" must never be shown as current while the API is down.
 */
const STALE_ON_ERROR_MS = 5 * 60_000;

/** The candidate that answered last, per loader name (a few fixed names). */
const preferred = new Map<string, { index: number; at: number }>();

/** The last answer per loader and candidate list (at most ANSWERS_MAX; the oldest goes first). */
const ANSWERS_MAX = 200;
const answers = new Map<string, { data: unknown; at: number }>();

/** The read in progress per loader and candidate list: concurrent renders share it. */
const inflight = new Map<string, Promise<unknown>>();

/** Settles with `promise`, or rejects as soon as `signal` aborts, whichever comes first. */
function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function release(res: Response): void {
  res.body?.cancel().catch(() => {
    // Already consumed, locked or errored: nothing left to release.
  });
}

async function readFirst<T>(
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
    if (signal.aborted) break;
    let res: Response | undefined;
    try {
      res = await until(fetch(urls[i], { ...init, cache: "no-store", signal }), signal);
      if (!res.ok) {
        release(res);
        continue;
      }
      const data = (await until(res.json(), signal)) as T;
      if (!data || !accept(data)) continue;
      // Keep the learning time while the same candidate keeps answering, so the order is re-walked once a minute.
      if (!known || known.index !== i || Date.now() - known.at >= PREFERRED_TTL_MS) preferred.set(loader, { index: i, at: Date.now() });
      return data;
    } catch {
      // Unreachable, timed out or not JSON: try the next candidate.
      if (res && !res.bodyUsed) release(res);
    }
  }
  return null;
}

export async function fetchFirstJson<T>(
  loader: string,
  urls: string[],
  init: RequestInit,
  budgetMs: number,
  accept: (value: T) => boolean,
  staleOnErrorMs: number = STALE_ON_ERROR_MS,
): Promise<T | null> {
  // `next build` renders every page once to learn whether it can be static; none of them keeps
  // what this returns, so the build asks nobody (see the header).
  if (process.env.NEXT_PHASE === "phase-production-build") return null;

  const { next, ...fetchInit } = init as RequestInit & { next?: { revalidate?: number | false } };
  const ttlMs = typeof next?.revalidate === "number" ? next.revalidate * 1000 : 0;
  const key = `${loader}\n${urls.join("\n")}`;

  const last = answers.get(key);
  if (ttlMs > 0 && last && Date.now() - last.at < ttlMs) return last.data as T;

  let flight = inflight.get(key) as Promise<T | null> | undefined;
  if (!flight) {
    flight = readFirst<T>(loader, urls, fetchInit, budgetMs, accept)
      .then((data) => {
        if (data) {
          answers.set(key, { data, at: Date.now() });
          if (answers.size > ANSWERS_MAX) answers.delete(answers.keys().next().value as string);
        }
        return data;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, flight);
  }
  if (ttlMs > 0 && staleOnErrorMs > 0 && last && Date.now() - last.at < 2 * ttlMs) {
    flight.catch(() => {}); // readFirst answers null rather than throwing; nobody else may be waiting here.
    return last.data as T;
  }
  const data = await flight;
  if (data) return data;
  // Nothing answered: a recent good answer is better than an empty block; older than a few
  // minutes it is dropped, and the pages say that nothing answered.
  return ttlMs > 0 && staleOnErrorMs > 0 && last && Date.now() - last.at < ttlMs + staleOnErrorMs ? (last.data as T) : null;
}
