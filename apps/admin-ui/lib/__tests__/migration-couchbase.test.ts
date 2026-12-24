import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  COUCHBASE_QUERY_TLS_PORT,
  EMPTY_COUCHBASE_FORM,
  couchbaseConnectionDisplay,
  couchbaseConnectionInput,
  couchbaseConnectionProblem,
  couchbaseConnectionSecrets,
  couchbaseImportBody,
  couchbasePlanLines,
  couchbaseValidationLines,
  parseCouchbasePort,
  type CouchbaseForm,
} from '../couchbase-migration';
import { redactSecrets } from '../migration-console';
import type { CouchbaseValidateResult, MigrationProposal } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });

const form = (over: Partial<CouchbaseForm> = {}): CouchbaseForm => ({
  ...EMPTY_COUCHBASE_FORM,
  connectionString: 'couchbases://cb.abc.cloud.couchbase.com',
  bucket: 'travel-sample',
  username: 'reader',
  password: 'S3cret!pass',
  ...over,
});

const proposal: MigrationProposal = {
  version: 1,
  source: 'couchbase',
  target: 'NOSQL',
  sampled: { 'inventory.hotel': 2 },
  units: [{ source: 'inventory.hotel', as: 'collection', target: 'inventory_hotel', fields: [] }],
  notMigrated: [{ kind: 'index', count: 3, reason: 'Couchbase indexes are not migrated.' }],
  estimate: { rows: 2, bytes: 100, seconds: 1 },
  createdAt: '2026-12-20T00:00:00.000Z',
} as MigrationProposal;

describe('the Couchbase form', () => {
  it('defaults to the Query service TLS port', () => {
    expect(EMPTY_COUCHBASE_FORM.port).toBe(String(COUCHBASE_QUERY_TLS_PORT));
    expect(parseCouchbasePort('')).toBe(18093);
    expect(parseCouchbasePort('70000')).toBeNull();
  });

  it('says what is missing before a test, and refuses plain couchbase:// and a login inside the string', () => {
    expect(couchbaseConnectionProblem(EMPTY_COUCHBASE_FORM, tProblems)).toBe('Enter the connection string.');
    expect(couchbaseConnectionProblem(form({ connectionString: 'couchbase://cb.example.com' }), tProblems)).toMatch(/couchbases:\/\//);
    expect(couchbaseConnectionProblem(form({ connectionString: 'http://cb.example.com' }), tProblems)).toMatch(/must start with couchbases/);
    expect(couchbaseConnectionProblem(form({ connectionString: 'couchbases://u:p@cb.example.com' }), tProblems)).toMatch(/own fields/);
    // No bucket: the test lists the buckets on the cluster.
    expect(couchbaseConnectionProblem(form({ bucket: '' }), tProblems)).toBe('');
    expect(couchbaseConnectionInput(form({ bucket: ' ' }))).not.toHaveProperty('bucket');
    expect(couchbaseConnectionProblem(form({ bucket: 'a`b' }), tProblems)).toMatch(/bucket name/);
    expect(couchbaseConnectionProblem(form({ username: ' ' }), tProblems)).toBe('Enter the user name.');
    expect(couchbaseConnectionProblem(form({ mode: 'host', host: '' }), tProblems)).toBe('Enter the cluster host.');
    expect(couchbaseConnectionProblem(form({ mode: 'host', host: 'cb.example.com', port: 'x' }), tProblems)).toMatch(/port/);
    expect(couchbaseConnectionProblem(form(), tProblems)).toBe('');
  });

  it('sends the string or the host and port, never both', () => {
    expect(couchbaseConnectionInput(form())).toEqual({
      connectionString: 'couchbases://cb.abc.cloud.couchbase.com',
      bucket: 'travel-sample',
      username: 'reader',
      password: 'S3cret!pass',
    });
    expect(couchbaseConnectionInput(form({ mode: 'host', host: 'cb.example.com', port: '443', trustCertificate: true }))).toEqual({
      host: 'cb.example.com',
      port: 443,
      bucket: 'travel-sample',
      username: 'reader',
      password: 'S3cret!pass',
      trustCertificate: true,
    });
    expect(couchbaseImportBody(form(), { teamId: 't1', name: 'app', proposal })).toMatchObject({ teamId: 't1', name: 'app', proposal });
  });

  it('shows user@host:port/bucket and never the password', () => {
    expect(couchbaseConnectionDisplay(form())).toBe('reader@cb.abc.cloud.couchbase.com:18093/travel-sample');
    expect(couchbaseConnectionDisplay(form({ connectionString: 'couchbases://n1.example.com,n2.example.com' }))).toBe('reader@n1.example.com +1:18093/travel-sample');
    expect(couchbaseConnectionDisplay(form({ mode: 'host', host: 'cb.example.com', port: '443' }))).toBe('reader@cb.example.com:443/travel-sample');
    expect(couchbaseConnectionSecrets(form())).toEqual(['S3cret!pass']);
    expect(redactSecrets('login S3cret!pass failed', couchbaseConnectionSecrets(form()))).not.toContain('S3cret!pass');
  });
});

describe('the Couchbase console lines', () => {
  const result: CouchbaseValidateResult = {
    valid: true,
    host: 'cb.abc.cloud.couchbase.com:18093',
    bucket: 'travel-sample',
    user: 'reader',
    version: 'Couchbase Server 7.6.2',
    sizeBytes: 2048,
    maxSourceBytes: 1024,
    tooLarge: true,
    collectionCount: 1,
    estimatedDocuments: 2,
    collections: [{ unit: 'inventory.hotel', kind: 'collection', estimatedRows: 2, estimatedBytes: 100 } as any],
    proposal,
    canWrite: true,
    writeWarning: 'This user can change data at the source.',
    warnings: [],
    tls: { verified: false },
  };

  it('report the connection, the certificate, the limit, the write warning and what is not migrated', () => {
    const text = couchbaseValidationLines(result, t).map((l) => `${l.level}:${l.text}`).join('\n');
    expect(text).toMatch(/success:Connected to reader@cb\.abc\.cloud\.couchbase\.com:18093\/travel-sample: Couchbase Server 7\.6\.2/);
    expect(text).toMatch(/warn:.*certificate was not verified/);
    expect(text).toMatch(/warn:The bucket holds about/);
    expect(text).toMatch(/warn:This user can change data/);
    expect(text).toMatch(/indexes are not migrated/);
  });

  it('the plan lists the mapping and says the key becomes _id', () => {
    const lines = couchbasePlanLines({
      display: 'reader@cb.example.com:18093/travel-sample',
      version: 'Couchbase Server 7.6.2',
      targetName: 'app',
      proposal,
      summary: { collections: 1, documents: 2 } as any,
      trusted: false,
    }, t);
    const text = lines.map((l) => l.text).join('\n');
    expect(text).toMatch(/inventory\.hotel → inventory_hotel/);
    expect(text).toMatch(/key as _id/);
    expect(text).toMatch(/\(read only\)/);
  });
});
