import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// The website keeps an identical copy (checked at the bottom), so testing this one covers
// both. No static import of the website copy: the admin-ui Docker build type-checks this
// file with only apps/admin-ui copied into its build stage.
import * as ui from '../version-skew';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const m = ui;

describe('version skew helper', () => {
  describe('isVersionSkewError', () => {
    it.each([
      [{ name: 'ChunkLoadError', message: 'Loading chunk 4521 failed.\n(error: https://app.basefyio.com/_next/static/chunks/4521-abc.js)' }],
      [new Error('Loading chunk app/dashboard/page failed.')],
      [new Error('Loading CSS chunk 811 failed.')],
      [new Error('Failed to load chunk /_next/static/chunks/17h0ck5w6uymx.js from module 12345')],
      [new TypeError('Failed to fetch dynamically imported module: https://app.basefyio.com/_next/static/chunks/x.js')],
      [new TypeError('error loading dynamically imported module: https://basefyio.com/_next/static/chunks/y.js')],
      [new TypeError('Importing a module script failed.')],
      [new Error('Failed to find Server Action "7f3a". This request might be from an older or newer deployment.')],
      [{ name: 'UnrecognizedActionError', message: 'Server Action "abc" was not found on the server.' }],
      ['Loading chunk 12 failed.'],
      [{ message: 'wrapper', cause: { name: 'ChunkLoadError', message: 'x' } }],
    ])('detects %#', (err) => {
      expect(m.isVersionSkewError(err)).toBe(true);
    });

    it.each([
      [null],
      [undefined],
      [new TypeError('Failed to fetch')],
      [new TypeError('Load failed')],
      [new TypeError('NetworkError when attempting to fetch resource.')],
      [new Error('Request failed with status code 401')],
      [new Error('Session expired')],
      [new Error("Cannot read properties of undefined (reading 'map')")],
      [{ status: 500 }],
    ])('ignores %#', (err) => {
      expect(m.isVersionSkewError(err)).toBe(false);
    });
  });

  it('recognizes Next.js build assets', () => {
    expect(m.isNextAssetUrl('https://app.basefyio.com/_next/static/chunks/a.js')).toBe(true);
    expect(m.isNextAssetUrl('/_next/static/css/b.css')).toBe(true);
    expect(m.isNextAssetUrl('https://www.googletagmanager.com/gtag/js')).toBe(false);
    expect(m.isNextAssetUrl('')).toBe(false);
    expect(m.isNextAssetUrl(null)).toBe(false);
  });

  describe('planSkewRecovery', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');

    it('reloads once per build, then falls back to the banner', () => {
      const storage = memoryStorage();
      expect(m.planSkewRecovery({ buildId: 'a', storage, dirty: false, now })).toBe('reload');
      expect(m.markSkewReload(storage, 'a', now)).toBe(true);
      // The reload landed on the same old build again: no loop.
      expect(m.planSkewRecovery({ buildId: 'a', storage, dirty: false, now: now + 5_000 })).toBe('banner');
      // After the cooldown a later skew may reload once more.
      expect(m.planSkewRecovery({ buildId: 'a', storage, dirty: false, now: now + m.SKEW_RELOAD_COOLDOWN_MS + 1 })).toBe('reload');
      // A page of another build has its own allowance.
      expect(m.planSkewRecovery({ buildId: 'b', storage, dirty: false, now: now + 5_000 })).toBe('reload');
    });

    it('never reloads over unsaved input', () => {
      expect(m.planSkewRecovery({ buildId: 'a', storage: memoryStorage(), dirty: true, now })).toBe('banner');
    });

    it('does not reload without storage to guard against loops', () => {
      expect(m.planSkewRecovery({ buildId: 'a', storage: null, dirty: false, now })).toBe('banner');
      expect(m.markSkewReload(null, 'a', now)).toBe(false);
    });

    it('treats a damaged record as no record', () => {
      const storage = memoryStorage({ [m.SKEW_RELOAD_KEY]: '{not json' });
      expect(m.planSkewRecovery({ buildId: 'a', storage, dirty: false, now })).toBe('reload');
    });

    it('survives storage that throws on write', () => {
      const storage = {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      };
      expect(m.markSkewReload(storage, 'a', now)).toBe(false);
    });
  });

  it('compares the server build with the page build', () => {
    expect(m.isNewerBuildAvailable('abc', { buildId: 'def' })).toBe(true);
    expect(m.isNewerBuildAvailable('abc', { buildId: 'abc' })).toBe(false);
    expect(m.isNewerBuildAvailable('development', { buildId: 'def' })).toBe(false);
    expect(m.isNewerBuildAvailable('abc', { buildId: '' })).toBe(false);
    expect(m.isNewerBuildAvailable('abc', null)).toBe(false);
    expect(m.isNewerBuildAvailable('abc', '<html>')).toBe(false);
  });
});

describe('admin-ui and website copies', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  it.each(['version-skew.ts', 'version-skew-client.ts', 'use-skew-recovery.ts'])('lib/%s is identical', (file) => {
    expect(read(`../../../website/src/lib/${file}`)).toBe(read(`../${file}`));
  });
  it('the guard component has identical logic (only the banner markup may differ per app)', () => {
    // The website draws the banner with its own button primitive; everything before the JSX must match.
    const logic = (src: string) =>
      src
        .replace(/^import \{ Button \} from '@\/ui\/button';\n/m, '')
        .split('data-testid="new-version-banner"')[0]
        .split('\n')
        .filter((line) => !line.includes('className='))
        .join('\n');
    expect(logic(read('../../../website/src/components/version-skew-guard.tsx'))).toBe(
      logic(read('../../components/version-skew-guard.tsx')),
    );
  });
});
