import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { InfrastructureService } from '../infrastructure/infrastructure.service';
import { ComputeJobsService } from '../infrastructure/compute/compute-jobs.service';
import { ComputeWorkerService } from '../infrastructure/compute/compute-worker.service';
import { computeSettings } from '../infrastructure/compute/compute-settings';
import { clusterNameFor } from '../infrastructure/compute/cnpg-cluster';
import { FakeComputeKubeClient } from '../infrastructure/compute/compute-kube-client.fakes-spec';
import { FakeComputePrisma } from '../infrastructure/compute/compute-prisma.fakes-spec';
import { DEDICATED_PROVISION_FAILED_MESSAGE } from './project-compute';
import { processBootMode } from '../../boot-mode';
import { inlineComputeWorker } from '../infrastructure/compute/compute-settings';
import { resetFieldCryptoKeyCacheForTests } from '../../common/crypto/field-crypto';

/**
 * Dedicated compute through the kubernetes driver, end to end with a fake Kubernetes: the real
 * InfrastructureService queues a compute job, a ComputeWorkerService runs it, ProjectsService
 * creates the project on the new host or refuses it. And the proof that with every switch off
 * `compute-options` and create answer exactly what they answered before the driver existed.
 */
const TEAM = '2c2d9e3e-2b4b-4a5d-9c8e-1f2a3b4c5d6e';
const NS = 'basefyio-compute';
const ENV_KEYS = [
  'DEDICATED_DB_DRIVER',
  'COMPUTE_WORKER',
  'COMPUTE_JOB_WAIT_MS',
  'COMPUTE_JOB_CLAIM_TIMEOUT_MS',
  'COMPUTE_CANARY_TEAMS',
  'COMPUTE_PUBLIC',
  'ORG_PERMISSIONS_ENFORCED',
  'DB_CRED_ENC_KEY',
] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.ORG_PERMISSIONS_ENFORCED = 'off';
  process.env.DB_CRED_ENC_KEY = 'b'.repeat(64);
  resetFieldCryptoKeyCacheForTests();
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetFieldCryptoKeyCacheForTests();
});
beforeEach(() => {
  delete process.env.DEDICATED_DB_DRIVER;
  delete process.env.COMPUTE_WORKER;
  delete process.env.COMPUTE_CANARY_TEAMS;
  delete process.env.COMPUTE_PUBLIC;
});

function build(opts: { dedicatedEnabled: boolean; plan?: { dedicatedDb: boolean; displayName: string }; workerEnv?: Record<string, string> }) {
  const db = new FakeComputePrisma();
  const infraRows: any[] = [];
  (db.projectInfrastructure as any).upsert = jest.fn(async ({ create }: any) => {
    infraRows.push(create);
    return create;
  });
  const created: any[] = [];
  const hostDbs: Array<[string, string, number]> = [];
  const sharedDbs: string[] = [];

  const jobs = new ComputeJobsService(db as any);
  jobs.pollMs = 1;
  const config = { get: (k: string) => (k === 'docker.dedicatedDbEnabled' ? opts.dedicatedEnabled : undefined) } as any;
  const infra = new InfrastructureService(config, db as any, undefined, jobs);

  const kube = new FakeComputeKubeClient();
  const worker = new ComputeWorkerService(db as any, jobs, kube, () =>
    computeSettings({ COMPUTE_PG_IMAGE: 'pg-image', COMPUTE_READY_TIMEOUT_MS: '500', ...opts.workerEnv }),
  );
  worker.driver!.pollMs = 1;

  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = { log: () => {}, warn: () => {}, error: () => {} };
  svc.config = { get: (k: string) => ({ 'database.host': 'postgres', 'database.port': 5432 } as any)[k] };
  svc.prisma = {
    ...db,
    project: {
      ...db.project,
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }: any) => {
        created.push(data);
        db.projects.push({ id: data.id });
        return { ...data };
      }),
    },
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })), findMany: jest.fn(async () => []) },
    user: { findUnique: jest.fn(async () => null) },
    projectAuthConfig: { create: jest.fn(async () => ({})) },
  };
  const plan = opts.plan ?? { dedicatedDb: true, displayName: 'Pro' };
  svc.quota = {
    assertCanCreateProject: jest.fn(async () => undefined),
    getTeamPlan: jest.fn(async () => plan),
  };
  svc.infra = infra;
  svc.uniqueSlug = async () => 'commitcamp_x1';
  svc.newProjectStoragePrefix = async () => null;
  svc.uniqueDatabaseNameAndUser = async () => ({ dbName: 'kb_db1', dbUser: 'kb_user_u1' });
  svc.keycloak = {
    assertHealthy: async () => undefined,
    createRealm: jest.fn(async () => undefined),
    finishRealmSetup: jest.fn(async () => undefined),
    createClients: async () => ({ anonKey: 'anon', serviceKey: 'service' }),
    deleteRealm: jest.fn(async () => undefined),
  };
  svc.createDatabase = async (name: string) => void sharedDbs.push(name);
  svc.createDatabaseUser = async () => undefined;
  svc.applyRlsBootstrap = async () => undefined;
  svc.createDatabaseOnHost = jest.fn(async (name: string, host: string, port: number) => void hostDbs.push([name, host, port]));
  svc.createDatabaseUserOnHost = async () => undefined;
  svc.applyRlsBootstrapOnHost = async () => undefined;
  svc.sharedAdminTarget = () => ({ host: 'postgres', port: 5432, user: 'admin', password: 'x' });
  svc.provisioning = { installDefaultExtensions: async () => undefined };
  svc.applyNewRoleTimeouts = jest.fn(async () => undefined);
  svc.provisionReadonlyRole = async () => null;
  svc.activity = { append: async () => undefined };
  svc.realtime = { publish: async () => undefined };
  svc.usageService = { incrementProjectCount: async () => undefined };
  svc.pgbouncer = { regenerateConfig: async () => undefined };
  svc.dropDatabase = jest.fn(async () => undefined);
  svc.dropDatabaseUser = jest.fn(async () => undefined);
  svc.dropReadonlyRoleQuietly = jest.fn(async () => undefined);
  svc.assertTeamMember = jest.fn(async () => 'OWNER');
  return { svc: svc as ProjectsService, db, jobs, infra, kube, worker, created, hostDbs, sharedDbs, infraRows, keycloak: svc.keycloak };
}

