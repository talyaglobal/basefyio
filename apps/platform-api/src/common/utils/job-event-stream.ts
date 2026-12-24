import { HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { jobFailureCode } from '../text-codes/text-codes';

/** What a background job looks like to the progress stream. */
export interface JobStreamStatus {
  state: string;
  progress?: unknown;
  result?: unknown;
  failedReason?: string;
}

export interface JobEventStreamOptions {
  jobId: string;
  /** Current state of the job; null once the job is gone (or is not the caller's). */
  read: () => Promise<JobStreamStatus | null>;
  /** Message of the `failed` event when the job itself gives no reason. */
  failedFallback: string;
  /** Payload of the `completed` event; the job's result by default. */
  completed?: (status: JobStreamStatus) => unknown | Promise<unknown>;
}

/** How often a job that is moving is read. */
export const JOB_STREAM_POLL_MS = 500;
/** How often it is read once nothing has changed for `JOB_STREAM_QUIET_AFTER_MS`. */
export const JOB_STREAM_QUIET_POLL_MS = 2_000;
export const JOB_STREAM_QUIET_AFTER_MS = 15_000;
/** A comment line sent on a quiet stream, so that no proxy in between closes it. */
export const JOB_STREAM_KEEPALIVE_MS = 15_000;
/** Reads that may fail one after another before the stream ends (the dashboard then reconnects). */
export const JOB_STREAM_MAX_READ_ERRORS = 10;

const logger = new Logger('JobEventStream');

/** An answer that stays the same when asked again: no access, no such job. */
function isFinalAnswer(err: unknown): err is HttpException {
  return err instanceof HttpException && err.getStatus() >= 400 && err.getStatus() < 500 && err.getStatus() !== 429;
}

/**
 * Server-Sent Events for a background job: `connected`, then `state` and `progress` whenever
 * they change, then `completed` or `failed`, after which the stream closes.
 *
 * `failed` is only sent for a job that failed or that the caller cannot read. A read that
 * breaks (Redis or the database not answering for a moment) says nothing about the job, which
 * keeps running: the stream tries again, and after several failures in a row it ends without a
 * final event, which a client takes as a dropped connection. Reporting it as a failure made
 * people start an import a second time while the first one was still writing rows.
 */
export function streamJobEvents(res: Response, opts: JobEventStreamOptions): void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let finished = false;
  let timer: NodeJS.Timeout | null = null;
  let lastState = '';
  let lastProgress = '';
  let lastChange = Date.now();
  let lastWrite = Date.now();
  let readErrors = 0;

  const write = (chunk: string) => {
    if (finished) return;
    lastWrite = Date.now();
    res.write(chunk);
  };
  const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const stop = () => {
    finished = true;
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const finish = (event?: string, data?: unknown) => {
    if (finished) return;
    if (event) send(event, data);
    stop();
    res.end();
  };

  /** `errorCode` lets the dashboard say the reason in its own language; absent for an error without a code. */
  const fail = (error: string) => {
    const errorCode = jobFailureCode(error);
    finish('failed', { error, ...(errorCode ? { errorCode } : {}) });
  };

  const step = async () => {
    const status = await opts.read();
    if (finished) return;
    readErrors = 0;
    if (!status) return fail('Job not found');

    if (status.state !== lastState) {
      lastState = status.state;
      lastChange = Date.now();
      send('state', { state: status.state });
    }
    const progress = JSON.stringify(status.progress || {});
    if (progress !== lastProgress && progress !== '{}') {
      lastProgress = progress;
      lastChange = Date.now();
      send('progress', status.progress);
    }
    if (status.state === 'completed') {
      const payload = opts.completed ? await opts.completed(status) : status.result;
      return finish('completed', payload || {});
    }
    if (status.state === 'failed') return fail(status.failedReason || opts.failedFallback);
    if (Date.now() - lastWrite >= JOB_STREAM_KEEPALIVE_MS) write(': keep-alive\n\n');
  };

  const poll = async () => {
    timer = null;
    if (finished) return;
    try {
      await step();
    } catch (err) {
      if (finished) return;
      if (isFinalAnswer(err)) return fail(err.message);
      readErrors += 1;
      if (readErrors >= JOB_STREAM_MAX_READ_ERRORS) {
        logger.warn(`Job ${opts.jobId}: progress could not be read ${readErrors} times in a row: ${(err as Error)?.message}`);
        return finish();
      }
    }
    if (finished) return;
    const quiet = readErrors > 0 || Date.now() - lastChange >= JOB_STREAM_QUIET_AFTER_MS;
    timer = setTimeout(() => void poll(), quiet ? JOB_STREAM_QUIET_POLL_MS : JOB_STREAM_POLL_MS);
  };

  res.on('close', stop);
  send('connected', { jobId: opts.jobId });
  void poll();
}
