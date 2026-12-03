import { checkBucketLimits, mimeAllowed } from './bucket-limits';

describe('bucket limits', () => {
  it('allows anything without limits', () => {
    expect(checkBucketLimits(null, 10, 'a/b')).toBeNull();
    expect(checkBucketLimits({ file_size_limit: null, allowed_mime_types: [] }, 10, 'a/b')).toBeNull();
  });
  it('rejects a file over the size cap, accepts one at the cap', () => {
    const l = { file_size_limit: '100' };
    expect(checkBucketLimits(l, 101, 'text/plain')).toEqual({ kind: 'size', limit: 100 });
    expect(checkBucketLimits(l, 100, 'text/plain')).toBeNull();
  });
  it('matches exact, wildcard and parameterised MIME types', () => {
    expect(mimeAllowed(['image/*'], 'image/png')).toBe(true);
    expect(mimeAllowed(['image/png'], 'IMAGE/PNG; charset=x')).toBe(true);
    expect(mimeAllowed(['image/png'], 'image/jpeg')).toBe(false);
    expect(mimeAllowed(['*/*'], 'x/y')).toBe(true);
  });
  it('reports a disallowed type', () => {
    expect(checkBucketLimits({ allowed_mime_types: ['application/pdf'] }, 1, 'text/plain')).toEqual({
      kind: 'mime',
      type: 'text/plain',
    });
  });
});
