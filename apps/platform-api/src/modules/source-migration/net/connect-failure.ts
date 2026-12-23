import { SourceError } from '../source';

/**
 * One answer for every failure before sign-in (MongoDB and PostgreSQL sources). An address we refuse, a name that
 * does not resolve, a refused, reset or silent port, and any TLS failure (a certificate that does not verify, a
 * port that does not speak TLS) all read the same and take the same time, so the answers cannot be used to map
 * which hosts and ports exist behind an address. The specific reason goes to our log only (`reason`).
 */
export const SOURCE_CONNECT_FAILED =
  'Could not connect to the server. Check the address, that it accepts connections from basefyio, and its certificate.';

/** The total time every pre-sign-in failure of a user-facing check takes (the connect deadline). */
export const CONNECT_FAILURE_MS = 20_000;

export type ConnectFailureReason = string;

/** The single pre-sign-in failure; `reason` and `cause` are for the log. */
export function connectFailure(reason: ConnectFailureReason, cause?: unknown): SourceError {
  const err = new SourceError('unreachable', SOURCE_CONNECT_FAILED);
  (err as { reason?: string }).reason = reason;
  if (cause !== undefined) (err as { cause?: unknown }).cause = cause;
  return err;
}

/** The logged reason of a connect failure, if it is one. */
export function connectFailureReason(err: unknown): string | undefined {
  const r = (err as { reason?: unknown } | null)?.reason;
  return typeof r === 'string' ? r : undefined;
}

/** Whether `err` is the single pre-sign-in failure (any `unreachable` source error). */
export function isConnectFailure(err: unknown): boolean {
  return err instanceof SourceError && err.code === 'unreachable';
}

/**
 * Opens a source session for a user-facing check so that every pre-sign-in failure answers after exactly
 * `totalMs`: a fast refusal waits, a slow one is cut at the deadline (the session that lands later is closed).
 * A success answers at once, and so do failures after sign-in (wrong password, unsupported server).
 */
export async function openWithUniformFailure<T>(
  open: () => Promise<T>,
  opts: { totalMs: number; close?: (value: T) => unknown },
): Promise<T> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cut = false;
  const pending = open();
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      cut = true;
      reject(connectFailure('deadline'));
    }, Math.max(0, opts.totalMs));
  });
  try {
    return await Promise.race([pending, deadline]);
  } catch (err) {
    if (cut) {
      void pending.then(
        (value) => opts.close?.(value),
        () => undefined,
      );
      throw err;
    }
    if (isConnectFailure(err)) {
      const rest = started + opts.totalMs - Date.now();
      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
