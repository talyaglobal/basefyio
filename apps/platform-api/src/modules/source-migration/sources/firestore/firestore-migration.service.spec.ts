// ProjectsService pulls in an ESM-only Keycloak client; only its identity matters here.
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { BadRequestException, HttpException, NotFoundException, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { isEncrypted } from '../../../../common/crypto/field-crypto';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { FIRESTORE_JOB_NAME, FirestoreMigrationService, type FirestoreJobData } from './firestore-migration.service';
import { StartFirestoreDto, ValidateFirestoreDto } from './firestore-migration.dto';
import { MigrationCancelledError } from './firestore-client';
import { fv, startFakeFirestore, testServiceAccount, transportTo, type FakeFirestore } from './fake-firestore.testing-spec';
import { memoryPool, type MemoryPool } from './memory-target.testing-spec';
import { ImportProcessor } from '../../../queue/import.processor';
import {
  EXTEND_IF_OWNER,
  FIRESTORE_TEAM_LOCK_SETUP_TTL_S,
  FIRESTORE_TEAM_LOCK_TTL_S,
  RELEASE_IF_OWNER,
  REPLACE_IF_EQUAL,
  firestoreCancelKey,
  firestoreTeamLockKey,
} from './firestore-run-keys';
import { FirestoreEnabledGuard } from './firestore-enabled.guard';
import { MIGRATION_TEAM_BUSY, migrationTeamLockKey } from '../../job/team-lock';
import { postgresTeamLockKey } from '../postgres/postgres-run-keys';

const P = 'demo-project-1';
const SA = testServiceAccount(P);
const KEY_FILE = JSON.stringify(SA.json);

const DOCS: Record<string, any> = {
  'users/u1': { fields: { name: fv.s('Batuhan'), company: fv.s('technoplatz'), big: fv.i('90071992547409930') }, createTime: '2023-01-01T00:00:00Z' },
  'users/u2': { fields: { name: fv.s('Ada'), company: fv.s('technoplatz'), odd: { futureValue: 1 } } },
  'users/u3': { fields: { name: fv.s('Huge'), blob: fv.s('x'.repeat(1024 * 1024 + 1)) } },
  'users/u1/posts/p1': { fields: { title: fv.s('Hello') } },
  'users/u2/posts/p2': { fields: { title: fv.s('World') } },
  'orders/o1': { fields: { total: fv.d(9.5) } },
};

function enableFirestore(on: boolean) {
  setMigrationFeatureGate(new EnvMigrationFeatureGate(on ? { MIGRATION_SOURCE_FIRESTORE: 'on' } : {}));
}

interface Built {
  svc: FirestoreMigrationService;
  pool: MemoryPool;
  projects: { create: jest.Mock; getProjectForSupabaseImport: jest.Mock };
  queue: { add: jest.Mock; getJobs: jest.Mock; getJob: jest.Mock };
  activity: { append: jest.Mock };
  realtime: { setBinding: jest.Mock };
  prisma: any;
  redisHits: Map<string, number>;
  /** Plain keys (locks, cancel flags). */
  store: Map<string, string>;
  /** TTL (seconds) last set per key. */
  ttls: Map<string, number>;
}

/** A Redis with the commands the service uses: the rate-limit script, SET NX EX, GET, and the lock scripts. */
function fakeRedis(redisHits: Map<string, number>, store: Map<string, string>, ttls = new Map<string, number>()) {
  return {
    getClient: () => ({
      eval: async (script: string, _n: number, key: string, ...args: Array<string | number>) => {
        if (script === EXTEND_IF_OWNER) {
          if (store.get(key)?.startsWith(String(args[0]))) {
            ttls.set(key, Number(args[1]));
            return 1;
          }
          return 0;
        }
        if (script === RELEASE_IF_OWNER) {
          const v = store.get(key);
          if (v !== undefined && v.startsWith(String(args[0]))) {
            store.delete(key);
            return 1;
          }
          return 0;
        }
        if (script === REPLACE_IF_EQUAL) {
          if (store.get(key) === String(args[0])) {
            store.set(key, String(args[1]));
            ttls.set(key, Number(args[2]));
            return 1;
          }
          return 0;
        }
        const n = (redisHits.get(key) ?? 0) + 1;
        redisHits.set(key, n);
        return n;
      },
      get: async (key: string) => store.get(key) ?? null,
      set: async (key: string, value: string, ...opts: Array<string | number>) => {
        if (opts.includes('NX') && store.has(key)) return null;
        store.set(key, value);
        const ex = opts.indexOf('EX');
        if (ex >= 0) ttls.set(key, Number(opts[ex + 1]));
        return 'OK';
      },
    }),
  };
}

function build(fake: FakeFirestore, opts: { redis?: boolean; member?: boolean } = {}): Built {
  const pool = memoryPool();
  const project = { id: 'proj-1', name: 'my-app', slug: 'my-app', teamId: 't1', dbHost: '127.0.0.1', dbPort: 5432, dbUser: 'u', dbPassword: 'db-secret-password', dbName: 'db' };
  const projects = { create: jest.fn(async () => project), getProjectForSupabaseImport: jest.fn(async () => project) };
  const queue = { add: jest.fn(async () => ({ id: '42' })), getJobs: jest.fn(async () => []), getJob: jest.fn(async () => null as any) };
  const activity = { append: jest.fn(async () => undefined) };
  const realtime = { setBinding: jest.fn(async () => undefined) };
  const prisma = {
    teamMember: {
      findUnique: jest.fn(async () => (opts.member === false ? null : { teamId: 't1' })),
      findMany: jest.fn(async () => [{ teamId: 't1' }, { teamId: 't2' }]),
    },
    project: { update: jest.fn(async () => undefined) },
  };
  const redisHits = new Map<string, number>();
  const store = new Map<string, string>();
  const ttls = new Map<string, number>();
  const redis = fakeRedis(redisHits, store, ttls);
  const svc = new FirestoreMigrationService(
    projects as any,
    prisma as any,
    activity as any,
    realtime as any,
    queue as any,
    opts.redis === false ? undefined : (redis as any),
    transportTo(fake).fetch,
  );
  (svc as any).targetPool = () => pool;
  (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { svc, pool, projects, queue, activity, realtime, prisma, redisHits, store, ttls };
}

function fakeJob(data: FirestoreJobData) {
  const progress: any[] = [];
  const job: any = {
    id: '42',
    name: FIRESTORE_JOB_NAME,
    data,
    updateProgress: jest.fn(async (p: any) => void progress.push(JSON.parse(JSON.stringify(p)))),
    updateData: jest.fn(async (d: any) => {
      job.data = d;
    }),
  };
  return { job, progress };
}

describe('Firestore migration API and run', () => {
  let fake: FakeFirestore;
  beforeAll(async () => {
    fake = await startFakeFirestore({ docs: DOCS, publicKeyPem: SA.publicKeyPem });
  });
  afterAll(async () => {
    await fake.close();
    enableFirestore(false);
  });
  beforeEach(() => enableFirestore(true));

  describe('feature switch', () => {
    it('is off by default: sources says so and both routes answer 404', async () => {
      setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
      const { svc, projects, queue } = build(fake);
      expect(await svc.sources('user-1', 't1')).toEqual({ firestore: false });
      await expect(svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-1')).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'x1', proposal: {} }, 'user-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(projects.create).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('is on with MIGRATION_SOURCE_FIRESTORE=on', async () => {
      expect(await build(fake).svc.sources('user-1', 't1')).toEqual({ firestore: true });
    });

    it('answers only for teams the user belongs to', async () => {
      await expect(build(fake, { member: false }).svc.sources('user-1', 't9')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('validate', () => {
    it('returns the collection tree and a serializable proposal', async () => {
      const { svc } = build(fake);
      const out = await svc.validate({ serviceAccount: KEY_FILE, teamId: 't1', sampleSize: 10 }, 'user-1');
      expect(out.sourceProjectId).toBe(P);
      expect(out.collections.map((c) => [c.unit, c.kind])).toEqual([
        ['orders', 'collection'],
        ['users', 'collection'],
        ['users/{}/posts', 'subcollection'],
      ]);
      expect(out.proposal.units.map((u) => u.target)).toEqual(['orders', 'users', 'users_posts']);
      expect(JSON.stringify(out)).not.toContain('PRIVATE KEY');
    });

    it('limits checks to 5 per user and 10 per team every 10 minutes, as SEC-48 does', async () => {
      const { svc, redisHits } = build(fake);
      for (let i = 0; i < 5; i++) await svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-a');
      const err = await svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-a').catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(429);
      expect(redisHits.get('rl:firestore-validate:user:user-a')).toBe(6);

      // The team counter: other users of the same team share it.
      const b = build(fake);
      b.redisHits.set('rl:firestore-validate:team:t2', 10);
      const teamErr = await b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-b').catch((e) => e);
      expect(teamErr.getStatus()).toBe(429);
    });

    it('fails closed without Redis', async () => {
      await expect(build(fake, { redis: false }).svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('says only "could not connect with these credentials" when Google refuses, whatever the reason', async () => {
      const other = testServiceAccount(P); // signed with a key the fake does not know
      const { svc } = build(fake);
      const err = await svc.validate({ serviceAccount: JSON.stringify(other.json), teamId: 't1' }, 'user-c').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse().message).toBe('could not connect with these credentials');

      const down = await startFakeFirestore({ docs: DOCS, publicKeyPem: SA.publicKeyPem, failAlways: 403 });
      const err2 = await build(down).svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-d').catch((e) => e);
      await down.close();
      expect(err2.getResponse().message).toBe('could not connect with these credentials');
    });

    it('names a malformed key file without echoing it', async () => {
      const err = await build(fake).svc.validate({ serviceAccount: '{"type":"service_account","project_id":"x"}', teamId: 't1' }, 'user-e').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse().message).toBe('The key file has no valid project_id.');
    });
  });

  describe('request bodies', () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
    it('refuses a missing key, a huge key and an out-of-range sample size', async () => {
      const check = (body: unknown, cls: any) => pipe.transform(body, { type: 'body', metatype: cls });
      await expect(check({ teamId: 't1' }, ValidateFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: 'x'.repeat(16 * 1024 + 1) }, ValidateFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', sampleSize: 1000 }, ValidateFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', name: 'a', proposal: {} }, StartFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', name: 'app', proposal: {}, existingProjectId: 'nope' }, StartFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', name: 'app', proposal: {} }, StartFirestoreDto)).resolves.toBeDefined();
    });
  });

  describe('start', () => {
    const proposal = (units: any[]) => ({ version: 1, source: 'firestore', target: 'NOSQL', units, createdAt: new Date().toISOString() });

    it('creates the project and queues a job with only sealed credentials and the checked selection', async () => {
      const { svc, projects, queue, store } = build(fake);
      const out = await svc.start(
        {
          serviceAccount: KEY_FILE,
          teamId: 't1',
          name: 'my-app',
          proposal: proposal([
            { source: 'users', as: 'collection', target: 'users', fields: [{ path: 'x', types: ['string'], presence: 1 }] },
            { source: 'orders', target: 'orders', skip: true },
            { source: 'users/{}/posts', target: 'users_posts' },
          ]),
        },
        'user-1',
      );
      expect(out).toEqual({ jobId: '42', project: { id: 'proj-1', name: 'my-app', slug: 'my-app' }, reimport: false });
      expect(projects.create).toHaveBeenCalledWith({ name: 'my-app', teamId: 't1' }, 'user-1', 'FIRESTORE');
      const [name, data] = queue.add.mock.calls[0] as unknown as [string, FirestoreJobData];
      expect(name).toBe(FIRESTORE_JOB_NAME);
      expect(isEncrypted(data.serviceAccount)).toBe(true);
      expect(isEncrypted(data.dbPassword)).toBe(true);
      expect(JSON.stringify(data)).not.toMatch(/PRIVATE KEY|db-secret-password|evil|169\.254/);
      expect(data.proposal).toEqual({
        version: 1,
        source: 'firestore',
        units: [
          { source: 'users', target: 'users' },
          { source: 'users/{}/posts', target: 'users_posts' },
        ],
        skipped: ['orders'],
        gaps: [],
        createdAt: expect.any(String),
      });
      // The team lock is held, and names the queued job.
      expect(data.lockToken).toMatch(/^[0-9a-f-]{36}$/);
      expect(store.get(firestoreTeamLockKey('t1'))).toBe(`${data.lockToken}:42`);
    });

    it('refuses a tampered proposal before creating anything', async () => {
      const { svc, projects } = build(fake);
      for (const units of [
        [{ source: '../../etc', target: 'x' }],
        [{ source: 'users', target: 'bad name' }],
        [{ source: 'users', target: 'a' }, { source: 'orders', target: 'A' }],
        [{ source: 'users', target: 'users', skip: true }],
        [{ source: 'users', target: 'users', as: 'table' }],
      ]) {
        await expect(svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: proposal(units) }, 'user-1')).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(projects.create).not.toHaveBeenCalled();
    });

    const one = () => proposal([{ source: 'users', target: 'users' }]);

    it('is refused while a migration of another source holds the team lock (one lock for every source)', async () => {
      expect(firestoreTeamLockKey('t1')).toBe(migrationTeamLockKey('t1'));
      expect(postgresTeamLockKey('t1')).toBe(migrationTeamLockKey('t1'));
      const busy = build(fake);
      // The lock as a running PostgreSQL migration names it: its token and its job on the shared queue.
      busy.store.set(postgresTeamLockKey('t1'), 'postgres-token:77');
      busy.queue.getJob.mockResolvedValue({ getState: async () => 'active' });
      await expect(busy.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).rejects.toMatchObject({
        status: 409,
        message: MIGRATION_TEAM_BUSY,
      });
      expect(busy.projects.create).not.toHaveBeenCalled();
      expect(busy.store.get(postgresTeamLockKey('t1'))).toBe('postgres-token:77');
    });

    it('runs one migration per team at a time (atomic team lock), and creates nothing for a key that does not sign in', async () => {
      const busy = build(fake);
      busy.store.set(firestoreTeamLockKey('t1'), 'other-token:41');
      busy.queue.getJob.mockResolvedValue({ getState: async () => 'active' });
      await expect(busy.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).rejects.toMatchObject({ status: 409 });
      expect(busy.projects.create).not.toHaveBeenCalled();
      // A lock still being set up by another start (no job id yet) is busy too.
      busy.store.set(firestoreTeamLockKey('t1'), 'other-token');
      await expect(busy.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).rejects.toMatchObject({ status: 409 });

      // Two starts at once: exactly one gets the lock.
      const race = build(fake);
      const results = await Promise.allSettled([
        race.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1'),
        race.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-2'),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ status: 409 });

      const bad = build(fake);
      const err = await bad.svc
        .start({ serviceAccount: JSON.stringify(testServiceAccount(P).json), teamId: 't1', name: 'app', proposal: one() }, 'user-1')
        .catch((e) => e);
      expect(err.getResponse().message).toBe('could not connect with these credentials');
      expect(bad.projects.create).not.toHaveBeenCalled();
      // A start that failed gives the lock back.
      expect(bad.store.has(firestoreTeamLockKey('t1'))).toBe(false);
    });

    it('takes over a lock whose job has ended or is gone', async () => {
      const b = build(fake);
      b.store.set(firestoreTeamLockKey('t1'), 'dead-token:40');
      b.queue.getJob.mockResolvedValue({ getState: async () => 'failed' });
      await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).resolves.toMatchObject({ jobId: '42' });
      b.store.set(firestoreTeamLockKey('t2'), 'gone-token:39');
      b.queue.getJob.mockResolvedValue(null);
      b.prisma.teamMember.findUnique.mockResolvedValue({ teamId: 't2' });
      await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't2', name: 'app', proposal: one() }, 'user-1')).resolves.toMatchObject({ jobId: '42' });
    });

    it('keeps a lock busy while the run of a job that just ended may still be stopping', async () => {
      const b = build(fake);
      b.store.set(firestoreTeamLockKey('t1'), 'dead-token:40');
      // Failed a moment ago (the stale monitor or a cancel): its run may still be winding down.
      b.queue.getJob.mockResolvedValue({ getState: async () => 'failed', finishedOn: Date.now() - 1000 });
      await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).rejects.toMatchObject({ status: 409 });
      b.queue.getJob.mockResolvedValue({ getState: async () => 'completed', finishedOn: Date.now() - 1000 });
      await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).rejects.toMatchObject({ status: 409 });
      expect(b.projects.create).not.toHaveBeenCalled();
      // Past the cancel poll plus the stop grace, it is stale.
      b.queue.getJob.mockResolvedValue({ getState: async () => 'failed', finishedOn: Date.now() - FirestoreMigrationService.recentFinishMs() - 1 });
      await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).resolves.toMatchObject({ jobId: '42' });
    });

    it('answers 503 and keeps the lock when the queue cannot be read', async () => {
      const b = build(fake);
      b.store.set(firestoreTeamLockKey('t1'), 'live-token:40');
      b.queue.getJob.mockRejectedValue(new Error('redis down'));
      await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      b.queue.getJob.mockResolvedValue({ getState: async () => Promise.reject(new Error('redis down')) });
      await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(b.store.get(firestoreTeamLockKey('t1'))).toBe('live-token:40');
      expect(b.projects.create).not.toHaveBeenCalled();
    });

    it('does not go ahead when the lock was lost while the project was created', async () => {
      const b = build(fake);
      const remove = jest.fn(async () => undefined);
      b.queue.add.mockResolvedValue({ id: '42', remove } as any);
      (b.projects as any).forceDelete = jest.fn(async () => undefined);
      b.projects.create.mockImplementation(async () => {
        // The setup lock expired and another start took the team.
        b.store.set(firestoreTeamLockKey('t1'), 'other-token');
        return { id: 'proj-1', name: 'my-app', slug: 'my-app', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'p', dbName: 'd' };
      });
      const err = await b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1').catch((e) => e);
      expect(err).toMatchObject({ status: 409 });
      expect(err.message).toMatch(/Start it again/);
      expect(remove).toHaveBeenCalled();
      expect((b.projects as any).forceDelete).toHaveBeenCalledWith('proj-1');
      // The other start's lock is untouched.
      expect(b.store.get(firestoreTeamLockKey('t1'))).toBe('other-token');
    });

    it('runs one connection check per user at a time, and stops a check after its overall deadline', async () => {
      const b = build(fake);
      const first = b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-v');
      const err = await b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-v').catch((e) => e);
      expect(err.getStatus()).toBe(429);
      expect(err.message).toBe(FirestoreMigrationService.VALIDATE_BUSY);
      await expect(first).resolves.toMatchObject({ valid: true });
      // Another user is not held up, and the user's slot is free again.
      await expect(b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-v')).resolves.toMatchObject({ valid: true });

      const saved = FirestoreMigrationService.VALIDATE_DEADLINE_MS;
      FirestoreMigrationService.VALIDATE_DEADLINE_MS = -1;
      try {
        const slow = await b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-w').catch((e) => e);
        expect(slow.getStatus()).toBe(504);
        expect(slow.message).toBe(FirestoreMigrationService.VALIDATE_TOO_SLOW);
      } finally {
        FirestoreMigrationService.VALIDATE_DEADLINE_MS = saved;
      }
    });

    it('holds the lock for 15 minutes while the start runs, 9 hours once the job is named', async () => {
      const b = build(fake);
      let ttlDuringSetup: number | undefined;
      b.projects.create.mockImplementation(async () => {
        ttlDuringSetup = b.ttls.get(firestoreTeamLockKey('t1'));
        return { id: 'proj-1', name: 'my-app', slug: 'my-app', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'p', dbName: 'd' };
      });
      await b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1');
      expect(ttlDuringSetup).toBe(FIRESTORE_TEAM_LOCK_SETUP_TTL_S);
      expect(FIRESTORE_TEAM_LOCK_SETUP_TTL_S).toBe(15 * 60);
      expect(b.ttls.get(firestoreTeamLockKey('t1'))).toBe(FIRESTORE_TEAM_LOCK_TTL_S);
    });

    it('runs at most MAX_CONCURRENT_SESSIONS validations and starts at once in a process', async () => {
      const saved = FirestoreMigrationService.MAX_CONCURRENT_SESSIONS;
      FirestoreMigrationService.MAX_CONCURRENT_SESSIONS = 1;
      try {
        const b = build(fake);
        const first = b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-s1');
        await new Promise((r) => setTimeout(r, 5));
        await expect(b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-s2')).rejects.toBeInstanceOf(ServiceUnavailableException);
        await expect(b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-s3')).rejects.toBeInstanceOf(ServiceUnavailableException);
        await first;
        // The slot is given back, also after a failure.
        await b.svc.validate({ serviceAccount: '{}', teamId: 't1' }, 'user-s4').catch(() => undefined);
        await expect(b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-s5')).resolves.toMatchObject({ valid: true });
        expect((FirestoreMigrationService as any).sessionsInFlight).toBe(0);
      } finally {
        FirestoreMigrationService.MAX_CONCURRENT_SESSIONS = saved;
      }
    });

    it('limits starts to 5 per user and 10 per team every 10 minutes, and fails closed without Redis', async () => {
      const b = build(fake);
      b.redisHits.set('rl:firestore-start:user:user-z', 5);
      const err = await b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-z').catch((e) => e);
      expect(err.getStatus()).toBe(429);
      b.redisHits.set('rl:firestore-start:team:t1', 10);
      const teamErr = await b.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-y').catch((e) => e);
      expect(teamErr.getStatus()).toBe(429);
      expect(b.projects.create).not.toHaveBeenCalled();
      await expect(
        build(fake, { redis: false }).svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: one() }, 'user-1'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('works the target names out again and refuses ones that differ from the rule (case collisions get a suffix)', async () => {
      const b = build(fake);
      await b.svc.start(
        {
          serviceAccount: KEY_FILE,
          teamId: 't1',
          name: 'app',
          proposal: proposal([
            { source: 'Users', target: 'Users' },
            { source: 'users', target: 'users_2' },
          ]),
        },
        'user-1',
      );
      const data = (b.queue.add.mock.calls[0] as unknown as [string, FirestoreJobData])[1];
      expect(data.proposal.units).toEqual([
        { source: 'Users', target: 'Users' },
        { source: 'users', target: 'users_2' },
      ]);
      const err = await build(fake)
        .svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: proposal([{ source: 'users', target: 'people' }]) }, 'user-1')
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
    });
  });

  describe('the run (processor end to end against the fake Firestore)', () => {
    async function queued(b: Built, units = [
      { source: 'users', target: 'users' },
      { source: 'users/{}/posts', target: 'users_posts' },
      { source: 'orders', target: 'orders' },
    ]) {
      await b.svc.start(
        { serviceAccount: KEY_FILE, teamId: 't1', name: 'my-app', proposal: { version: 1, source: 'firestore', target: 'NOSQL', units } },
        'user-1',
      );
      return (b.queue.add.mock.calls[0] as unknown as [string, FirestoreJobData])[1];
    }

    it('copies the approved collections, reports what did not fit, reconciles, turns realtime on and clears the key', async () => {
      const b = build(fake);
      const { job, progress } = fakeJob(await queued(b));
      const result = await b.svc.process(job, () => false);

      const users = [...b.pool.collections.get('users')!.values()];
      expect(users.map((u) => u.data.name).sort()).toEqual(['Ada', 'Batuhan']);
      expect(users.find((u) => u.data.name === 'Batuhan')!.data).toEqual({
        name: 'Batuhan',
        company: 'technoplatz',
        big: '90071992547409930',
        _firestoreId: 'u1',
      });
      expect(users.find((u) => u.data.name === 'Batuhan')!.created_at).toBe('2023-01-01T00:00:00Z');
      const posts = [...b.pool.collections.get('users_posts')!.values()].map((r) => r.data);
      expect(posts).toEqual(
        expect.arrayContaining([
          { title: 'Hello', _firestoreId: 'p1', _parent: 'users/u1' },
          { title: 'World', _firestoreId: 'p2', _parent: 'users/u2' },
        ]),
      );

      expect(result.database).toEqual({ tables: 3, rows: 5, failedTables: [] });
      expect(result.tables).toEqual([
        expect.objectContaining({ table: 'users', sourceRows: 3, importedRows: 2, destinationRows: 2, rowCountMismatch: true, note: '1 document(s) skipped, listed under Not migrated' }),
        expect.objectContaining({ table: 'users_posts', sourceRows: 2, importedRows: 2, destinationRows: 2, rowCountMismatch: false, sourceCountMethod: 'rest' }),
        expect.objectContaining({ table: 'orders', sourceRows: 1, importedRows: 1, destinationRows: 1, rowCountMismatch: false }),
      ]);
      expect(result.notMigrated).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'security rules', count: 1 }),
          expect.objectContaining({ kind: 'document', name: 'users', count: 1, ids: ['users/u3'], reason: expect.stringContaining('1024 KB') }),
          expect.objectContaining({ kind: 'field', name: 'users', ids: ['users/u2'], reason: expect.stringContaining('futureValue') }),
        ]),
      );
      expect(result.warnings).toEqual([expect.stringContaining('users: 1 number(s)')]);

      expect(b.realtime.setBinding.mock.calls.map((c: any[]) => c.slice(0, 4))).toEqual([
        ['proj-1', 'collection', 'users', true],
        ['proj-1', 'collection', 'users_posts', true],
        ['proj-1', 'collection', 'orders', true],
      ]);
      expect(b.prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { supabaseImportLog: expect.objectContaining({ source: 'firestore', notMigrated: expect.any(Array) }) } }),
      );
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: 'firestore_migration.completed' }));
      expect(progress[progress.length - 1]).toMatchObject({ step: 'completed', percent: 100 });
      expect(progress.every((p) => !JSON.stringify(p).includes('PRIVATE KEY'))).toBe(true);
      expect(job.data.serviceAccount).toBe('');
      expect(job.data.dbPassword).toBe('');
      expect(b.pool.ended).toBe(true);
    });

    it('is idempotent: a second run upserts the same documents', async () => {
      const b = build(fake);
      const data = await queued(b);
      await b.svc.process(fakeJob(data).job, () => false);
      const before = b.pool.collections.get('users')!.size;
      // The first run released its lock; a re-run holds a lock of its own.
      b.store.set(firestoreTeamLockKey('t1'), `${data.lockToken}:42`);
      const second = await b.svc.process(fakeJob(data).job, () => false);
      expect(b.pool.collections.get('users')!.size).toBe(before);
      expect(second.tables![0]).toMatchObject({ destinationRows: 2 });
    });

    it('stops when cancelled, says so, and still clears the key', async () => {
      const b = build(fake);
      const { job } = fakeJob(await queued(b));
      let calls = 0;
      await expect(b.svc.process(job, () => ++calls > 4)).rejects.toBeInstanceOf(MigrationCancelledError);
      // Cancel deletes a project the migration created: the activity entry says so, not that documents are kept.
      expect(b.activity.append).toHaveBeenCalledWith(
        'proj-1',
        expect.objectContaining({ kind: 'firestore_migration.cancelled', detail: expect.stringContaining('are deleted') }),
      );
      expect(job.data.serviceAccount).toBe('');
      expect(b.store.has(firestoreTeamLockKey('t1'))).toBe(false);
    });

    it('fails before copying anything when its team lock was taken over while it waited', async () => {
      const b = build(fake);
      const data = await queued(b);
      b.store.set(firestoreTeamLockKey('t1'), 'other-token:43');
      const err = await b.svc.process(fakeJob(data).job, () => false).catch((e) => e);
      expect(err.message).toBe(FirestoreMigrationService.LOCK_LOST);
      expect(b.pool.collections.size).toBe(0);
      expect(b.store.get(firestoreTeamLockKey('t1'))).toBe('other-token:43');
    });

    it('skips a document too large to read, reports it, and copies the rest', async () => {
      const bigFake = await startFakeFirestore({
        docs: {
          'users/u1': { fields: { name: fv.s('Ada') } },
          'users/u2': { fields: { blob: fv.s('HUGE-DOCUMENT') } },
          'users/u3': { fields: { name: fv.s('Grace') } },
        },
        publicKeyPem: SA.publicKeyPem,
      });
      try {
        const b = build(bigFake);
        const inner = transportTo(bigFake).fetch;
        // Any answer that carries the big document is over every cap; its name alone is not.
        (b.svc as any).transport = async (url: any, init: any) => {
          const res = await inner(url, init);
          const text = await res.text();
          if (text.includes('HUGE-DOCUMENT')) throw new Error('maxContentLength size of 33554432 exceeded');
          return new Response(text, { status: res.status, headers: res.headers });
        };
        const { job } = fakeJob(await queued(b, [{ source: 'users', target: 'users' }]));
        const result = await b.svc.process(job, () => false);
        expect([...b.pool.collections.get('users')!.values()].map((r) => r.data._firestoreId).sort()).toEqual(['u1', 'u3']);
        expect(result.notMigrated).toEqual(
          expect.arrayContaining([expect.objectContaining({ kind: 'document', name: 'users', ids: ['users/u2'], reason: expect.stringMatching(/larger than the 32 MB/) })]),
        );
        expect(result.tables![0]).toMatchObject({ importedRows: 2 });
      } finally {
        await bigFake.close();
      }
    });

    it('sees a cancel made on another replica (the Redis flag)', async () => {
      const b = build(fake);
      const data = await queued(b);
      b.store.set(firestoreCancelKey('42'), '1');
      await expect(b.svc.process(fakeJob(data).job, () => false)).rejects.toBeInstanceOf(MigrationCancelledError);
      expect(b.pool.collections.size).toBe(0);

      // While running: the flag is polled in the background.
      const saved = FirestoreMigrationService.CANCEL_POLL_MS;
      (FirestoreMigrationService as any).CANCEL_POLL_MS = 10;
      try {
        const w = (b.svc as any).cancelWatcher({ id: '77' }, () => false);
        expect(w.isCancelled()).toBe(false);
        b.store.set(firestoreCancelKey('77'), '1');
        await new Promise((r) => setTimeout(r, 60));
        expect(w.isCancelled()).toBe(true);
        w.stop();
      } finally {
        (FirestoreMigrationService as any).CANCEL_POLL_MS = saved;
      }
    });

    it('gives a job that waited in the queue the full lock TTL again when it starts', async () => {
      const b = build(fake);
      const data = await queued(b);
      b.ttls.set(firestoreTeamLockKey('t1'), 5);
      let ttlWhileRunning: number | undefined;
      b.realtime.setBinding.mockImplementation(async () => {
        ttlWhileRunning = b.ttls.get(firestoreTeamLockKey('t1'));
      });
      await b.svc.process(fakeJob(data).job, () => false);
      expect(ttlWhileRunning).toBe(FIRESTORE_TEAM_LOCK_TTL_S);
    });

    it('stops the run at the job timeout and waits for it before releasing the lock and the key', async () => {
      const b = build(fake);
      const data = await queued(b);
      const savedTimeout = FirestoreMigrationService.JOB_TIMEOUT_MS;
      (FirestoreMigrationService as any).JOB_TIMEOUT_MS = 30;
      const events: string[] = [];
      (b.svc as any).run = async (_job: any, isCancelled: () => boolean) => {
        while (!isCancelled()) await new Promise((r) => setTimeout(r, 5));
        await new Promise((r) => setTimeout(r, 20));
        events.push(`run stopped, lock held: ${b.store.has(firestoreTeamLockKey('t1'))}`);
        throw new MigrationCancelledError();
      };
      try {
        const { job } = fakeJob(data);
        const err: any = await b.svc.process(job, () => false).catch((e) => e);
        expect(err.message).toMatch(/timed out/);
        expect(events).toEqual(['run stopped, lock held: true']);
        expect(b.store.has(firestoreTeamLockKey('t1'))).toBe(false);
        expect(job.data.serviceAccount).toBe('');
      } finally {
        (FirestoreMigrationService as any).JOB_TIMEOUT_MS = savedTimeout;
      }
    });

    it('stops when the queue monitor has failed the job elsewhere, and reports it as a failure, not a cancel', async () => {
      const b = build(fake);
      const data = await queued(b);
      const saved = FirestoreMigrationService.CANCEL_POLL_MS;
      (FirestoreMigrationService as any).CANCEL_POLL_MS = 10;
      let state = 'active';
      (b.svc as any).run = async (_job: any, isCancelled: () => boolean) => {
        setTimeout(() => (state = 'failed'), 20);
        while (!isCancelled()) await new Promise((r) => setTimeout(r, 5));
        throw new MigrationCancelledError();
      };
      try {
        const { job } = fakeJob(data);
        job.getState = async () => state;
        const err: any = await b.svc.process(job, () => false).catch((e) => e);
        expect(err).not.toBeInstanceOf(MigrationCancelledError);
        expect(err.message).toMatch(/no longer active/);
        expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: 'firestore_migration.failed' }));
      } finally {
        (FirestoreMigrationService as any).CANCEL_POLL_MS = saved;
      }
    });

    it('refuses to start a queued job once the switch is off, with a clear reason, and frees the team lock', async () => {
      const b = build(fake);
      const data = await queued(b);
      enableFirestore(false);
      const err: any = await b.svc.process(fakeJob(data).job, () => false).catch((e) => e);
      expect(err.message).toMatch(/switched off on this server, so this migration did not start/);
      expect(b.pool.collections.size).toBe(0);
      expect(b.store.has(firestoreTeamLockKey('t1'))).toBe(false);
    });

    it('reports unticked collections and what discovery could not reach, in the server\'s own words', async () => {
      const b = build(fake);
      await b.svc.start(
        {
          serviceAccount: KEY_FILE,
          teamId: 't1',
          name: 'my-app',
          proposal: {
            version: 1,
            source: 'firestore',
            target: 'NOSQL',
            units: [
              { source: 'orders', target: 'orders' },
              { source: 'users', target: 'users', skip: true },
            ],
            notMigrated: [
              { kind: 'subcollection', code: 'too-deep', count: 2, reason: '<script>client text</script>', ids: ['a/{}/b/{}/c/{}/d/{}/e', 'x/{}/y/{}/z/{}/w/{}/v'] },
              { kind: 'collection', code: 'beyond-limit', count: 3, reason: 'x', ids: ['c201', 'c202', 'c203'] },
              { kind: 'subcollection', code: 'unsampled-parents', count: 0, reason: 'x' },
              { kind: 'document', name: 'users', count: 1, reason: 'sample finding, not carried' },
            ],
          },
        },
        'user-1',
      );
      const data = (b.queue.add.mock.calls[0] as unknown as [string, FirestoreJobData])[1];
      const res = await b.svc.process(fakeJob(data).job, () => false);
      const nm = res.notMigrated!;
      expect(nm).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'collection', count: 1, ids: ['users'], reason: 'Not selected for this migration.' }),
          expect.objectContaining({ kind: 'subcollection', code: 'too-deep', count: 2, reason: expect.stringContaining('more than 4 levels deep') }),
          expect.objectContaining({ kind: 'collection', code: 'beyond-limit', count: 3, ids: ['c201', 'c202', 'c203'] }),
          expect.objectContaining({ code: 'unsampled-parents', count: 0 }),
        ]),
      );
      expect(JSON.stringify(nm)).not.toContain('client text');
      expect(nm.some((e) => e.reason === 'sample finding, not carried')).toBe(false);
    });

    it('goes on with the other collections when one cannot be created, and stops when the database is gone', async () => {
      const b = build(fake);
      const data = await queued(b);
      const inner = b.pool.query;
      b.pool.query = async (text: string, values?: unknown[]) => {
        if (/CREATE INDEX/.test(text) && /"users"/.test(text)) throw Object.assign(new Error('relation already exists'), { code: '42P07' });
        return inner(text, values);
      };
      const res = await b.svc.process(fakeJob(data).job, () => false);
      expect(res.database.failedTables).toEqual(['users']);
      expect(res.notMigrated).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'collection', name: 'users', reason: expect.stringContaining('could not be created') })]));
      expect(b.pool.collections.get('orders')!.size).toBe(1);

      const gone = build(fake);
      const data2 = await queued(gone);
      const inner2 = gone.pool.query;
      gone.pool.query = async (text: string, values?: unknown[]) => {
        if (/INSERT INTO/.test(text)) throw Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
        return inner2(text, values);
      };
      const err: any = await gone.svc.process(fakeJob(data2).job, () => false).catch((e) => e);
      expect(err.message).toMatch(/terminating connection/);
    });

    it('reports progress while walking parents that hold nothing, so the stale monitor sees a live job', async () => {
      const many: Record<string, any> = { 'users/u0/posts/p0': { fields: { t: fv.s('x') } } };
      for (let i = 1; i <= 30; i++) many[`users/u${i}`] = { fields: { n: fv.i(i) } };
      const f = await startFakeFirestore({ docs: many, publicKeyPem: SA.publicKeyPem });
      const saved = FirestoreMigrationService.HEARTBEAT_MS;
      (FirestoreMigrationService as any).HEARTBEAT_MS = 0;
      try {
        const b = build(f);
        const data = await queued(b, [
          { source: 'users', target: 'users' },
          { source: 'users/{}/posts', target: 'users_posts' },
        ]);
        const { job, progress } = fakeJob(data);
        await b.svc.process(job, () => false);
        const beats = progress.filter((p) => /parent document\(s\) looked at/.test(p.detail ?? ''));
        expect(beats.length).toBeGreaterThanOrEqual(30);
        expect(new Set(beats.map((p) => p.detail)).size).toBe(beats.length);
      } finally {
        (FirestoreMigrationService as any).HEARTBEAT_MS = saved;
        await f.close();
      }
    });

    it('never writes the key or the database password into the failure reason or the activity log', async () => {
      const b = build(fake);
      const data = await queued(b);
      (b.svc as any).targetPool = () => ({
        connect: async () => {
          throw new Error(`password authentication failed: db-secret-password / ${SA.privateKeyPem}`);
        },
        query: async () => ({ rows: [] }),
        end: async () => undefined,
      });
      const err: any = await b.svc.process(fakeJob(data).job, () => false).catch((e) => e);
      expect(err.message).toContain('***');
      expect(err.message).not.toContain('db-secret-password');
      expect(err.message).not.toContain('PRIVATE KEY');
      const detail = (b.activity.append.mock.calls as any[]).map((c) => c[1].detail).join('\n');
      expect(detail).not.toContain('db-secret-password');
      expect(detail).not.toMatch(/BEGIN PRIVATE KEY/);
    });

    it('leaves a collection whose name a table holds, and reports it', async () => {
      const b = build(fake);
      b.pool.publicTables.add('orders');
      const res = await b.svc.process(fakeJob(await queued(b, [{ source: 'orders', target: 'orders' }])).job, () => false);
      expect(res.database.failedTables).toEqual(['orders']);
      expect(res.notMigrated).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'collection', name: 'orders' })]));
      expect(b.realtime.setBinding).not.toHaveBeenCalled();
    });

    it('only ever reached the two fixed Google hosts, with read methods', () => {
      for (const r of fake.requests) {
        if (r.path === '/token') continue;
        expect(r.method === 'GET' || /:(listCollectionIds|runQuery|runAggregationQuery)\?/.test(r.path)).toBe(true);
        // Compact JSON on every request (Google pretty-prints by default).
        expect(new URL(`http://x${r.path}`).searchParams.get('prettyPrint')).toBe('false');
      }
    });
  });

  describe('the switch comes before body validation', () => {
    const ctx = (body: unknown) =>
      ({ switchToHttp: () => ({ getRequest: () => ({ body, user: { sub: 'user-1' }, method: 'POST', originalUrl: '/api/projects/migrate/firestore' }) }) }) as any;

    it('answers 404 for any body while off, and lets the request through while on', async () => {
      const guard = new FirestoreEnabledGuard(build(fake).svc);
      enableFirestore(false);
      for (const body of [undefined, 'garbage', { teamId: 7 }, { serviceAccount: 'x'.repeat(20_000) }]) {
        await expect(guard.canActivate(ctx(body))).rejects.toBeInstanceOf(NotFoundException);
      }
      enableFirestore(true);
      await expect(guard.canActivate(ctx({ teamId: 't1' }))).resolves.toBe(true);
    });

    it('is on both Firestore routes (guards run before the validation pipe)', () => {
      const { FirestoreMigrationController } = require('./firestore-migration.controller');
      for (const route of ['validate', 'start']) {
        const guards = Reflect.getMetadata('__guards__', FirestoreMigrationController.prototype[route]) ?? [];
        expect(guards).toContain(FirestoreEnabledGuard);
      }
    });
  });

  describe('the import processor', () => {
    it('hands Firestore jobs to the Firestore service with the shared cancel flag', async () => {
      const firestore = { process: jest.fn(async () => ({ ok: true })) };
      const stopWatch = jest.fn();
      const importService = { isJobCancelled: jest.fn(() => true), watchJobCancel: jest.fn(() => stopWatch) };
      const processor = new ImportProcessor(importService as any, {} as any, {} as any, firestore as any);
      const job: any = { id: 7, name: FIRESTORE_JOB_NAME, data: {} };
      await processor.process(job);
      expect(firestore.process).toHaveBeenCalledWith(job, expect.any(Function));
      const isCancelled = (firestore.process.mock.calls[0] as any[])[1];
      expect(isCancelled()).toBe(true);
      expect(importService.isJobCancelled).toHaveBeenCalledWith('7');
      // A cancel answered on another pod is copied in while the job runs, and the copying stops with the job.
      expect(importService.watchJobCancel).toHaveBeenCalledWith('7');
      expect(stopWatch).toHaveBeenCalled();
    });
  });
});
