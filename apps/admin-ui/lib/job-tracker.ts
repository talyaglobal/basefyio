/**
 * Follows one background job (project export, Supabase import) until it ends.
 *
 * The event stream is the fast path and a poll covers a stream that a proxy holds back, so both
 * can report the same ending. Whoever is first wins: exactly one of `onCompleted`, `onFailed` and
 * `onGone` is called, once, and nothing is reported after it or after `stop()`.
 */

import { refusalTextsReady } from './refusal-texts';
import type { TextCode } from './types';

/** Answer of a job's status route; an unknown job answers `{ error }` without a state. */
export interface TrackedJobStatus {
  state?: string;
  progress?: unknown;
  result?: unknown;
  failedReason?: string;
  failedCode?: TextCode;
  error?: string;
}

export interface TrackedJobStream {
  onState: (state: string) => void;
  onProgress: (progress: unknown) => void;
  onCompleted: (result: unknown) => void;
  /** `code` says the reason in machine-readable form (lib/i18n/server-texts.ts); absent for an error without one. */
  onFailed: (error: string, code?: TextCode) => void;
}

export interface TrackJobOptions {
  openStream: (callbacks: TrackedJobStream) => { close(): void };
  readStatus: () => Promise<TrackedJobStatus | null | undefined>;
  pollMs: number;
  /** False while asking makes no sense (signed out); the poll waits. */
  mayPoll?: () => boolean;
  failedFallback: string;
  onState?: (state: string) => void;
  onProgress?: (progress: unknown) => void;
  /** `progress` is the last known one when the poll saw the ending. */
  onCompleted: (result: unknown, progress?: unknown) => void;
  /** `code` says the reason in machine-readable form (lib/i18n/server-texts.ts); absent for an error without one. */
  onFailed: (error: string, code?: TextCode) => void;
  /** The server no longer knows the job, or the person can no longer read it. */
  onGone: () => void;
}

/** What the server's stream says about a job it does not know. */
const JOB_NOT_FOUND = 'Job not found';

export function trackJob(opts: TrackJobOptions): { stop(): void } {
  let ended = false;
  let reading = false;
  let stream: { close(): void } | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stop = () => {
    ended = true;
    if (timer) clearInterval(timer);
    timer = null;
    stream?.close();
    stream = null;
  };
  const end = (report: () => void) => {
    if (ended) return;
    stop();
    report();
  };
  const failed = (error?: string, code?: TextCode) =>
    end(() => (error === JOB_NOT_FOUND ? opts.onGone() : opts.onFailed(error || opts.failedFallback, code)));

  const opened = opts.openStream({
    onState: (state) => { if (!ended) opts.onState?.(state); },
    onProgress: (progress) => { if (!ended) opts.onProgress?.(progress); },
    onCompleted: (result) => end(() => opts.onCompleted(result)),
    onFailed: failed,
  });
  if (ended) {
    opened.close();
    return { stop };
  }
  stream = opened;

  const poll = async () => {
    // A slow answer must not pile up requests behind it.
    if (ended || reading || opts.mayPoll?.() === false) return;
    reading = true;
    try {
      const status = await opts.readStatus();
      if (ended || !status) return;
      if (!status.state) {
        if (status.error) failed(status.error);
        return;
      }
      if (status.state === 'completed') return end(() => opts.onCompleted(status.result, status.progress));
      if (status.state === 'failed') {
        // A reason can be a text of a refused request, whose catalog comes with the first one.
        if (status.failedCode) await refusalTextsReady();
        return failed(status.failedReason, status.failedCode);
      }
      opts.onState?.(status.state);
      if (status.progress && typeof status.progress === 'object') opts.onProgress?.(status.progress);
    } catch (err) {
      // No access and no such project stay that way; anything else may pass.
      const code = (err as { status?: number } | null)?.status;
      if (code === 403 || code === 404) end(opts.onGone);
    } finally {
      reading = false;
    }
  };
  timer = setInterval(() => void poll(), opts.pollMs);

  return { stop };
}

const PUBLIC_AUTH_PATHS = ['/login', '/signup', '/forgot-password', '/reset-password', '/set-new-password', '/auth', '/cli-authorize', '/mobile-authorize', '/mobile-callback'];

/** Sign-in and password pages, where a saved job is not picked up again (#276). */
export function isPublicAuthPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return PUBLIC_AUTH_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'));
}
