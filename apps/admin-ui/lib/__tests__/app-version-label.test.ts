import { afterEach, describe, expect, it } from 'vitest';
import { appVersionLabel } from '../latest-changelog';

describe('appVersionLabel', () => {
  const original = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  afterEach(() => {
    if (original === undefined) delete process.env.NEXT_PUBLIC_RELEASE_VERSION;
    else process.env.NEXT_PUBLIC_RELEASE_VERSION = original;
  });

  it('prefers the version baked into the running bundle over a (possibly stale) changelog answer', () => {
    process.env.NEXT_PUBLIC_RELEASE_VERSION = '5.6.2';
    expect(appVersionLabel({ version: 'v5.6.1' })).toBe('v05.06.02');
  });

  it('falls back to the changelog answer when no version is baked in (dev builds)', () => {
    delete process.env.NEXT_PUBLIC_RELEASE_VERSION;
    expect(appVersionLabel({ version: 'v5.6.1' })).toBe('v05.06.01');
    expect(appVersionLabel(null)).toBe('');
  });
});
