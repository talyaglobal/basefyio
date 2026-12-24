import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MSSQL_PORT,
  EMPTY_MSSQL_FORM,
  MSSQL_READ_ONLY_USER,
  mssqlConnectionDisplay,
  mssqlConnectionInput,
  mssqlConnectionProblem,
  mssqlConnectionSecrets,
  mssqlImportBody,
  mssqlPlanLines,
  mssqlValidationLines,
  parseMssqlPort,
  type MssqlForm,
} from '../mssql-migration';
import { redactSecrets } from '../migration-console';
import { summarizeSelection } from '../migration-tables';
import type { MssqlValidateResult } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });

const form = (over: Partial<MssqlForm> = {}): MssqlForm => ({ ...EMPTY_MSSQL_FORM, ...over });
const fields = (over: Partial<MssqlForm> = {}) =>
  form({ mode: 'fields', host: 'sql.example.com', port: '14330', database: 'shop', user: 'reader', password: 'S3cret!pass', ...over });

describe('the SQL Server form', () => {
  it('defaults to port 1433', () => {
    expect(EMPTY_MSSQL_FORM.port).toBe('1433');
    expect(parseMssqlPort('')).toBe(DEFAULT_MSSQL_PORT);
    expect(parseMssqlPort('70000')).toBeNull();
    expect(parseMssqlPort('14a')).toBeNull();
  });

  it('accepts ADO.NET, JDBC and URL strings, with or without a database, and nothing else', () => {
    expect(mssqlConnectionProblem(form({ connectionString: 'Server=tcp:sql.example.com,1433;Initial Catalog=shop;User ID=u;Password=p' }), tProblems)).toBe('');
    expect(mssqlConnectionProblem(form({ connectionString: 'jdbc:sqlserver://sql.example.com:1433;databaseName=shop;user=u;password=p' }), tProblems)).toBe('');
    expect(mssqlConnectionProblem(form({ connectionString: 'mssql://u:p@sql.example.com:1433/shop' }), tProblems)).toBe('');
    expect(mssqlConnectionProblem(form({ connectionString: 'postgresql://u:p@sql.example.com/shop' }), tProblems)).toMatch(/mssql:\/\//);
    expect(mssqlConnectionProblem(form({ connectionString: 'just a host' }), tProblems)).toMatch(/Server=/);
    // No database: the test lists the databases on the server.
    expect(mssqlConnectionProblem(form({ connectionString: 'Server=sql.example.com;User ID=u;Password=p' }), tProblems)).toBe('');
    expect(mssqlConnectionProblem(form({ connectionString: '' }), tProblems)).toBe('Enter the source connection.');
    expect(mssqlConnectionProblem(fields({ database: '' }), tProblems)).toBe('');
    expect(mssqlConnectionProblem(fields({ user: '' }), tProblems)).toBe('Enter the source connection.');
    expect(mssqlConnectionProblem(fields({ host: 'sql\\SQLEXPRESS' }), tProblems)).toMatch(/instance name/);
    expect(mssqlConnectionProblem(fields({ port: 'x' }), tProblems)).toMatch(/port/);
    expect(mssqlConnectionProblem(fields({ caCertificate: 'x'.repeat(17 * 1024) }), tProblems)).toMatch(/16 KB/);
  });

  it('sends the string or the fields, never both, and the certificate options only when set', () => {
    expect(mssqlConnectionInput(form({ connectionString: ' Server=h;Database=d ', host: 'old', password: 'old' }))).toEqual({ connectionString: 'Server=h;Database=d' });
    expect(mssqlConnectionInput(fields({ connectionString: 'Server=x' }))).toEqual({ host: 'sql.example.com', port: 14330, database: 'shop', user: 'reader', password: 'S3cret!pass' });
    expect(mssqlConnectionInput(fields({ port: '', trustCertificate: true, caCertificate: ' PEM ' }))).toMatchObject({ port: 1433, trustCertificate: true, caCertificate: 'PEM' });
    expect(mssqlImportBody(fields(), { teamId: 't', name: 'app', tables: ['public.a'], schemaChoice: { indexes: false } })).toMatchObject({
      teamId: 't', name: 'app', tables: ['public.a'], includeIndexes: false, includeForeignKeys: true,
    });
  });

  it('shows user@host:port/database for every string form and never the password', () => {
    const ado = form({ connectionString: 'Server=tcp:sql.example.com,14330;Initial Catalog=shop;User ID=reader;Password={p;ss}}w}' });
    expect(mssqlConnectionDisplay(ado)).toBe('reader@sql.example.com:14330/shop');
    expect(mssqlConnectionSecrets(ado)).toContain('p;ss}w');
    const jdbc = form({ connectionString: 'jdbc:sqlserver://sql.example.com;databaseName=shop;user=reader;password=jd-secret' });
    expect(mssqlConnectionDisplay(jdbc)).toBe('reader@sql.example.com:1433/shop');
    expect(mssqlConnectionSecrets(jdbc)).toContain('jd-secret');
    const url = form({ connectionString: 'sqlserver://reader:p%40ss%2Fw@sql.example.com/shop' });
    expect(mssqlConnectionDisplay(url)).toBe('reader@sql.example.com:1433/shop');
    const secrets = mssqlConnectionSecrets(url);
    expect(secrets).toEqual(expect.arrayContaining(['p@ss/w', 'p%40ss%2Fw']));
    expect(redactSecrets('failed for reader (p@ss/w, p%40ss%2Fw)', secrets)).not.toMatch(/p@ss|p%40ss/);
    expect(mssqlConnectionDisplay(fields())).toBe('reader@sql.example.com:14330/shop');
  });

  it('suggests a login that can only read', () => {
    expect(MSSQL_READ_ONLY_USER).toContain('db_datareader');
    expect(MSSQL_READ_ONLY_USER).not.toMatch(/db_owner|db_datawriter/);
  });
});

const RESULT: MssqlValidateResult = {
  valid: true, host: 'sql.example.com', database: 'shop', user: 'reader', version: 'SQL Server 2022 (16.0.4135)',
  sizeBytes: 2048, maxSourceBytes: 1024, tooLarge: true, tableCount: 1, estimatedRows: 3,
  tables: [{ schema: 'public', name: 'sales_orders', rows: 3, indexes: 1, primaryKey: true, uniques: 0, references: [], source: 'sales.orders' }],
  notMigrated: [{ kind: 'view', name: 'dbo.totals', count: 1, reason: 'Views are not migrated; their SQL is T-SQL.' }],
  canWrite: true, writeWarning: 'This login can change data at the source.', warnings: ['No snapshot.'], tls: { verified: false },
};

describe('console lines', () => {
  it('a tested connection: version, TLS, tables in the database, limit, warnings, not migrated', () => {
    const text = mssqlValidationLines(RESULT, t).map((l) => l.text).join('\n');
    expect(text).toContain('Connected to reader@sql.example.com/shop: SQL Server 2022 (16.0.4135)');
    expect(text).toContain('not verified');
    expect(text).toContain('1 table in shop, about 3 rows');
    expect(text).toMatch(/above the limit/);
    expect(text).toContain('This login can change data at the source.');
    expect(text).toContain('No snapshot.');
  });

  it('the plan names SQL Server, the public schema and the type mapping', () => {
    const selection = summarizeSelection(RESULT.tables, new Set(['public.sales_orders']), { indexes: true, foreignKeys: true });
    const text = mssqlPlanLines({ display: 'reader@sql.example.com:1433/shop', version: RESULT.version, targetName: 'app', selection, tableTotal: 1, cuts: [], trusted: true }, t)
      .map((l) => l.text)
      .join('\n');
    expect(text).toContain('Source: SQL Server 2022 (16.0.4135) at reader@sql.example.com:1433/shop (read only)');
    expect(text).toContain('public schema');
    expect(text).toContain('a type it does not know becomes text');
    expect(text).toContain('not part of a SQL Server migration');
  });
});
