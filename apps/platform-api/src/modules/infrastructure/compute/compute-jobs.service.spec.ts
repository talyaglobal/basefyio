import { ComputeJobFailedError, ComputeJobTimeoutError, ComputeJobsService } from './compute-jobs.service';
import { computeSettings } from './compute-settings';
import { ComputeWorkerService } from './compute-worker.service';
import { FakeComputeKubeClient } from './compute-kube-client.fakes-spec';
import { FakeComputePrisma } from './compute-prisma.fakes-spec';
import { resetFieldCryptoKeyCacheForTests } from '../../../common/crypto/field-crypto';

const prevKey = process.env.DB_CRED_ENC_KEY;
beforeAll(() => {
  process.env.DB_CRED_ENC_KEY = 'a'.repeat(64);
  resetFieldCryptoKeyCacheForTests();
});
afterAll(() => {
  if (prevKey === undefined) delete process.env.DB_CRED_ENC_KEY;
  else process.env.DB_CRED_ENC_KEY = prevKey;
  resetFieldCryptoKeyCacheForTests();
});

const PROJECT = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const NAME = 'p-0f1e2d3c4b5a';
const NS = 'basefyio-compute';

function setup(env: Record<string, string> = {}) {
  const prisma = new FakeComputePrisma();
  const jobs = new ComputeJobsService(prisma as any);
  jobs.pollMs = 1;
  const kube = new FakeComputeKubeClient();
  const settings = () =>
    computeSettings({ COMPUTE_PG_IMAGE: 'pg-image', COMPUTE_READY_TIMEOUT_MS: '200', COMPUTE_HIBERNATE_TIMEOUT_MS: '200', ...env });
  const worker = new ComputeWorkerService(prisma as any, jobs, kube, settings);
  worker.driver!.pollMs = 1;
  return { prisma, jobs, kube, worker };
}

const provision = (jobs: ComputeJobsService, projectId = PROJECT, cluster = NAME, tier = 'micro') =>
  jobs.enqueue({ kind: 'provision', projectId, clusterName: cluster, payload: { tier }, idempotencyKey: `provision:${projectId}` });

async function pumpUntilIdle(worker: ComputeWorkerService) {
  await worker.pump();
  await worker.drain();
}