/** Run the worker in the background, as its own process would, until stopped. */
function runWorker(worker: ComputeWorkerService) {
  let on = true;
  const loop = (async () => {
    while (on) {
      await worker.pump();
      await new Promise((r) => setTimeout(r, 1));
    }
  })();
  return async () => {
    on = false;
    await loop;
    await worker.drain();
    // Jobs queued at the very end (a discard) still run.
    await worker.pump();
    await worker.drain();
  };
}

async function honest503(promise: Promise<unknown>) {
  const err: any = await promise.then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(ServiceUnavailableException);
  expect(err.message).toBe(DEDICATED_PROVISION_FAILED_MESSAGE);
  expect(err.getResponse()).toMatchObject({ code: 'dedicated_compute_failed' });
  expect(JSON.stringify(err.getResponse())).not.toMatch(/cluster|kube|p-[0-9a-f]{12}/i);
}

const COMING_SOON_TIERS = [
  { id: 'shared', label: 'Shared', vcpu: null, memoryGb: null, available: true, reason: null },
  { id: 'micro', label: 'Micro', vcpu: 0.25, memoryGb: 0.5, available: false, reason: 'Coming soon' },
  { id: 'small', label: 'Small', vcpu: 0.5, memoryGb: 1, available: false, reason: 'Coming soon' },
  { id: 'medium', label: 'Medium', vcpu: 1, memoryGb: 2, available: false, reason: 'Coming soon' },
  { id: 'large', label: 'Large', vcpu: 2, memoryGb: 4, available: false, reason: 'Coming soon' },
  { id: 'xl', label: 'XL', vcpu: 4, memoryGb: 8, available: false, reason: 'Coming soon' },
];

