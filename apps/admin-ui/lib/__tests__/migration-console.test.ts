import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  appendConsoleLines,
  consoleToText,
  formatConsoleTime,
  isConnectFailure,
  progressEventLines,
  queueStateLine,
  redactSecrets,
  resultLines,
  schemaPlanLines,
  sourceFailureOf,
  sourceHost,
  validationLines,
  type ProgressCursor,
} from '../migration-console';
import { normalizeImportProgressData } from '../types';
import { errorText } from '../i18n/error-text';
import { serverErrorLoader } from '../i18n/server-errors';
import errors from '../../messages/en/errors.json';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });

// Built at run time from parts so no token-shaped literal sits in the repository.
const JWT = [btoa('{"alg":"HS256","typ":"JWT"}'), btoa('{"role":"service_role","ref":"abcdefghijklmnopqrst"}'), 'c'.repeat(43)]
  .map((part) => part.replace(/=+$/, ''))
  .join('.');

describe('redactSecrets', () => {
  it('removes the exact secrets the dialog holds', () => {
    expect(redactSecrets('auth failed for hunter2-long-password', ['hunter2-long-password'])).toBe(
      'auth failed for [redacted]',
    );
  });

  it('removes JWTs, Supabase secret keys, URL passwords and password parameters without being told them', () => {
    const out = redactSecrets(
      `key ${JWT} or sb_secret_abcDEF123 at postgresql://postgres:s3cret@db.x.supabase.co:5432/postgres?password=abc&ssl=1`,
    );
    expect(out).not.toContain(JWT);
    expect(out).not.toContain('abcDEF123');
    expect(out).not.toContain('s3cret');
    expect(out).not.toContain('password=abc');
    expect(out).toContain('postgresql://[redacted]@db.x.supabase.co');
  });

  it('leaves short values alone so ordinary words survive', () => {
    expect(redactSecrets('table users', ['us'])).toBe('table users');
    expect(redactSecrets('nothing secret', [undefined, null, ''])).toBe('nothing secret');
  });
});

describe('console lines', () => {
  it('stamps, redacts and caps appended lines', () => {
    const first = appendConsoleLines([], [{ level: 'info', text: `key ${JWT}` }], { nextId: 0, at: 1000 });
    expect(first).toEqual([{ id: 0, at: 1000, level: 'info', text: 'key [redacted]' }]);
    const many = appendConsoleLines(
      first,
      Array.from({ length: 5 }, (_, i) => ({ level: 'info' as const, text: `l${i}` })),
      { nextId: 1, at: 2000, max: 3 },
    );
    expect(many.map((l) => l.text)).toEqual(['l2', 'l3', 'l4']);
  });

  it('formats a time and the copied text with a level word for warnings and errors', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
    expect(formatConsoleTime(at)).toBe('03:04:05');
    expect(
      consoleToText([
        { id: 0, at, level: 'warn', text: 'careful' },
        { id: 1, at, level: 'info', text: 'fine' },
      ]),
    ).toBe('03:04:05 WARN careful\n03:04:05 fine');
  });

  it('gives the host of a URL only', () => {
    expect(sourceHost('https://user:pw@abc.supabase.co/rest/v1?x=1')).toBe('abc.supabase.co');
    expect(sourceHost('not a url')).toBe('');
  });
});

describe('progressEventLines', () => {
  it('writes a phase heading, the strategy and each new detail once', () => {
    let cursor: ProgressCursor | null = null;
    const texts: string[] = [];
    for (const event of [
      { step: 'database' as const, detail: 'Starting database import...' },
      { step: 'database' as const, detail: 'Starting database import...' },
      { step: 'database' as const, detail: 'Imported "users" — 12 rows (1/2)', strategy: 'Direct SQL' },
      { step: 'auth' as const, detail: 'Importing auth users...' },
    ]) {
      const out = progressEventLines(event, cursor, t);
      cursor = out.cursor;
      texts.push(...out.lines.map((l) => `${l.level}:${l.text}`));
    }
    expect(texts).toEqual([
      'step:Database: schema, tables, indexes and keys',
      'info:Starting database import...',
      'info:Reading the source with Direct SQL',
      'info:Imported "users" — 12 rows (1/2)',
      'step:Users',
      'info:Importing auth users...',
    ]);
  });

  it('reports a failure once, with its reason', () => {
    const first = progressEventLines({ step: 'failed', detail: '', error: 'Cancelled' }, null, t);
    expect(first.lines).toEqual([{ level: 'error', text: 'Migration failed: Cancelled' }]);
    expect(progressEventLines({ step: 'failed', detail: '', error: 'Cancelled' }, first.cursor, t).lines).toEqual([]);
  });

  it('words queue states', () => {
    expect(queueStateLine('waiting', t)?.text).toMatch(/Queued/);
    expect(queueStateLine('active', t)?.text).toMatch(/worker picked up/);
    expect(queueStateLine('completed', t)).toBeNull();
  });
});

