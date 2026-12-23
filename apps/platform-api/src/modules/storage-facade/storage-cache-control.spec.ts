import { responseCacheControl } from './storage-facade.util';
import { signedCacheControl } from '../storage/storage-public-safety';

describe('Cache-Control of object responses (#595)', () => {
  const now = 1_000_000_000_000;
  afterEach(() => {
    delete process.env.STORAGE_PUBLIC_CACHE_SECONDS;
    delete process.env.STORAGE_SIGNED_CACHE_SECONDS;
  });

  it('public: the uploaded cacheControl wins', () => {
    expect(responseCacheControl('max-age=86400', { kind: 'public' })).toBe('max-age=86400');
  });

  it('public: no stored value stays no-cache unless STORAGE_PUBLIC_CACHE_SECONDS is set', () => {
    expect(responseCacheControl(undefined, { kind: 'public' })).toBe('no-cache');
    process.env.STORAGE_PUBLIC_CACHE_SECONDS = '3600';
    expect(responseCacheControl(undefined, { kind: 'public' })).toBe('public, max-age=3600');
    expect(responseCacheControl('max-age=60', { kind: 'public' })).toBe('max-age=60');
  });

  it('signed: always private, and never longer than the token has left', () => {
    expect(responseCacheControl(undefined, { kind: 'signed', expiresAt: now / 1000 + 600 }, now)).toBe('private, no-cache');
    expect(responseCacheControl('public, max-age=3600', { kind: 'signed', expiresAt: now / 1000 + 600 }, now)).toBe('private, max-age=600');
    expect(responseCacheControl('max-age=30', { kind: 'signed', expiresAt: now / 1000 + 600 }, now)).toBe('private, max-age=30');
    expect(responseCacheControl('max-age=30', { kind: 'signed', expiresAt: now / 1000 - 5 }, now)).toBe('private, no-cache');
  });

  it('signed: STORAGE_SIGNED_CACHE_SECONDS gives files without a stored value a max-age, capped at the expiry', () => {
    process.env.STORAGE_SIGNED_CACHE_SECONDS = '300';
    expect(signedCacheControl(undefined, 3600)).toBe('private, max-age=300');
    expect(signedCacheControl(undefined, 100)).toBe('private, max-age=100');
  });

  it('other reads keep the stored value or no-cache', () => {
    expect(responseCacheControl(undefined)).toBe('no-cache');
    expect(responseCacheControl('max-age=5')).toBe('max-age=5');
  });
});