describe('with every switch off, nothing changes (snapshot of today)', () => {
  it('this process is the API and runs no compute jobs', () => {
    expect(processBootMode()).toBe('api');
    expect(inlineComputeWorker()).toBe(false);
  });

  it.each([undefined, 'kubernetes'])('GET /projects/compute-options answers what it answered before (driver %s)', async (driver) => {
    if (driver) process.env.DEDICATED_DB_DRIVER = driver;
    const pro = build({ dedicatedEnabled: false, plan: { dedicatedDb: true, displayName: 'Pro' } });
    const free = build({ dedicatedEnabled: false, plan: { dedicatedDb: false, displayName: 'Free' } });
    expect(await pro.svc.computeOptions(TEAM, 'u1')).toEqual({
      region: 'eu-central',
      planAllowsDedicated: true,
      dedicatedAvailable: false,
      tiers: COMING_SOON_TIERS,
    });
    expect(await free.svc.computeOptions(TEAM, 'u1')).toEqual({
      region: 'eu-central',
      planAllowsDedicated: false,
      dedicatedAvailable: false,
      tiers: COMING_SOON_TIERS,
    });
    expect(pro.db.jobs).toHaveLength(0);
  });

  it('create with no size and with Shared: the same row as before, on the shared server, no job', async () => {
    const t = build({ dedicatedEnabled: false });
    await t.svc.create({ teamId: TEAM, name: 'commitcamp' } as any, 'u1');
    await t.svc.create({ teamId: TEAM, name: 'commitcamp2', computeTier: 'shared' } as any, 'u1');
    for (const row of t.created) {
      expect(row).toEqual({
        id: expect.any(String),
        name: expect.stringMatching(/^commitcamp2?$/),
        slug: 'commitcamp_x1',
        description: undefined,
        dbName: 'kb_db1',
        dbHost: 'postgres',
        dbPort: 5432,
        dbUser: 'kb_user_u1',
        dbPassword: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/),
        keycloakRealm: 'bf-commitcamp_x1',
        teamId: TEAM,
        createdBy: 'u1',
        importSource: 'MANUAL',
        databaseType: 'RELATIONAL',
        region: 'eu-central',
        computeTier: 'shared',
        dataApiEnabled: true,
        autoGrantNewTables: true,
        rlsOnNewTables: false,
        networkRestriction: { create: { enabled: false, tlsRequired: true } },
        dbReadonlyUser: null,
        dbReadonlyPassword: null,
        anonKey: 'anon',
        serviceKey: 'service',
        rlsBootstrappedAt: expect.any(Date),
      });
    }
    expect(t.sharedDbs).toEqual(['kb_db1', 'kb_db1']);
    expect(t.hostDbs).toHaveLength(0);
    expect(t.db.jobs).toHaveLength(0);
    expect(t.infraRows).toHaveLength(0);
  });

  it.each([undefined, 'kubernetes'])('a dedicated size is refused with the same 400 (driver %s)', async (driver) => {
    if (driver) process.env.DEDICATED_DB_DRIVER = driver;
    const t = build({ dedicatedEnabled: false });
    await expect(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1')).rejects.toThrow(
      new BadRequestException('Dedicated compute is not available yet. Create the project with Shared compute.'),
    );
    expect(t.created).toHaveLength(0);
    expect(t.db.jobs).toHaveLength(0);
  });

  it('the docker driver is still the default driver', () => {
    const t = build({ dedicatedEnabled: true });
    expect(t.infra.driver().name).toBe('docker');
    // Docker never answered in this test, so the old rule says no capacity.
    expect(t.infra.isDedicatedDbEnabled()).toBe(false);
  });
});