describe('validationLines', () => {
  it('says how the tables were listed', () => {
    expect(validationLines({ tableCount: 3, projectName: 'shop', catalog: 'direct' }, 'x.supabase.co', true, t)[1].level).toBe('success');
    const failed = validationLines({ tableCount: 3, projectName: 'shop', catalog: 'api', directError: 'password rejected' }, 'x', true, t);
    expect(failed[1]).toMatchObject({ level: 'warn' });
    expect(failed[1].text).toContain('password rejected');
    expect(validationLines({ tableCount: 1, projectName: '' }, 'x', false, t)[0].text).toBe('Connected to x: 1 table found');
  });
});

describe('resultLines', () => {
  it('lists each table, users, storage, reconciliation, warnings and a summary', () => {
    const progress = normalizeImportProgressData({
      database: { tables: 2, rows: 15, failedTables: ['broken'] },
      auth: { users: 4, skipped: 1, emailsSent: 0, passwords: 3 },
      storage: { buckets: 1, objects: 9, expectedObjects: 10 },
      warnings: ['Table "broken": permission denied'],
      verification: { tablesInTarget: 2, rowsInTarget: 15, emptyTables: [], matchesReported: true, checkedAt: 'now' },
      tables: [
        { table: 'users', sourceRows: 10, importedRows: 10, destinationRows: 10, rowCountMismatch: false, sourceCountMethod: 'direct', primaryKey: 'present', strategy: 'Direct SQL' },
        { table: 'orders', sourceRows: 6, importedRows: 5, destinationRows: 5, rowCountMismatch: true, sourceCountMethod: 'direct', primaryKey: 'missing' },
      ],
    });
    const lines = resultLines(progress, t);
    const text = lines.map((l) => `${l.level}:${l.text}`);
    expect(text).toContain('info:users: source 10 · copied 10 · here 10 · Direct SQL');
    expect(text).toContain('warn:orders: source 6 · copied 5 · here 5 · no primary key: row counts differ');
    expect(text).toContain('error:Table broken could not be copied');
    expect(text).toContain('warn:Users: 4 added, 3 passwords kept, 1 skipped');
    expect(text).toContain('warn:Storage: 1 bucket, 9 files of 10 listed at the source');
    expect(text.some((t) => t.startsWith('success:Reconciliation: 2 tables and 15 rows'))).toBe(true);
    expect(lines[lines.length - 1]).toEqual({
      level: 'warn',
      text: 'Migration finished with 3 issues: 2 tables, 15 rows, 4 users, 9 files',
    });
  });

  it('lists what was not copied by choice, without counting it as an issue', () => {
    const progress = normalizeImportProgressData({
      notMigrated: [
        { kind: 'index', count: 12, reason: 'not copied (by choice)' },
        { kind: 'foreign key', count: 1, reason: 'not copied (by choice)' },
      ],
    });
    const text = resultLines(progress, t).map((l) => `${l.level}:${l.text}`);
    expect(text).toContain('info:12 indexes not copied (by choice)');
    expect(text).toContain('info:1 foreign key not copied (by choice)');
    expect(text[text.length - 1]).toMatch(/^success:Migration finished:/);
  });

  it('ends with a success line for a clean sync', () => {
    const lines = resultLines(normalizeImportProgressData({}), t, { sync: true });
    expect(lines[lines.length - 1]).toEqual({ level: 'success', text: 'Sync finished: 0 tables, 0 rows, 0 users, 0 files' });
  });
});

