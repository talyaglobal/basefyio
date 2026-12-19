import { CORS_EXPOSED_HEADERS } from './cors-exposed-headers';

describe('CORS exposed headers', () => {
  const lower = CORS_EXPOSED_HEADERS.map((h) => h.toLowerCase());

  it('lets a browser read Retry-After on a 429 (#543 AUTH-07)', () => {
    expect(lower).toContain('retry-after');
  });

  it('lets a browser read the RateLimit-* headers the project rate limiter sends', () => {
    expect(lower).toEqual(expect.arrayContaining(['ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset']));
  });

  it('keeps the headers the SDKs already read', () => {
    expect(lower).toEqual(expect.arrayContaining(['content-range', 'x-basefyio-dialect', 'etag', 'x-bf-relay-error']));
  });
});
