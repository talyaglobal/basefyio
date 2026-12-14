import { EdgeFunctionsCleanupService } from './edge-functions-cleanup.service';
import { FUNCTIONS_BUCKET } from './edge-functions.constants';
import { fakePrisma } from './edge-functions.fakespec';

function fakeStorage(keys: string[]) {
  const objects = new Set(keys.map((k) => `${FUNCTIONS_BUCKET}/${k}`));
  return {
    objects,
    listPlatformObjects: jest.fn(async (bucket: string, prefix: string) =>
      [...objects].filter((o) => o.startsWith(`${bucket}/${prefix}`)).map((o) => ({ name: o.slice(bucket.length + 1), size: 1, lastModified: new Date() })),
    ),
    removePlatformObject: jest.fn(async (bucket: string, key: string) => {
      objects.delete(`${bucket}/${key}`);
    }),
  };
}

function seed(prisma: any, projectId: string) {
  prisma.projectFunctionSecret.rows.push({ id: `s-${projectId}`, projectId, name: 'STRIPE_KEY', valueEnc: 'enc', digest: 'd' });
  prisma.edgeFunction.rows.push({ id: `f-${projectId}`, projectId, slug: 'hello' });
  prisma.edgeFunctionVersion.rows.push({ id: `v-${projectId}`, functionId: `f-${projectId}`, projectId, number: 1, sourceKey: `${projectId}/f/v.tar.gz` });
}

describe('EdgeFunctionsCleanupService.removeProjectData', () => {
  it("removes the project's secrets, functions, versions and artefacts, and nothing of another project", async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    seed(prisma, 'proj-b');
    const storage = fakeStorage(['proj-a/f/v.tar.gz', 'proj-a/f/v.js', 'proj-b/f/v.tar.gz', 'proj-ab/f/v.tar.gz']);
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);

    await expect(svc.removeProjectData('proj-a')).resolves.toEqual({ secrets: 1, versions: 1, functions: 1, objects: 2 });

    expect(storage.listPlatformObjects).toHaveBeenCalledWith(FUNCTIONS_BUCKET, 'proj-a/');
    for (const t of ['projectFunctionSecret', 'edgeFunction', 'edgeFunctionVersion']) {
      expect(prisma[t].rows.map((r: any) => r.projectId)).toEqual(['proj-b']);
    }
    expect([...storage.objects].sort()).toEqual([`${FUNCTIONS_BUCKET}/proj-ab/f/v.tar.gz`, `${FUNCTIONS_BUCKET}/proj-b/f/v.tar.gz`]);
  });

  it('succeeds when the functions bucket was never created', async () => {
    const prisma = fakePrisma();
    seed(prisma, 'proj-a');
    const storage = fakeStorage([]);
    storage.listPlatformObjects.mockRejectedValueOnce(Object.assign(new Error('The specified bucket does not exist'), { code: 'NoSuchBucket' }));
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);
    await expect(svc.removeProjectData('proj-a')).resolves.toMatchObject({ secrets: 1, objects: 0 });
  });

  it('throws when the artefacts cannot be removed, so the teardown keeps the project for a retry', async () => {
    const prisma = fakePrisma();
    const storage = fakeStorage(['proj-a/f/v.tar.gz']);
    storage.removePlatformObject.mockRejectedValueOnce(new Error('minio down'));
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any);
    await expect(svc.removeProjectData('proj-a')).rejects.toThrow('minio down');
  });

  it('refuses an empty project id (it would match every project)', async () => {
    const svc = new EdgeFunctionsCleanupService(fakePrisma(), fakeStorage([]) as any);
    await expect(svc.removeProjectData('')).rejects.toThrow();
  });
});
