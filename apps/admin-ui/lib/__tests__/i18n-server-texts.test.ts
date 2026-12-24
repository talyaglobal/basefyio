import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import serverTextsEn from '../../messages/en/serverTexts.json';
import { loadStoredSupabaseImportLog, saveProjectSupabaseImportLog } from '@/lib/import-log-storage';
import { messageFallback } from '@/lib/i18n/config';
import { serverErrorLoader } from '@/lib/i18n/server-errors';
import { serverText, serverTexts, type ServerTextTranslator } from '@/lib/i18n/server-texts';
import { normalizeImportProgressData, parseProjectSupabaseImportLog, type TextCodes } from '@/lib/types';

const onError = vi.fn();
const translator = (messages: Record<string, string>, locale = 'en') =>
  createTranslator({ locale, messages: { serverTexts: messages }, namespace: 'serverTexts', onError, getMessageFallback: messageFallback } as never) as unknown as ServerTextTranslator;
const de = translator(
  {
    SELECTED_TABLES_GONE: '{count, plural, one {# Tabelle fehlt: {tables}} other {# Tabellen fehlen: {tables}}}',
    SOURCE_TOO_LARGE_TABLES: '{sizeBytes} von {limitBytes}',
    REASON_SKIPPED: '{reason} (ausgelassen)',
    DOCUMENT_DEPTH_LIMIT: 'Tiefer als {limit, number} Ebenen',
  },
  'de',
);

const GONE = '2 selected table(s) no longer exist at the source: a, b.';
const codes: TextCodes = { [GONE]: { code: 'SELECTED_TABLES_GONE', params: { count: 2, tables: 'a, b' } } };
const st = serverTexts(() => de);

afterEach(() => {
  onError.mockClear();
  vi.unstubAllGlobals();
});

describe('serverText', () => {
  it('shows the catalog text of the code, with sizes and nested lines in the same language', () => {
    expect(serverText(GONE, codes[GONE], de)).toBe('2 Tabellen fehlen: a, b');
    expect(serverText('x', { code: 'SOURCE_TOO_LARGE_TABLES', params: { sizeBytes: 1536 * 1024 ** 2, limitBytes: 500 * 1024 ** 2 } }, de)).toBe('1.50 GB von 500 MB');
    expect(
      serverText(
        'x',
        {
          code: 'REASON_SKIPPED',
          params: { reason: 'Document nested deeper than 8 levels' },
          nested: { reason: { code: 'DOCUMENT_DEPTH_LIMIT', params: { limit: 8 } } },
        },
        de,
      ),
    ).toBe('Tiefer als 8 Ebenen (ausgelassen)');
  });

  it('finds the reason a job failed among the texts of refused requests', async () => {
    const refused = { code: 'SOURCE_LOGIN_REFUSED' };
    expect(serverText('The server refused it.', refused, de)).toBe('The server refused it.');
    const load = serverErrorLoader('de', async (locale) => ({ default: { SOURCE_LOGIN_REFUSED: locale === 'de' ? 'Zugang abgelehnt.' : 'Refused.' } }));
    await load();
    expect(serverText('The server refused it.', refused, de)).toBe('Zugang abgelehnt.');
    load.stop();
  });

  it('shows the English line without a code, for an unknown or malformed one, a missing value, and before the texts are here', () => {
    expect(serverText(GONE, undefined, de)).toBe(GONE);
    expect(serverText(GONE, null, de)).toBe(GONE);
    expect(serverText(GONE, { code: 'BRAND_NEW', params: {} }, de)).toBe(GONE);
    expect(serverText(GONE, { code: 'a.b' }, de)).toBe(GONE);
    expect(serverText(GONE, { code: 7 } as never, de)).toBe(GONE);
    expect(serverText(GONE, { code: 'SELECTED_TABLES_GONE', params: {} }, de)).toBe(GONE);
    expect(serverText(GONE, codes[GONE], null)).toBe(GONE);
  });
});

describe('a report', () => {
  const report = {
    warnings: [GONE, 'psql said no'],
    notMigrated: [{ kind: 'table', name: 'a', count: 1, reason: GONE }],
    tables: [{ table: 'a', note: GONE }, { table: 'b' }],
    proposal: { notes: [GONE], notMigrated: [{ kind: 'field', count: 1, reason: GONE }], units: [] },
    badRowsSample: [{ file: 1, row: 1, reason: GONE }],
    textCodes: codes,
  };

  it('is copied with its lines in the language of the interface; the original stays English', () => {
    const before = structuredClone(report);
    const shown = st.report(report);
    const line = '2 Tabellen fehlen: a, b';
    expect(shown.warnings).toEqual([line, 'psql said no']);
    expect(shown.notMigrated[0].reason).toBe(line);
    expect(shown.tables).toEqual([{ table: 'a', note: line }, { table: 'b', note: undefined }]);
    expect(shown.proposal).toMatchObject({ notes: [line], notMigrated: [{ reason: line }] });
    expect(shown.badRowsSample[0].reason).toBe(line);
    expect(report).toEqual(before);
  });

  it('of an older server, and anything that is no report, comes back as it is', () => {
    const old = { warnings: [GONE] };
    expect(st.report(old)).toBe(old);
    expect(st.report(null)).toBeNull();
    expect(st.report(undefined)).toBeUndefined();
  });

  it('keeps its codes on the way through the job stream and the stored log', () => {
    expect(normalizeImportProgressData({ warnings: [GONE], textCodes: codes }).textCodes).toEqual(codes);
    expect(normalizeImportProgressData({ warnings: [GONE] })).not.toHaveProperty('textCodes');
    const parsed = parseProjectSupabaseImportLog({ warnings: [], lastSync: { warnings: [GONE], textCodes: codes } });
    expect(st.line(parsed!.lastSync!.warnings[0], parsed!.lastSync!.textCodes)).toBe('2 Tabellen fehlen: a, b');
  });

  it('stores no credential in the browser, in a line or in its code', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null });
    const url = 'postgres://admin:hunter2secret@db.example.com:5432/app';
    const leaky = `Could not populate materialized view x: ${url}`;
    saveProjectSupabaseImportLog('p1', {
      ...normalizeImportProgressData({ warnings: [GONE, leaky] }),
      textCodes: { ...codes, [leaky]: { code: 'MATERIALIZED_VIEW_NOT_POPULATED', params: { name: 'x', error: url } } },
    });
    expect([...store.values()].join()).not.toContain('hunter2secret');
    expect(loadStoredSupabaseImportLog('p1')).toMatchObject({ textCodes: codes });
  });
});

describe('progress', () => {
  it('translates the detail and leaves an event without one alone', () => {
    const event = { step: 'database', detail: GONE, detailCode: codes[GONE] };
    expect(st.progress(event)).toEqual({ ...event, detail: '2 Tabellen fehlen: a, b' });
    const bare = { detail: '' };
    expect(st.progress(bare)).toBe(bare);
  });
});

describe('the English catalog', () => {
  it('can be written for every code, with one and with several of everything', () => {
    const t = translator(serverTextsEn);
    for (const [code, message] of Object.entries(serverTextsEn)) {
      const names = [...message.matchAll(/\{(\w+)(?=[,}])/g)].map((m) => m[1]);
      for (const n of [0, 1, 7]) {
        const text = t(code, Object.fromEntries(names.map((name) => [name, n])));
        expect(text, code).not.toBe(`serverTexts.${code}`);
        expect(text, code).not.toMatch(/[{}]/);
      }
    }
    expect(onError).not.toHaveBeenCalled();
  });
});
