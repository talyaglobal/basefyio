jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 9).toString('base64');

import 'reflect-metadata';
import { Logger, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate as validateDto } from 'class-validator';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { MIGRATION_TEAM_BUSY, migrationTeamLockKey } from '../../job/team-lock';
import { SourceError } from '../../source';
import { DEFAULT_MAX_SOURCE_BYTES, envSourceCap, parseRestTableSelection, startCheckTables, type RestTableInfo } from '../rest-collections/rest-migration.service';
import { AppwriteEnabledGuard } from './appwrite-enabled.guard';
import { StartAppwriteDto, ValidateAppwriteDto } from './appwrite-migration.dto';
import { AppwriteMigrationService, WRITE_ACCESS_WARNING } from './appwrite-migration.service';
import { appwriteTeamLockKey, APPWRITE_JOB_NAME } from './appwrite-run-keys';
import { deserializeAppwriteCredentials, appwriteCredentialsFromInput } from './appwrite-credentials';
import { decryptRequired } from '../../../../common/crypto/field-crypto';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

const GB = 1024 * 1024 * 1024;
const ON = { MIGRATION_SOURCE_APPWRITE: 'on' };
const PASSWORD = 'standard_s3cretkey0123456789';

function table(name: string, over: Partial<RestTableInfo> = {}): RestTableInfo {
  return { schema: 'public', name, rows: 10, bytes: 1000, indexes: 1, primaryKey: true, uniques: 0, references: [], source: name, ...over };
}

function fakeSession(over: Record<string, unknown> = {}) {
  return {
    summary: jest.fn(async () => ({ version: 'Appwrite 1.6.1', database: 'main', bytes: 5000, counts: { units: 2, rows: 20 }, canWrite: true })),
    tables: jest.fn(async () => [table('posts', { references: ['public.authors'] }), table('authors', { bytes: 4000 })]),
    notMigrated: jest.fn(async () => [{ kind: 'feature', count: 1, reason: 'Users (Auth), teams, storage buckets and files, functions, messaging and sites are not migrated.' }]),
    warnings: jest.fn(() => [] as string[]),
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
  const svc = new AppwriteMigrationService(projects as any, prisma as any, { append: jest.fn() } as any, queue as any, { getClient: () => redisClient } as any);
  (svc as any).openSession = jest.fn(async () => session);
  return { svc, projects, queue, redisClient, prisma, session };
}

const CONN = { teamId: 't1', endpoint: 'https://appwrite.example.com/v1', projectId: 'shop-project', apiKey: PASSWORD };

describe('switch MIGRATION_SOURCE_APPWRITE', () => {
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
    const guard = new AppwriteEnabledGuard(svc);
    const ctx: any = { switchToHttp: () => ({ getRequest: () => ({ method: 'POST', originalUrl: '/projects/migrate/appwrite/validate?x=1', body: 'garbage', user: { sub: 'u1' } }) }) };
    await expect(guard.canActivate(ctx)).rejects.toThrow('Cannot POST /projects/migrate/appwrite/validate');
    setMigrationFeatureGate(new EnvMigrationFeatureGate(ON));
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('another source switched on does not switch Appwrite on, and production without the worker holds it off', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on', MIGRATION_SOURCE_MSSQL: 'on' }));
    expect(await build().svc.enabled('t1', 'u1')).toBe(false);
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ ...ON, NODE_ENV: 'production' }));
    expect(await build().svc.enabled('t1', 'u1')).toBe(false);
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ ...ON, NODE_ENV: 'production', MIGRATION_WORKER: 'off' }));
    expect(await build().svc.enabled('t1', 'u1')).toBe(true);
  });

  it('a queued job does not run once the switch is off', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    const { svc } = build();
    const job: any = { id: '1', data: { teamId: 't1', userId: 'u1', projectId: 'p1' }, updateProgress: jest.fn(), updateData: jest.fn(), getState: async () => 'active' };
    await expect(svc.process(job, () => false)).rejects.toThrow(/Appwrite migrations are switched off/);
    expect(job.updateData).toHaveBeenCalledWith(expect.objectContaining({ source: '', dbPassword: '' }));
  });
});

