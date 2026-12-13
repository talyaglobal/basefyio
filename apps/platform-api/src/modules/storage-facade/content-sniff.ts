import { Readable } from 'stream';

/**
 * Magic-byte detection for the common binary formats. Used on upload so a bucket's
 * allowed-type list is not satisfied by a `Content-Type` header alone: a PNG sent as
 * `text/plain` is still a PNG (#424).
 */
export function sniffMime(head: Buffer): string | null {
  const starts = (...bytes: number[]) => head.length >= bytes.length && bytes.every((b, i) => head[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (starts(0x1f, 0x8b)) return 'application/gzip';
  if (starts(0x50, 0x4b, 0x03, 0x04)) return 'application/zip';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/**
 * Reads the first `bytes` of a stream and returns them together with a stream that yields every byte
 * again from the start (the original is consumed through its async iterator).
 */
export async function peekStream(source: Readable, bytes = 16): Promise<{ head: Buffer; body: Readable }> {
  const iterator = source[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let length = 0;
  let done = false;
  while (length < bytes && !done) {
    const next = await iterator.next();
    if (next.done) {
      done = true;
    } else {
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      chunks.push(chunk);
      length += chunk.length;
    }
  }
  const head = Buffer.concat(chunks).subarray(0, bytes);
  async function* replay() {
    for (const chunk of chunks) yield chunk;
    while (!done) {
      const next = await iterator.next();
      if (next.done) return;
      yield next.value;
    }
  }
  return { head, body: Readable.from(replay(), { objectMode: false }) };
}
