import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { gunzipSync, gzipSync } from 'zlib';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { FUNCTIONS_BUCKET, KEEP_VERSIONS, MAX_BUNDLE_BYTES, MAX_PROJECT_ARTEFACT_BYTES } from './edge-functions.constants';
import { FunctionRuntime, NullFunctionRuntime, RUNTIME_NOT_AVAILABLE_LOG } from './function-runtime';
import { HELLO, fakePrisma, gateDeps, paxRecord, tgzOf } from './edge-functions.fakespec';
import { validateFunctionArchiveSync as validateFunctionArchive } from './function-archive';

function fakeStorage() {
  const objects = new Map<string, number>();
  return {
    objects,
    ensurePlatformBucket: jest.fn(async () => undefined),
    putPlatformObjectStream: jest.fn(async (bucket: string, key: string, stream: NodeJS.ReadableStream) => {
      let n = 0;
      for await (const chunk of stream as any) n += (chunk as Buffer).length;
      objects.set(`${bucket}/${key}`, n);
    }),
    removePlatformObject: jest.fn(async (bucket: string, key: string) => {
      objects.delete(`${bucket}/${key}`);
    }),
  };
}

const READY_RUNTIME: FunctionRuntime = {
  kind: 'router',
  available: () => true,
  build: async (r) => ({ status: 'READY', log: 'built', bundleKey: `${r.projectId}/${r.functionId}/${r.versionId}.js`, bundleSha256: 'b'.repeat(64) }),
};

type Opts = {
  closed?: 'server' | 'kill_switch';
  modules?: Record<string, unknown>;
  planFeatures?: Record<string, unknown>;
  runtime?: FunctionRuntime;
};

function setup(opts: Opts = {}) {
  const prisma = fakePrisma({ modules: opts.modules, planFeatures: opts.planFeatures });
  const { config, flags } = gateDeps({ server: opts.closed === 'server', kill_switch: opts.closed === 'kill_switch' });
  const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
  const storage = fakeStorage();
  const svc = new EdgeFunctionsService(prisma, gates, storage as any, opts.runtime ?? new NullFunctionRuntime());
  return { prisma, storage, svc };
}

/** Every verb of the control plane, as one caller on one project. */
function verbs(svc: EdgeFunctionsService, projectId: string, userId: string | undefined, slug = 'hello') {
  return {
    list: () => svc.list(projectId, userId),
    get: () => svc.get(projectId, slug, userId),
    create: () => svc.create(projectId, { slug }, userId),
    update: () => svc.update(projectId, slug, { name: 'Renamed' }, userId),
    remove: () => svc.remove(projectId, slug, userId),
    deploy: () => svc.deploy(projectId, slug, HELLO, {}, userId),
    assertCanDeploy: () => svc.assertCanDeploy(projectId, userId),
    versions: () => svc.versions(projectId, slug, userId),
    activate: () => svc.activate(projectId, slug, 1, userId),
  };
}
const READ_VERBS = ['list', 'get', 'versions'] as const;
const WRITE_VERBS = ['create', 'update', 'remove', 'deploy', 'assertCanDeploy', 'activate'] as const;
const ALL_VERBS = [...READ_VERBS, ...WRITE_VERBS];

