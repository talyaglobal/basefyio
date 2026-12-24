import { createTranslator } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import errors from '../../messages/en/errors.json';
import catalog from '../../messages/en/serverErrors.json';
import { errorText } from '@/lib/i18n/error-text';
import { serverErrorLoader, serverErrorText } from '@/lib/i18n/server-errors';
import { REFUSAL_TEXT_WAIT_MS, refusalTextsReady, setRefusalTextLoader } from '@/lib/refusal-texts';
import type { Translator } from '@/lib/i18n/translator';

const t = createTranslator({ locale: 'en', messages: { errors }, namespace: 'errors' } as never) as unknown as Translator<'errors'>;
const refused = (message: string, extra: object) => Object.assign(new Error(message), extra);

const GERMAN = {
  TABLE_NOT_FOUND: 'Tabelle „{table}“ nicht gefunden',
  FIELD_EMPTY: '{field} fehlt',
  FIELD_TOO_LONG: '{field}: maximal {max} Zeichen',
};
const load = vi.fn(async (locale: string) => ({ default: locale === 'de' ? GERMAN : catalog }));

beforeEach(() => load.mockClear());
afterEach(() => {
  setRefusalTextLoader(undefined);
  vi.useRealTimers();
});

describe('the catalog of the error codes of the API', () => {
  it('says a code in the language of the page, and in English while a language lacks it', async () => {
    await serverErrorLoader('de', load)();
    expect(errorText(refused('Table "a" not found', { code: 'TABLE_NOT_FOUND', details: { table: 'a' } }), t)).toBe('Tabelle „a“ nicht gefunden');
    expect(errorText(refused('x', { code: 'ROW_DUPLICATE' }), t)).toBe('A record with these values already exists');
  });

  it('shows what the server wrote for a code it does not know, and when an argument is missing', async () => {
    await serverErrorLoader('de', load)();
    expect(errorText(refused('Brand new', { code: 'BRAND_NEW' }), t)).toBe('Brand new');
    expect(errorText(refused('Table "a" not found', { code: 'TABLE_NOT_FOUND' }), t)).toBe('Table "a" not found');
  });

  it('shows what the server wrote before the catalog is here', () => {
    serverErrorLoader('de', load);
    expect(serverErrorText('TABLE_NOT_FOUND', { table: 'a' })).toBeUndefined();
    expect(errorText(refused('Table "a" not found', { code: 'TABLE_NOT_FOUND', details: { table: 'a' } }), t)).toBe('Table "a" not found');
  });

  it('is downloaded once, and again after a failure', async () => {
    const start = serverErrorLoader('en', load);
    await Promise.all([start(), start()]);
    await start();
    expect(load).toHaveBeenCalledTimes(1);

    const flaky = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ default: catalog });
    const again = serverErrorLoader('en', flaky);
    await expect(again()).rejects.toThrow('offline');
    await again();
    expect(serverErrorText('ROW_DUPLICATE', {})).toBe('A record with these values already exists');
  });

  it('ignores a language the page has left', async () => {
    const german = serverErrorLoader('de', load);
    const late = german();
    german.stop();
    await serverErrorLoader('en', load)();
    await late;
    expect(serverErrorText('TABLE_NOT_FOUND', { table: 'a' })).toBe('Table "a" not found');
  });

  it('has no code of the root catalog twice', () => {
    expect(Object.keys(catalog).filter((k) => k in errors)).toEqual([]);
  });
});

describe('a refused form', () => {
  const answer = (fields: unknown[]) => refused('name should not be empty, slug must be shorter', { status: 400, details: { fields } });

  it('says each broken rule', async () => {
    await serverErrorLoader('de', load)();
    const fields = [
      { field: 'name', code: 'FIELD_EMPTY' },
      { field: 'slug', code: 'FIELD_TOO_LONG', params: { max: 40 } },
    ];
    expect(errorText(answer(fields), t)).toBe('name fehlt; slug: maximal 40 Zeichen');
  });

  it('keeps the whole English text when one rule has no code', async () => {
    await serverErrorLoader('de', load)();
    expect(errorText(answer([{ field: 'name', code: 'FIELD_EMPTY' }, { field: 'slug' }]), t)).toBe('name should not be empty, slug must be shorter');
  });
});

