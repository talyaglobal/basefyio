import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_POSTGRES_FORM,
  MAX_CA_BYTES,
  connectionDisplay,
  connectionInput,
  connectionProblem,
  connectionSecrets,
  importBody,
  notMigratedTotal,
  parsePort,
  postgresPlanLines,
  postgresResultLines,
  postgresValidationLines,
  validateBody,
  type PostgresForm,
} from '../postgres-migration';
import { appendConsoleLines, redactSecrets, resultLines } from '../migration-console';
import { summarizeSelection } from '../migration-tables';
import { normalizeImportProgressData, type PostgresValidateResult } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });

const form = (over: Partial<PostgresForm> = {}): PostgresForm => ({ ...EMPTY_POSTGRES_FORM, ...over });

const stringForm = (connectionString: string, over: Partial<PostgresForm> = {}) =>
  form({ mode: 'string', connectionString, ...over });

const fieldsForm = (over: Partial<PostgresForm> = {}) =>
  form({
    mode: 'fields',
    host: 'db.example.com',
    port: '6543',
    database: 'shop',
    user: 'reader',
    password: 'S3cret!pass',
    ...over,
  });

describe('request bodies', () => {
  it('sends the connection string and no field when the string is chosen', () => {
    // Fields typed earlier stay in the form state but must not travel with a string.
    const body = validateBody(
      stringForm('  postgresql://u:p@host:5432/db  ', { host: 'old', database: 'old', user: 'old', password: 'old-secret' }),
      'team-1',
    );
    expect(body).toEqual({ connectionString: 'postgresql://u:p@host:5432/db', teamId: 'team-1' });
    for (const k of ['host', 'port', 'database', 'user', 'password']) expect(body).not.toHaveProperty(k);
  });

  it('sends the fields and no connection string when the fields are chosen', () => {
    const body = validateBody(fieldsForm({ connectionString: 'postgresql://x:y@z/w' }), 'team-1');
    expect(body).toEqual({
      host: 'db.example.com',
      port: 6543,
      database: 'shop',
      user: 'reader',
      password: 'S3cret!pass',
      teamId: 'team-1',
    });
    expect(body).not.toHaveProperty('connectionString');
  });

  it('uses the default port when the field is empty and leaves an empty password out', () => {
    const body = connectionInput(fieldsForm({ port: '', password: '' }));
    expect(body.port).toBe(5432);
    expect(body).not.toHaveProperty('password');
  });

  it('keeps a password exactly as typed (spaces and edges included)', () => {
    expect(connectionInput(fieldsForm({ password: ' pa ss ' })).password).toBe(' pa ss ');
  });

  it('sends the trust option and the CA only when they are set', () => {
    const plain = connectionInput(fieldsForm());
    expect(plain).not.toHaveProperty('trustCertificate');
    expect(plain).not.toHaveProperty('caCertificate');
    expect(connectionInput(fieldsForm({ trustCertificate: false, caCertificate: '   \n ' }))).not.toHaveProperty('caCertificate');

    const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
    const set = connectionInput(stringForm('postgres://u:p@h/db', { trustCertificate: true, caCertificate: `\n${pem}\n` }));
    expect(set.trustCertificate).toBe(true);
    expect(set.caCertificate).toBe(pem);
  });

  it('builds the start body with the pick and the schema options', () => {
    const body = importBody(fieldsForm(), {
      teamId: 't',
      name: 'Shop',
      tables: ['public.orders'],
      schemaChoice: { indexes: false },
    });
    expect(body).toMatchObject({
      host: 'db.example.com',
      teamId: 't',
      name: 'Shop',
      tables: ['public.orders'],
      includeIndexes: false,
      includeForeignKeys: true,
    });
    expect(body).not.toHaveProperty('connectionString');
    expect(importBody(stringForm('postgresql://u:p@h/db'), { teamId: 't', name: 'Shop', schemaChoice: {} })).not.toHaveProperty('tables');
  });
});