describe('canary gate (kubernetes driver)', () => {
  const OTHER = '9f9f9f9f-0000-4000-8000-000000000000';
  beforeEach(() => {
    process.env.DEDICATED_DB_DRIVER = 'kubernetes';
  });

  const offered = async (team: string) => {
    const t = build({ dedicatedEnabled: true });
    const o = await t.svc.computeOptions(team, 'u1');
    // XL (4 CPU) never fits the default budget (the canary quota, 2 CPU / 4 GiB): see the capacity test below.
    return o.tiers.filter((x) => x.id !== 'shared' && x.id !== 'xl').every((x) => x.available);
  };

  it('capacity: the default budget has no room for XL; a full pool marks each size at capacity and create refuses it', async () => {
    process.env.COMPUTE_CANARY_TEAMS = TEAM;
    const t = build({ dedicatedEnabled: true });
    const xl = (await t.svc.computeOptions(TEAM, 'u1')).tiers.find((x) => x.id === 'xl')!;
    expect(xl).toMatchObject({ available: false, reason: 'At capacity, contact us' });

    // Three active Small and one Micro (1750m / 3.5 GiB) leave room for one more Micro only.
    for (const [hex, cpu, mem] of [
      ['aaaaaaaaaaaa', 500, 1024],
      ['bbbbbbbbbbbb', 500, 1024],
      ['cccccccccccc', 500, 1024],
      ['dddddddddddd', 250, 512],
    ] as const) {
      t.db.infrastructure.push({
        pgContainerName: `p-${hex}`,
        pgContainerHost: `p-${hex}-rw.basefyio-compute.svc`,
        pgCpuMillis: cpu,
        pgMemoryMb: mem,
        status: 'ACTIVE',
      });
    }
    const tiers = (await t.svc.computeOptions(TEAM, 'u1')).tiers;
    expect(tiers.filter((x) => x.id !== 'shared').map((x) => [x.id, x.available])).toEqual([
      ['micro', true],
      ['small', false],
      ['medium', false],
      ['large', false],
      ['xl', false],
    ]);
    await expect(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'small' } as any, 'u1')).rejects.toThrow(
      'This compute size is at capacity right now. Choose a smaller size or Shared compute, or contact support.',
    );
    expect(t.db.jobs).toHaveLength(0);
  });

  it('with neither COMPUTE_CANARY_TEAMS nor COMPUTE_PUBLIC nobody is offered a size, even with DEDICATED_DB_ENABLED', async () => {
    const t = build({ dedicatedEnabled: true });
    expect(await t.svc.computeOptions(TEAM, 'u1')).toEqual({
      region: 'eu-central',
      planAllowsDedicated: true,
      dedicatedAvailable: false,
      tiers: COMING_SOON_TIERS,
    });
    await expect(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1')).rejects.toThrow(
      new BadRequestException('Dedicated compute is not available yet. Create the project with Shared compute.'),
    );
    expect(t.db.jobs).toHaveLength(0);
  });

  it('a team on the canary list is offered the sizes; another team is not, and its create is refused server-side', async () => {
    process.env.COMPUTE_CANARY_TEAMS = ` ${TEAM} , someone-else`;
    expect(await offered(TEAM)).toBe(true);
    expect(await offered(OTHER)).toBe(false);
    const t = build({ dedicatedEnabled: true });
    await expect(t.svc.create({ teamId: OTHER, name: 'commitcamp', computeTier: 'micro' } as any, 'u1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(t.db.jobs).toHaveLength(0);
  });

  it('COMPUTE_PUBLIC=on offers every team whose plan has one; the plan rule still applies', async () => {
    process.env.COMPUTE_PUBLIC = 'on';
    expect(await offered(OTHER)).toBe(true);
    const free = build({ dedicatedEnabled: true, plan: { dedicatedDb: false, displayName: 'Free' } });
    const o = await free.svc.computeOptions(OTHER, 'u1');
    expect(o.tiers.slice(1).every((x) => x.reason === 'Pro and above')).toBe(true);
  });

  it('DEDICATED_DB_ENABLED off still wins over the canary list', async () => {
    process.env.COMPUTE_CANARY_TEAMS = TEAM;
    const t = build({ dedicatedEnabled: false });
    expect((await t.svc.computeOptions(TEAM, 'u1')).dedicatedAvailable).toBe(false);
  });

  it('the docker driver ignores the canary switches (self-hosting unchanged)', async () => {
    delete process.env.DEDICATED_DB_DRIVER;
    const t = build({ dedicatedEnabled: true });
    (t.infra as any).enabled = true; // Docker answered
    expect((await t.infra.dedicatedPlacement(OTHER)).regionHasCapacity).toBe(true);
  });
});

