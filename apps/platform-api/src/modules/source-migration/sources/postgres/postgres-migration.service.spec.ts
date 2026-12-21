jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 9).toString('base64');

import 'reflect-metadata';
import type { PostgresValidation } from './postgres-migration.service';
import { Logger, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate as validateDto } from 'class-validator';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { PostgresEnabledGuard } from './postgres-enabled.guard';
import { StartPostgresDto, ValidatePostgresDto } from './postgres-migration.dto';
import {
  DEFAULT_MAX_SOURCE_BYTES,
  envSourceCap,
  expandWithPartitions,
  FAILED_STATEMENTS_NAMED,
  failedStatementRecorder,
  isLeftOutStatement,
  majorOf,
  newerSourceWarning,
  PostgresMigrationService,
  REFUSED_BY_PROJECT,
  statementObject,
  unsupportedVersionMessage,
  WRITE_ACCESS_WARNING,
} from './postgres-migration.service';
import { MIGRATION_TEAM_BUSY, migrationTeamLockKey } from '../../job/team-lock';
import { firestoreTeamLockKey } from '../firestore/firestore-run-keys';
import type { ImportProgress } from '../../progress';
import type { PostgresTableInfo } from './postgres-source';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

const GB = 1024 * 1024 * 1024;

function table(name: string, over: Partial<PostgresTableInfo> = {}): PostgresTableInfo {
  return {
    schema: 'public', name, kind: 'r', rows: 10, bytes: 1000, indexes: 1, primaryKey: true, uniques: 0,
    references: [], partitions: [], rlsFiltered: false, ...over,
  };
}

function fakeSession(over: Record<string, unknown> = {}) {
  return {
    snapshot: '00000003-0000001B-1',
    summary: jest.fn(async () => ({
      version: 'PostgreSQL 16.4', versionNum: 160004, major: 16, encoding: 'UTF8', database: 'shop', inRecovery: false,
      bytes: 5000, counts: { units: 2, rows: 20 }, canWrite: false,
    })),
    tables: jest.fn(async () => [table('orders'), table('customers', { bytes: 4000 })]),
    notMigrated: jest.fn(async () => [{ kind: 'role', count: 3, reason: 'Roles and their grants are not migrated; the project has its own roles.' }]),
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
  const svc = new PostgresMigrationService(projects as any, prisma as any, { append: jest.fn() } as any, queue as any, { getClient: () => redisClient } as any);
  (svc as any).openSession = jest.fn(async () => session);
  (svc as any).assertVersion = jest.fn(async () => undefined);
  return { svc, projects, queue, redisClient, prisma, session };
}

const CONN = { teamId: 't1', host: 'db.example.com', user: 'reader', password: 'pw-123456', database: 'shop' };

describe('switch MIGRATION_SOURCE_POSTGRES', () => {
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
    const guard = new PostgresEnabledGuard(svc);
    const ctx: any = { switchToHttp: () => ({ getRequest: () => ({ method: 'POST', originalUrl: '/projects/migrate/postgres/validate', body: 'garbage', user: { sub: 'u1' } }) }) };
    await expect(guard.canActivate(ctx)).rejects.toThrow('Cannot POST /projects/migrate/postgres/validate');
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' }));
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('a queued job does not run once the switch is off', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    const { svc } = build();
    const job: any = { id: '1', data: { teamId: 't1', userId: 'u1', projectId: 'p1' }, updateProgress: jest.fn(), updateData: jest.fn(), getState: async () => 'active' };
    await expect(svc.process(job, () => false)).rejects.toThrow(/switched off/);
  });
});