describe('connectionProblem', () => {
  it('asks for the connection when it is empty or incomplete', () => {
    expect(connectionProblem(stringForm('  '), tProblems)).toBe('Enter the source connection.');
    expect(connectionProblem(fieldsForm({ host: '' }), tProblems)).toBe('Enter the source connection.');
    expect(connectionProblem(fieldsForm({ user: ' ' }), tProblems)).toBe('Enter the source connection.');
  });

  it('accepts both schemes and rejects anything else', () => {
    expect(connectionProblem(stringForm('postgresql://u:p@h/db'), tProblems)).toBe('');
    expect(connectionProblem(stringForm('postgres://u:p@h/db'), tProblems)).toBe('');
    expect(connectionProblem(stringForm('mysql://u:p@h/db'), tProblems)).toMatch(/must start with postgresql/);
  });

  it('checks the port and the CA size', () => {
    expect(connectionProblem(fieldsForm(), tProblems)).toBe('');
    expect(connectionProblem(fieldsForm({ port: '70000' }), tProblems)).toMatch(/port/);
    expect(connectionProblem(fieldsForm({ port: 'abc' }), tProblems)).toMatch(/port/);
    expect(connectionProblem(fieldsForm({ caCertificate: 'x'.repeat(MAX_CA_BYTES + 1) }), tProblems)).toMatch(/16 KB/);
    expect(parsePort('')).toBe(5432);
    expect(parsePort('0')).toBeNull();
  });
});

describe('connectionDisplay', () => {
  it('shows user@host:port/database from fields', () => {
    expect(connectionDisplay(fieldsForm())).toBe('reader@db.example.com:6543/shop');
    expect(connectionDisplay(fieldsForm({ port: '' }))).toBe('reader@db.example.com:5432/shop');
    expect(connectionDisplay(fieldsForm({ host: '' }))).toBe('');
  });

  it('shows user@host:port/database from a connection string, with the default port', () => {
    expect(connectionDisplay(stringForm('postgresql://reader:pw@db.example.com/shop?sslmode=require'))).toBe(
      'reader@db.example.com:5432/shop',
    );
    expect(connectionDisplay(stringForm('postgres://reader:pw@db.example.com:6543/shop'))).toBe('reader@db.example.com:6543/shop');
    expect(connectionDisplay(stringForm('postgresql://db.example.com/shop'))).toBe('db.example.com:5432/shop');
  });

  it('never contains the password, plain or URL-encoded', () => {
    const cases: Array<[string, string[]]> = [
      ['postgresql://reader:Sup3r%40Secret%2Fx@db.example.com:5432/shop', ['Sup3r@Secret/x', 'Sup3r%40Secret%2Fx', 'Sup3r', 'Secret']],
      ['postgresql://reader:p%3Ass%20word@db.example.com/shop', ['p:ss word', 'p%3Ass%20word']],
      ['postgresql://reader:a@b@db.example.com/shop', ['a@b']],
      ['postgresql://reader:hunter2hunter2@[::1]:5433/shop?password=hunter2hunter2', ['hunter2hunter2']],
    ];
    for (const [conn, secrets] of cases) {
      const shown = connectionDisplay(stringForm(conn));
      expect(shown).toMatch(/^reader@/);
      for (const secret of secrets) expect(shown).not.toContain(secret);
      expect(shown).not.toContain(':hunter');
    }
  });

  it('is built from the parsed parts, so a password equal to the user name does not corrupt it', () => {
    const shown = connectionDisplay(stringForm('postgresql://admin:admin@db.example.com:5432/shop'));
    expect(shown).toBe('admin@db.example.com:5432/shop');
    expect(shown).not.toContain(':admin');
  });

  it('prints nothing rather than a fragment when the credentials cannot be told apart from the host', () => {
    // A password with an unencoded "/" would otherwise leave "pass" looking like the host.
    expect(connectionDisplay(stringForm('postgresql://user:pass/word@db.example.com/shop'))).toBe('');
    expect(connectionDisplay(stringForm('postgresql://pass/word@db.example.com/shop'))).toBe('');
    expect(connectionDisplay(stringForm('not a url'))).toBe('');
  });
});

