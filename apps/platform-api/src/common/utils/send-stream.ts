import type { Response } from 'express';
import type { Readable } from 'stream';

/**
 * Sends a stream as the answer; the headers are already set. `pipe` alone ties neither end to the other: a source that
 * breaks leaves the caller waiting for the rest for ever, and a caller that leaves keeps the source connection open.
 */
export function sendStream(res: Response, stream: Readable): void {
  stream.on('error', () => res.destroy());
  res.once('close', () => stream.destroy());
  // The caller left while the source was being opened: 'close' has already been emitted.
  if (res.destroyed) {
    stream.destroy();
    return;
  }
  stream.pipe(res);
}
