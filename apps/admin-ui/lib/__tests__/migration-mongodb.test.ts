import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_MONGO_FORM,
  mongoConnectionDisplay,
  mongoConnectionInput,
  mongoConnectionProblem,
  mongoConnectionSecrets,
  mongoDatabase,
  mongoImportBody,
  mongoPlanLines,
  mongoResultLines,
  mongoValidationLines,
  readOnlyUserCommand,
  type MongoForm,
} from '../mongodb-migration';
import { approvedProposal, summarizeProposal, unitKey } from '../firestore-migration';
import { appendConsoleLines } from '../migration-console';
import { normalizeImportProgressData, type MigrationProposal, type MongoValidateResult } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });

const form = (over: Partial<MongoForm> = {}): MongoForm => ({ ...EMPTY_MONGO_FORM, ...over });
const PW = 'S3cret@pa/ss';
const CONN = `mongodb+srv://reader:${encodeURIComponent(PW)}@cluster0.ab1cd.example.net/shop?retryWrites=true`;

const proposal: MigrationProposal = {
  version: 1,
  source: 'mongodb',
  target: 'NOSQL',
  sampled: { users: 2, orders: 1 },
  units: [
    { source: 'orders', as: 'collection', target: 'orders', fields: [] },
    { source: 'users', as: 'collection', target: 'users', fields: [] },
  ],
  notMigrated: [{ kind: 'view', count: 1, reason: 'Views are not migrated; the collections they read are.', ids: ['active'] }],
  estimate: { rows: 300, bytes: 4096, seconds: 4 },
  createdAt: '2026-12-19T00:00:00.000Z',
};

const validated: MongoValidateResult = {
  valid: true,
  host: 'cluster0.ab1cd.example.net (SRV)',
  database: 'shop',
  user: 'reader',
  member: 'shard-00-01.ab1cd.example.net:27017',
  kind: 'replica set member',
  version: 'MongoDB 7.0.14',
  sizeBytes: 5_000_000,
  maxSourceBytes: 1_000_000,
  tooLarge: true,
  collectionCount: 2,
  estimatedDocuments: 300,
  collections: [
    { unit: 'orders', kind: 'collection', estimatedRows: 100, estimatedBytes: 1024 },
    { unit: 'users', kind: 'collection', estimatedRows: 200, estimatedBytes: 3072 },
  ],
  proposal,
  canWrite: true,
  writeWarning: 'This login can change data at the source.',
  warnings: [],
  tls: { verified: false },
};

describe('MongoDB form', () => {
  it('needs a mongodb:// or mongodb+srv:// string; without a database the test lists them', () => {
    expect(mongoConnectionProblem(form(), tProblems)).toBe('Enter the connection string.');
    expect(mongoConnectionProblem(form({ connectionString: 'postgres://x' }), tProblems)).toMatch(/must start with mongodb/);
    expect(mongoConnectionProblem(form({ connectionString: 'mongodb://h.example.com/' }), tProblems)).toBe('');
    expect(mongoConnectionProblem(form({ connectionString: 'mongodb://h.example.com/admin' }), tProblems)).toBe('');
    expect(mongoDatabase(form({ connectionString: 'mongodb://h.example.com/admin' }))).toBe('');
    expect(mongoConnectionInput(form({ connectionString: 'mongodb://h.example.com/' }))).toEqual({ connectionString: 'mongodb://h.example.com/' });
    expect(mongoConnectionProblem(form({ connectionString: 'mongodb://h.example.com/', database: 'shop' }), tProblems)).toBe('');
    expect(mongoConnectionProblem(form({ connectionString: CONN }), tProblems)).toBe('');
    expect(mongoConnectionProblem(form({ connectionString: CONN, caCertificate: 'x'.repeat(16 * 1024 + 1) }), tProblems)).toMatch(/16 KB/);
  });

  it('takes the database from the field, else the path', () => {
    expect(mongoDatabase(form({ connectionString: CONN }))).toBe('shop');
    expect(mongoDatabase(form({ connectionString: CONN, database: ' crm ' }))).toBe('crm');
  });

  it('sends the string and only the options that are set', () => {
    expect(mongoConnectionInput(form({ connectionString: ` ${CONN} ` }))).toEqual({ connectionString: CONN });
    expect(mongoConnectionInput(form({ connectionString: CONN, database: 'crm', trustCertificate: true, caCertificate: ' PEM ' }))).toEqual({
      connectionString: CONN,
      database: 'crm',
      trustCertificate: true,
      caCertificate: 'PEM',
    });
    expect(mongoImportBody(form({ connectionString: CONN }), { teamId: 't1', name: 'shop', proposal })).toEqual({
      connectionString: CONN,
      teamId: 't1',
      name: 'shop',
      proposal,
    });
  });

  it('shows user@hosts/database and never the password', () => {
    expect(mongoConnectionDisplay(form({ connectionString: CONN }))).toBe('reader@cluster0.ab1cd.example.net (SRV)/shop');
    const plain = form({ connectionString: `mongodb://u:${encodeURIComponent(PW)}@a.example.com:27017,b.example.com/`, database: 'crm' });
    expect(mongoConnectionDisplay(plain)).toBe('u@a.example.com:27017 +1/crm');
    // An unencoded "/" in the password: no guess, so no part of it is shown.
    expect(mongoConnectionDisplay(form({ connectionString: `mongodb://u:${PW}@a.example.com/`, database: 'crm' }))).toBe('');
    expect(mongoConnectionDisplay(form({ connectionString: 'nonsense' }))).toBe('');
  });

  it('lists the string and the password (typed and decoded) as secrets, and the console redacts them', () => {
    const f = form({ connectionString: CONN });
    const secrets = mongoConnectionSecrets(f);
    expect(secrets).toEqual(expect.arrayContaining([CONN, encodeURIComponent(PW), PW]));
    const lines = appendConsoleLines([], [{ level: 'error', text: `failed for ${CONN} with ${PW}` }], { nextId: 0, at: 0, secrets });
    expect(JSON.stringify(lines)).not.toContain('S3cret');
    // Unencoded: still redacted.
    expect(mongoConnectionSecrets(form({ connectionString: `mongodb://u:${PW}@a.example.com/` }))).toContain(PW);
  });

  it('the read-only user command names the database', () => {
    expect(readOnlyUserCommand('shop')).toContain('{ role: "read", db: "shop" }');
    expect(readOnlyUserCommand('')).toContain('"<database>"');
  });
});

