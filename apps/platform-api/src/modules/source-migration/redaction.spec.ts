/**
 * Owner decision 7: job logs carry no secrets. A source's password or key can come back inside a driver's error
 * text; every error path of a source session is checked here with canary credentials.
 */
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../../common/crypto/field-crypto', () => ({
  ...jest.requireActual('../../common/crypto/field-crypto'),
  isEncrypted: () => false,
}));

import { ImportProcessor } from '../queue/import.processor';
import { SupabaseImportService } from '../projects/supabase-import.service';
import { SafeDialer } from './net/safe-dial';
import { redactSecrets, redactorFor } from './redact';
import { recordNotMigrated, type ImportProgress } from './progress';

const KEY = 'eyJhbGciOiJIUzI1NiJ9.canary-service-key.c4n4ry-s1gnature';
const PASSWORD = 'canary-db-p@ss/word';

function everything(...sources: unknown[]): string {
  return JSON.stringify(sources, (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v));
}

describe('redactSecrets', () => {
  it('replaces every secret, its URL-encoded form, and the longest first', () => {
    const text = `postgresql://u:${encodeURIComponent(PASSWORD)}@h/db failed; key=${KEY}; pw=${PASSWORD}`;
    const out = redactSecrets(text, [PASSWORD, KEY, undefined, '']);
    expect(out).not.toContain(PASSWORD);
    expect(out).not.toContain(encodeURIComponent(PASSWORD));
    expect(out).not.toContain(KEY);
    expect(out).toBe('postgresql://u:***@h/db failed; key=***; pw=***');
  });

  it('leaves very short values alone outside a credential position rather than garbling the text', () => {
    expect(redactorFor('a')('a cat sat')).toBe('a cat sat');
  });

  it.each([['a'], ['ab'], ['x#1'], ['1']])('hides a %p password where a secret sits, and nowhere else', (pw) => {
    const enc = encodeURIComponent(pw);
    const text = `mongodb://reader:${enc}@db.example.com/app failed; password=${pw}; {"pwd":"${pw}"}; token: ${pw}, a cat sat on ab and 1 x#1`;
    const out = redactorFor(pw)(text);
    expect(out).toBe(`mongodb://reader:***@db.example.com/app failed; password=***; {"pwd":"***"}; token: ***, a cat sat on ab and 1 x#1`);
  });

  it('a short password that is only part of a value is left alone', () => {
    expect(redactorFor('ab')('password=abc; mongodb://u:abcd@h/')).toBe('password=abc; mongodb://u:abcd@h/');
  });
});

describe('notMigrated', () => {
  it('is additive and merges counts of the same kind and name', () => {
    const progress: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
    };
    recordNotMigrated(progress, { kind: 'document', name: 'orders', count: 2, reason: 'larger than 1024 KB' });
    recordNotMigrated(progress, { kind: 'document', name: 'orders', count: 3, reason: 'larger than 1024 KB' });
    recordNotMigrated(progress, { kind: 'role', count: 1, reason: 'roles are not copied' });
    expect(progress.notMigrated).toEqual([
      { kind: 'document', name: 'orders', count: 5, reason: 'larger than 1024 KB' },
      { kind: 'role', count: 1, reason: 'roles are not copied' },
    ]);
  });
});

describe('source session error paths never carry the credentials', () => {
  it('connection failures, route summaries and panel lines', () => {
    const err = Object.assign(new Error(`password authentication failed for "${PASSWORD}" using ${PASSWORD}`), { code: 'XX000' });
    const reason = SupabaseImportService.describeConnectionError(err, PASSWORD);
    const failure = SupabaseImportService.summariseRouteFailure(reason, new Map([[reason, 3]]), 34);
    const line = SupabaseImportService.unreachableSourceWarning(failure);
    expect(everything(reason, failure, line)).not.toContain(PASSWORD);
  });

  it('dialer refusals say nothing about the input beyond a fixed sentence', async () => {
    const d = new SafeDialer({ resolve: async () => [{ address: '10.0.0.1', family: 4 }], denyCidrs: '' });
    const e1 = await d.check(`${PASSWORD}.example.com`, 5432).catch((e) => e);
    const e2 = await d.check('db.example.com', 5432).catch((e) => e);
    expect(e1.message).toBe(e2.message);
    expect(everything(e1, e2)).not.toContain(PASSWORD);
  });

  describe('the import job', () => {
    function processorFailingWith(where: 'database' | 'auth' | 'storage' | 'verify' | 'sync') {
      const processor: any = Object.create(ImportProcessor.prototype);
      processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      processor.activity = { append: jest.fn(async () => undefined) };
      processor.prisma = { project: { update: jest.fn(async () => undefined), findUnique: jest.fn(async () => null) } };
      const boom = () => {
        throw new Error(`source said: bad key ${KEY} / password ${PASSWORD} at postgresql://postgres:${encodeURIComponent(PASSWORD)}@db`);
      };
      const ok = async () => undefined;
      processor.importService = {
        isJobCancelled: () => false,
        watchJobCancel: () => () => undefined,
        runDatabaseImport: where === 'database' ? jest.fn(boom) : jest.fn(ok),
        runAuthImport: where === 'auth' ? jest.fn(boom) : jest.fn(ok),
        runStorageImport: where === 'storage' ? jest.fn(boom) : jest.fn(ok),
        verifyImport: where === 'verify' ? jest.fn(boom) : jest.fn(ok),
        runSyncImport: where === 'sync' ? jest.fn(boom) : jest.fn(ok),
        runStorageSync: jest.fn(ok),
      };
      const progressUpdates: unknown[] = [];
      const job: any = {
        id: '9',
        data: {
          projectId: 'p1',
          projectName: 'n',
          userId: 'u1',
          baseUrl: 'https://x.example.com',
          serviceRoleKey: KEY,
          supabaseDatabasePassword: PASSWORD,
          mode: where === 'sync' ? 'sync' : 'full',
        },
        updateProgress: jest.fn(async (p: unknown) => progressUpdates.push(JSON.parse(JSON.stringify(p)))),
        updateData: jest.fn(async () => undefined),
      };
      return { processor, job, progressUpdates };
    }

    it.each(['database', 'auth', 'storage', 'verify'] as const)(
      'a %s step that fails with the secrets in its message: logs, warnings, progress and the stored log are clean',
      async (where) => {
        const { processor, job, progressUpdates } = processorFailingWith(where);
        const result = await processor.process(job);
        const written = processor.prisma.project.update.mock.calls;
        const text = everything(
          result,
          progressUpdates,
          written,
          processor.logger.log.mock.calls,
          processor.logger.warn.mock.calls,
          processor.logger.error.mock.calls,
          processor.activity.append.mock.calls,
        );
        expect(text).toContain('***');
        expect(text).not.toContain(PASSWORD);
        expect(text).not.toContain(encodeURIComponent(PASSWORD));
        expect(text).not.toContain(KEY);
      },
    );

    it('a failed job: the failure reason (what the status route shows) and the activity entry are clean', async () => {
      const { processor, job } = processorFailingWith('sync');
      const err = await processor.process(job).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      const text = everything(
        err,
        processor.logger.error.mock.calls,
        processor.activity.append.mock.calls,
      );
      expect(text).toContain('***');
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(KEY);
    });
  });
});
