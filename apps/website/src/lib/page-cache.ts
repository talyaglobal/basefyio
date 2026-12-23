/**
 * Finished pages in the memory of this process, by key. Pure (no Next.js, no clock of its own), so
 * page-cache.test.ts covers all of it; home-cache.ts decides what goes in.
 *
 * - One render at a time per key: callers that arrive meanwhile wait for the same one.
 * - Up to `freshMs` a page is served as it is. Up to `maxAgeMs` it is still served, and the first caller starts
 *   the next render in the background. Older than that it is never served.
 * - A page that lacks some data (`partial`) is kept for `partialMs` only.
 * - A render that fails is not kept, and for `retryMs` nobody tries that key again: callers get null and
 *   render the page the usual way.
 */
export interface CachedPage {
  /** The whole document, compressed once. */
  gzip: Uint8Array<ArrayBuffer>;
  /** Its name for the route that sends it (home-pages.ts). */
  id: string;
  headers: Record<string, string>;
  /** An upstream did not answer while the page was rendered. */
  partial: boolean;
}

export interface PageCacheOptions {
  freshMs: number;
  maxAgeMs: number;
  partialMs: number;
  retryMs: number;
  /** Pages kept at most; the one that was not asked for the longest goes first. */
  max: number;
  now?: () => number;
}

export type PageState = "hit" | "stale" | "miss";
export interface PageAnswer {
  page: CachedPage;
  state: PageState;
  /** The render started in the background, for the caller to keep alive. It never rejects. */
  refresh?: Promise<unknown>;
}

export function pageCache({ freshMs, maxAgeMs, partialMs, retryMs, max, now = Date.now }: PageCacheOptions) {
  const pages = new Map<string, { page: CachedPage; at: number }>();
  const failed = new Map<string, number>();
  const inflight = new Map<string, Promise<CachedPage | null>>();

  function trim(map: Map<string, unknown>) {
    while (map.size > max) map.delete(map.keys().next().value as string);
  }

  /** Answers null when the render failed. The age counts from the start of the render: that is when its data was read. */
  function render(key: string, make: () => Promise<CachedPage>): Promise<CachedPage | null> {
    const running = inflight.get(key);
    if (running) return running;
    const at = now();
    const run = (async () => {
      try {
        const page = await make();
        pages.delete(key);
        pages.set(key, { page, at });
        trim(pages);
        failed.delete(key);
        return page;
      } catch (error) {
        failed.set(key, now());
        trim(failed);
        console.error("[page-cache]", key, error instanceof Error ? error.message : error);
        return null;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, run);
    return run;
  }

  return async function get(key: string, make: () => Promise<CachedPage>): Promise<PageAnswer | null> {
    const failedAt = failed.get(key);
    const resting = failedAt !== undefined && now() - failedAt < retryMs;
    const kept = pages.get(key);
    if (kept) {
      const age = now() - kept.at;
      const fresh = age < (kept.page.partial ? partialMs : freshMs);
      if (fresh || (!kept.page.partial && age < maxAgeMs)) {
        // Asked for last: moves to the end of the map.
        pages.delete(key);
        pages.set(key, kept);
        if (fresh) return { page: kept.page, state: "hit" };
        return { page: kept.page, state: "stale", refresh: resting ? undefined : render(key, make) };
      }
      pages.delete(key);
    }
    if (resting) return null;
    const page = await render(key, make);
    return page && { page, state: "miss" };
  };
}