describe('validate', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate(ON)));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('returns the version, counts, the collections, what will not be migrated, and the key-scope warning', async () => {
    const { svc, session } = build();
    const v = await svc.validate(CONN, 'u1');
    expect(v).toMatchObject({
      valid: true, host: 'appwrite.example.com', database: 'main', user: 'shop-project', version: 'Appwrite 1.6.1',
      sizeBytes: 5000, maxSourceBytes: 2 * GB, tooLarge: false, tableCount: 2, estimatedRows: 20, canWrite: true,
      writeWarning: WRITE_ACCESS_WARNING, tls: { verified: true }, warnings: [],
    });
    expect(v.tables.map((t) => [t.name, t.source, t.references])).toEqual([['posts', 'posts', ['public.authors']], ['authors', 'authors', []]]);
    expect(v.notMigrated[0].kind).toBe('feature');
    expect(JSON.stringify(v)).not.toContain(PASSWORD);
    expect(session.close).toHaveBeenCalled();
    expect(WRITE_ACCESS_WARNING).toMatch(/only sends GET requests/);
  });

  it('no database ID: every database is still copied, and the answer lists them so one can be picked instead', async () => {
    const s = fakeSession({
      listedDatabases: jest.fn(() => [
        { name: 'shop', label: 'Shop', bytes: null },
        { name: 'blog', label: 'blog', bytes: null },
        { name: 'bad\nid', label: 'x', bytes: null },
      ]),
    });
    const v = await build({ session: s }).svc.validate(CONN, 'u1');
    expect(v).toMatchObject({
      valid: true,
      tableCount: 2,
      databases: [
        { name: 'blog', sizeBytes: null },
        { name: 'shop', sizeBytes: null, label: 'Shop' },
      ],
      databaseLimit: 200,
      moreDatabases: false,
    });
    // Not a "choose first" answer: an empty database ID is the valid "all databases" choice.
    expect(v).not.toHaveProperty('chooseDatabase');
    // With a database ID the session lists nothing and the answer has no list.
    const one = await build({ session: fakeSession({ listedDatabases: jest.fn(() => null) }) }).svc.validate({ ...CONN, databaseId: 'shop' } as any, 'u1');
    expect(one).not.toHaveProperty('databases');
  });

  it('marks a source above the limit and a trusted certificate', async () => {
    const s = fakeSession();
    s.summary = jest.fn(async () => ({ ...(await fakeSession().summary()), bytes: 3 * GB }));
    const v = await build({ session: s }).svc.validate({ ...CONN, trustCertificate: true } as any, 'u1');
    expect(v.tooLarge).toBe(true);
    expect(v.tls.verified).toBe(false);
    expect(v.warnings.join(' ')).toMatch(/not verified/);
    expect(v.warnings.join(' ')).toMatch(/3\.0 GB.*2\.0 GB/);
  });

  it('refuses a stranger to the team and bad input before dialling', async () => {
    const { svc } = build({ member: false });
    await expect(svc.validate(CONN, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    const ok = build();
    await expect(ok.svc.validate({ ...CONN, endpoint: 'http://appwrite.example.com/v1' } as any, 'u1')).rejects.toMatchObject({ status: 400 });
    await expect(ok.svc.validate({ ...CONN, projectId: '' } as any, 'u1')).rejects.toMatchObject({ status: 400 });
    await expect(ok.svc.validate({ ...CONN, apiKey: 'has spaces' } as any, 'u1')).rejects.toMatchObject({ status: 400 });
    await expect(ok.svc.validate({ ...CONN, databaseId: '../x' } as any, 'u1')).rejects.toMatchObject({ status: 400 });
    expect((ok.svc as any).openSession).not.toHaveBeenCalled();
  });

  it('a source error reads as its fixed message, never the server text', async () => {
    const { svc } = build();
    (svc as any).openSession = jest.fn(async () => {
      throw Object.assign(new Error(`connect failed for ${PASSWORD}`), { code: 'ECONNREFUSED' });
    });
    (AppwriteMigrationService as any).CONNECT_FAILURE_MS = 10;
    const err = await svc.validate(CONN, 'u1').catch((e) => e);
    expect(err.getStatus()).toBe(400);
    expect(err.message).not.toContain(PASSWORD);
    (svc as any).openSession = jest.fn(async () => {
      throw new SourceError('auth_failed', 'Appwrite refused the API key for this project.');
    });
    expect((await svc.validate(CONN, 'u1').catch((e) => e)).message).toMatch(/refused the API key/);
  });

  it('limits checks per user and distinct servers per team (429)', async () => {
    const { svc, redisClient } = build();
    redisClient.eval.mockImplementationOnce(async () => 11);
    await expect(svc.validate(CONN, 'u1')).rejects.toMatchObject({ status: 429 });
    redisClient.eval.mockImplementationOnce(async () => 1).mockImplementationOnce(async () => 0);
    await expect(svc.validate(CONN, 'u1')).rejects.toThrow(/20 different source servers/);
    expect((redisClient.eval.mock.calls[2] as unknown[])[2]).toBe('rl:appwrite-targets:team:t1');
    expect((redisClient.eval.mock.calls[2] as unknown[])[3]).toBe('appwrite.example.com:443');
  });

  it('one check per team at a time, and fails closed without Redis', async () => {
    const { svc } = build();
    let release!: () => void;
    (svc as any).openSession = jest.fn(() => new Promise((r) => (release = () => r(fakeSession()))));
    const first = svc.validate(CONN, 'u1');
    await new Promise((r) => setImmediate(r));
    await expect(svc.validate(CONN, 'u2')).rejects.toMatchObject({ status: 429 });
    release();
    await first;
    const noRedis = build();
    (noRedis.svc as any).redis = undefined;
    await expect(noRedis.svc.validate(CONN, 'u1')).rejects.toMatchObject({ status: 503 });
    expect((noRedis.svc as any).openSession).not.toHaveBeenCalled();
  });
});

