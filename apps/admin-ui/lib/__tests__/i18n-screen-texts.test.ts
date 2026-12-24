import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageFallback } from '@/lib/i18n/config';
import { known } from '@/lib/i18n/known-text';
import { serverTexts, type ServerTextTranslator } from '@/lib/i18n/server-texts';
import { alertText } from '@/lib/root-alerts';
import { runSeoAudit } from '@/lib/seo-audit';

/** Lines the API writes for one screen (apps/platform-api/src/common/text-codes/screen-texts.ts). */
const MESSAGES = join(process.cwd(), 'messages');
const LOCALES = readdirSync(MESSAGES).filter((name) => !name.includes('.'));
const onError = vi.fn();
const catalog = (locale: string, namespace: string) => JSON.parse(readFileSync(join(MESSAGES, locale, `${namespace}.json`), 'utf8'));
const translator = (locale: string, namespace: string) =>
  createTranslator({ locale, messages: { [namespace]: catalog(locale, namespace) }, namespace, onError, getMessageFallback: messageFallback } as never);
const texts = (locale: string) => {
  const t = translator(locale, 'serverTexts') as unknown as ServerTextTranslator;
  return serverTexts(() => t);
};

afterEach(() => {
  onError.mockClear();
  vi.unstubAllGlobals();
});

describe('a line of a screen', () => {
  it('is worded in the language of the reader, the lines inside it too', () => {
    const missing = 'extension "postgis" is not installable in a branch; the parent\'s extensions could not be listed';
    const code = {
      code: 'BRANCH_EXTENSION_UNSUPPORTED_MORE',
      params: { name: 'postgis', rest: "the parent's extensions could not be listed" },
      nested: { rest: { code: 'BRANCH_EXTENSIONS_NOT_LISTED' } },
    };
    expect(texts('en').text(missing, code)).toBe(missing);
    expect(texts('tr').text(missing, code)).toBe('“postgis” eklentisi bir branch’e kurulamaz; ana projenin eklentileri listelenemedi');
  });

  it('names a data loss in every language', () => {
    const english = 'Drop table "orders" (data loss)';
    const code = { code: 'PLAN_DROP_TABLE', params: { table: 'orders' } };
    expect(texts('en').text(english, code)).toBe(english);
    const own = LOCALES.filter((locale) => locale !== 'en').map((locale) => texts(locale).text(english, code));
    for (const text of own) {
      expect(text).toContain('orders');
      expect(text).toMatch(/\(.+\)|（.+）/);
      expect(text).not.toBe(english);
    }
    expect(new Set(own).size).toBe(own.length);
  });

  it('is the English of the API without a code, or with one this dashboard does not know', () => {
    expect(texts('de').text('Something new.')).toBe('Something new.');
    expect(texts('de').text('Something new.', { code: 'NOT_YET_KNOWN' })).toBe('Something new.');
    expect(texts('de').text('Drop table "orders" (data loss)', { code: 'PLAN_DROP_TABLE' })).toBe('Drop table "orders" (data loss)');
  });
});

describe('an alert for operators', () => {
  const alert = {
    title: 'Repeated failed privileged actions',
    titleCode: { code: 'ROOT_ALERT_FAILURES' },
    message: 'Ada produced 5 failed privileged actions in the last 10 minutes (denied 401/403, rate-limited 429, server errors 5xx and failed root actions; plain client errors are not counted).',
    messageCode: { code: 'ROOT_ALERT_FAILURES_DETAIL', params: { user: 'Ada', count: 5 } },
  };

  it('is translated, and is the stored English without codes', () => {
    expect(alertText(alert, texts('en'))).toEqual({ title: alert.title, message: alert.message });
    expect(alertText(alert, texts('de')).title).toBe('Wiederholt fehlgeschlagene privilegierte Aktionen');
    expect(alertText(alert, texts('de')).message).toContain('Ada hatte in den letzten 10 Minuten 5 fehlgeschlagene privilegierte Aktionen');
    expect(alertText({ title: alert.title, message: alert.message }, texts('de'))).toEqual({ title: alert.title, message: alert.message });
  });
});

describe('the findings of the SEO audit', () => {
  const page = (body: string) => `<html><head><meta name="robots" content="noindex"><title>${'t'.repeat(70)}</title></head><body>${body}</body></html>`;
  const site = (files: Record<string, string>) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body = files[new URL(url).pathname];
        if (body === 'offline') throw new Error('offline');
        return new Response(body ?? '', { status: body === undefined ? 404 : 200 });
      }),
    );
  const loc = (path: string) => `<loc>https://site.test${path}</loc>`;

  it('have a text in every language, the same as the English one', async () => {
    const audits = [];
    site({ '/sitemap.xml': ['/a', '/b', '/gone', '/a'].map(loc).join(''), '/a': page('<p>x</p>'), '/b': page('<h1>x</h1><h1>y</h1>') });
    audits.push(await runSeoAudit('https://site.test'));
    site({ '/robots.txt': 'User-agent: *' });
    audits.push(await runSeoAudit('https://site.test'));
    site({ '/robots.txt': 'offline', '/sitemap.xml': 'offline', '/llms.txt': 'offline' });
    audits.push(await runSeoAudit('https://site.test'));

    const findings = audits.flatMap((a) => a.findings);
    const codes = Object.keys(catalog('en', 'consoleSeo').finding).sort();
    expect([...new Set(findings.map((f) => f.code))].sort()).toEqual(codes);
    const notes = audits.flatMap((a) => a.runNotes).filter((n) => typeof n !== 'string');
    expect(new Set(notes.map((n) => n.code))).toEqual(new Set(['unreachable', 'incomplete']));

    for (const locale of LOCALES) {
      const t = translator(locale, 'consoleSeo');
      for (const f of findings) {
        for (const part of ['issue', 'fix'] as const) {
          const shown = known(t, `finding.${f.code}`, part, 'no text', f.params);
          expect(shown, `${locale} ${f.code} ${part}`).not.toMatch(/no text|[{}#]/);
          if (locale === 'en') expect(shown).toBe(f[part]);
        }
      }
      for (const n of notes) {
        const shown = known(t, 'note', n.code, 'no text', n.params);
        expect(shown, `${locale} ${n.code}`).not.toMatch(/no text|[{}#]/);
        if (locale === 'en') expect(shown).toBe(n.english);
      }
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it('are the English of the audit for a code without a text', () => {
    expect(known(translator('de', 'consoleSeo'), 'finding.new_check', 'issue', 'A new check failed')).toBe('A new check failed');
    expect(known(translator('de', 'consoleSeo'), 'finding.undefined', 'issue', 'Kept from before')).toBe('Kept from before');
  });
});