describe('validate', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('returns version, size, counts, the tables, what will not be migrated, and no write warning for a reader', async () => {
    const { svc, session } = build();
    const v = (await svc.validate(CONN, 'u1')) as PostgresValidation;
    expect(v).toMatchObject({
      valid: true, host: 'db.example.com', database: 'shop', user: 'reader', version: 'PostgreSQL 16.4',
      sizeBytes: 5000, maxSourceBytes: 2 * GB, tooLarge: false, tableCount: 2, estimatedRows: 20, canWrite: false,
      tls: { verified: true },
    });
    expect(v.tables.map((t) => t.name)).toEqual(['orders', 'customers']);
    expect(v.notMigrated[0].kind).toBe('role');
    expect(v).not.toHaveProperty('writeWarning');
    expect(JSON.stringify(v)).not.toContain('pw-123456');
    expect(session.close).toHaveBeenCalled();
  });

  it('warns (and does not refuse) when the login can write', async () => {
    const s = fakeSession();
    s.summary = jest.fn(async () => ({ ...(await fakeSession().summary()), canWrite: true }));
    const { svc } = build({ session: s });
    const v = (await svc.validate(CONN, 'u1')) as PostgresValidation;
    expect(v.canWrite).toBe(true);
    expect(v.writeWarning).toBe(WRITE_ACCESS_WARNING);
  });

  it('marks a source above the limit and says so', async () => {
    const s = fakeSession();
    s.summary = jest.fn(async () => ({ ...(await fakeSession().summary()), bytes: 3 * GB }));
    const { svc } = build({ session: s });
    const v = (await svc.validate(CONN, 'u1')) as PostgresValidation;
    expect(v.tooLarge).toBe(true);
    expect(v.warnings.join(' ')).toMatch(/3\.0 GB.*2\.0 GB/);
  });

  it('names pooled connections, a non-UTF8 encoding, a missing snapshot, filtered tables and a trusted certificate', async () => {
    const s = fakeSession({ snapshot: null, tables: jest.fn(async () => [table('secret', { rlsFiltered: true })]) });
    s.summary = jest.fn(async () => ({ ...(await fakeSession().summary()), encoding: 'LATIN1' }));
    const { svc } = build({ session: s });
    const v = (await svc.validate({ ...CONN, host: 'ep-x-pooler.eu.aws.neon.tech', trustCertificate: true }, 'u1')) as PostgresValidation;
    expect(v.warnings).toHaveLength(5);
    expect(v.tls.verified).toBe(false);
  });

  it('refuses a stranger to the team and bad credentials before dialling', async () => {
    const { svc } = build({ member: false });
    await expect(svc.validate(CONN, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    const ok = build();
    await expect(ok.svc.validate({ ...CONN, host: '/var/run/postgresql' }, 'u1')).rejects.toThrow(/host/);
    expect((ok.svc as any).openSession).not.toHaveBeenCalled();
  });

  it('limits checks per user and distinct servers per team (429)', async () => {
    const { svc, redisClient } = build();
    redisClient.eval.mockImplementationOnce(async () => 11);
    await expect(svc.validate(CONN, 'u1')).rejects.toMatchObject({ status: 429 });
    redisClient.eval.mockImplementationOnce(async () => 1).mockImplementationOnce(async () => 0);
    await expect(svc.validate(CONN, 'u1')).rejects.toThrow(/20 different source servers/);
  });
});

describe('validate without a database (the list to pick from)', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  const NO_DB = { teamId: 't1', host: 'db.example.com', user: 'reader', password: 'pw-123456' };
  const listing = (rows: Array<{ name: unknown; bytes?: unknown }>, more = false) => ({
    version: 'PostgreSQL 16.4', versionNum: 160004, major: 16, rows, more,
  });

  it('answers the databases with their sizes, flagged so the user must choose, and opens no session', async () => {
    const { svc } = build();
    const list = jest.fn(async (..._args: unknown[]) => listing([{ name: 'shop', bytes: '734003200' }, { name: 'analytics', bytes: null }, { name: 'bad\u0000name' }]));
    (svc as any).listDatabases = list;
    const v = await svc.validate(NO_DB, 'u1');
    expect(v).toEqual({
      valid: true, chooseDatabase: true, host: 'db.example.com', user: 'reader', version: 'PostgreSQL 16.4',
      databases: [{ name: 'analytics', sizeBytes: null }, { name: 'shop', sizeBytes: 734003200 }],
      databaseLimit: 200, moreDatabases: false, warnings: [], tls: { verified: true },
    });
    expect((svc as any).openSession).not.toHaveBeenCalled();
    expect(list.mock.calls[0][0]).toMatchObject({ host: 'db.example.com', database: '' });
    expect(JSON.stringify(v)).not.toContain('pw-123456');
  });

  it('a connection string that names no database lists too; one that names it validates as before', async () => {
    const { svc } = build();
    (svc as any).listDatabases = jest.fn(async () => listing([{ name: 'shop', bytes: 1 }]));
    await expect(svc.validate({ teamId: 't1', connectionString: 'postgresql://reader:pw-123456@db.example.com:5432' }, 'u1')).resolves.toMatchObject({ chooseDatabase: true });
    const named = (await svc.validate({ teamId: 't1', connectionString: 'postgresql://reader:pw-123456@db.example.com:5432', database: 'shop' }, 'u1')) as PostgresValidation;
    expect(named).toMatchObject({ database: 'shop', tableCount: 2 });
    expect(named).not.toHaveProperty('chooseDatabase');
  });

  it('says when the list was cut at 200', async () => {
    const { svc } = build();
    const rows = Array.from({ length: 200 }, (_, i) => ({ name: `db${String(i).padStart(3, '0')}`, bytes: i }));
    (svc as any).listDatabases = jest.fn(async () => listing(rows, true));
    const v: any = await svc.validate(NO_DB, 'u1');
    expect(v.databases).toHaveLength(200);
    expect(v.moreDatabases).toBe(true);
    expect(v.warnings.join(' ')).toMatch(/more than 200 databases/);
  });

  it('keeps the version check, the fixed messages and the limits of a validate', async () => {
    const old = build();
    (old.svc as any).listDatabases = jest.fn(async () => ({ ...listing([]), versionNum: 110022, major: 11 }));
    (old.svc as any).assertVersion = PostgresMigrationService.prototype['assertVersion' as keyof PostgresMigrationService];
    (old.svc as any).pgDumps = async () => [{ major: 16, bin: '/x/16' }, { major: 17, bin: '/x/17' }];
    await expect(old.svc.validate(NO_DB, 'u1')).rejects.toThrow('The source runs PostgreSQL 11; this server can copy from PostgreSQL 12 to 17.');

    const refused = build();
    const { SourceError } = await import('../../source');
    (refused.svc as any).listDatabases = jest.fn(async () => {
      throw Object.assign(new SourceError('auth_failed', 'The server refused the user name, password or database name.'), { cause: new Error('password pw-123456 wrong') });
    });
    await expect(refused.svc.validate(NO_DB, 'u1')).rejects.toThrow(/^The server refused the user name, password or database name\.$/);

    const limited = build();
    (limited.svc as any).listDatabases = jest.fn();
    limited.redisClient.eval.mockImplementationOnce(async () => 11);
    await expect(limited.svc.validate(NO_DB, 'u1')).rejects.toMatchObject({ status: 429 });
    expect((limited.svc as any).listDatabases).not.toHaveBeenCalled();
  });

  it('a start without a database is refused before anything is dialled or created', async () => {
    const { svc, projects } = build();
    (svc as any).listDatabases = jest.fn();
    await expect(svc.start({ ...NO_DB, name: 'app' }, 'u1')).rejects.toThrow(/^Choose the database to migrate/);
    await expect(svc.start({ teamId: 't1', connectionString: 'postgresql://reader:pw-123456@db.example.com', name: 'app' }, 'u1')).rejects.toThrow(/^Choose the database to migrate/);
    expect((svc as any).openSession).not.toHaveBeenCalled();
    expect((svc as any).listDatabases).not.toHaveBeenCalled();
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('with MIGRATION_WORKER=off the probe carries the empty database and the worker answers the list; the start check stays strict', async () => {
    const prev = process.env.MIGRATION_WORKER;
    process.env.MIGRATION_WORKER = 'off';
    try {
      const run = jest.fn(async (_kind: string, _input: Record<string, unknown>) => ({ valid: true, chooseDatabase: true, databases: [] }));
      const api = build();
      (api.svc as any).probe = { run };
      await expect(api.svc.validate(NO_DB, 'u1')).resolves.toMatchObject({ chooseDatabase: true });
      expect(run).toHaveBeenCalledWith('postgres-validate', { teamId: 't1', source: expect.any(String) });
      // The whole input is sealed by the probe client (remote-probe.ts); here it is the plain input.
      const input = run.mock.calls[0][1];

      const worker = build();
      (worker.svc as any).listDatabases = jest.fn(async () => listing([{ name: 'shop', bytes: 5 }]));
      await expect(worker.svc.probeValidate(input)).resolves.toMatchObject({ chooseDatabase: true, databases: [{ name: 'shop', sizeBytes: 5 }] });
      await expect(worker.svc.probeStartCheck(input)).rejects.toThrow('Enter the database name.');
    } finally {
      if (prev === undefined) delete process.env.MIGRATION_WORKER;
      else process.env.MIGRATION_WORKER = prev;
    }
  });
});

describe('start', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('creates the project and queues a job with sealed credentials, the pick and the options', async () => {
    const { svc, projects, queue } = build();
    const res = await svc.start({ ...CONN, name: 'app', tables: ['public.orders'], includeIndexes: false }, 'u1');
    expect(res).toEqual({ jobId: '42', project: { id: 'p1', name: 'app', slug: 'app' }, reimport: false });
    expect(projects.create).toHaveBeenCalledWith({ name: 'app', teamId: 't1' }, 'u1', 'POSTGRES');
    const [name, data] = (queue.add.mock.calls[0] as unknown as [string, any]);
    expect(name).toBe('postgres-import');
    expect(data).toMatchObject({ kind: 'postgres', tables: ['public.orders'], includeIndexes: false, includeForeignKeys: true, maxSourceBytes: 2 * GB, sourceLabel: 'reader@db.example.com:5432/shop' });
    expect(JSON.stringify(data)).not.toContain('pw-123456');
    expect(data.source).toMatch(/^enc:|^[A-Za-z0-9+/=:.]+$/);
  });

  it('refuses picked tables above the limit before creating anything', async () => {
    const s = fakeSession({ tables: jest.fn(async () => [table('big', { bytes: 3 * GB })]) });
    const { svc, projects } = build({ session: s });
    await expect(svc.start({ ...CONN, name: 'app' }, 'u1')).rejects.toThrow(/selected tables hold 3\.0 GB; this team can migrate up to 2\.0 GB/);
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('refuses a second migration for the same team (409)', async () => {
    const { svc, projects, redisClient } = build({ lock: null });
    redisClient.get.mockImplementation(async () => 'other-token:7');
    const queueJob = { getState: async () => 'active' };
    (svc as any).queue.getJob = jest.fn(async () => queueJob);
    await expect(svc.start({ ...CONN, name: 'app' }, 'u1')).rejects.toMatchObject({ status: 409, message: MIGRATION_TEAM_BUSY });
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('is refused while a migration of another source holds the team lock (one lock for every source)', async () => {
    const { svc, projects, redisClient } = build({ lock: null });
    // The lock as a running migration of the other source names it: its token and its job on the shared queue.
    redisClient.get.mockImplementation(async () => 'other-source-token:9');
    (svc as any).queue.getJob = jest.fn(async () => ({ getState: async () => 'active' }));
    await expect(svc.start({ ...CONN, name: 'app' }, 'u1')).rejects.toMatchObject({ status: 409, message: MIGRATION_TEAM_BUSY });
    expect((redisClient.set.mock.calls[0] as unknown[])[0]).toBe(migrationTeamLockKey('t1'));
    expect(firestoreTeamLockKey('t1')).toBe(migrationTeamLockKey('t1'));
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('refuses a malformed pick', async () => {
    const { svc } = build();
    await expect(svc.start({ ...CONN, name: 'app', tables: ['other.x'] }, 'u1')).rejects.toThrow(/public schema/);
  });
});

describe('limits', () => {
  it('the env cap defaults to 50 GiB, can be lowered or switched off', () => {
    expect(envSourceCap({})).toBe(DEFAULT_MAX_SOURCE_BYTES);
    expect(envSourceCap({ MIGRATION_POSTGRES_MAX_SOURCE_BYTES: '1000' })).toBe(1000);
    expect(envSourceCap({ MIGRATION_POSTGRES_MAX_SOURCE_BYTES: 'off' })).toBeNull();
    expect(envSourceCap({ MIGRATION_POSTGRES_MAX_SOURCE_BYTES: 'nonsense' })).toBe(DEFAULT_MAX_SOURCE_BYTES);
  });

  it("follows the team's plan as the plans table holds it, capped by the env", async () => {
    expect(await build({ plan: { maxDbSizeBytes: BigInt(2 * GB) } }).svc.maxSourceBytes('t1')).toBe(2 * GB);
    expect(await build({ plan: { maxDbSizeBytes: BigInt(500 * GB) } }).svc.maxSourceBytes('t1')).toBe(DEFAULT_MAX_SOURCE_BYTES);
    expect(await build({ plan: { maxDbSizeBytes: null } }).svc.maxSourceBytes('t1')).toBe(DEFAULT_MAX_SOURCE_BYTES);
    // No subscription: the free plan's row.
    expect(await build({ plan: null }).svc.maxSourceBytes('t1')).toBe(1 * GB);
  });
});

describe('schema helpers', () => {
  it('partitions go with a picked partitioned table', () => {
    const tables = [table('events', { kind: 'p', partitions: ['events_2024', 'events_2025'] }), table('orders')];
    expect([...expandWithPartitions(['events'], tables)]).toEqual(['events', 'events_2024', 'events_2025']);
    expect([...expandWithPartitions(['orders'], tables)]).toEqual(['orders']);
  });

  it.each([
    ['CREATE POLICY p ON public.t TO app_user USING (true);', true],
    ['CREATE POLICY p ON public.t FOR SELECT TO authenticated, public USING (true);', true],
    ['CREATE POLICY p ON public.t TO PUBLIC USING (true);', false],
    ['CREATE POLICY p ON public.t USING (owner = current_user);', false],
    ["CREATE POLICY p ON public.t USING (note <> 'GO TO admin');", false],
    ['CREATE POLICY "my policy" ON public."T" AS RESTRICTIVE FOR UPDATE TO "Admins" USING (true);', true],
    ['CREATE FUNCTION public.f() RETURNS int LANGUAGE c AS \'$libdir/x\', \'f\';', true],
    ['CREATE FUNCTION public.f() RETURNS int\n    LANGUAGE plpython3u\n    AS $$ return 1 $$;', true],
    ['CREATE FUNCTION public.f() RETURNS int\n    LANGUAGE sql\n    AS $$ select 1 $$;', false],
    ['CREATE FUNCTION public.f() RETURNS trigger\n    LANGUAGE plpgsql\n    AS $$ begin return new; end $$;', false],
    ['CREATE TABLE public.t (id int);', false],
  ])('%s left out: %s', (sql, out) => {
    expect(isLeftOutStatement(sql)).toBe(out);
  });
});

describe('DTOs', () => {
  it('accept a valid request', async () => {
    const dto = plainToInstance(StartPostgresDto, { ...CONN, port: 5432, name: 'app', tables: ['public.a'], trustCertificate: true });
    expect(await validateDto(dto)).toEqual([]);
  });

  it.each([
    [{ ...CONN, port: 70000 }, 'port'],
    [{ ...CONN, port: '5432' }, 'port'],
    [{ ...CONN, teamId: '' }, 'teamId'],
    [{ ...CONN, trustCertificate: 'yes' }, 'trustCertificate'],
    [{ ...CONN, connectionString: 'x'.repeat(3000) }, 'connectionString'],
    [{ ...CONN, caCertificate: 'x'.repeat(17 * 1024) }, 'caCertificate'],
  ])('refuse %p', async (body, field) => {
    const errors = await validateDto(plainToInstance(ValidatePostgresDto, body));
    expect(errors.map((e) => e.property)).toContain(field);
  });

  it('refuse a pick that is not a list of strings, and a short name', async () => {
    const errors = await validateDto(plainToInstance(StartPostgresDto, { ...CONN, name: 'a', tables: [1, 2] }));
    expect(errors.map((e) => e.property).sort()).toEqual(['name', 'tables']);
  });
});

describe('GET /projects/migrate/sources', () => {
  afterEach(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('lists postgres only while its switch is on', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { FirestoreMigrationController } = require('../firestore/firestore-migration.controller');
    const { svc } = build();
    const other = { sources: jest.fn(async () => ({ firestore: false })) };
    const controller = new FirestoreMigrationController(other, svc);
    expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false });
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' }));
    expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: true });
    expect(other.sources).toHaveBeenCalledWith('u1', 't1');
  });
});

describe('source versions', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  const IMAGE = [
    { major: 16, bin: 'pg_dump' },
    { major: 17, bin: '/usr/libexec/postgresql17/pg_dump' },
  ];

  function withSource(major: number, versionNum = major * 10000 + 2, platform: string | null = '160004') {
    const s = fakeSession();
    s.summary = jest.fn(async () => ({ ...(await fakeSession().summary()), major, versionNum, version: `PostgreSQL ${major}.2` }));
    const built = build({ session: s });
    delete (built.svc as any).assertVersion; // the real check
    (built.svc as any).pgDumps = async () => IMAGE;
    (built.prisma as any).$queryRaw = jest.fn(async () => {
      if (platform === null) throw new Error('no platform database');
      return [{ v: platform }];
    });
    return built;
  }

  it('reads each source with the oldest client at least as new as it', async () => {
    const { svc } = withSource(16);
    await expect((svc as any).assertVersion(12, 120005)).resolves.toEqual(IMAGE[0]);
    await expect((svc as any).assertVersion(16, 160004)).resolves.toEqual(IMAGE[0]);
    await expect((svc as any).assertVersion(17, 170002)).resolves.toEqual(IMAGE[1]);
  });

  it('accepts a source newer than the platform and says in plain words what may not copy', async () => {
    const v = (await withSource(17).svc.validate(CONN, 'u1')) as PostgresValidation;
    expect(v.version).toBe('PostgreSQL 17.2');
    expect(v.warnings[0]).toBe(
      'The source runs PostgreSQL 17, which is newer than the PostgreSQL 16 of your new project. Tables and data copy as usual, ' +
        'but an object that uses a feature added after PostgreSQL 16 may not copy; each one that does not is listed by name under Not migrated.',
    );
    // Same version, or the platform version unknown: no warning.
    expect(((await withSource(16).svc.validate(CONN, 'u1')) as PostgresValidation).warnings).toEqual([]);
    expect(((await withSource(17, 170002, null).svc.validate(CONN, 'u1')) as PostgresValidation).warnings).toEqual([]);
  });

  it('refuses only a source outside the range the installed clients read, and names the range', async () => {
    await expect(withSource(18).svc.validate(CONN, 'u1')).rejects.toThrow('The source runs PostgreSQL 18; this server can copy from PostgreSQL 12 to 17.');
    await expect(withSource(11, 110022).svc.validate(CONN, 'u1')).rejects.toThrow('The source runs PostgreSQL 11; this server can copy from PostgreSQL 12 to 17.');
    const none = withSource(16);
    (none.svc as any).pgDumps = async () => [];
    await expect(none.svc.validate(CONN, 'u1')).rejects.toThrow('The schema copy is not available on this server right now.');
  });

  it('starts nothing for a source no client can read', async () => {
    const { svc, projects } = withSource(18);
    await expect(svc.start({ ...CONN, name: 'app' }, 'u1')).rejects.toThrow(/PostgreSQL 12 to 17/);
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('messages and versions', () => {
    expect(unsupportedVersionMessage(18, IMAGE)).toBe('The source runs PostgreSQL 18; this server can copy from PostgreSQL 12 to 17.');
    expect(unsupportedVersionMessage(NaN, IMAGE)).toBe('The source runs a PostgreSQL version this server does not know; this server can copy from PostgreSQL 12 to 17.');
    expect(newerSourceWarning(16, 16)).toBeNull();
    expect(newerSourceWarning(15, 16)).toBeNull();
    expect(newerSourceWarning(17, null)).toBeNull();
    expect(majorOf('170002')).toBe(17);
    expect(majorOf(160004)).toBe(16);
    expect(majorOf('nonsense')).toBeNull();
    expect(majorOf(undefined)).toBeNull();
  });
});

describe('schema statements the project refuses', () => {
  it.each([
    ['CREATE FUNCTION public.uses_json_table() RETURNS int\n    LANGUAGE sql\n    AS $$ select 1 $$;', { kind: 'function', name: 'uses_json_table' }],
    ['CREATE OR REPLACE VIEW public."Order Totals" AS SELECT 1;', { kind: 'view', name: 'Order Totals' }],
    ['CREATE MATERIALIZED VIEW public.mv AS SELECT 1 WITH NO DATA;', { kind: 'materialized view', name: 'mv' }],
    ['CREATE UNIQUE INDEX orders_ref ON public.orders USING btree (ref) NULLS NOT DISTINCT;', { kind: 'index', name: 'orders_ref' }],
    ['ALTER TABLE ONLY public.orders\n    ADD CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES public.customers(id);', { kind: 'constraint', name: 'orders.orders_customer_fk' }],
    ['ALTER TABLE public.orders ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME public.orders_id_seq);', { kind: 'table change', name: 'orders' }],
    ['CREATE TYPE public.mood AS ENUM (\'sad\');', { kind: 'type', name: 'mood' }],
    ['CREATE TRIGGER orders_touch BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION public.touch();', { kind: 'trigger', name: 'orders_touch' }],
    ["COMMENT ON COLUMN public.orders.note IS 'x';", { kind: 'comment' }],
    ['SELECT pg_catalog.set_config(\'x\', \'y\', false);', { kind: 'schema statement' }],
  ])('%s', (sql, expected) => {
    expect(statementObject(sql)).toEqual(expected);
  });

  it('records each one under Not migrated by kind and name, the first 50 by name and the rest counted', () => {
    const progress = { notMigrated: [] } as unknown as ImportProgress;
    const refused = failedStatementRecorder(progress);
    refused('CREATE FUNCTION public.f1() RETURNS int LANGUAGE sql AS $$ select 1 $$;');
    expect(progress.notMigrated).toEqual([{ kind: 'function', name: 'f1', count: 1, reason: REFUSED_BY_PROJECT }]);
    for (let i = 2; i <= FAILED_STATEMENTS_NAMED + 5; i++) refused(`CREATE VIEW public.v${i} AS SELECT 1;`);
    const named = progress.notMigrated!.filter((e) => e.name);
    expect(named).toHaveLength(FAILED_STATEMENTS_NAMED);
    expect(progress.notMigrated!.find((e) => !e.name)).toMatchObject({ kind: 'schema statement', count: 5 });
    // Never the server's text.
    expect(JSON.stringify(progress.notMigrated)).not.toMatch(/ERROR|syntax|does not exist/i);
  });
});