describe('start', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate(ON)));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('creates the project and queues a job with sealed credentials, the pick and the options', async () => {
    const { svc, projects, queue } = build();
    const res = await svc.start({ ...CONN, name: 'app', tables: ['public.posts'], includeIndexes: false } as any, 'u1');
    expect(res).toEqual({ jobId: '42', project: { id: 'p1', name: 'app', slug: 'app' }, reimport: false });
    expect(projects.create).toHaveBeenCalledWith({ name: 'app', teamId: 't1' }, 'u1', 'APPWRITE');
    const [name, data] = queue.add.mock.calls[0] as unknown as [string, any];
    expect(name).toBe(APPWRITE_JOB_NAME);
    expect(data).toMatchObject({
      kind: 'appwrite', tables: ['public.posts'], includeIndexes: false, includeForeignKeys: true, maxSourceBytes: 2 * GB,
      sourceLabel: 'shop-project@appwrite.example.com',
    });
    expect(JSON.stringify(data)).not.toContain(PASSWORD);
    expect(deserializeAppwriteCredentials(decryptRequired(data.source))).toEqual(appwriteCredentialsFromInput(CONN));
  });

  it('refuses picked collections above the limit, or none left, before creating anything', async () => {
    const s = fakeSession({ tables: jest.fn(async () => [table('big', { bytes: 3 * GB })]) });
    const big = build({ session: s });
    await expect(big.svc.start({ ...CONN, name: 'app' } as any, 'u1')).rejects.toThrow(/selected collections hold about 3\.0 GB; this team can migrate up to 2\.0 GB/);
    expect(big.projects.create).not.toHaveBeenCalled();
    const gone = build();
    await expect(gone.svc.start({ ...CONN, name: 'app', tables: ['public.gone'] } as any, 'u1')).rejects.toThrow(/None of the selected collections/);
    expect(gone.projects.create).not.toHaveBeenCalled();
  });

  it('is refused while a migration of any source holds the team lock (one lock for every source)', async () => {
    const { svc, projects, redisClient } = build({ lock: null });
    redisClient.get.mockImplementation(async () => 'other-source-token:9');
    (svc as any).queue.getJob = jest.fn(async () => ({ getState: async () => 'active' }));
    await expect(svc.start({ ...CONN, name: 'app' } as any, 'u1')).rejects.toMatchObject({ status: 409, message: MIGRATION_TEAM_BUSY });
    expect((redisClient.set.mock.calls[0] as unknown[])[0]).toBe(migrationTeamLockKey('t1'));
    expect(appwriteTeamLockKey('t1')).toBe(migrationTeamLockKey('t1'));
    expect(projects.create).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  it('the env cap defaults to 50 GiB, can be lowered or switched off, per source', () => {
    const name = 'MIGRATION_APPWRITE_MAX_SOURCE_BYTES';
    expect(envSourceCap(name, {})).toBe(DEFAULT_MAX_SOURCE_BYTES);
    expect(envSourceCap(name, { [name]: '1000' })).toBe(1000);
    expect(envSourceCap(name, { [name]: 'off' })).toBeNull();
    expect(envSourceCap(name, { MIGRATION_MSSQL_MAX_SOURCE_BYTES: '1000' })).toBe(DEFAULT_MAX_SOURCE_BYTES);
  });

  it('picks: public.<name>, nothing else; a start-check answer is names and sizes only', () => {
    expect(parseRestTableSelection(undefined)).toBeNull();
    expect([...parseRestTableSelection(['public.posts', 'public.users'])!]).toEqual(['posts', 'users']);
    expect(() => parseRestTableSelection([])).toThrow(/at least one/);
    expect(() => parseRestTableSelection(['posts'])).toThrow(/public\.table/);
    expect(() => parseRestTableSelection(['public.a\u0000b'])).toThrow(/public\.table/);
    expect(startCheckTables([{ name: 'a', bytes: 5, extra: 'x' }, { name: 'b', bytes: 'big' }, { nope: 1 }, null])).toEqual([
      { name: 'a', bytes: 5 },
      { name: 'b', bytes: null },
    ]);
    expect(() => startCheckTables('nope')).toThrow();
  });
});