describe('words of our own inside a message', () => {
  const LOCALES = ['en', 'tr', 'es', 'pt-BR', 'fr', 'de', 'ru', 'zh-Hans', 'ja', 'ko', 'hi', 'id'] as const;
  const file = async (locale: string) => ({ default: (await import(`../../messages/${locale}/serverErrors.json`)).default });
  const say = async (locale: (typeof LOCALES)[number], code: string, details: object) => {
    await serverErrorLoader(locale, file)();
    return errorText(refused('ENGLISH', { code, details }), t);
  };

  it.each(LOCALES)('%s: one changed setting has a sentence of its own, several are counted and named', async (locale) => {
    const one = await Promise.all(['name', 'description', 'folderId', 'tags'].map((field) => say(locale, 'PROJECT_EDIT_CONFLICT', { count: 1, field })));
    const many = await say(locale, 'PROJECT_EDIT_CONFLICT', { count: 3, field: 'many', changed: ['name', 'folderId', 'color'] });
    expect(new Set([...one, many]).size).toBe(5);
    const names = await Promise.all(['name', 'folderId'].map((item) => say(locale, 'PROJECT_EDIT_CONFLICT_ITEM', { item })));
    expect(many).toContain('3');
    expect(many).toContain([...names, 'color'].join(', ')); // a setting this page does not know yet keeps its id
    expect(one.join()).not.toMatch(/ENGLISH|1/);
    // An API that does not send the names: its own sentence has them.
    expect(await say(locale, 'PROJECT_EDIT_CONFLICT', { count: 3, field: 'many' })).toBe('ENGLISH');
  });

  it.each(LOCALES)('%s: one code with two situations says the one that happened', async (locale) => {
    const pairs = [
      ['PROJECT_PROVISIONING', { action: 'delete' }, { action: 'use' }],
      ['FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE', { secret: 'signing' }, { secret: 'environment' }],
    ] as const;
    for (const [code, one, other] of pairs) {
      const texts = [await say(locale, code, one), await say(locale, code, other)];
      expect(new Set([...texts, 'ENGLISH']).size).toBe(3);
      expect(await say(locale, code, {})).toBe('ENGLISH');
    }
  });

  it.each(LOCALES)('%s: names the table that could not be created, and no table elsewhere', async (locale) => {
    const create = { action: 'failed_to_create_table', reason: 'REASON' };
    expect(await say(locale, 'DATABASE_CALL_FAILED', { ...create, named: 'yes', table: 'orders' })).toMatch(/orders.*REASON/);
    expect(await say(locale, 'DATABASE_CALL_FAILED', { ...create, named: 'no' })).toMatch(/^(?!ENGLISH).*REASON/);
    expect(await say(locale, 'DATABASE_CALL_FAILED', { action: 'query_failed', named: 'no', reason: 'REASON' })).toMatch(/^(?!ENGLISH).*REASON/);
  });

  it('says that the outstanding balance was charged, whatever became of the payment', async () => {
    for (const status of ['requires_payment_method', 'requires_action', 'processing', 'canceled', 'incomplete', 'brand_new']) {
      const text = await say('en', 'payment_failed', { status, reason: 'REASON' });
      expect(text).toMatch(/outstanding balance.*Your plan has not changed\./);
    }
  });

  it.each(LOCALES)('%s: a permission has the name of the team screen', async (locale) => {
    const team = (await import(`../../messages/${locale}/team.json`)).default as { permissions: Record<string, string> };
    for (const code of ['TEAM_PERMISSION_REQUIRED', 'ORGANIZATION_PERMISSION_REQUIRED']) {
      expect(await say(locale, code, { permission: 'canResetDbPassword' })).toContain(team.permissions.resetPassword);
      expect(await say(locale, code, { permission: 'canRenameTeam' })).not.toContain('canRenameTeam');
      expect(await say(locale, code, { permission: 'canDoSomethingNew' })).toContain('canDoSomethingNew');
    }
    for (const code of ['CREDENTIALS_ROLE', 'SERVICE_KEY_ROLE', 'SECRET_KEY_ROLE', 'S3_KEY_ROLE', 'NETWORK_ROLE', 'FUNCTION_ROLE', 'CUSTOM_DOMAIN_ROLE']) {
      expect(await say(locale, code, {})).toContain(team.permissions.resetPassword);
    }
    expect(await say(locale, 'INTEGRATION_ROLE', {})).toContain(team.permissions.integrations);
  });

  it('quotes the broken rules of a document in the language of the page', async () => {
    const details = {
      reason: '"title" must be at most 5 characters; "code": Capitals only',
      fields: [
        { field: 'title', code: 'FIELD_TOO_LONG', params: { max: 5 } },
        { field: 'code', code: 'FIELD_RULE', params: { message: 'Capitals only' } },
      ],
    };
    expect(await say('de', 'DOCUMENT_NOT_VALID', details)).toBe('Validierung fehlgeschlagen: title darf h\u00f6chstens 5 Zeichen lang sein; code: Capitals only');
    // An API without the codes of the rules: its own words.
    expect(await say('de', 'DOCUMENT_NOT_VALID', { reason: details.reason })).toBe(`Validierung fehlgeschlagen: ${details.reason}`);
  });
});

describe('waiting for the texts', () => {
  it('does not wait where nobody loads them', async () => {
    await expect(refusalTextsReady()).resolves.toBeUndefined();
  });

  it('waits for the download and survives its failure', async () => {
    let loaded = false;
    setRefusalTextLoader(async () => void (loaded = true));
    await refusalTextsReady();
    expect(loaded).toBe(true);
    setRefusalTextLoader(async () => {
      throw new Error('offline');
    });
    await expect(refusalTextsReady()).resolves.toBeUndefined();
  });

  it('gives up on a slow download, once', async () => {
    vi.useFakeTimers();
    const slow = vi.fn(() => new Promise(() => undefined));
    setRefusalTextLoader(slow);
    const first = refusalTextsReady();
    await vi.advanceTimersByTimeAsync(REFUSAL_TEXT_WAIT_MS);
    await first;
    await refusalTextsReady();
    expect(slow).toHaveBeenCalledTimes(1);
  });
});

describe('the request layer', () => {
  it('hands the code and the details of the answer on, after the texts have come', async () => {
    const order: string[] = [];
    setRefusalTextLoader(async () => void order.push('texts'));
    const body = { statusCode: 404, message: 'Table "a" not found', code: 'TABLE_NOT_FOUND', details: { table: 'a' } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 404, headers: { 'content-type': 'application/json' } })));
    const { api } = await import('@/lib/api');
    const err = await api.projects.get('p1').catch((e: unknown) => (order.push('error'), e));
    vi.unstubAllGlobals();
    expect(err).toMatchObject({ message: 'Table "a" not found', status: 404, code: 'TABLE_NOT_FOUND', details: { table: 'a' } });
    expect(order).toEqual(['texts', 'error']);
  });
});