describe('connectionSecrets and redaction', () => {
  it('lists the string, the typed password and the password inside the string, decoded and as written', () => {
    const secrets = connectionSecrets(
      stringForm('postgresql://reader:Sup3r%40Secret@db.example.com/shop', { password: 'typed-earlier' }),
    );
    expect(secrets).toEqual(
      expect.arrayContaining([
        'postgresql://reader:Sup3r%40Secret@db.example.com/shop',
        'typed-earlier',
        'Sup3r@Secret',
        'Sup3r%40Secret',
      ]),
    );
  });

  it('redacts every one of them in a console line', () => {
    const f = stringForm('postgresql://reader:Sup3r%40Secret@db.example.com/shop');
    const [line] = appendConsoleLines(
      [],
      [{ level: 'error', text: 'server said: could not connect with postgresql://reader:Sup3r%40Secret@db.example.com/shop (Sup3r@Secret)' }],
      { nextId: 0, at: 0, secrets: connectionSecrets(f) },
    );
    expect(line.text).not.toContain('Sup3r');
    expect(redactSecrets('password for reader is Sup3r@Secret', connectionSecrets(f))).not.toContain('Sup3r');
  });

  it('has no secrets for an empty form', () => {
    expect(connectionSecrets(form())).toEqual([]);
  });
});

const validated: PostgresValidateResult = {
  valid: true,
  host: 'db.example.com',
  database: 'shop',
  user: 'reader',
  version: 'PostgreSQL 16.4',
  sizeBytes: 5 * 1024 * 1024,
  maxSourceBytes: 1024 * 1024,
  tooLarge: true,
  tableCount: 3,
  estimatedRows: 1200,
  tables: [],
  notMigrated: [{ kind: 'roles', count: 4, reason: 'are not copied; create users with project policies' }],
  canWrite: true,
  writeWarning: 'The account can write to the source. Use a read-only user.',
  warnings: ['The connection goes through a pooler.'],
  tls: { verified: false },
};

describe('postgresValidationLines', () => {
  const lines = postgresValidationLines(validated, t);
  const text = lines.map((l) => l.text).join('\n');

  it('reports the server, the size, the tables and the limit', () => {
    expect(lines[0]).toEqual({ level: 'success', text: 'Connected to reader@db.example.com/shop: PostgreSQL 16.4' });
    expect(text).toContain('3 tables in the public schema, about 1,200 rows; database size 5.0 MB');
    expect(text).toContain('The database is 5.0 MB, above the limit of 1.0 MB');
  });

  it('warns about an unverified certificate, the write access, the warnings and what is not migrated', () => {
    expect(lines.find((l) => /certificate was not verified/.test(l.text))?.level).toBe('warn');
    expect(lines.find((l) => /can write/.test(l.text))?.level).toBe('warn');
    expect(lines.find((l) => /pooler/.test(l.text))?.level).toBe('warn');
    expect(text).toContain('roles, 4: are not copied');
  });

  it('says nothing about a limit when the database fits and the certificate was verified', () => {
    const ok = postgresValidationLines({
      ...validated,
      tooLarge: false,
      tls: { verified: true },
      writeWarning: undefined,
      warnings: [],
      notMigrated: [],
      sizeBytes: null,
      estimatedRows: null,
    }, t);
    const okText = ok.map((l) => l.text).join('\n');
    expect(okText).not.toContain('limit');
    expect(okText).toContain('certificate was verified');
    expect(okText).toContain('3 tables in the public schema');
    expect(ok.every((l) => l.level !== 'warn')).toBe(true);
  });
});