describe('create with DEDICATED_DB_DRIVER=kubernetes (fake Kubernetes)', () => {
  beforeEach(() => {
    process.env.COMPUTE_CANARY_TEAMS = TEAM;
    process.env.DEDICATED_DB_DRIVER = 'kubernetes';
    process.env.COMPUTE_JOB_WAIT_MS = '3000';
    process.env.COMPUTE_JOB_CLAIM_TIMEOUT_MS = '1000';
  });

  it('places a chosen size on its own cluster and records it', async () => {
    const t = build({ dedicatedEnabled: true });
    expect(t.infra.isDedicatedDbEnabled()).toBe(true);
    const stop = runWorker(t.worker);
    const project: any = await t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'small' } as any, 'u1').finally(stop);
    const cluster = clusterNameFor(project.id);
    const host = `${cluster}-rw.${NS}.svc`;
    expect(t.created[0]).toMatchObject({ computeTier: 'small', dbHost: host, dbPort: 5432 });
    expect(t.hostDbs).toEqual([['kb_db1', host, 5432]]);
    expect(t.sharedDbs).toHaveLength(0);
    expect(t.infraRows[0]).toMatchObject({
      projectId: project.id,
      pgContainerName: cluster,
      pgContainerHost: host,
      pgContainerPort: 5432,
      pgAdminUser: 'postgres',
      pgCpuMillis: 500,
      pgMemoryMb: 1024,
      pgVolumeId: `${cluster}-1`,
      status: 'ACTIVE',
    });
    expect(t.kube.cluster(cluster).spec.resources.limits).toEqual({ cpu: '500m', memory: '1Gi' });
    // One job, done; its password was collected and cleared.
    expect(t.db.jobs).toHaveLength(1);
    expect(t.db.jobs[0]).toMatchObject({ kind: 'provision', status: 'succeeded', secret: null, idempotencyKey: `provision:${project.id}` });
  });

  it('Shared stays shared: no job, no cluster', async () => {
    const t = build({ dedicatedEnabled: true });
    await t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'shared' } as any, 'u1');
    expect(t.created[0]).toMatchObject({ computeTier: 'shared', dbHost: 'postgres' });
    expect(t.db.jobs).toHaveLength(0);
    expect(t.kube.objects.size).toBe(0);
  });

  it('fails closed when the cluster never becomes healthy: 503, nothing created, cluster discarded', async () => {
    const t = build({ dedicatedEnabled: true, workerEnv: { COMPUTE_READY_TIMEOUT_MS: '30' } });
    t.kube.neverReady = true;
    const stop = runWorker(t.worker);
    await honest503(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1').finally(stop));
    expect(t.created).toHaveLength(0);
    expect(t.keycloak.createRealm).not.toHaveBeenCalled();
    expect(t.hostDbs).toHaveLength(0);
    expect(t.sharedDbs).toHaveLength(0);
    expect(t.infraRows).toHaveLength(0);
    expect(t.kube.objects.size).toBe(0);
  });

  it('two creates racing the capacity check: the namespace quota refuses the second, which fails closed with the capacity message', async () => {
    const t = build({ dedicatedEnabled: true, workerEnv: { COMPUTE_READY_TIMEOUT_MS: '60000' } });
    // The quota already holds what the other create took: no room for a Micro.
    t.kube.objects.set('resourcequotas/basefyio-compute/compute-quota', {
      metadata: { name: 'compute-quota' },
      status: {
        hard: { 'requests.cpu': '2', 'requests.memory': '4Gi', persistentvolumeclaims: '6' },
        used: { 'requests.cpu': '1900m', 'requests.memory': '3Gi', persistentvolumeclaims: '5' },
      },
    });
    const stop = runWorker(t.worker);
    await expect(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1').finally(stop)).rejects.toThrow(
      'This compute size is at capacity right now. Choose a smaller size or Shared compute, or contact support.',
    );
    expect(t.created).toHaveLength(0);
    expect(t.db.jobs[0]).toMatchObject({ kind: 'provision', status: 'failed', error: expect.stringMatching(/compute quota exceeded: requests\.cpu/) });
    // Nothing was made in the namespace but the quota itself.
    expect([...t.kube.objects.keys()]).toEqual(['resourcequotas/basefyio-compute/compute-quota']);
  });

  it('fails closed when no compute worker takes the job: 503, job cancelled, nothing created', async () => {
    process.env.COMPUTE_JOB_CLAIM_TIMEOUT_MS = '20';
    const t = build({ dedicatedEnabled: true });
    await honest503(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1'));
    expect(t.created).toHaveLength(0);
    expect(t.db.jobs).toHaveLength(1);
    expect(t.db.jobs[0]).toMatchObject({ kind: 'provision', status: 'failed' });
    // A worker starting later finds nothing to run.
    await t.worker.pump();
    expect(t.kube.objects.size).toBe(0);
  });

  it('removes the cluster and the realm when the database setup on it fails', async () => {
    const t = build({ dedicatedEnabled: true });
    (t.svc as any).createDatabaseOnHost = jest.fn(async () => {
      throw new Error('connection refused');
    });
    const stop = runWorker(t.worker);
    await honest503(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1').finally(stop));
    expect(t.keycloak.deleteRealm).toHaveBeenCalledWith('bf-commitcamp_x1');
    expect(t.created).toHaveLength(0);
    expect(t.db.jobs.map((j) => [j.kind, j.status])).toEqual([
      ['provision', 'succeeded'],
      ['delete', 'succeeded'],
    ]);
    expect(t.kube.objects.size).toBe(0);
  });

  it('removes the cluster when the project row cannot be saved', async () => {
    const t = build({ dedicatedEnabled: true });
    (t.svc as any).prisma.project.create = jest.fn(async () => {
      throw new Error('unique violation');
    });
    const stop = runWorker(t.worker);
    await honest503(t.svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1').finally(stop));
    expect(t.infraRows).toHaveLength(0);
    expect(t.kube.objects.size).toBe(0);
  });

  it('without the queue (no ComputeJobsService) the kubernetes driver offers nothing', async () => {
    const config = { get: () => true } as any;
    const infra = new InfrastructureService(config, {} as any);
    expect(infra.driver().name).toBe('kubernetes');
    expect(infra.isDedicatedDbEnabled()).toBe(false);
    await expect(infra.provisionPostgres({ projectId: 'x', projectSlug: 'x', memoryMb: 1, cpuMillis: 1, tier: 'micro' })).rejects.toThrow(
      'compute job queue',
    );
  });
});
