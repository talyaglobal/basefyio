import { describe, expect, it } from 'vitest';
import { RESUMABLE_THRESHOLD, UPLOAD_CHUNK_BYTES } from './upload-limits';

const PROXY_BODY_LIMIT = 10 * 1024 * 1024;
const MULTIPART_OVERHEAD = 64 * 1024;

describe('dashboard upload sizes (#261)', () => {
  it('keeps every request under the proxy body limit', () => {
    expect(RESUMABLE_THRESHOLD + MULTIPART_OVERHEAD).toBeLessThan(PROXY_BODY_LIMIT);
    expect(UPLOAD_CHUNK_BYTES).toBeLessThan(PROXY_BODY_LIMIT);
  });

  it('asks for a chunk size the server accepts', () => {
    expect(UPLOAD_CHUNK_BYTES).toBeGreaterThanOrEqual(5 * 1024 * 1024);
  });
});
