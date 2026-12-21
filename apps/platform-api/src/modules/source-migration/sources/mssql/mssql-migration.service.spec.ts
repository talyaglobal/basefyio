jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 9).toString('base64');

import 'reflect-metadata';
import type { MssqlValidation } from './mssql-migration.service';
import { Logger, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate as validateDto } from 'class-validator';
import { RequestError } from 'tedious';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { MIGRATION_TEAM_BUSY, migrationTeamLockKey } from '../../job/team-lock';
import { MssqlEnabledGuard } from './mssql-enabled.guard';
import { StartMssqlDto, ValidateMssqlDto } from './mssql-migration.dto';
import {
  DEFAULT_MAX_SOURCE_BYTES,
  envSourceCap,
  MssqlMigrationService,
  mssqlSourceWarnings,
  parseMssqlTableSelection,
  sourceRefusal,
  startCheckTables,
  WRITE_ACCESS_WARNING,
} from './mssql-migration.service';
import { mssqlTeamLockKey, MSSQL_JOB_NAME } from './mssql-run-keys';
import { credentialsFromInput, deserializeCredentials } from './mssql-credentials';
import { decryptRequired } from '../../../../common/crypto/field-crypto';
import type { MssqlTableInfo } from './mssql-source';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

const GB = 1024 * 1024 * 1024;
const ON = { MIGRATION_SOURCE_MSSQL: 'on' };

function table(name: string, over: Partial<MssqlTableInfo> = {}): MssqlTableInfo {
  return {
    schema: 'public', name, rows: 10, bytes: 1000, indexes: 1, primaryKey: true, uniques: 0, references: [],
    objectId: 1000 + name.length, sourceSchema: 'dbo', sourceName: name, memoryOptimized: false, temporal: 0, ...over,
  };
}

function fakeSession(over: Record<string, unknown> = {}) {
  return {
    snapshot: true,
    rowVersions: false,
    summary: jest.fn(async () => ({
      version: 'SQL Server 2022 (16.0.4135)', major: 16, edition: 3, azure: false, database: 'shop', collation: 'SQL_Latin1_General_CP1_CI_AS',
      bytes: 5000, counts: { units: 2, rows: 20 }, canWrite: false,
    })),
    tables: jest.fn(async () => [table('orders'), table('customers', { bytes: 4000 })]),
    notMigrated: jest.fn(async () => [{ kind: 'view', name: 'dbo.totals', count: 1, reason: 'Views are not migrated.' }]),
    close: jest.fn(async () => undefined),
    ...over,
  };
}

function build(opts: { plan?: { maxDbSizeBytes: bigint | null } | null; session?: any; lock?: unknown; member?: boolean } = {}) {
  const session = opts.session ?? fakeSession();
  const projects = { create: jest.fn(async () => ({ id: 'p1', name: 'app', slug: 'app', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'pw', dbName: 'd' })), forceDelete: jest.fn() };
  const queue = { add: jest.fn(async () => ({ id: '42', remove: jest.fn() })), getJob: jest.fn(async () => null) };
  const redisClient = {
    eval: jest.fn(async () => 1),
    set: jest.fn(async () => (opts.lock === undefined ? 'OK' : opts.lock)),
    get: jest.fn(async (): Promise<string | null> => null),
  };
  const prisma = {
    teamMember: { findUnique: jest.fn(async () => (opts.member === false ? null : { teamId: 't1' })) },
    subscription: { findUnique: jest.fn(async () => (opts.plan === undefined ? { plan: { maxDbSizeBytes: BigInt(2 * GB) } } : opts.plan ? { plan: opts.plan } : null)) },
    plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: BigInt(1 * GB) })) },
  };
  const svc = new MssqlMigrationService(projects as any, prisma as any, { append: jest.fn() } as any, queue as any, { getClient: () => redisClient } as any);
  (svc as any).openSession = jest.fn(async () => session);
  return { svc, projects, queue, redisClient, prisma, session };
}

const CONN = { teamId: 't1', host: 'sql.example.com', user: 'reader', password: 'pw-123456', database: 'shop' };