describe('MongoDB console lines', () => {
  it('validation: member, version, certificate, size limit, write warning, not migrated', () => {
    const text = mongoValidationLines(validated, t).map((l) => `${l.level}: ${l.text}`).join('\n');
    expect(text).toContain('success: Connected to reader@shard-00-01.ab1cd.example.net:27017/shop: MongoDB 7.0.14 (replica set member)');
    expect(text).toContain('warn: The connection is encrypted, but the server certificate was not verified');
    expect(text).toContain('2 collections, about 300 documents');
    expect(text).toMatch(/above the limit of/);
    expect(text).toContain('This login can change data at the source.');
    expect(text).toContain('view, 1: Views are not migrated');
    expect(text).not.toMatch(/fire(base|store)/i);
  });

  it('plan: the picked collections only', () => {
    const selected = new Set([unitKey('users')]);
    const approved = approvedProposal(proposal, selected);
    expect(approved.units.find((u) => u.source === 'orders')?.skip).toBe(true);
    const lines = mongoPlanLines({
      display: 'reader@cluster0.ab1cd.example.net (SRV)/shop',
      version: 'MongoDB 7.0.14',
      targetName: 'shop',
      proposal: approved,
      summary: summarizeProposal(proposal, validated.collections, selected),
      trusted: true,
    }, t).map((l) => l.text);
    expect(lines).toContain('Collections: 1 selected, about 200 documents');
    expect(lines).toContain('users → users');
    expect(lines).not.toContain('orders → orders');
    expect(lines.join(' ')).toMatch(/not verified/);
    expect(lines).toContain('Realtime is switched on for every migrated collection.');
    expect(lines.join(' ')).not.toMatch(/fire(base|store)/i);
  });

  it('result: collections, documents and what did not come across', () => {
    const progress = normalizeImportProgressData(<any>{
      // As the API sends it (normalized like any import report).
      database: { tables: 1, rows: 2, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
      tables: [{ table: 'users', sourceRows: 3, importedRows: 2, destinationRows: 2, rowCountMismatch: false, note: '1 document(s) skipped' }],
      notMigrated: [{ kind: 'index', name: 'users', count: 1, reason: 'TTL indexes are not migrated.', ids: ['expire'] }],
    });
    const text = mongoResultLines(progress, t).map((l) => l.text).join('\n');
    expect(text).toContain('users: source 3 · copied 2 · here 2');
    expect(text).toContain('TTL indexes are not migrated.');
    expect(text).toContain('Migration finished: 1 collections, 2 documents');
    expect(text).not.toMatch(/fire(base|store)/i);
  });
});
