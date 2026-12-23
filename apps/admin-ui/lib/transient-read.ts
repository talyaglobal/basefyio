// Reads that fail for a moment (a release replacing a pod, a connection closed under a request) are asked
// again before the person sees an error. Only reads: a write may have been carried out before its answer was lost.

/** Waits of the browser before the second and third try. */
export const TRANSIENT_READ_DELAYS_MS: readonly number[] = [700, 2_000];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The connection failed, or a gateway or a stopping server answered in place of the API. */
export function isTransientReadError(error: unknown): boolean {
  const e = error as { isNetworkError?: boolean; status?: number } | null;
  return !!e && (e.isNetworkError === true || e.status === 502 || e.status === 503);
}

export async function retryTransientRead<T>(
  read: () => Promise<T>,
  delaysMs: readonly number[] = TRANSIENT_READ_DELAYS_MS,
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await read();
    } catch (error) {
      if (i >= delaysMs.length || !isTransientReadError(error)) throw error;
      await wait(delaysMs[i]);
    }
  }
}

/** The dashboard server's request to the API: a read whose connection fails gets one more try on a new one. */
export async function fetchUpstream(url: string, init: RequestInit & { method: string }): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (init.method !== 'GET' && init.method !== 'HEAD') throw error;
    if (init.signal?.aborted) throw error;
    await wait(150);
    return fetch(url, init);
  }
}