describe('EdgeFunctionsService', () => {
  describe('gate matrix: every verb is closed when any one gate is', () => {
    it.each(['server', 'kill_switch'] as const)('%s off → 404 on every verb, before any lookup', async (closed) => {
      const { svc, prisma, storage } = setup({ closed });
      const v = verbs(svc, 'proj-a', 'owner-a');
      for (const name of ALL_VERBS) {
        await expect(v[name]()).rejects.toBeInstanceOf(NotFoundException);
      }
      expect(prisma.project.findFirst).not.toHaveBeenCalled();
      expect(storage.putPlatformObjectStream).not.toHaveBeenCalled();
      expect(prisma.edgeFunction.rows).toHaveLength(0);
    });

    it.each([
      ['project switch absent', { modules: {} }],
      ['project switch false', { modules: { edge_functions: false } }],
      ['plan without the key', { planFeatures: {} }],
      ['plan with the key false', { planFeatures: { edge_functions: false } }],
    ])('%s → 403 on every verb', async (_label, opts) => {
      const { svc, prisma, storage } = setup(opts as Opts);
      const v = verbs(svc, 'proj-a', 'owner-a');
      for (const name of ALL_VERBS) {
        await expect(v[name]()).rejects.toBeInstanceOf(ForbiddenException);
      }
      expect(storage.putPlatformObjectStream).not.toHaveBeenCalled();
      expect(prisma.edgeFunction.rows).toHaveLength(0);
    });

    it('capability hides the feature for each closed gate and opens with all four', async () => {
      for (const [opts, blockedBy] of [
        [{ closed: 'server' }, 'server'],
        [{ closed: 'kill_switch' }, 'kill_switch'],
        [{ modules: {} }, 'project'],
        [{ planFeatures: {} }, 'plan'],
      ] as const) {
        const { svc } = setup(opts as Opts);
        await expect(svc.capability('proj-a', 'owner-a')).resolves.toEqual({ available: false, blockedBy, runtime: null });
      }
      await expect(setup().svc.capability('proj-a', 'owner-a')).resolves.toEqual({ available: true, blockedBy: null, runtime: 'none' });
    });

    it('capability needs team membership once the server is open', async () => {
      await expect(setup().svc.capability('proj-b', 'owner-a')).rejects.toBeInstanceOf(ForbiddenException);
      // With the server closed it says so without looking up the project.
      await expect(setup({ closed: 'server' }).svc.capability('proj-b', 'owner-a')).resolves.toMatchObject({ available: false });
    });
  });

  describe('deploy with no runtime on the server (Stage 1)', () => {
    it('stores the artefact, writes a FAILED version and activates nothing', async () => {
      const { svc, prisma, storage } = setup();
      const out = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');

      expect(storage.ensurePlatformBucket).toHaveBeenCalledWith(FUNCTIONS_BUCKET);
      const [bucket, key] = storage.putPlatformObjectStream.mock.calls[0];
      expect(bucket).toBe(FUNCTIONS_BUCKET);
      expect(key).toMatch(new RegExp(`^proj-a/${out.function.id}/[0-9a-f-]{36}\\.tar\\.gz$`));
      expect(storage.objects.get(`${bucket}/${key}`)).toBe(HELLO.length);

      expect(out.version).toMatchObject({ number: 1, status: 'FAILED', active: false, buildLog: RUNTIME_NOT_AVAILABLE_LOG, entrypoint: 'index.ts', fileCount: 1 });
      expect(out.function).toMatchObject({ slug: 'hello', name: 'hello', authMode: 'key', activeVersion: null, path: '/functions/v1/hello' });
      expect(prisma.edgeFunctionVersion.rows).toHaveLength(1);
      expect(prisma.edgeFunctionVersion.rows[0].sourceKey).toBe(key);

      // No route exposes an object key.
      expect(JSON.stringify(out)).not.toContain(key);
      expect(JSON.stringify(await svc.versions('proj-a', 'hello', 'owner-a'))).not.toContain(key);
    });

    it('numbers versions per function and refuses to activate a FAILED one', async () => {
      const { svc } = setup();
      await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      const second = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      expect(second.version.number).toBe(2);
      await expect(svc.activate('proj-a', 'hello', 2, 'owner-a')).rejects.toBeInstanceOf(ConflictException);
      await expect(svc.activate('proj-a', 'hello', 9, 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.activate('proj-a', 'hello', 'x', 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('an invalid archive is refused before anything is stored', async () => {
      const { svc, prisma, storage } = setup();
      const err = await svc.deploy('proj-a', 'hello', tgzOf([{ name: '../evil.ts', body: 'x' }]), {}, 'owner-a').catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse().code).toBe('ARCHIVE_PATH');
      expect(storage.putPlatformObjectStream).not.toHaveBeenCalled();
      expect(prisma.edgeFunction.rows).toHaveLength(0);
    });

    it('stores the re-packed archive, not the upload, and records its sha256 and size (T9)', async () => {
      const { svc, prisma, storage } = setup();
      let stored = Buffer.alloc(0);
      storage.putPlatformObjectStream.mockImplementationOnce(async (_b: string, _k: string, stream: NodeJS.ReadableStream) => {
        const chunks: Buffer[] = [];
        for await (const c of stream as any) chunks.push(c as Buffer);
        stored = Buffer.concat(chunks);
      });
      const upload = tgzOf([
        { name: 'PaxHeader/index.ts', type: 'x', body: paxRecord('LIBARCHIVE.xattr.com.apple.provenance', 'AQ') },
        { name: 'index.ts', body: 'export default {};\n' },
      ]);
      await svc.deploy('proj-a', 'hello', upload, {}, 'owner-a');

      expect(stored.equals(upload)).toBe(false);
      expect(gunzipSync(stored).includes(Buffer.from('LIBARCHIVE'))).toBe(false);
      const row = prisma.edgeFunctionVersion.rows[0];
      expect(row.sourceSha256).toBe(createHash('sha256').update(stored).digest('hex'));
      expect(row.sourceSize).toBe(stored.length);
      expect(validateFunctionArchive(stored).files).toEqual([{ path: 'index.ts', size: 19 }]);
    });

    it('a storage failure deploys nothing', async () => {
      const { svc, prisma, storage } = setup();
      storage.putPlatformObjectStream.mockRejectedValueOnce(new Error('minio down'));
      await expect(svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a')).rejects.toMatchObject({ status: 503 });
      expect(prisma.edgeFunctionVersion.rows).toHaveLength(0);
    });
  });

  describe('versions with a runtime that builds (the Stage 2 contract)', () => {
    it('activates a READY version unless activate=false, and rolls back by activating an older one', async () => {
      const { svc } = setup({ runtime: READY_RUNTIME });
      const one = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      expect(one.function.activeVersion).toBe(1);
      const two = await svc.deploy('proj-a', 'hello', HELLO, { activate: false }, 'owner-a');
      expect(two.version).toMatchObject({ number: 2, status: 'READY', active: false });
      expect(two.function.activeVersion).toBe(1);
      await expect(svc.activate('proj-a', 'hello', 2, 'owner-a')).resolves.toMatchObject({ activeVersion: 2 });
      await expect(svc.activate('proj-a', 'hello', 1, 'owner-a')).resolves.toMatchObject({ activeVersion: 1 });
    });

    it(`keeps the newest ${KEEP_VERSIONS} versions and never prunes the active one`, async () => {
      const { svc, prisma, storage } = setup({ runtime: READY_RUNTIME });
      await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a'); // v1 active
      for (let i = 0; i < KEEP_VERSIONS + 2; i++) await svc.deploy('proj-a', 'hello', HELLO, { activate: false }, 'owner-a');
      const numbers = prisma.edgeFunctionVersion.rows.map((r: any) => r.number).sort((a: number, b: number) => a - b);
      expect(numbers[0]).toBe(1); // active, kept
      expect(numbers).toHaveLength(KEEP_VERSIONS + 1);
      expect(storage.removePlatformObject).toHaveBeenCalled();
      expect(storage.objects.size).toBe(KEEP_VERSIONS + 1);
    });
  });

  describe('R11.2: delete purges versions; a per-project artefact quota', () => {
    it('deleting a function removes its versions and their artefacts', async () => {
      const { svc, prisma, storage } = setup({ runtime: READY_RUNTIME });
      for (let i = 0; i < 3; i++) await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      expect(prisma.edgeFunctionVersion.rows).toHaveLength(3);
      const fnId = prisma.edgeFunction.rows[0].id;
      prisma.edgeFunctionSchedule.rows.push({ id: 'sch-1', projectId: 'proj-a', functionId: fnId, cron: '* * * * *' });
      prisma.edgeFunctionSchedule.rows.push({ id: 'sch-2', projectId: 'proj-b', functionId: 'other', cron: '* * * * *' });
      await expect(svc.remove('proj-a', 'hello', 'owner-a')).resolves.toEqual({ deleted: true, versionsRemoved: 3 });
      expect(prisma.edgeFunctionVersion.rows).toHaveLength(0);
      expect(prisma.edgeFunctionSchedule.rows.map((r: any) => r.id)).toEqual(['sch-2']);
      expect([...storage.objects.keys()].filter((k) => k.includes('/proj-a/') || k.startsWith(`${FUNCTIONS_BUCKET}/proj-a/`))).toEqual([]);
    });

    it('a version whose artefact could not be removed stays, counts, and is purged by the next deploy', async () => {
      const { svc, prisma, storage } = setup();
      await svc.deploy('proj-a', 'old', HELLO, {}, 'owner-a');
      storage.removePlatformObject.mockRejectedValueOnce(new Error('minio down'));
      await expect(svc.remove('proj-a', 'old', 'owner-a')).resolves.toEqual({ deleted: true, versionsRemoved: 0 });
      expect(prisma.edgeFunctionVersion.rows).toHaveLength(1);
      expect(await svc.artefactBytes('proj-a')).toBeGreaterThan(0);
      await svc.deploy('proj-a', 'new', HELLO, {}, 'owner-a');
      expect(prisma.edgeFunctionVersion.rows.map((r: any) => r.functionId)).toHaveLength(1);
    });

    it('refuses a deploy past the quota with 413 and stores nothing', async () => {
      const { svc, prisma, storage } = setup();
      await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      prisma.edgeFunctionVersion.rows[0].bundleSize = MAX_PROJECT_ARTEFACT_BYTES; // a huge bundle already stored
      storage.putPlatformObjectStream.mockClear();
      const err = await svc.deploy('proj-a', 'other', HELLO, {}, 'owner-a').catch((e) => e);
      expect(err.getStatus()).toBe(413);
      expect(err.getResponse().code).toBe('FUNCTIONS_STORAGE_QUOTA');
      expect(storage.putPlatformObjectStream).not.toHaveBeenCalled();
      expect(prisma.edgeFunction.rows.filter((r: any) => r.slug === 'other')).toHaveLength(0);
      // Another project is not affected.
      await expect(svc.deploy('proj-b', 'other', HELLO, {}, 'owner-b')).resolves.toBeDefined();
    });

    it('a first deploy whose upload cannot be stored leaves no function behind (R4b)', async () => {
      const { svc, prisma, storage } = setup();
      storage.putPlatformObjectStream.mockRejectedValueOnce(new Error('minio down'));
      await expect(svc.deploy('proj-a', 'fresh', HELLO, {}, 'owner-a')).rejects.toMatchObject({ status: 503 });
      await expect(svc.list('proj-a', 'owner-a')).resolves.toEqual([]);
      expect(prisma.edgeFunction.rows[0].deletedAt).toBeInstanceOf(Date);
    });

    it('a failed upload of a new version keeps an existing function', async () => {
      const { svc, storage } = setup();
      await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      storage.putPlatformObjectStream.mockRejectedValueOnce(new Error('minio down'));
      await expect(svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a')).rejects.toMatchObject({ status: 503 });
      await expect(svc.get('proj-a', 'hello', 'owner-a')).resolves.toMatchObject({ slug: 'hello' });
    });
  });

  describe('bundles returned by the runtime', () => {
    const bundling = (bundle: Buffer): FunctionRuntime => ({
      kind: 'router',
      available: () => true,
      build: async (r) => {
        expect(Buffer.isBuffer(r.source)).toBe(true);
        return { status: 'READY', log: 'ok', bundle };
      },
    });

    it('stores the bundle, records sha256 and size, and counts it in the quota', async () => {
      const bundle = Buffer.from('export default {}');
      const { svc, prisma, storage } = setup({ runtime: bundling(bundle) });
      const out = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      expect(out.version).toMatchObject({ status: 'READY', active: true, bundleSha256: createHash('sha256').update(bundle).digest('hex') });
      const row = prisma.edgeFunctionVersion.rows[0];
      expect(row.bundleKey).toBe(`proj-a/${out.function.id}/${row.id}.js`);
      expect(row.bundleSize).toBe(bundle.length);
      expect(storage.objects.get(`${FUNCTIONS_BUCKET}/${row.bundleKey}`)).toBe(bundle.length);
      expect(await svc.artefactBytes('proj-a')).toBe(row.sourceSize + bundle.length);
      expect(JSON.stringify(out)).not.toContain(row.bundleKey);
    });

    it('stores a bundle with static files (gzip archive) as an opaque .tar.gz artefact, counted whole', async () => {
      const artefact = gzipSync(Buffer.from('index.js and data.json in a tar'));
      const { svc, prisma, storage } = setup({ runtime: bundling(artefact) });
      const out = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      expect(out.version).toMatchObject({ status: 'READY', bundleSha256: createHash('sha256').update(artefact).digest('hex') });
      const row = prisma.edgeFunctionVersion.rows[0];
      expect(row.bundleKey).toBe(`proj-a/${out.function.id}/${row.id}.tar.gz`);
      expect(row.bundleSize).toBe(artefact.length);
      const call = storage.putPlatformObjectStream.mock.calls.find((c: any[]) => c[1] === row.bundleKey);
      expect((call as any[] | undefined)?.[3]).toBe('application/gzip');
      expect(await svc.artefactBytes('proj-a')).toBe(row.sourceSize + artefact.length);
    });

    it('an oversized bundle fails the version', async () => {
      const { svc } = setup({ runtime: bundling(Buffer.alloc(MAX_BUNDLE_BYTES + 1)) });
      const out = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      expect(out.version).toMatchObject({ status: 'FAILED', active: false });
      expect(out.version.buildLog).toContain('limit');
    });
  });

  describe('CRUD', () => {
    it('creates, reads, updates and soft-deletes; the same slug can be created again', async () => {
      const { svc, prisma } = setup();
      await svc.create('proj-a', { slug: 'hello', authMode: 'user' }, 'owner-a');
      await expect(svc.create('proj-a', { slug: 'hello' }, 'owner-a')).rejects.toBeInstanceOf(ConflictException);
      await expect(svc.get('proj-a', 'hello', 'owner-a')).resolves.toMatchObject({ authMode: 'user' });
      await expect(svc.update('proj-a', 'hello', { enabled: false, authMode: 'public' }, 'owner-a')).resolves.toMatchObject({ enabled: false, authMode: 'public' });
      await expect(svc.update('proj-a', 'hello', { authMode: 'root' }, 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.remove('proj-a', 'hello', 'owner-a')).resolves.toMatchObject({ deleted: true });
      await expect(svc.get('proj-a', 'hello', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.list('proj-a', 'owner-a')).resolves.toEqual([]);
      const again = await svc.create('proj-a', { slug: 'hello' }, 'owner-a');
      expect(again).toMatchObject({ slug: 'hello', authMode: 'key', enabled: true, activeVersion: null });
      expect(prisma.edgeFunction.rows).toHaveLength(1);
    });

    it('a function created again does not keep the options of the deleted one', async () => {
      const { svc, prisma } = setup();
      await svc.create('proj-a', { slug: 'hello', authMode: 'public' }, 'owner-a');
      await svc.update('proj-a', 'hello', { rateLimit: { perMinute: 5 } }, 'owner-a');
      await svc.remove('proj-a', 'hello', 'owner-a');
      await svc.create('proj-a', { slug: 'hello' }, 'owner-a');
      expect(prisma.edgeFunction.rows[0].invokeOptions).toBe(Prisma.DbNull);
    });

    it('a build cut off by a restart reads as failed, a running one as building', async () => {
      const { svc, prisma } = setup();
      await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      const row = prisma.edgeFunctionVersion.rows[0];
      Object.assign(row, { status: 'BUILDING', buildLog: null, createdAt: new Date(Date.now() - 60_000) });
      expect((await svc.versions('proj-a', 'hello', 'owner-a'))[0].status).toBe('BUILDING');
      row.createdAt = new Date(Date.now() - 6 * 60_000);
      expect((await svc.versions('proj-a', 'hello', 'owner-a'))[0]).toMatchObject({ status: 'FAILED', buildLog: 'The build was interrupted; deploy again.' });
    });

    it.each(['', 'Hello', '-x', 'a/b', 'a'.repeat(64), 'capability', 'secrets', '../x'])('refuses the slug %j', async (slug) => {
      const { svc } = setup();
      await expect(svc.create('proj-a', { slug }, 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.deploy('proj-a', slug, HELLO, {}, 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('access', () => {
    it('a member without the credentials permission can read but not change', async () => {
      const { svc } = setup();
      await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      const v = verbs(svc, 'proj-a', 'member-a');
      for (const name of READ_VERBS) await expect(v[name]()).resolves.toBeDefined();
      for (const name of WRITE_VERBS) await expect(v[name]()).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('no caller is refused', async () => {
      const { svc } = setup();
      for (const name of ALL_VERBS) await expect(verbs(svc, 'proj-a', undefined)[name]()).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('an unknown project is 404', async () => {
      const { svc } = setup();
      await expect(svc.list('nope', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('cross-project isolation, every verb', () => {
    it("no verb reaches another team's project", async () => {
      const { svc, prisma } = setup();
      await svc.deploy('proj-b', 'hello', HELLO, {}, 'owner-b');
      const before = JSON.stringify(prisma.edgeFunction.rows) + JSON.stringify(prisma.edgeFunctionVersion.rows);
      const v = verbs(svc, 'proj-b', 'owner-a');
      for (const name of ALL_VERBS) await expect(v[name]()).rejects.toBeInstanceOf(ForbiddenException);
      expect(JSON.stringify(prisma.edgeFunction.rows) + JSON.stringify(prisma.edgeFunctionVersion.rows)).toBe(before);
    });

    it("a slug that exists only in another project is not found through one's own project", async () => {
      const { svc } = setup();
      await svc.deploy('proj-b', 'only-b', HELLO, {}, 'owner-b');
      const v = verbs(svc, 'proj-a', 'owner-a', 'only-b');
      for (const name of ['get', 'update', 'remove', 'versions', 'activate'] as const) {
        await expect(v[name]()).rejects.toBeInstanceOf(NotFoundException);
      }
      await expect(svc.list('proj-a', 'owner-a')).resolves.toEqual([]);
    });

    it('the same slug in two projects is two functions with separate versions and artefact paths', async () => {
      const { svc, storage } = setup();
      const b = await svc.deploy('proj-b', 'hello', HELLO, {}, 'owner-b');
      const a = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
      expect(a.function.id).not.toBe(b.function.id);
      expect(a.version.number).toBe(1);
      const keys = storage.putPlatformObjectStream.mock.calls.map((c: any[]) => c[1] as string);
      expect(keys[0].startsWith('proj-b/')).toBe(true);
      expect(keys[1].startsWith('proj-a/')).toBe(true);
      await expect(svc.versions('proj-a', 'hello', 'owner-a')).resolves.toHaveLength(1);
      await svc.remove('proj-a', 'hello', 'owner-a');
      await expect(svc.get('proj-b', 'hello', 'owner-b')).resolves.toMatchObject({ slug: 'hello' });
    });

    it("activating cannot point a function at another function's version", async () => {
      const { svc, prisma } = setup({ runtime: READY_RUNTIME });
      await svc.deploy('proj-b', 'hello', HELLO, {}, 'owner-b');
      await svc.create('proj-a', { slug: 'hello' }, 'owner-a');
      await expect(svc.activate('proj-a', 'hello', 1, 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
      const a = prisma.edgeFunction.rows.find((r: any) => r.projectId === 'proj-a');
      expect(a.activeVersionId).toBeNull();
    });
  });

  it('a build does not start when the team behind the per-team build cap cannot be read (fail closed)', async () => {
    const build = jest.fn();
    const { svc, prisma } = setup({ runtime: { ...READY_RUNTIME, build } as any });
    const real = prisma.project.findUnique;
    prisma.project.findUnique = jest.fn(async (a: any) => (a?.select?.team ? Promise.reject(new Error('db down')) : real(a)));
    const out = await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
    expect(build).not.toHaveBeenCalled();
    expect(out.version.status).toBe('FAILED');
  });
});