describe('schemaPlanLines', () => {
  it('gives counts, or skipped with the always-copied note', () => {
    expect(schemaPlanLines({ indexes: 6, foreignKeys: 2 }, t)).toEqual([
      { level: 'info', text: 'Indexes: 6; foreign keys between the selected tables: 2' },
    ]);
    expect(schemaPlanLines({ indexes: null, foreignKeys: 2 }, t)).toEqual([
      { level: 'info', text: 'Foreign keys between the selected tables: 2' },
    ]);
    expect(schemaPlanLines({ indexes: 'skipped', foreignKeys: 'skipped' }, t)).toEqual([
      { level: 'info', text: 'Indexes: skipped (by choice); foreign keys: skipped (by choice)' },
      { level: 'info', text: 'Primary keys and unique constraints are always copied.' },
    ]);
    expect(schemaPlanLines({ indexes: 3, foreignKeys: 'skipped' }, t)[0].text).toBe('Indexes: 3; foreign keys: skipped (by choice)');
  });
});

describe('isConnectFailure', () => {
  const FAILED = 'Could not connect to the server. Check the address, that it accepts connections from basefyio, and its certificate.';

  it('knows the single connection failure, however it is prefixed', () => {
    expect(isConnectFailure(FAILED)).toBe(true);
    expect(isConnectFailure(`Validation failed: ${FAILED}`)).toBe(true);
    expect(migrationScreen.source.certificateHint).toBe(
      'If the server uses a private or self-signed certificate, add its CA certificate or tick Trust this certificate.',
    );
  });

  it('is false for any other answer', () => {
    expect(isConnectFailure('Sign-in failed. Check the user name and password.')).toBe(false);
    expect(isConnectFailure('Could not connect')).toBe(false);
    expect(isConnectFailure('')).toBe(false);
    expect(isConnectFailure(undefined)).toBe(false);
  });
});

describe('sourceFailureOf', () => {
  const FAILED = 'Could not connect to the server. Check the address, that it accepts connections from basefyio, and its certificate.';
  const tErrors = createTranslator({ locale: 'en', messages: { errors }, namespace: 'errors' });
  const refused = (message: string, code?: string) => Object.assign(new Error(message), { status: 400, code: code ?? message });

  it.each(['tr', 'es', 'pt-BR', 'fr', 'de', 'ru', 'zh-Hans', 'ja', 'ko', 'hi', 'id'] as const)('knows the failure behind its translated text (%s)', async (locale) => {
    const load = serverErrorLoader(locale);
    await load();
    const err = refused(FAILED, 'SOURCE_CONNECT_FAILED');
    const text = errorText(err, tErrors);
    expect(text).not.toBe(FAILED);
    expect(isConnectFailure(text)).toBe(false);
    expect(sourceFailureOf(err, text)).toEqual({ text, connect: true });
    load.stop();
  });

  it('knows it from an API without codes and from a failed job, and no other failure', () => {
    expect(sourceFailureOf(refused(`Validation failed: ${FAILED}`), 'x').connect).toBe(true);
    expect(sourceFailureOf({ message: FAILED }, FAILED)).toEqual({ text: FAILED, connect: true });
    expect(sourceFailureOf(refused('The server refused the user name or password.', 'SOURCE_LOGIN_REFUSED'), 'x').connect).toBe(false);
    for (const err of [undefined, null, 'text', {}]) expect(sourceFailureOf(err, 'x')).toEqual({ text: 'x', connect: false });
  });

  it('is what the dialog of all seven sources stores and asks', () => {
    const dialog = readFileSync(join(__dirname, '../../components/create-project-dialog.tsx'), 'utf8');
    expect(dialog).not.toContain('isConnectFailure');
    const stored = dialog.match(/setSourceFailure\((?!null\)).*/g) ?? [];
    expect(stored.filter((s) => s.startsWith('setSourceFailure(sourceFailureOf(err, message))'))).toHaveLength(14);
    expect(stored.filter((s) => s.startsWith('setSourceFailure(sourceFailureOf({ message: error }, message))'))).toHaveLength(7);
    expect(stored).toHaveLength(21);
    expect(dialog.match(/\{sourceFailure\?\.connect && \(/g)).toHaveLength(7);
  });
});
