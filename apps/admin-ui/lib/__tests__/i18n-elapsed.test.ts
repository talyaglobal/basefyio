import { createFormatter } from 'next-intl';
import { LOCALES } from '@basefyio/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setUiLocale } from '@/lib/format';
import { elapsed } from '@/lib/i18n/elapsed';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** What the notification bell printed before its text moved into next-intl. */
function before(diff: number) {
  const m = Math.floor(Math.max(0, diff) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

describe('elapsed', () => {
  const en = createFormatter({ locale: 'en', timeZone: 'UTC' });

  it('writes the English the bell always wrote', () => {
    for (const ago of [-5 * MINUTE, 0, 59 * SECOND, MINUTE, 89 * SECOND, 5 * MINUTE, 59.9 * MINUTE, HOUR, 1.7 * HOUR, 23.9 * HOUR, DAY, 1.9 * DAY, 9 * DAY, 400 * DAY]) {
      expect(elapsed(en, NOW - ago, NOW), `${ago} ms`).toBe(before(ago));
    }
  });

  it('takes a date, a number or an ISO string, a long style and a word for "just now"', () => {
    expect(elapsed(en, new Date(NOW - 5 * MINUTE).toISOString(), new Date(NOW), { style: 'long' })).toBe('5 minutes ago');
    expect(elapsed(en, new Date(NOW - DAY), NOW, { style: 'long' })).toBe('1 day ago');
    expect(elapsed(en, NOW, NOW, { justNow: 'just now' })).toBe('just now');
  });

  it('follows the language, plural forms included', () => {
    const at = (locale: 'de' | 'ru', ago: number) => elapsed(createFormatter({ locale, timeZone: 'UTC' }), NOW - ago, NOW, { style: 'long' });
    expect(at('de', 5 * MINUTE)).toBe('vor 5 Minuten');
    expect([at('ru', 2 * HOUR), at('ru', 5 * HOUR)]).toEqual(['2 часа назад', '5 часов назад']);
  });

  describe('in the languages of the interface', () => {
    beforeEach(() => vi.stubGlobal('document', { documentElement: { lang: 'en' } }));
    afterEach(() => {
      setUiLocale('en');
      vi.unstubAllGlobals();
    });

    it.each(LOCALES.map((l) => l.code))('%s never writes a past time as a negative number', (locale) => {
      setUiLocale(locale);
      const format = createFormatter({ locale, timeZone: 'UTC' });
      for (const ago of [5 * MINUTE, 3 * HOUR, 4 * DAY]) {
        const text = elapsed(format, NOW - ago, NOW);
        expect(text).toMatch(/\d/);
        expect(text).not.toMatch(/^[-\u2212]/);
      }
    });

    it('names the unit in German', () => {
      setUiLocale('de');
      expect(elapsed(createFormatter({ locale: 'de', timeZone: 'UTC' }), NOW - 5 * MINUTE, NOW)).toBe('vor 5 Min.');
    });
  });
});