describe('postgresPlanLines', () => {
  const tables = [
    { schema: 'public', name: 'a', rows: 10, indexes: 2, primaryKey: true, uniques: 0, references: ['public.b'] },
    { schema: 'public', name: 'b', rows: 5, indexes: 1, primaryKey: true, uniques: 0, references: [] },
  ];
  const selection = summarizeSelection(tables, new Set(['public.a']), {});

  it('names the source without credentials, the target, the pick, the cut keys and the scope', () => {
    const lines = postgresPlanLines({
      display: 'reader@db.example.com:5432/shop',
      version: 'PostgreSQL 16.4',
      targetName: 'Shop',
      selection,
      tableTotal: 2,
      cuts: [{ from: 'public.a', to: 'public.b' }],
      trusted: true,
    }, t);
    const text = lines.map((l) => l.text);
    expect(text).toContain('Source: PostgreSQL 16.4 at reader@db.example.com:5432/shop (read only)');
    expect(text).toContain('Target: new project "Shop" with a relational database (PostgreSQL)');
    expect(text).toContain('Tables: 1 of 2 selected, about 10 rows');
    expect(text).toContain('Foreign key public.a → public.b will be left out: public.b is not selected');
    expect(text).toContain('The server certificate is not verified for this connection.');
    expect(text).toContain('Users and files are not part of a PostgreSQL migration.');
  });

  it('does not warn about the certificate when it is verified', () => {
    const lines = postgresPlanLines({ display: '', targetName: 'Shop', selection, tableTotal: 2, cuts: [], trusted: false }, t);
    expect(lines.some((l) => /certificate/.test(l.text))).toBe(false);
    expect(lines[1].text).toBe('Source: PostgreSQL (read only)');
  });
});

describe('postgresResultLines', () => {
  const progress = normalizeImportProgressData({
    database: { tables: 2, rows: 1500, failedTables: [] },
    tables: [
      {
        table: 'public.a',
        sourceRows: 1000,
        importedRows: 1000,
        destinationRows: 1000,
        rowCountMismatch: false,
        sourceCountMethod: 'exact',
        primaryKey: 'present',
      },
      {
        table: 'public.b',
        sourceRows: 500,
        importedRows: 480,
        destinationRows: 480,
        rowCountMismatch: true,
        sourceCountMethod: 'exact',
        primaryKey: 'present',
      },
    ],
    notMigrated: [{ kind: 'roles', count: 2, reason: 'are not copied' }],
    warnings: ['Extension postgis is not available'],
  } as never);

  it('lists the tables, what was left out and a summary, and nothing about users or files', () => {
    const lines = postgresResultLines(progress, t);
    const text = lines.map((l) => l.text).join('\n');
    expect(text).toContain('Tables (2)');
    expect(text).toContain('public.a: source 1,000 · copied 1,000 · here 1,000');
    expect(lines.find((l) => l.text.startsWith('public.b'))?.level).toBe('warn');
    expect(text).toContain('roles, 2: are not copied');
    expect(lines.at(-1)).toEqual({ level: 'warn', text: 'Migration finished with 1 issue: 2 tables, 1,500 rows' });
    expect(text).not.toMatch(/Users|Storage|files/);
  });

  it('ends with a success line when nothing went wrong', () => {
    const clean = normalizeImportProgressData({ database: { tables: 1, rows: 1, failedTables: [] } } as never);
    expect(postgresResultLines(clean, t).at(-1)).toEqual({ level: 'success', text: 'Migration finished: 1 table, 1 row' });
  });

  it('reports a table that failed', () => {
    const failed = normalizeImportProgressData({ database: { tables: 1, rows: 0, failedTables: ['public.c'] } } as never);
    const lines = postgresResultLines(failed, t);
    expect(lines).toContainEqual({ level: 'error', text: 'Table public.c could not be copied' });
  });

  it('leaves the Supabase report unchanged', () => {
    const text = resultLines(progress, t).map((l) => l.text).join('\n');
    expect(text).toContain('Users: 0 added');
    expect(text).toContain('Storage: 0 buckets, 0 files');
  });
});

describe('notMigratedTotal', () => {
  it('sums the counts and counts an entry without one as one', () => {
    expect(notMigratedTotal(undefined)).toBe(0);
    expect(notMigratedTotal([{ kind: 'roles', count: 3, reason: 'x' }, { kind: 'extensions', count: 0, reason: 'y' }])).toBe(4);
  });
});
