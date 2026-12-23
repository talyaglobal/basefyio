// A bounded retry for one request, used by the console shell when the profile call fails for a
// transient reason (network, 5xx, timeout). A session that was genuinely rejected is not retried:
// the API client has already cleared the tokens and is sending the user to /login.

/** Waits before retry 1, 2 and 3: the spinner is up for about 15 s at most, then the error panel shows. */
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [1_500, 4_000, 9_000];

export type RetryResult<T> =
  | { ok: true; value: T; attempts: number }
  | { ok: false; error: unknown; attempts: number; stopped: 'exhausted' | 'fatal' | 'cancelled' };

export interface RetryOptions {
  delaysMs?: readonly number[];
  /** True for an error that retrying cannot fix (a rejected session). */
  isFatal?: (error: unknown) => boolean;
  /** Checked before every attempt and after every wait. */
  isCancelled?: () => boolean;
  /** Injected in tests; defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function retryWithBackoff<T>(load: () => Promise<T>, options: RetryOptions = {}): Promise<RetryResult<T>> {
  const delays = options.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? realSleep;
  let attempts = 0;
  for (let i = 0; ; i++) {
    if (options.isCancelled?.()) return { ok: false, error: null, attempts, stopped: 'cancelled' };
    attempts++;
    try {
      return { ok: true, value: await load(), attempts };
    } catch (error) {
      if (options.isCancelled?.()) return { ok: false, error, attempts, stopped: 'cancelled' };
      if (options.isFatal?.(error)) return { ok: false, error, attempts, stopped: 'fatal' };
      if (i >= delays.length) return { ok: false, error, attempts, stopped: 'exhausted' };
      await sleep(delays[i]);
    }
  }
}

/** The API client's own message for a session the server rejected; it has already redirected to /login. */
export function isRejectedSession(error: unknown): boolean {
  return error instanceof Error && error.message === 'Session expired';
}
