import { EdgeFunctionsCleanupService } from './edge-functions-cleanup.service';
import { FUNCTIONS_BUCKET } from './edge-functions.constants';
import { fakePrisma } from './edge-functions.fakespec';

/** A storage double whose every method is a mock, so "no storage call at all" can be asserted. */
function fakeStorage(keys: string[]) {
  const objects = new Set(keys.map((k) => `${FUNCTIONS_BUCKET}/${k}`));
  const storage = {
    objects,
    listPlatformObjects: jest.fn(async (bucket: string, prefix: string) =>
      [...objects].filter((o) => o.startsWith(`${bucket}/${prefix}`)).map((o) => ({ name: o.slice(bucket.length + 1), size: 1, lastModified: new Date() })),
    ),
    removePlatformObject: jest.fn(async (bucket: string, key: string) => {
      objects.delete(`${bucket}/${key}`);
    }),
    ensurePlatformBucket: jest.fn(async () => undefined),
    putPlatformObjectStream: jest.fn(async () => undefined),
  };
  const calls = () =>
    [storage.listPlatformObjects, storage.removePlatformObject, storage.ensurePlatformBucket, storage.putPlatformObjectStream].reduce(
      (n, m) => n + m.mock.calls.length,
      0,
    );
  return Object.assign(storage, { calls });
}

function seed(prisma: any, projectId: string, opts: { functions?: boolean; secrets?: boolean } = {}) {
  if (opts.secrets !== false) {
    prisma.projectFunctionSecret.rows.push({ id: `s-${projectId}`, projectId, name: 'STRIPE_KEY', valueEnc: 'enc', digest: 'd' });
  }
  if (opts.functions !== false) {
    prisma.edgeFunction.rows.push({ id: `f-${projectId}`, projectId, slug: 'hello' });
    prisma.edgeFunctionSchedule.rows.push({ id: `sch-${projectId}`, projectId, functionId: `f-${projectId}`, cron: '* * * * *' });
    prisma.edgeFunctionVersion.rows.push({ id: `v-${projectId}`, functionId: `f-${projectId}`, projectId, number: 1, sourceKey: `${projectId}/f/v.tar.gz` });
  }
}

const TABLES = ['projectFunctionSecret', 'edgeFunction', 'edgeFunctionVersion', 'edgeFunctionSchedule'];
const projectIds = (prisma: any, t: string) => prisma[t].rows.map((r: any) => r.projectId).sort();

describe('EdgeFunctionsCleanupService.removeProjectData', () => {
  it("also removes the project's call history, and a failure there does not hold up the teardown", async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    const invocations = { removeProject: jest.fn(async () => { throw new Error('table missing'); }) };
    const svc = new EdgeFunctionsCleanupService(prisma, fakeStorage(['proj-a/f/v.tar.gz']) as any, invocations as any);
    await expect(svc.removeProjectData('proj-a')).resolves.toMatchObject({ functions: 1, versions: 1 });
    expect(invocations.removeProject).toHaveBeenCalledWith('proj-a');
  });

  it('makes no storage call and deletes nothing for a project that has no Functions data', async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-b');
    // Even a broken storage must not matter: it is never reached.
    const storage = fakeStorage(['proj-b/f/v.tar.gz']);
    storage.listPlatformObjects.mockRejectedValue(new Error('minio down'));
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);

    await expect(svc.removeProjectData('proj-a')).resolves.toEqual({ secrets: 0, versions: 0, functions: 0, objects: 0 });

    expect(storage.calls()).toBe(0);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    for (const t of TABLES) {
      expect(prisma[t].deleteMany).not.toHaveBeenCalled();
      expect(projectIds(prisma, t)).toEqual(['proj-b']);
    }
  });

  it("removes the project's secrets, functions, versions and artefacts, and nothing of another project", async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    seed(prisma, 'proj-b');
    const storage = fakeStorage(['proj-a/f/v.tar.gz', 'proj-a/f/v.js', 'proj-b/f/v.tar.gz', 'proj-ab/f/v.tar.gz']);
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);

    await expect(svc.removeProjectData('proj-a')).resolves.toEqual({ secrets: 1, versions: 1, functions: 1, objects: 2 });

    expect(storage.listPlatformObjects).toHaveBeenCalledWith(FUNCTIONS_BUCKET, 'proj-a/');
    for (const t of TABLES) expect(projectIds(prisma, t)).toEqual(['proj-b']);
    expect([...storage.objects].sort()).toEqual([`${FUNCTIONS_BUCKET}/proj-ab/f/v.tar.gz`, `${FUNCTIONS_BUCKET}/proj-b/f/v.tar.gz`]);
  });

  it('removes the artefacts before the rows', async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    const storage = fakeStorage(['proj-a/f/v.tar.gz']);
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);
    await svc.removeProjectData('proj-a');
    const removed = storage.removePlatformObject.mock.invocationCallOrder[0];
    for (const t of TABLES) expect(prisma[t].deleteMany.mock.invocationCallOrder[0]).toBeGreaterThan(removed);
  });

  it('keeps every row when storage fails half-way, and a second run finishes the job', async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    const storage = fakeStorage(['proj-a/f/v1.tar.gz', 'proj-a/f/v2.tar.gz', 'proj-a/f/v3.tar.gz']);
    storage.removePlatformObject
      .mockImplementationOnce(async (bucket: string, key: string) => {
        storage.objects.delete(`${bucket}/${key}`);
      })
      .mockRejectedValueOnce(new Error('minio down'));
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);

    await expect(svc.removeProjectData('proj-a')).rejects.toThrow('minio down');
    // One artefact went, two are left, and the rows that point the retry at them are all there.
    expect(storage.objects.size).toBe(2);
    for (const t of TABLES) expect(projectIds(prisma, t)).toEqual(['proj-a']);

    await expect(svc.removeProjectData('proj-a')).resolves.toEqual({ secrets: 1, versions: 1, functions: 1, objects: 2 });
    expect(storage.objects.size).toBe(0);
    for (const t of TABLES) expect(prisma[t].rows).toEqual([]);
  });

  it('keeps every row when the artefacts cannot even be listed', async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    const storage = fakeStorage(['proj-a/f/v.tar.gz']);
    storage.listPlatformObjects.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);
    await expect(svc.removeProjectData('proj-a')).rejects.toThrow('ECONNREFUSED');
    for (const t of TABLES) expect(projectIds(prisma, t)).toEqual(['proj-a']);
    expect(storage.objects.size).toBe(1);
  });

  it('removes secrets of a project that never had a function without calling storage', async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a', { functions: false });
    const storage = fakeStorage([]);
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);
    await expect(svc.removeProjectData('proj-a')).resolves.toEqual({ secrets: 1, versions: 0, functions: 0, objects: 0 });
    expect(storage.calls()).toBe(0);
    expect(prisma.projectFunctionSecret.rows).toEqual([]);
  });

  it('succeeds when the functions bucket was never created', async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    const storage = fakeStorage([]);
    storage.listPlatformObjects.mockRejectedValueOnce(Object.assign(new Error('The specified bucket does not exist'), { code: 'NoSuchBucket' }));
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);
    await expect(svc.removeProjectData('proj-a')).resolves.toMatchObject({ secrets: 1, functions: 1, objects: 0 });
  });

  it('refuses an empty project id (it would match every project)', async () => {
    const storage = fakeStorage([]);
    const svc = new EdgeFunctionsCleanupService(fakePrisma(), storage as any);
    await expect(svc.removeProjectData('')).rejects.toThrow();
    expect(storage.calls()).toBe(0);
  });
});
