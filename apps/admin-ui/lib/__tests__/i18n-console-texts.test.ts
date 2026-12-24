import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageFallback } from '@/lib/i18n/config';
import { serverTexts, type ServerTextTranslator } from '@/lib/i18n/server-texts';
import type { TextCodes } from '@/lib/types';

const MESSAGES = join(process.cwd(), 'messages');
const onError = vi.fn();
const catalog = (locale: string): Record<string, string> => JSON.parse(readFileSync(join(MESSAGES, locale, 'serverTexts.json'), 'utf8'));
const translator = (locale: string) =>
  createTranslator({
    locale,
    messages: { serverTexts: catalog(locale) },
    namespace: 'serverTexts',
    onError,
    getMessageFallback: messageFallback,
  } as never) as unknown as ServerTextTranslator;
const line = (locale: string, english: string, codes?: TextCodes) => serverTexts(() => translator(locale)).line(english, codes);

afterEach(() => onError.mockClear());

/** A decimal in a line of the API ("3.5 %", "$20.00") arrives as text (console-texts.ts). */
describe('a figure that arrives as text', () => {
  const HEADROOM = 'Capacity headroom is 3.5 %: about 12 more projects fit before pg_connections saturates';
  const codes: TextCodes = {
    [HEADROOM]: {
      code: 'ALERT_HEADROOM',
      params: { percent: '3.5', projects: '12', resource: 'pg_connections' },
      nested: { resource: { code: 'RESOURCE_PG_CONNECTIONS' } },
    },
    paid: { code: 'ALERT_CHARGE_NOT_RECORDED_DETAIL', params: { payment: 'pi_1', amount: '1234.50', error: 'timeout', marker: 'm1' } },
  };

  it('is written the way the reader writes it', () => {
    expect(line('de', HEADROOM, codes)).toMatch(/^Kapazit.tsreserve bei 3,5\u00a0%: .*12 weitere Projekte, danach ist die Grenze erreicht \(Postgres-Verbindungen\)$/);
    expect(line('tr', HEADROOM, codes)).toMatch(/^Kalan kapasite %3,5: Postgres /);
    expect(line('en', HEADROOM, codes)).toBe('Capacity headroom is 3.5%: about 12 more projects fit before Postgres connections saturates');
    expect(line('en', 'paid', codes)).toContain('Payment pi_1 for $1,234.50 succeeded');
    expect(line('de', 'paid', codes)).toContain('1.234,50\u00a0$');
    expect(line('hi', 'paid', codes)).toContain('$1,234.50');
  });

  it('can stand in every line of the console, in every language', () => {
    for (const locale of readdirSync(MESSAGES).filter((name) => !name.includes('.'))) {
      const t = translator(locale);
      for (const [code, message] of Object.entries(catalog(locale))) {
        if (!/^(ALERT|INCIDENT|COMPONENT|REALTIME|CAPACITY|RESOURCE|UNIT|DISK)_/.test(code)) continue;
        const names = [...message.matchAll(/\{(\w+)(?=[,}])/g)].map((m) => m[1]);
        const text = t(code, Object.fromEntries(names.map((name) => [name, '7'])));
        expect(text, `${locale} ${code}`).not.toMatch(/[{}#]|NaN|^serverTexts\./);
      }
    }
    expect(onError).not.toHaveBeenCalled();
  });
});

it('shows the English line of an older API, which sends no codes', () => {
  expect(line('de', 'PostgreSQL restarted')).toBe('PostgreSQL restarted');
  expect(line('de', 'PostgreSQL restarted', { 'PostgreSQL restarted': { code: 'ALERT_POSTGRES_RESTARTED' } })).toBe('PostgreSQL wurde neu gestartet');
});