describe('switch MIGRATION_SOURCE_MSSQL', () => {
  afterEach(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('is off by default: validate and start answer 404 and nothing is dialled or created', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    const { svc, projects } = build();
    await expect(svc.validate(CONN, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.start({ ...CONN, name: 'app' }, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    expect((svc as any).openSession).not.toHaveBeenCalled();
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('the guard answers 404 before the body is validated', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    const { svc } = build();
    const guard = new MssqlEnabledGuard(svc);
    const ctx: any = { switchToHttp: () => ({ getRequest: () => ({ method: 'POST', originalUrl: '/projects/migrate/mssql/validate?x=1', body: 'garbage', user: { sub: 'u1' } }) }) };
    await expect(guard.canActivate(ctx)).rejects.toThrow('Cannot POST /projects/migrate/mssql/validate');
    setMigrationFeatureGate(new EnvMigrationFeatureGate(ON));
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('another source switched on does not switch SQL Server on', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on', MIGRATION_SOURCE_MYSQL: 'on' }));
    expect(await build().svc.enabled('t1', 'u1')).toBe(false);
  });

  it('a queued job does not run once the switch is off', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    const { svc } = build();
    const job: any = { id: '1', data: { teamId: 't1', userId: 'u1', projectId: 'p1' }, updateProgress: jest.fn(), updateData: jest.fn(), getState: async () => 'active' };
    await expect(svc.process(job, () => false)).rejects.toThrow(/switched off/);
  });
});

describe('validate', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate(ON)));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('returns version, size, counts, the tables with where they come from, what will not be migrated, and no write warning for a reader', async () => {
    const { svc, session } = build();
    const v = (await svc.validate(CONN, 'u1')) as MssqlValidation;
    expect(v).toMatchObject({
      valid: true, host: 'sql.example.com', database: 'shop', user: 'reader', version: 'SQL Server 2022 (16.0.4135)',
      sizeBytes: 5000, maxSourceBytes: 2 * GB, tooLarge: false, tableCount: 2, estimatedRows: 20, canWrite: false,
      tls: { verified: true }, warnings: [],
    });
    expect(v.tables.map((t) => [t.name, t.source])).toEqual([['orders', 'dbo.orders'], ['customers', 'dbo.customers']]);
    expect(v.tables[0]).not.toHaveProperty('objectId');
    expect(v.notMigrated[0].kind).toBe('view');
    expect(v).not.toHaveProperty('writeWarning');
    expect(JSON.stringify(v)).not.toContain('pw-123456');
    expect(session.close).toHaveBeenCalled();
  });

  it('warns (and does not refuse) when the login can write', async () => {
    const s = fakeSession();
    s.summary = jest.fn(async () => ({ ...(await fakeSession().summary()), canWrite: true }));
    const v = (await build({ session: s }).svc.validate(CONN, 'u1')) as MssqlValidation;
    expect(v.canWrite).toBe(true);
    expect(v.writeWarning).toBe(WRITE_ACCESS_WARNING);
    expect(WRITE_ACCESS_WARNING).toMatch(/db_datareader/);
  });

  it('marks a source above the limit and says so', async () => {
    const s = fakeSession();
    s.summary = jest.fn(async () => ({ ...(await fakeSession().summary()), bytes: 3 * GB }));
    const v = (await build({ session: s }).svc.validate(CONN, 'u1')) as MssqlValidation;
    expect(v.tooLarge).toBe(true);
    expect(v.warnings.join(' ')).toMatch(/3\.0 GB.*2\.0 GB/);
  });

  it('names a missing snapshot, renamed tables and a trusted certificate', async () => {
    const s = fakeSession({ snapshot: false, tables: jest.fn(async () => [table('sales_customers', { sourceSchema: 'sales', sourceName: 'customers' }), table('customers')]) });
    const v = (await build({ session: s }).svc.validate({ ...CONN, trustCertificate: true }, 'u1')) as MssqlValidation;
    expect(v.warnings).toHaveLength(3);
    expect(v.warnings[0]).toMatch(/READ COMMITTED/);
    expect(v.warnings[1]).toMatch(/sales\.customers → sales_customers/);
    expect(v.tls.verified).toBe(false);
  });

  it('refuses a stranger to the team and bad credentials before dialling', async () => {
    const { svc } = build({ member: false });
    await expect(svc.validate(CONN, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    const ok = build();
    await expect(ok.svc.validate({ ...CONN, database: ' shop' }, 'u1')).rejects.toMatchObject({ status: 400 });
    await expect(ok.svc.validate({ teamId: 't1', connectionString: 'Server=tcp:sql.example.com,1433;Database=shop;User ID=u;Password=p;Encrypt=False' }, 'u1')).rejects.toMatchObject({ status: 400 });
    await expect(ok.svc.validate({ teamId: 't1', connectionString: 'postgres://u:p@sql.example.com/shop' }, 'u1')).rejects.toMatchObject({ status: 400 });
    expect((ok.svc as any).openSession).not.toHaveBeenCalled();
  });

  it('a source error reads as its fixed message, never the driver text', async () => {
    const { svc } = build();
    (svc as any).openSession = jest.fn(async () => {
      throw Object.assign(new Error(`Login failed for user 'reader' with password pw-123456`), { code: 'ELOGIN' });
    });
    MssqlMigrationService.CONNECT_FAILURE_MS = 10;
    const err = await svc.validate(CONN, 'u1').catch((e) => e);
    expect(err.getStatus()).toBe(400);
    expect(err.message).not.toContain('pw-123456');
  });

  it('limits checks per user and distinct servers per team (429)', async () => {
    const { svc, redisClient } = build();
    redisClient.eval.mockImplementationOnce(async () => 11);
    await expect(svc.validate(CONN, 'u1')).rejects.toMatchObject({ status: 429 });
    redisClient.eval.mockImplementationOnce(async () => 1).mockImplementationOnce(async () => 0);
    await expect(svc.validate(CONN, 'u1')).rejects.toThrow(/20 different source servers/);
    expect((redisClient.eval.mock.calls[2] as unknown[])[2]).toBe('rl:mssql-targets:team:t1');
  });

  it('fails closed without Redis', async () => {
    const { svc } = build();
    (svc as any).redis = undefined;
    await expect(svc.validate(CONN, 'u1')).rejects.toMatchObject({ status: 503 });
    expect((svc as any).openSession).not.toHaveBeenCalled();
  });
});

describe('validate without a database (the list to pick from)', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate(ON)));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  const NO_DB = { teamId: 't1', host: 'sql.example.com', user: 'reader', password: 'pw-123456' };
  const listingSession = (rows: Array<{ name: string; bytes: unknown }>, more = false): any =>
    fakeSession({
      serverVersion: { label: 'SQL Server 2022 (16.0.4135)', major: 16, edition: 3, azure: false },
      databases: jest.fn(async () => ({ rows, more })),
    });

  it('answers the databases with their sizes, the server databases left out, and reads no table', async () => {
    const s = listingSession([{ name: 'shop', bytes: 8388608 }, { name: 'msdb', bytes: 1 }, { name: 'crm', bytes: null }]);
    const { svc } = build({ session: s });
    const v = await svc.validate(NO_DB, 'u1');
    expect(v).toEqual({
      valid: true, chooseDatabase: true, host: 'sql.example.com', user: 'reader', version: 'SQL Server 2022 (16.0.4135)',
      databases: [{ name: 'crm', sizeBytes: null }, { name: 'shop', sizeBytes: 8388608 }],
      databaseLimit: 200, moreDatabases: false, warnings: [], tls: { verified: true },
    });
    expect((svc as any).openSession.mock.calls[0][0]).toMatchObject({ database: '' });
    expect(s.tables).not.toHaveBeenCalled();
    expect(s.summary).not.toHaveBeenCalled();
    expect(s.close).toHaveBeenCalled();
  });

  it('an ADO.NET string without a database lists; the cap is said', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ name: `db${String(i).padStart(3, '0')}`, bytes: null }));
    const { svc } = build({ session: listingSession(rows, true) });
    const v: any = await svc.validate({ teamId: 't1', connectionString: 'Server=tcp:sql.example.com,1433;User ID=reader;Password=pw-123456;Encrypt=True' }, 'u1');
    expect(v.chooseDatabase).toBe(true);
    expect(v.databases).toHaveLength(200);
    expect(v.moreDatabases).toBe(true);
  });

  it('a start without a database is refused before anything is dialled or created', async () => {
    const { svc, projects } = build();
    await expect(svc.start({ ...NO_DB, name: 'app' }, 'u1')).rejects.toThrow(/^Choose the database to migrate/);
    expect((svc as any).openSession).not.toHaveBeenCalled();
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('with MIGRATION_WORKER=off the probe carries the empty database and the worker lists; the start check stays strict', async () => {
    const prev = process.env.MIGRATION_WORKER;
    process.env.MIGRATION_WORKER = 'off';
    try {
      const run = jest.fn(async (_kind: string, _input: Record<string, unknown>) => ({ valid: true, chooseDatabase: true, databases: [] }));
      const api = build();
      (api.svc as any).probe = { run };
      await expect(api.svc.validate(NO_DB, 'u1')).resolves.toMatchObject({ chooseDatabase: true });
      expect(run).toHaveBeenCalledWith('mssql-validate', { teamId: 't1', source: expect.any(String) });
      const input = run.mock.calls[0][1];
      const worker = build({ session: listingSession([{ name: 'shop', bytes: 1 }]) });
      await expect(worker.svc.probeValidate(input)).resolves.toMatchObject({ chooseDatabase: true, databases: [{ name: 'shop', sizeBytes: 1 }] });
      await expect(worker.svc.probeStartCheck(input)).rejects.toThrow(/database/);
    } finally {
      if (prev === undefined) delete process.env.MIGRATION_WORKER;
      else process.env.MIGRATION_WORKER = prev;
    }
  });
});

