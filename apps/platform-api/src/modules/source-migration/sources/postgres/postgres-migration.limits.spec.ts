/**
 * The run's limits against a source that lies: what it streams may not pass the team's limit (1.0x, not twice), the
 * project database is measured between tables, the live progress stays small however many tables there are, and the
 * dump cannot switch off the timeouts the run sets on its target connection.
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 9).toString('base64');

import { Logger } from '@nestjs/common';
import { encryptRequired } from '../../../../common/crypto/field-crypto';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { credentialsFromInput, serializeCredentials } from './postgres-credentials';
import { isTimeoutOverride, POSTGRES_JOB_NAME, PostgresMigrationService, type PostgresJobData } from './postgres-migration.service';
import { CopyStopped, type PostgresTableInfo } from './postgres-source';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

const table = (name: string): PostgresTableInfo => ({
  schema: 'public', name, kind: 'r', rows: 1, bytes: 0, indexes: 0, primaryKey: true, uniques: 0, references: [], partitions: [], rlsFiltered: false,
});

function harness(opts: { tables: string[]; limit: number | null; streamPerTable: number; targetSizes?: number[]; dump?: string }) {
  const copies: Array<{ table: string; maxBytes?: number }> = [];
  const session = {
    snapshot: null,
    summary: async () => ({ version: 'PostgreSQL 16.4', versionNum: 160004, major: 16, encoding: 'UTF8', database: 'app', inRecovery: false, bytes: 0, counts: { units: 1, rows: 1 }, canWrite: false }),
    // The source says every table is empty: 0 bytes.
    tables: async () => opts.tables.map(table),
    notMigrated: async () => [],
    extensions: async () => [],
    sequences: async () => [],
    dumpSchema: async () => ({ sql: opts.dump ?? 'CREATE TABLE public.t0 (id integer);\n' }),
    copyTable: async (name: string, _target: unknown, o: { maxBytes?: number; onBytes?: (n: number) => void }) => {
      copies.push({ table: name, maxBytes: o.maxBytes });
      if (o.maxBytes !== undefined && opts.streamPerTable > o.maxBytes) throw new CopyStopped('too_large');
      o.onBytes?.(opts.streamPerTable);
      return { sourceRows: 1, rows: 1, bytes: opts.streamPerTable };
    },
    close: async () => undefined,
  };
  const sizes = [...(opts.targetSizes ?? [])];
  const sent: string[] = [];
  const client = {
    query: jest.fn(async (sql: string) => {
      sent.push(String(sql));
      return { rows: [] as any[] };
    }),
    release: () => undefined,
  };
  const pool = {
    connect: async () => client,
    query: jest.fn(async (sql: string) => {
      if (/pg_database_size/.test(sql)) return { rows: [{ bytes: String(sizes.length ? sizes.shift() : 0) }] };
      return { rows: [] };
    }),
    end: async () => undefined,
  };
  const svc = new PostgresMigrationService(
    {} as any,
    { project: { update: async () => undefined } } as any,
    { append: jest.fn(async () => undefined) } as any,
    {} as any,
    { getClient: () => ({ eval: async () => 1 }) } as any,
  );
  (svc as any).openSession = async () => session;
  (svc as any).assertVersion = async () => ({ major: 16, bin: 'pg_dump' });
  (svc as any).targetPool = () => pool;
  const creds = credentialsFromInput({ host: 'db.example.com', user: 'reader', password: 'pw-123456', database: 'app' });
  const data: PostgresJobData = {
    kind: 'postgres', projectId: 'p1', projectName: 'app', userId: 'u1', teamId: 't1', sourceLabel: 'reader@db.example.com:5432/app',
    source: encryptRequired(serializeCredentials(creds)), dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: encryptRequired('pw'), dbName: 'd',
    preserveProjectOnCancel: false, includeIndexes: true, includeForeignKeys: true, maxSourceBytes: opts.limit,
  };
  const updates: any[] = [];
  const job: any = {
    id: '9', name: POSTGRES_JOB_NAME, data,
    updateProgress: jest.fn(async (p: any) => updates.push(JSON.parse(JSON.stringify(p)))),
    updateData: async (x: any) => (job.data = x),
    getState: async () => 'active',
  };
  return { svc, job, copies, updates, sent, pool };
}

describe('PostgreSQL run limits', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('streams at most the limit itself, not twice it, whatever sizes the source reported', async () => {
    const h = harness({ tables: ['t0'], limit: 1000, streamPerTable: 1500 });
    await expect(h.svc.process(h.job, () => false)).rejects.toThrow('The copy passed the size this team can migrate (1000 bytes) and was stopped.');
    expect(h.copies).toEqual([{ table: 't0', maxBytes: 1000 }]);
  });

  it('stops between tables once the project database has grown past the limit', async () => {
    const h = harness({ tables: ['t0', 't1', 't2'], limit: 1000, streamPerTable: 400, targetSizes: [500, 1200] });
    await expect(h.svc.process(h.job, () => false)).rejects.toThrow('The copy passed the size this team can migrate (1000 bytes) and was stopped.');
    expect(h.copies.map((c) => c.table)).toEqual(['t0', 't1']);
  });

  it('checks the project database after the last table too', async () => {
    const h = harness({ tables: ['t0'], limit: 1000, streamPerTable: 400, targetSizes: [5000] });
    await expect(h.svc.process(h.job, () => false)).rejects.toThrow('and was stopped');
  });

  it('a run inside the limit completes', async () => {
    const h = harness({ tables: ['t0', 't1'], limit: 1000, streamPerTable: 300, targetSizes: [400, 700] });
    const result = await h.svc.process(h.job, () => false);
    expect(result.database.tables).toBe(2);
  });

  it('keeps the live progress small: few writes and the last tables only, the whole report once at the end', async () => {
    const names = Array.from({ length: 300 }, (_, i) => `t${i}`);
    const h = harness({ tables: names, limit: null, streamPerTable: 10 });
    const result = await h.svc.process(h.job, () => false);
    expect(result.tables).toHaveLength(300);
    const live = h.updates.filter((u) => u.step !== 'completed');
    expect(live.length).toBeLessThan(20);
    expect(Math.max(...live.map((u) => u.progress?.tables?.length ?? 0))).toBeLessThanOrEqual(PostgresMigrationService.LIVE_TABLES);
    expect(h.updates.filter((u) => u.step === 'completed')).toHaveLength(1);
    expect(h.updates.find((u) => u.step === 'completed').progress.tables).toHaveLength(300);
  });

  it('leaves out the dump statements that would switch off the run timeouts, and sets its own', async () => {
    const dump = [
      'SET statement_timeout = 0;',
      'SET lock_timeout = 0;',
      'SET idle_in_transaction_session_timeout = 0;',
      "SELECT pg_catalog.set_config('search_path', '', false);",
      'CREATE TABLE public.t0 (id integer);',
      "SELECT pg_catalog.set_config('statement_timeout', '0', false);",
      'RESET statement_timeout;',
      '',
    ].join('\n');
    const h = harness({ tables: ['t0'], limit: null, streamPerTable: 10, dump });
    await h.svc.process(h.job, () => false);
    expect(h.sent.filter((s) => /statement_timeout|lock_timeout|idle_in_transaction/.test(s))).toEqual([
      "set statement_timeout = '120s'",
      "set lock_timeout = '60s'",
      "set idle_in_transaction_session_timeout = '120s'",
      // The data copy's own target connection.
      'set statement_timeout = 0',
      'reset statement_timeout',
    ]);
    expect(h.sent).toEqual(expect.arrayContaining(["SELECT pg_catalog.set_config('search_path', '', false);"]));
  });

  it('isTimeoutOverride', () => {
    for (const s of ['SET statement_timeout = 0;', 'set SESSION lock_timeout to 0', 'RESET idle_in_transaction_session_timeout', 'RESET ALL', "select set_config('statement_timeout','0',false)", 'SET transaction_timeout = 0;']) {
      expect(isTimeoutOverride(s)).toBe(true);
    }
    for (const s of ["SELECT pg_catalog.set_config('search_path', '', false);", 'SET check_function_bodies = false;', 'CREATE TABLE statement_timeout (id int);']) {
      expect(isTimeoutOverride(s)).toBe(false);
    }
  });
});
