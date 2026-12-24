import { afterEach, describe, expect, it, vi } from 'vitest';

// Same options as lib/format.ts before it followed the interface language.
const DATE = { year: 'numeric', month: 'short', day: 'numeric' } as const;
const TIME = { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' } as const;
const AT = '2026-12-13T23:10:05.000Z';

/** lib/format.ts as a browser loads it, on a page whose <html lang> is `lang`. */
async function onPage(lang: string) {
  vi.resetModules();
  vi.stubGlobal('document', { documentElement: { lang } });
  return import('@/lib/format');
}

afterEach(() => vi.unstubAllGlobals());

describe('lib/format in English', () => {
  it('prints exactly what the fixed en-US version printed', async () => {
    for (const f of [await onPage('en'), await onPage(''), await onPage('xx')]) {
      expect(f.formatDate(AT)).toBe(new Intl.DateTimeFormat('en-US', DATE).format(new Date(AT)));
      expect(f.formatDateTime(AT)).toBe(new Intl.DateTimeFormat('en-US', { ...DATE, ...TIME }).format(new Date(AT)));
      expect(f.formatInstant(AT, 'UTC')).toBe('Dec 13, 2026, 23:10 UTC');
      expect(f.formatDateInputValue('2026-12-19')).toBe('Dec 19, 2026');
      expect(f.formatNumber(1234567.891)).toBe('1,234,567.891');
      expect(f.formatNumber(0)).toBe('0');
      expect(f.formatBytes(0)).toBe('0 B');
      expect(f.formatBytes(2480)).toBe('2.42 KB');
      expect(f.formatBytes(9_610_000_000)).toBe('8.95 GB');
      expect(f.formatBytes(5_000 * 1024 ** 4)).toBe('5,000 TB');
      expect(f.formatDate(null)).toBe('—');
      expect(f.formatNumber(undefined)).toBe('—');
    }
  });
});

describe('lib/format in other languages', () => {
  it('follows the language on <html>', async () => {
    const tr = await onPage('tr');
    expect(tr.formatInstant(AT, 'UTC')).toBe('13 Ara 2026 23:10 UTC');
    expect(tr.formatDateInputValue('2026-12-19')).toBe('19 Ara 2026');
    expect(tr.formatNumber(1234567.891)).toBe('1.234.567,891');
    expect(tr.formatBytes(2480)).toBe('2,42 KB');

    const de = await onPage('de');
    expect(de.formatDateInputValue('2026-12-19')).toBe('19. Dez. 2026');
    expect(de.formatNumber(1234567.891)).toBe('1.234.567,891');
    expect(de.formatBytes(9_610_000_000)).toBe('8,95 GB');
  });

  it('writes shares and dollars the way the language does', async () => {
    const shown = async (lang: string) => {
      const f = await onPage(lang);
      const { formatUsd } = await import('@/lib/format-usd');
      return [f.formatPercent(45), f.formatPercent(99.9, 3), f.formatPercent(null), formatUsd(1234.5), formatUsd(0.001), formatUsd(0)];
    };
    expect(await shown('en')).toEqual(['45%', '99.900%', '—', '$1,234.50', '<\u00a0$0.01', '$0.00']);
    expect(await shown('de')).toEqual(['45\u00a0%', '99,900\u00a0%', '—', '1.234,50\u00a0$', '<\u00a00,01\u00a0$', '0,00\u00a0$']);
    expect((await shown('tr')).slice(0, 2)).toEqual(['%45', '%99,900']);
  });

  it('switches with the provider, the cached date formatters included', async () => {
    const f = await onPage('en');
    const noon = '2026-12-19T12:00:00.000Z';
    expect(f.formatDate(noon)).toBe('Dec 19, 2026');
    f.setUiLocale('de');
    expect(f.formatDate(noon)).toBe('19. Dez. 2026');
    f.setUiLocale('en');
    expect(f.formatDate(noon)).toBe('Dec 19, 2026');
  });

  it('stays English on a server, where one process renders many visitors', async () => {
    vi.resetModules();
    const f = await import('@/lib/format');
    f.setUiLocale('de');
    expect(f.uiLocale()).toBe('en-US');
    expect(f.formatNumber(1000)).toBe('1,000');
  });
});

describe('the helpers built on lib/format', () => {
  /** The module `path` loaded on a page in `lang`. */
  async function on<T>(lang: string, load: () => Promise<T>): Promise<T> {
    await onPage(lang);
    return load();
  }

  it('write durations, sizes, counts and plan limits the way the language does', async () => {
    // Read each language before the next page loads: the locale is taken from <html> on first use.
    const read = async (lang: string) => {
      const fns = await on(lang, () => import('@/lib/functions'));
      const plans = await import('@/lib/plan-display');
      const rows = new Map(plans.planLimitRows({ name: 'pro', displayName: 'Pro', priceMonthly: 0, maxApiRequests: 1_000_000, maxStorageBytes: 1.5 * 1024 ** 3 }));
      return [fns.formatDuration(1500), rows.get('requests'), rows.get('storage')];
    };
    expect(await read('en')).toEqual(['1.5 s', '1,000,000', '1.5 GB']);
    expect(await read('de')).toEqual(['1,5 s', '1.000.000', '1,5 GB']);
    expect((await on('de', () => import('@/lib/utils'))).formatCount(12345)).toBe('12.345');
    expect((await on('de', () => import('@/lib/storage-limits'))).formatLimit(1.5 * 1024 ** 2)).toBe('1,5 MB');
  });

  it('join a list with the word of the language', async () => {
    expect((await onPage('en')).formatList(['a', 'b', 'c'])).toBe('a, b, and c');
    expect((await onPage('de')).formatList(['a', 'b', 'c'])).toBe('a, b und c');
  });
});