describe('start', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate(ON)));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('creates the project and queues a job with sealed credentials, the pick and the options', async () => {
    const { svc, projects, queue } = build();
    const res = await svc.start({ ...CONN, name: 'app', tables: ['public.orders'], includeIndexes: false }, 'u1');
    expect(res).toEqual({ jobId: '42', project: { id: 'p1', name: 'app', slug: 'app' }, reimport: false });
    expect(projects.create).toHaveBeenCalledWith({ name: 'app', teamId: 't1' }, 'u1', 'MSSQL');
    const [name, data] = queue.add.mock.calls[0] as unknown as [string, any];
    expect(name).toBe(MSSQL_JOB_NAME);
    expect(data).toMatchObject({
      kind: 'mssql', tables: ['public.orders'], includeIndexes: false, includeForeignKeys: true, maxSourceBytes: 2 * GB,
      sourceLabel: 'reader@sql.example.com:1433/shop',
    });
    expect(JSON.stringify(data)).not.toContain('pw-123456');
    expect(deserializeCredentials(decryptRequired(data.source))).toEqual(credentialsFromInput(CONN));
  });

  it('refuses picked tables above the limit before creating anything', async () => {
    const s = fakeSession({ tables: jest.fn(async () => [table('big', { bytes: 3 * GB })]) });
    const { svc, projects } = build({ session: s });
    await expect(svc.start({ ...CONN, name: 'app' }, 'u1')).rejects.toThrow(/selected tables hold 3\.0 GB; this team can migrate up to 2\.0 GB/);
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('refuses a pick none of whose tables exist', async () => {
    const { svc, projects } = build();
    await expect(svc.start({ ...CONN, name: 'app', tables: ['public.gone'] }, 'u1')).rejects.toThrow(/None of the selected tables/);
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('is refused while a migration of any source holds the team lock (one lock for every source)', async () => {
    const { svc, projects, redisClient } = build({ lock: null });
    redisClient.get.mockImplementation(async () => 'other-source-token:9');
    (svc as any).queue.getJob = jest.fn(async () => ({ getState: async () => 'active' }));
    await expect(svc.start({ ...CONN, name: 'app' }, 'u1')).rejects.toMatchObject({ status: 409, message: MIGRATION_TEAM_BUSY });
    expect((redisClient.set.mock.calls[0] as unknown[])[0]).toBe(migrationTeamLockKey('t1'));
    expect(mssqlTeamLockKey('t1')).toBe(migrationTeamLockKey('t1'));
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('refuses a malformed pick', async () => {
    const { svc } = build();
    await expect(svc.start({ ...CONN, name: 'app', tables: ['dbo.x'] }, 'u1')).rejects.toThrow(/public\.table name/);
  });
});

describe('helpers', () => {
  it('the env cap defaults to 50 GiB, can be lowered or switched off', () => {
    expect(envSourceCap({})).toBe(DEFAULT_MAX_SOURCE_BYTES);
    expect(envSourceCap({ MIGRATION_MSSQL_MAX_SOURCE_BYTES: '1000' })).toBe(1000);
    expect(envSourceCap({ MIGRATION_MSSQL_MAX_SOURCE_BYTES: 'off' })).toBeNull();
    expect(envSourceCap({ MIGRATION_MYSQL_MAX_SOURCE_BYTES: '1000' })).toBe(DEFAULT_MAX_SOURCE_BYTES);
  });

  it("follows the team's plan, capped by the env", async () => {
    expect(await build({ plan: { maxDbSizeBytes: BigInt(2 * GB) } }).svc.maxSourceBytes('t1')).toBe(2 * GB);
    expect(await build({ plan: { maxDbSizeBytes: BigInt(500 * GB) } }).svc.maxSourceBytes('t1')).toBe(DEFAULT_MAX_SOURCE_BYTES);
    expect(await build({ plan: null }).svc.maxSourceBytes('t1')).toBe(1 * GB);
  });

  it('table picks: public.<target name>, nothing else', () => {
    expect(parseMssqlTableSelection(undefined)).toBeNull();
    expect([...parseMssqlTableSelection(['public.orders', 'public.sales_Order Lines', `public.${'x'.repeat(257)}`])!]).toEqual(['orders', 'sales_Order Lines', 'x'.repeat(257)]);
    expect(() => parseMssqlTableSelection([])).toThrow(/at least one/);
    expect(() => parseMssqlTableSelection(['orders'])).toThrow(/public\.table/);
    expect(() => parseMssqlTableSelection(['public.'])).toThrow(/public\.table/);
    expect(() => parseMssqlTableSelection(['public.a\u0000b'])).toThrow(/public\.table/);
    expect(() => parseMssqlTableSelection([`public.${'x'.repeat(258)}`])).toThrow(/public\.table/);
  });

  it('a start-check answer from the worker is read as names and sizes only', () => {
    expect(startCheckTables([{ name: 'a', bytes: 5, extra: 'x' }, { name: 'b', bytes: 'big' }, { nope: 1 }, null])).toEqual([
      { name: 'a', bytes: 5 },
      { name: 'b', bytes: null },
    ]);
    expect(() => startCheckTables('nope')).toThrow();
  });

  it('source warnings: none for a verified snapshot; row versions and memory-optimized tables named', () => {
    const creds = credentialsFromInput(CONN);
    expect(mssqlSourceWarnings(creds, [table('a')], { snapshot: true, rowVersions: false })).toEqual([]);
    expect(mssqlSourceWarnings(creds, [table('a')], { snapshot: false, rowVersions: true })[0]).toMatch(/row versions, without locks/);
    expect(mssqlSourceWarnings(creds, [table('hot', { memoryOptimized: true })], { snapshot: true, rowVersions: false })[0]).toMatch(/memory-optimized.*hot/);
  });

  it('a refused statement is reported by its SQL Server error number only', () => {
    const err = new RequestError('Could not load assembly with password pw-123456', 'EREQUEST');
    (err as { number?: number }).number = 10347;
    expect(sourceRefusal(err)).toBe(10347);
    expect(sourceRefusal(new Error('x'))).toBeNull();
    expect(sourceRefusal(Object.assign(new Error('x'), { number: 5 }))).toBeNull();
  });
});

describe('DTOs', () => {
  it('accept a valid request', async () => {
    const dto = plainToInstance(StartMssqlDto, { ...CONN, port: 1433, name: 'app', tables: ['public.a'], trustCertificate: true });
    expect(await validateDto(dto)).toEqual([]);
  });

  it.each([
    [{ ...CONN, port: 70000 }, 'port'],
    [{ ...CONN, port: '1433' }, 'port'],
    [{ ...CONN, teamId: '' }, 'teamId'],
    [{ ...CONN, trustCertificate: 'yes' }, 'trustCertificate'],
    [{ ...CONN, connectionString: 'x'.repeat(3000) }, 'connectionString'],
    [{ ...CONN, caCertificate: 'x'.repeat(17 * 1024) }, 'caCertificate'],
    [{ ...CONN, database: 'x'.repeat(129) }, 'database'],
    [{ ...CONN, user: 'x'.repeat(129) }, 'user'],
  ])('refuse %p', async (body, field) => {
    const errors = await validateDto(plainToInstance(ValidateMssqlDto, body));
    expect(errors.map((e) => e.property)).toContain(field);
  });

  it('refuse a pick that is not a list of strings, and a short name', async () => {
    const errors = await validateDto(plainToInstance(StartMssqlDto, { ...CONN, name: 'a', tables: [1, 2] }));
    expect(errors.map((e) => e.property).sort()).toEqual(['name', 'tables']);
  });
});

describe('GET /projects/migrate/sources', () => {
  afterEach(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('lists mssql only while its switch is on, and leaves the answer unchanged while off', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { FirestoreMigrationController } = require('../firestore/firestore-migration.controller');
    const { svc } = build();
    const other = { sources: jest.fn(async () => ({ firestore: false })) };
    const controller = new FirestoreMigrationController(other, undefined, undefined, undefined, undefined, svc);
    expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false });
    setMigrationFeatureGate(new EnvMigrationFeatureGate(ON));
    expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false, mssql: true });
  });
});
