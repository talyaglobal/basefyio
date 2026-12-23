import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MYSQL_PORT,
  EMPTY_MYSQL_FORM,
  mysqlConnectionDisplay,
  mysqlConnectionInput,
  mysqlConnectionProblem,
  mysqlConnectionSecrets,
  mysqlImportBody,
  mysqlPlanLines,
  mysqlValidationLines,
  parseMysqlPort,
  type MysqlForm,
} from '../mysql-migration';
import { redactSecrets } from '../migration-console';
import { summarizeSelection } from '../migration-tables';
import type { MysqlValidateResult } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });

const form = (over: Partial<MysqlForm> = {}): MysqlForm => ({ ...EMPTY_MYSQL_FORM, ...over });
const fields = (over: Partial<MysqlForm> = {}) =>
  form({ mode: 'fields', host: 'db.example.com', port: '3307', database: 'shop', user: 'reader', password: 'S3cret!pass', ...over });

describe('the MySQL form', () => {
  it('defaults to port 3306', () => {
    expect(EMPTY_MYSQL_FORM.port).toBe('3306');
    expect(parseMysqlPort('')).toBe(DEFAULT_MYSQL_PORT);
    expect(parseMysqlPort('70000')).toBeNull();
    expect(parseMysqlPort('33a')).toBeNull();
  });

  it('accepts mysql:// and mariadb:// strings, with or without a database, and nothing else', () => {
    expect(mysqlConnectionProblem(form({ connectionString: 'mysql://u:p@db.example.com:3306/shop' }), tProblems)).toBe('');
    expect(mysqlConnectionProblem(form({ connectionString: 'mariadb://u:p@db.example.com/shop' }), tProblems)).toBe('');
    expect(mysqlConnectionProblem(form({ connectionString: 'postgresql://u:p@db.example.com/shop' }), tProblems)).toMatch(/mysql:\/\//);
    // No database: the test lists the databases on the server.
    expect(mysqlConnectionProblem(form({ connectionString: 'mysql://u:p@db.example.com:3306/' }), tProblems)).toBe('');
    expect(mysqlConnectionProblem(form({ connectionString: '' }), tProblems)).toBe('Enter the source connection.');
    expect(mysqlConnectionProblem(fields({ database: '' }), tProblems)).toBe('');
    expect(mysqlConnectionProblem(fields({ user: '' }), tProblems)).toBe('Enter the source connection.');
    expect(mysqlConnectionProblem(fields({ port: 'x' }), tProblems)).toMatch(/port/);
    expect(mysqlConnectionProblem(fields({ caCertificate: 'x'.repeat(17 * 1024) }), tProblems)).toMatch(/16 KB/);
  });

  it('sends the string or the fields, never both, and the certificate options only when set', () => {
    expect(mysqlConnectionInput(form({ connectionString: ' mysql://u:p@h/d ', host: 'old', password: 'old' }))).toEqual({ connectionString: 'mysql://u:p@h/d' });
    expect(mysqlConnectionInput(fields({ connectionString: 'mysql://x' }))).toEqual({ host: 'db.example.com', port: 3307, database: 'shop', user: 'reader', password: 'S3cret!pass' });
    expect(mysqlConnectionInput(fields({ port: '', trustCertificate: true, caCertificate: ' PEM ' }))).toMatchObject({ port: 3306, trustCertificate: true, caCertificate: 'PEM' });
    expect(mysqlImportBody(fields(), { teamId: 't', name: 'app', tables: ['public.a'], schemaChoice: { indexes: false } })).toMatchObject({
      teamId: 't', name: 'app', tables: ['public.a'], includeIndexes: false, includeForeignKeys: true,
    });
  });

  it('shows user@host:port/database and never the password', () => {
    const f = form({ connectionString: 'mysql://reader:p%40ss%2Fw@db.example.com/shop' });
    expect(mysqlConnectionDisplay(f)).toBe('reader@db.example.com:3306/shop');
    expect(mysqlConnectionDisplay(fields())).toBe('reader@db.example.com:3307/shop');
    const secrets = mysqlConnectionSecrets(f);
    expect(secrets).toEqual(expect.arrayContaining(['p@ss/w', 'p%40ss%2Fw']));
    expect(redactSecrets('failed for mysql://reader:p%40ss%2Fw@db.example.com/shop (p@ss/w)', secrets)).not.toMatch(/p@ss|p%40ss/);
  });
});

const RESULT: MysqlValidateResult = {
  valid: true, host: 'db.example.com', database: 'shop', user: 'reader', version: 'MySQL 8.0.36',
  sizeBytes: 2048, maxSourceBytes: 1024, tooLarge: true, tableCount: 1, estimatedRows: 3,
  tables: [{ schema: 'public', name: 'orders', rows: 3, indexes: 1, primaryKey: true, uniques: 0, references: [] }],
  notMigrated: [{ kind: 'view', name: 'totals', count: 1, reason: 'Views are not migrated; their SQL is MySQL SQL.' }],
  canWrite: true, writeWarning: 'This login can change data at the source.', warnings: ['No snapshot.'], tls: { verified: false },
};

describe('console lines', () => {
  it('a tested connection: version, TLS, tables in the database, limit, warnings, not migrated', () => {
    const text = mysqlValidationLines(RESULT, t).map((l) => l.text).join('\n');
    expect(text).toContain('Connected to reader@db.example.com/shop: MySQL 8.0.36');
    expect(text).toContain('not verified');
    expect(text).toContain('1 table in shop, about 3 rows');
    expect(text).toMatch(/above the limit/);
    expect(text).toContain('This login can change data at the source.');
    expect(text).toContain('No snapshot.');
  });

  it('the plan names MySQL and the type mapping', () => {
    const selection = summarizeSelection(RESULT.tables, new Set(['public.orders']), { indexes: true, foreignKeys: true });
    const text = mysqlPlanLines({ display: 'reader@db.example.com:3306/shop', version: 'MySQL 8.0.36', targetName: 'app', selection, tableTotal: 1, cuts: [], trusted: true }, t)
      .map((l) => l.text)
      .join('\n');
    expect(text).toContain('Source: MySQL 8.0.36 at reader@db.example.com:3306/shop (read only)');
    expect(text).toContain('a type it does not know becomes text');
    expect(text).toContain('Users and files are not part of a MySQL migration.');
  });
});