describe('DTOs', () => {
  it('accept a valid request', async () => {
    expect(await validateDto(plainToInstance(StartAppwriteDto, { ...CONN, name: 'app', tables: ['public.a'], trustCertificate: true }))).toEqual([]);
    expect(await validateDto(plainToInstance(ValidateAppwriteDto, { ...CONN, databaseId: 'main' }))).toEqual([]);
  });

  it.each([
    [{ ...CONN, endpoint: '' }, 'endpoint'],
    [{ ...CONN, endpoint: 'x'.repeat(600) }, 'endpoint'],
    [{ ...CONN, projectId: '' }, 'projectId'],
    [{ ...CONN, projectId: 'x'.repeat(37) }, 'projectId'],
    [{ ...CONN, apiKey: undefined }, 'apiKey'],
    [{ ...CONN, apiKey: 'x'.repeat(5000) }, 'apiKey'],
    [{ ...CONN, databaseId: 'x'.repeat(37) }, 'databaseId'],
    [{ ...CONN, teamId: '' }, 'teamId'],
    [{ ...CONN, trustCertificate: 'yes' }, 'trustCertificate'],
    [{ ...CONN, caCertificate: 'x'.repeat(17 * 1024) }, 'caCertificate'],
  ])('refuses a bad field (case %#)', async (body, field) => {
    const errors = await validateDto(plainToInstance(ValidateAppwriteDto, body));
    expect(errors.map((e) => e.property)).toContain(field);
  });
});

describe('GET /projects/migrate/sources', () => {
  afterEach(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('lists appwrite only while its switch is on', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { FirestoreMigrationController } = require('../firestore/firestore-migration.controller');
    const { svc } = build();
    const other = { sources: jest.fn(async () => ({ firestore: false })) };
    const controller = new FirestoreMigrationController(other, undefined, undefined, undefined, undefined, undefined, undefined, svc);
    expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false });
    setMigrationFeatureGate(new EnvMigrationFeatureGate(ON));
    expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false, appwrite: true });
  });
});