describe('ComputeJobsService: the queue', () => {
  it('an idempotency key answers the same job, never a second one', async () => {
    const { prisma, jobs } = setup();
    const a = await provision(jobs);
    const b = await provision(jobs);
    expect(b.id).toBe(a.id);
    expect(prisma.jobs).toHaveLength(1);
  });

  it('claims oldest first, one job per cluster at a time, within the global cap', async () => {
    const { jobs } = setup();
    const a1 = await jobs.enqueue({ kind: 'provision', projectId: 'a', clusterName: 'p-a', payload: { tier: 'micro' } });
    const a2 = await jobs.enqueue({ kind: 'delete', projectId: 'a', clusterName: 'p-a' });
    const b1 = await jobs.enqueue({ kind: 'provision', projectId: 'b', clusterName: 'p-b', payload: { tier: 'micro' } });
    const c1 = await jobs.enqueue({ kind: 'provision', projectId: 'c', clusterName: 'p-c', payload: { tier: 'micro' } });
    expect((await jobs.claimNext('w1', 2))?.id).toBe(a1.id);
    // a2 waits for a1 (same cluster); b1 is next.
    expect((await jobs.claimNext('w1', 2))?.id).toBe(b1.id);
    // Cap of 2 reached.
    expect(await jobs.claimNext('w1', 2)).toBeNull();
    await jobs.succeed(a1.id, {});
    expect((await jobs.claimNext('w1', 3))?.id).toBe(a2.id);
    expect((await jobs.claimNext('w1', 3))?.id).toBe(c1.id);
  });

  it('a claim counts an attempt and records the worker', async () => {
    const { jobs } = setup();
    const j = await provision(jobs);
    const claimed = await jobs.claimNext('worker-1', 3);
    expect(claimed).toMatchObject({ id: j.id, status: 'running', attempts: 1, workerId: 'worker-1' });
  });

  it('waitFor answers a finished job and raises a failed one', async () => {
    const { jobs } = setup();
    const ok = await provision(jobs);
    await jobs.succeed(ok.id, { host: 'h' }, 'pw');
    await expect(jobs.waitFor(ok.id, { waitMs: 100, claimTimeoutMs: 100 })).resolves.toMatchObject({ status: 'succeeded' });
    const bad = await jobs.enqueue({ kind: 'wake', projectId: PROJECT, clusterName: NAME });
    await jobs.fail(bad.id, 'boom');
    await expect(jobs.waitFor(bad.id, { waitMs: 100, claimTimeoutMs: 100 })).rejects.toBeInstanceOf(ComputeJobFailedError);
  });

  it('cancels a job no worker picked up in time, so a late worker never runs it', async () => {
    const { jobs, prisma } = setup();
    const j = await provision(jobs);
    const err = await jobs.waitFor(j.id, { waitMs: 1_000, claimTimeoutMs: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(ComputeJobTimeoutError);
    expect(err.claimed).toBe(false);
    expect(prisma.jobs[0]).toMatchObject({ status: 'failed' });
    expect(await jobs.claimNext('late', 3)).toBeNull();
  });

  it('a running job past the wait is reported as claimed and left to finish', async () => {
    const { jobs, prisma } = setup();
    const j = await provision(jobs);
    await jobs.claimNext('w', 3);
    const err = await jobs.waitFor(j.id, { waitMs: 5, claimTimeoutMs: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(ComputeJobTimeoutError);
    expect(err.claimed).toBe(true);
    expect(prisma.jobs[0].status).toBe('running');
  });

  it('the provision password is handed out once', async () => {
    const { jobs, prisma } = setup();
    const j = await provision(jobs);
    await jobs.succeed(j.id, { host: 'h' }, 'pw-1');
    expect(prisma.jobs[0].secret).toMatch(/^enc:v1:/);
    expect(await jobs.takeSecret(j.id)).toBe('pw-1');
    expect(prisma.jobs[0].secret).toBeNull();
    expect(await jobs.takeSecret(j.id)).toBeNull();
  });

  it('clears passwords nobody collected after ten minutes', async () => {
    const { jobs, prisma } = setup();
    const j = await provision(jobs);
    await jobs.succeed(j.id, {}, 'pw');
    expect(await jobs.scrubSecrets(Date.now() + 5 * 60_000)).toBe(0);
    expect(await jobs.scrubSecrets(Date.now() + 11 * 60_000)).toBe(1);
    expect(prisma.jobs[0].secret).toBeNull();
  });

  it('requeues the job of a dead worker until its attempts are used, then fails it', async () => {
    const { jobs, prisma } = setup();
    await provision(jobs);
    await jobs.claimNext('dead', 3);
    const later = Date.now() + 2 * 60_000;
    expect(await jobs.reapStale(2, later)).toEqual({ requeued: 1, failed: 0 });
    expect(prisma.jobs[0]).toMatchObject({ status: 'queued', workerId: null });
    await jobs.claimNext('dead-again', 3);
    expect(await jobs.reapStale(2, Date.now() + 2 * 60_000)).toEqual({ requeued: 0, failed: 1 });
    expect(prisma.jobs[0]).toMatchObject({ status: 'failed', error: 'worker stopped after 2 attempt(s)' });
  });

  it('fails a job nobody claimed for ten minutes', async () => {
    const { jobs, prisma } = setup();
    await provision(jobs);
    expect(await jobs.reapStale(2, Date.now() + 11 * 60_000)).toEqual({ requeued: 0, failed: 1 });
    expect(prisma.jobs[0].error).toBe('no compute worker took the job');
  });

  it('a requeued job gets its full time in the queue again, however old it is', async () => {
    const { jobs, prisma } = setup();
    await provision(jobs);
    await jobs.claimNext('dead', 3);
    const later = Date.now() + 30 * 60_000;
    expect(await jobs.reapStale(2, later)).toEqual({ requeued: 1, failed: 0 });
    expect(await jobs.reapStale(2, later + 5 * 60_000)).toEqual({ requeued: 0, failed: 0 });
    expect(prisma.jobs[0].status).toBe('queued');
    expect(await jobs.reapStale(2, later + 11 * 60_000)).toEqual({ requeued: 0, failed: 1 });
  });

  it('an attempt that lost the job writes nothing over the attempt that holds it', async () => {
    const { jobs, prisma } = setup();
    await provision(jobs);
    const first = (await jobs.claimNext('slow', 3))!;
    await jobs.reapStale(3, Date.now() + 2 * 60_000);
    const second = (await jobs.claimNext('slow', 3))!;
    expect(await jobs.owns(first)).toBe(false);
    expect(await jobs.owns(second)).toBe(true);
    await jobs.fail(first.id, 'late', first);
    await jobs.succeed(first.id, { late: true }, 'pw', first);
    expect(prisma.jobs[0]).toMatchObject({ status: 'running', error: null, result: null, secret: null });
    await jobs.succeed(second.id, { ok: true }, 'pw', second);
    expect(prisma.jobs[0]).toMatchObject({ status: 'succeeded', result: { ok: true } });
  });
});

describe('ComputeWorkerService against a fake Kubernetes', () => {
  it('runs a provision: cluster healthy, result without the password, password stored apart', async () => {
    const { jobs, prisma, kube, worker } = setup();
    const j = await provision(jobs);
    await pumpUntilIdle(worker);
    const row = prisma.jobs[0];
    expect(row).toMatchObject({ id: j.id, status: 'succeeded' });
    expect(row.result).toEqual({
      host: `${NAME}-rw.${NS}.svc`,
      port: 5432,
      adminUser: 'postgres',
      containerName: NAME,
      volumeName: `${NAME}-1`,
      cpuMillis: 250,
      memoryMb: 512,
    });
    expect(JSON.stringify(row.result)).not.toMatch(/password/i);
    expect(await jobs.takeSecret(j.id)).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(kube.cluster(NAME)).toBeDefined();
  });

  it('fails closed: a provision that times out removes its cluster, volume and secret', async () => {
    const { jobs, prisma, kube, worker } = setup({ COMPUTE_READY_TIMEOUT_MS: '10' });
    kube.neverReady = true;
    await provision(jobs);
    await pumpUntilIdle(worker);
    expect(prisma.jobs[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/did not finish/) });
    expect([...kube.objects.keys()]).toEqual([]);
  });

  it('a failed attempt that lost its job leaves the cluster to the attempt that holds it', async () => {
    const { jobs, prisma, kube, worker } = setup();
    await provision(jobs);
    const first = (await jobs.claimNext('slow', 3))!;
    await worker.driver!.provision(PROJECT, 'micro');
    await jobs.reapStale(3, Date.now() + 2 * 60_000);
    await jobs.claimNext('other', 3);
    jest.spyOn(worker.driver!, 'provision').mockRejectedValueOnce(new Error('timed out'));
    await worker.run(first);
    expect(kube.cluster(NAME)).toBeDefined();
    expect(prisma.jobs[0]).toMatchObject({ status: 'running', workerId: 'other' });
  });

  it('a quota refusal the operator reports fails the provision at once (not after the ready timeout) and removes the cluster', async () => {
    const { jobs, prisma, kube, worker } = setup({ COMPUTE_READY_TIMEOUT_MS: '60000' });
    kube.neverReady = true;
    const realCreate = kube.create.bind(kube);
    kube.create = async (kind: any, ns: string, body: any) => {
      const out = await realCreate(kind, ns, body);
      if (kind === 'clusters') {
        kube.cluster(body.metadata.name).status = {
          phase: 'Setting up primary',
          phaseReason: 'persistentvolumeclaims "p-0f1e2d3c4b5a-1" is forbidden: exceeded quota: compute-quota',
        };
      }
      return out;
    };
    const started = Date.now();
    await provision(jobs);
    await pumpUntilIdle(worker);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(prisma.jobs[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/^compute quota exceeded/) });
    expect([...kube.objects.keys()]).toEqual([]);
  });

  it('a provision retried after its worker died adopts the cluster: one cluster, one secret', async () => {
    const { jobs, prisma, kube, worker } = setup();
    await provision(jobs);
    // The first worker created the cluster and died before recording anything.
    await jobs.claimNext('dead', 3);
    await worker.driver!.provision(PROJECT, 'micro');
    await jobs.reapStale(2, Date.now() + 2 * 60_000);
    await pumpUntilIdle(worker);
    expect(prisma.jobs[0]).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(kube.calls.filter((c) => c.op === 'create' && c.kind === 'clusters')).toHaveLength(1);
    expect(kube.calls.filter((c) => c.op === 'create' && c.kind === 'secrets')).toHaveLength(1);
  });

  it('runs resize, hibernate and wake', async () => {
    const { jobs, prisma, kube, worker } = setup();
    await provision(jobs);
    await pumpUntilIdle(worker);
    await jobs.enqueue({ kind: 'resize', projectId: PROJECT, clusterName: NAME, payload: { tier: 'medium' } });
    await pumpUntilIdle(worker);
    expect(kube.cluster(NAME).spec.resources.limits).toEqual({ cpu: '1', memory: '2Gi' });
    await jobs.enqueue({ kind: 'hibernate', projectId: PROJECT, clusterName: NAME });
    await pumpUntilIdle(worker);
    expect(kube.cluster(NAME).metadata.annotations['cnpg.io/hibernation']).toBe('on');
    await jobs.enqueue({ kind: 'wake', projectId: PROJECT, clusterName: NAME });
    await pumpUntilIdle(worker);
    expect(prisma.jobs.map((j) => [j.kind, j.status])).toEqual([
      ['provision', 'succeeded'],
      ['resize', 'succeeded'],
      ['hibernate', 'succeeded'],
      ['wake', 'succeeded'],
    ]);
  });

  it('refuses a resize to an unknown size', async () => {
    const { jobs, prisma, worker } = setup();
    await provision(jobs);
    await pumpUntilIdle(worker);
    await jobs.enqueue({ kind: 'resize', projectId: PROJECT, clusterName: NAME, payload: { tier: 'shared' } });
    await pumpUntilIdle(worker);
    expect(prisma.jobs[1]).toMatchObject({ status: 'failed', error: 'invalid tier "shared"' });
  });

  it('deletes the cluster of a project that does not exist, and refuses while the project exists', async () => {
    const { jobs, prisma, kube, worker } = setup();
    await provision(jobs);
    await pumpUntilIdle(worker);
    prisma.projects.push({ id: PROJECT });
    await jobs.enqueue({ kind: 'delete', projectId: PROJECT, clusterName: NAME });
    await pumpUntilIdle(worker);
    expect(prisma.jobs[1]).toMatchObject({ status: 'failed', error: `refused: project ${PROJECT} still exists` });
    expect(kube.cluster(NAME)).toBeDefined();
    prisma.projects.length = 0;
    await jobs.enqueue({ kind: 'delete', projectId: PROJECT, clusterName: NAME });
    await pumpUntilIdle(worker);
    expect(prisma.jobs[2].status).toBe('succeeded');
    expect([...kube.objects.keys()]).toEqual([]);
  });

  it('a delete queued behind a running provision waits for it', async () => {
    const { jobs, prisma, kube, worker } = setup();
    kube.readyAfterPolls = 5;
    await provision(jobs);
    await jobs.enqueue({ kind: 'delete', projectId: PROJECT, clusterName: NAME });
    await pumpUntilIdle(worker);
    expect(prisma.jobs[0].status).toBe('succeeded');
    expect(prisma.jobs[1].status).toBe('queued');
    await pumpUntilIdle(worker);
    expect(prisma.jobs[1].status).toBe('succeeded');
    expect(kube.cluster(NAME)).toBeUndefined();
  });

  describe('purge of a project in the trash', () => {
    async function provisioned(env: Record<string, string> = {}) {
      const t = setup(env);
      await provision(t.jobs);
      await pumpUntilIdle(t.worker);
      t.prisma.infrastructure.push({ id: 'i1', pgContainerName: NAME, status: 'ACTIVE' });
      return t;
    }
    const purge = (jobs: ComputeJobsService) =>
      jobs.enqueue({ kind: 'delete', projectId: PROJECT, clusterName: NAME, payload: { purge: true } });

    it('is refused while the project is not in the trash', async () => {
      const { jobs, prisma, kube, worker } = await provisioned();
      prisma.projects.push({ id: PROJECT, status: 'ACTIVE' });
      await purge(jobs);
      await pumpUntilIdle(worker);
      expect(prisma.jobs[1]).toMatchObject({ status: 'failed', error: `refused: project ${PROJECT} still exists (status ACTIVE, not in the trash)` });
      expect(kube.cluster(NAME).metadata.labels['basefyio.com/retained']).toBeUndefined();
    });

    it('a delete without purge is still refused for a project in the trash', async () => {
      const { jobs, prisma, kube, worker } = await provisioned();
      prisma.projects.push({ id: PROJECT, status: 'DELETED' });
      await jobs.enqueue({ kind: 'delete', projectId: PROJECT, clusterName: NAME });
      await pumpUntilIdle(worker);
      expect(prisma.jobs[1]).toMatchObject({ status: 'failed', error: `refused: project ${PROJECT} still exists` });
      expect(kube.cluster(NAME)).toBeDefined();
    });

    it('COMPUTE_DELETE_VOLUMES off (default): the instance is kept hibernated, retained, volume and secret in place', async () => {
      const { jobs, prisma, kube, worker } = await provisioned();
      prisma.projects.push({ id: PROJECT, status: 'DELETED' });
      await purge(jobs);
      await pumpUntilIdle(worker);
      expect(prisma.jobs[1]).toMatchObject({ status: 'succeeded', result: { retained: true } });
      const c = kube.cluster(NAME);
      expect(c.metadata.labels['basefyio.com/retained']).toBe('purged');
      expect(c.metadata.annotations['cnpg.io/hibernation']).toBe('on');
      expect(c.metadata.annotations['basefyio.com/purged-at']).toMatch(/^\d{4}-/);
      expect(kube.calls.filter((x) => x.op === 'delete')).toEqual([]);
      expect(prisma.infrastructure[0].status).toBe('STOPPED');
      // The row is deleted afterwards; the reaper must still never take the retained instance.
      prisma.projects.length = 0;
      prisma.infrastructure.length = 0;
      expect(await worker.reapUnclaimedClusters(Date.now() + 60 * 60_000)).toEqual([]);
      expect(kube.cluster(NAME)).toBeDefined();
    });

    it('a wake after a retained purge (restore) clears the retained mark, so the reaper and capacity treat it as live', async () => {
      const { jobs, prisma, kube, worker } = await provisioned();
      prisma.projects.push({ id: PROJECT, status: 'DELETED' });
      await purge(jobs);
      await pumpUntilIdle(worker);
      await jobs.enqueue({ kind: 'wake', projectId: PROJECT, clusterName: NAME });
      await pumpUntilIdle(worker);
      const c = kube.cluster(NAME);
      expect(c.metadata.labels['basefyio.com/retained']).toBeUndefined();
      expect(c.metadata.annotations['basefyio.com/purged-at']).toBeUndefined();
      expect(c.metadata.annotations['cnpg.io/hibernation']).toBe('off');
    });

    it('COMPUTE_DELETE_VOLUMES=on: the cluster, its volume and its secret are deleted', async () => {
      const { jobs, prisma, kube, worker } = await provisioned({ COMPUTE_DELETE_VOLUMES: 'on' });
      prisma.projects.push({ id: PROJECT, status: 'DELETED' });
      await purge(jobs);
      await pumpUntilIdle(worker);
      expect(prisma.jobs[1]).toMatchObject({ status: 'succeeded', result: { retained: false } });
      expect([...kube.objects.keys()]).toEqual([]);
    });

    it('refuses a cluster name that is not the project\'s', async () => {
      const { jobs, prisma, kube, worker } = await provisioned();
      prisma.projects.push({ id: PROJECT, status: 'DELETED' });
      await jobs.enqueue({ kind: 'delete', projectId: PROJECT, clusterName: 'p-aaaaaaaaaaaa', payload: { purge: true } });
      await pumpUntilIdle(worker);
      expect(prisma.jobs[1]).toMatchObject({ status: 'failed', error: 'cluster name does not match the project' });
      expect(kube.cluster(NAME)).toBeDefined();
    });

    it('hibernate and wake keep the infrastructure row in step', async () => {
      const { jobs, prisma, worker } = await provisioned();
      await jobs.enqueue({ kind: 'hibernate', projectId: PROJECT, clusterName: NAME });
      await pumpUntilIdle(worker);
      expect(prisma.infrastructure[0].status).toBe('STOPPED');
      await jobs.enqueue({ kind: 'wake', projectId: PROJECT, clusterName: NAME });
      await pumpUntilIdle(worker);
      expect(prisma.infrastructure[0].status).toBe('ACTIVE');
    });
  });

  describe('releasing retained instances an operator removed', () => {
    it('records a release for a retained cluster that no longer exists, and only for that one', async () => {
      const { jobs, prisma, kube, worker } = setup();
      kube.seedCluster('p-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 60_000); // still there
      for (const name of ['p-aaaaaaaaaaaa', 'p-bbbbbbbbbbbb']) {
        await jobs.recordDone({ kind: 'delete', projectId: 'x', clusterName: name, payload: { reaped: true }, result: { retained: true } });
      }
      expect(await worker.releaseRemovedRetained()).toEqual(['p-bbbbbbbbbbbb']);
      expect(prisma.jobs[2]).toMatchObject({ clusterName: 'p-bbbbbbbbbbbb', status: 'succeeded', payload: { released: true }, result: { retained: false } });
      // Once released it is not released again.
      expect(await worker.releaseRemovedRetained()).toEqual([]);
    });
  });

  describe('reaper', () => {
    const OLD = 16 * 60_000;
    it('COMPUTE_DELETE_VOLUMES off (default): an unclaimed cluster is retained (labelled, hibernated), never deleted, and recorded', async () => {
      const { prisma, kube, worker } = setup();
      // E.g. a trashed project whose row went with its team: no project row, no infrastructure row, no label.
      kube.seedCluster('p-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', OLD);
      expect(await worker.reapUnclaimedClusters()).toEqual(['p-aaaaaaaaaaaa']);
      const c = kube.cluster('p-aaaaaaaaaaaa');
      expect(c).toBeDefined();
      expect(c.metadata.labels['basefyio.com/retained']).toBe('reaped');
      expect(c.metadata.annotations['cnpg.io/hibernation']).toBe('on');
      expect(kube.calls.filter((x) => x.op === 'delete')).toEqual([]);
      expect(prisma.jobs).toEqual([
        expect.objectContaining({ kind: 'delete', clusterName: 'p-aaaaaaaaaaaa', status: 'succeeded', payload: { reaped: true }, result: { retained: true } }),
      ]);
      // Retained once: the next round leaves it alone.
      expect(await worker.reapUnclaimedClusters()).toEqual([]);
    });

    it('removes a cluster no project claimed within 15 minutes, and only that one (COMPUTE_DELETE_VOLUMES=on)', async () => {
      const { prisma, kube, worker } = setup({ COMPUTE_DELETE_VOLUMES: 'on' });
      kube.seedCluster('p-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', OLD); // orphan: reaped
      kube.seedCluster('p-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', OLD); // project exists
      kube.seedCluster('p-cccccccccccc', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 5 * 60_000); // too young
      kube.seedCluster('p-dddddddddddd', 'dddddddd-dddd-dddd-dddd-dddddddddddd', OLD); // named by an infrastructure row
      kube.seedCluster('p-eeeeeeeeeeee', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', OLD); // job in flight
      prisma.projects.push({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' });
      prisma.infrastructure.push({ id: 'i1', pgContainerName: 'p-dddddddddddd' });
      prisma.jobs.push({ id: 'j1', clusterName: 'p-eeeeeeeeeeee', status: 'running', kind: 'resize', createdAt: new Date() });
      expect(await worker.reapUnclaimedClusters()).toEqual(['p-aaaaaaaaaaaa']);
      expect(kube.cluster('p-aaaaaaaaaaaa')).toBeUndefined();
      expect(kube.cluster('p-bbbbbbbbbbbb')).toBeDefined();
      expect(kube.cluster('p-cccccccccccc')).toBeDefined();
      expect(kube.cluster('p-dddddddddddd')).toBeDefined();
      expect(kube.cluster('p-eeeeeeeeeeee')).toBeDefined();
    });

    it('removes at most five per round', async () => {
      const { kube, worker } = setup({ COMPUTE_DELETE_VOLUMES: 'on' });
      for (let i = 0; i < 7; i++) kube.seedCluster(`p-00000000000${i}`, `0000000${i}-0000-0000-0000-000000000000`, OLD);
      expect(await worker.reapUnclaimedClusters()).toHaveLength(5);
    });
  });

  it('without a ServiceAccount token the worker runs nothing', async () => {
    const prisma = new FakeComputePrisma();
    const jobs = new ComputeJobsService(prisma as any);
    const worker = new ComputeWorkerService(prisma as any, jobs, null);
    await provision(jobs);
    worker.onApplicationBootstrap();
    await worker.pump();
    expect(prisma.jobs[0].status).toBe('queued');
    expect(await worker.reapUnclaimedClusters()).toEqual([]);
    worker.onApplicationShutdown();
  });
});

describe('KubernetesJobDriver: trash, restore and purge as the API queues them', () => {
  it('hibernate is queued, wake and purge wait for the worker', async () => {
    const { KubernetesJobDriver } = await import('./kubernetes-job-driver');
    const { jobs, prisma, worker } = setup();
    await provision(jobs);
    await pumpUntilIdle(worker);
    const api = new KubernetesJobDriver(jobs, () => computeSettings({ COMPUTE_JOB_WAIT_MS: '5000' }));
    const until = async <T>(p: Promise<T>) => {
      let done = false;
      p.finally(() => (done = true)).catch(() => undefined);
      while (!done) await pumpUntilIdle(worker);
      return p;
    };

    await api.hibernate(PROJECT, NAME);
    expect(prisma.jobs[1]).toMatchObject({ kind: 'hibernate', status: 'queued' });
    await until(api.wake(PROJECT, NAME));
    expect(prisma.jobs.map((j) => [j.kind, j.status])).toEqual([
      ['provision', 'succeeded'],
      ['hibernate', 'succeeded'],
      ['wake', 'succeeded'],
    ]);

    prisma.projects.push({ id: PROJECT, status: 'DELETED' });
    await expect(until(api.purge(PROJECT, NAME))).resolves.toEqual({ retained: true });
  });
});
