import { computeSettings } from './compute-settings';
import { FakeComputeKubeClient } from './compute-kube-client.fakes-spec';
import { ComputeTimeoutError, KubernetesDbDriver } from './kubernetes-db-driver';

const PROJECT = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const NAME = 'p-0f1e2d3c4b5a';
const NS = 'basefyio-compute';

function setup(env: Record<string, string> = {}) {
  const kube = new FakeComputeKubeClient();
  const settings = () => computeSettings({ COMPUTE_PG_IMAGE: 'pg-image', COMPUTE_READY_TIMEOUT_MS: '200', COMPUTE_HIBERNATE_TIMEOUT_MS: '200', ...env });
  const driver = new KubernetesDbDriver(kube, settings);
  driver.pollMs = 1;
  return { kube, driver };
}

const creates = (kube: FakeComputeKubeClient, kind: string) => kube.calls.filter((c) => c.op === 'create' && c.kind === kind);

describe('KubernetesDbDriver (fake Kubernetes)', () => {
  it('provisions: secret, cluster, waits until healthy, answers the provisionPostgres shape', async () => {
    const { kube, driver } = setup();
    kube.readyAfterPolls = 3;
    const out = await driver.provision(PROJECT, 'micro');
    expect(out).toEqual({
      host: `${NAME}-rw.${NS}.svc`,
      port: 5432,
      adminUser: 'postgres',
      adminPassword: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/),
      containerName: NAME,
      volumeName: `${NAME}-1`,
      cpuMillis: 250,
      memoryMb: 512,
    });
    expect(creates(kube, 'secrets')).toHaveLength(1);
    expect(creates(kube, 'clusters')).toHaveLength(1);
    // The password the cluster uses is the one stored in its secret.
    const secret = kube.objects.get(`secrets/${NS}/${NAME}-superuser`);
    expect(Buffer.from(secret.data.password, 'base64').toString()).toBe(out.adminPassword);
    expect(kube.cluster(NAME).spec.resources.limits).toEqual({ cpu: '250m', memory: '512Mi' });
  });

  it('a retried provision adopts the cluster and password of the first attempt: no second cluster', async () => {
    const { kube, driver } = setup();
    const first = await driver.provision(PROJECT, 'small');
    const second = await driver.provision(PROJECT, 'small');
    expect(second.adminPassword).toBe(first.adminPassword);
    expect(creates(kube, 'clusters')).toHaveLength(1);
    expect(creates(kube, 'secrets')).toHaveLength(1);
  });

  it('tolerates losing a create race (409) and still answers', async () => {
    const { kube, driver } = setup();
    // Another attempt creates the cluster between this one's read and its create.
    const realGet = kube.get.bind(kube);
    let first = true;
    kube.get = async (kind, ns, name) => {
      if (kind === 'clusters' && first) {
        first = false;
        return null;
      }
      return realGet(kind, ns, name);
    };
    kube.seedCluster(NAME, PROJECT, 0);
    await expect(driver.provision(PROJECT, 'micro')).resolves.toMatchObject({ containerName: NAME });
    const clusterCreates = kube.calls.filter((c) => c.op === 'create' && c.kind === 'clusters');
    expect(clusterCreates).toHaveLength(1);
  });

  it('never takes a cluster that belongs to another project', async () => {
    const { kube, driver } = setup();
    kube.seedCluster(NAME, 'aaaaaaaa-0000-0000-0000-000000000000', 0);
    await expect(driver.provision(PROJECT, 'micro')).rejects.toThrow('belongs to another project');
    expect(creates(kube, 'secrets')).toHaveLength(0);
  });

  it('gives up with a timeout when the cluster never becomes healthy', async () => {
    const { kube, driver } = setup({ COMPUTE_READY_TIMEOUT_MS: '20' });
    kube.neverReady = true;
    await expect(driver.provision(PROJECT, 'micro')).rejects.toBeInstanceOf(ComputeTimeoutError);
  });

  it('refuses without an operand image before creating anything', async () => {
    const { kube, driver } = setup({ COMPUTE_PG_IMAGE: '' });
    await expect(driver.provision(PROJECT, 'micro')).rejects.toThrow('COMPUTE_PG_IMAGE');
    expect(kube.calls.filter((c) => c.op === 'create')).toHaveLength(0);
  });

  it('resizes: one patch of resources and parameters, done once the pod runs the new size', async () => {
    const { kube, driver } = setup();
    await driver.provision(PROJECT, 'micro');
    kube.readyAfterPolls = 2;
    await driver.resize(NAME, 'small');
    const patches = kube.calls.filter((c) => c.op === 'patch');
    expect(patches).toHaveLength(1);
    expect(kube.cluster(NAME).spec.resources).toEqual({ requests: { cpu: '500m', memory: '1Gi' }, limits: { cpu: '500m', memory: '1Gi' } });
    expect(kube.cluster(NAME).spec.postgresql.parameters).toEqual({ shared_buffers: '256MB', max_connections: '60' });
    expect(kube.cluster(NAME).spec.storage.size).toBe('10Gi');
    expect(kube.objects.get(`pods/${NS}/${NAME}-1`).spec.containers[0].resources.limits).toEqual({ cpu: '500m', memory: '1Gi' });
  });

  it('hibernates (volume kept) and wakes', async () => {
    const { kube, driver } = setup();
    await driver.provision(PROJECT, 'micro');
    await driver.hibernate(NAME);
    expect(kube.cluster(NAME).metadata.annotations['cnpg.io/hibernation']).toBe('on');
    expect(kube.objects.has(`persistentvolumeclaims/${NS}/${NAME}-1`)).toBe(true);
    await driver.wake(NAME);
    expect(kube.cluster(NAME).metadata.annotations['cnpg.io/hibernation']).toBe('off');
    expect(kube.cluster(NAME).status.readyInstances).toBe(1);
  });

  it('resize, hibernate and wake refuse a cluster that does not exist', async () => {
    const { driver } = setup();
    await expect(driver.resize(NAME, 'small')).rejects.toThrow('does not exist');
    await expect(driver.hibernate(NAME)).rejects.toThrow('does not exist');
    await expect(driver.wake(NAME)).rejects.toThrow('does not exist');
  });

  it('deletes the cluster, its volume and its secret; deleting again is harmless', async () => {
    const { kube, driver } = setup();
    await driver.provision(PROJECT, 'micro');
    await driver.delete(NAME);
    expect([...kube.objects.keys()]).toEqual([]);
    await expect(driver.delete(NAME)).resolves.toBeUndefined();
  });

  it('lists managed clusters with their project and age', async () => {
    const { kube, driver } = setup();
    kube.seedCluster('p-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 60_000);
    const [c] = await driver.listManaged();
    expect(c).toMatchObject({ name: 'p-aaaaaaaaaaaa', projectId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' });
    expect(Date.now() - c.createdAt!.getTime()).toBeGreaterThanOrEqual(60_000);
  });
});
