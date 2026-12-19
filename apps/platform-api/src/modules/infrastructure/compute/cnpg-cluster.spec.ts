import { clusterQuotaRefusal, quotaShortfall } from './cnpg-cluster';
import { dedicatedSizeFor } from '../../projects/project-compute';
import {
  COMPUTE_SIZES,
  PG_HBA,
  buildClusterManifest,
  buildSuperuserSecret,
  clusterHost,
  clusterNameFor,
  cpuMillis,
  hibernationPatch,
  isClusterHealthy,
  isClusterHibernated,
  memoryMb,
  podRunsSize,
  resizePatch,
} from './cnpg-cluster';
import { computeSettings, computeWorkerMode, dedicatedDbDriver, inlineComputeWorker } from './compute-settings';

const PROJECT = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const settings = { namespace: 'basefyio-compute', storageClass: 'basefyio-compute-block', pgImage: 'ghcr.io/x/pg:16', serverCaSecret: '' };

describe('CNPG cluster object per size', () => {
  it.each([
    ['micro', '250m', '512Mi', '128MB', '40', '10Gi'],
    ['small', '500m', '1Gi', '256MB', '60', '10Gi'],
    ['medium', '1', '2Gi', '512MB', '100', '20Gi'],
    ['large', '2', '4Gi', '1GB', '200', '40Gi'],
    ['xl', '4', '8Gi', '2GB', '300', '80Gi'],
  ] as const)('%s: requests = limits %s / %s, shared_buffers %s, max_connections %s, disk %s', (tier, cpu, mem, sb, mc, disk) => {
    const m = buildClusterManifest({ projectId: PROJECT, tier, settings });
    expect(m).toMatchObject({
      apiVersion: 'postgresql.cnpg.io/v1',
      kind: 'Cluster',
      metadata: {
        name: 'p-0f1e2d3c4b5a',
        namespace: 'basefyio-compute',
        labels: { 'basefyio.com/managed-by': 'compute-worker', 'basefyio.com/project-id': PROJECT, 'basefyio.com/compute-size': tier },
      },
      spec: {
        instances: 1,
        imageName: 'ghcr.io/x/pg:16',
        enableSuperuserAccess: true,
        superuserSecret: { name: 'p-0f1e2d3c4b5a-superuser' },
        resources: { requests: { cpu, memory: mem }, limits: { cpu, memory: mem } },
        postgresql: { parameters: { shared_buffers: sb, max_connections: mc }, pg_hba: PG_HBA },
        storage: { size: disk, storageClass: 'basefyio-compute-block' },
        inheritedMetadata: { labels: { 'basefyio.com/compute': 'dedicated' } },
      },
    });
    expect(m.spec).not.toHaveProperty('certificates');
  });

  it('reserves exactly what the billing tier table sells', () => {
    for (const [tier, size] of Object.entries(COMPUTE_SIZES)) {
      expect(dedicatedSizeFor(tier as any)).toEqual({ cpuMillis: size.cpuMillis, memoryMb: size.memoryMb });
      expect(cpuMillis(size.cpu)).toBe(size.cpuMillis);
      expect(memoryMb(size.memory)).toBe(size.memoryMb);
    }
  });

  it('accepts TLS only: plaintext is rejected before CNPG appends its catch-all host line', () => {
    expect(PG_HBA.slice(0, 2)).toEqual(['hostnossl all all 0.0.0.0/0 reject', 'hostnossl all all ::/0 reject']);
    expect(PG_HBA.filter((l) => l.startsWith('host ')).length).toBe(0);
    expect(PG_HBA.slice(2).every((l) => l.startsWith('hostssl ') && l.endsWith('scram-sha-256'))).toBe(true);
  });

  it('uses the platform CA for the server certificate when one is configured', () => {
    const m = buildClusterManifest({ projectId: PROJECT, tier: 'micro', settings: { ...settings, serverCaSecret: 'compute-server-ca' } });
    expect(m.spec).toMatchObject({ certificates: { serverCASecret: 'compute-server-ca' } });
  });

  it('refuses to build without an operand image, and for an unknown size', () => {
    expect(() => buildClusterManifest({ projectId: PROJECT, tier: 'micro', settings: { ...settings, pgImage: '' } })).toThrow(
      'COMPUTE_PG_IMAGE is not set',
    );
    expect(() => buildClusterManifest({ projectId: PROJECT, tier: 'huge' as any, settings })).toThrow();
  });

  it('names: p-<12 hex of the project id>, the read-write Service host', () => {
    expect(clusterNameFor(PROJECT)).toBe('p-0f1e2d3c4b5a');
    expect(clusterNameFor(PROJECT.toUpperCase())).toBe('p-0f1e2d3c4b5a');
    expect(() => clusterNameFor('not-a-uuid')).toThrow();
    expect(clusterHost('p-0f1e2d3c4b5a', 'basefyio-compute')).toBe('p-0f1e2d3c4b5a-rw.basefyio-compute.svc');
  });

  it('superuser secret: basic-auth, labelled with the project', () => {
    expect(buildSuperuserSecret('p-0f1e2d3c4b5a', 'basefyio-compute', PROJECT, 's3cret')).toEqual({
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'kubernetes.io/basic-auth',
      metadata: {
        name: 'p-0f1e2d3c4b5a-superuser',
        namespace: 'basefyio-compute',
        labels: { 'basefyio.com/managed-by': 'compute-worker', 'basefyio.com/project-id': PROJECT },
      },
      stringData: { username: 'postgres', password: 's3cret' },
    });
  });

  it('resize patches resources and parameters only, never the disk', () => {
    const p = resizePatch('small');
    expect(p).toEqual({
      metadata: { labels: { 'basefyio.com/compute-size': 'small' } },
      spec: {
        resources: { requests: { cpu: '500m', memory: '1Gi' }, limits: { cpu: '500m', memory: '1Gi' } },
        postgresql: { parameters: { shared_buffers: '256MB', max_connections: '60' } },
      },
    });
    expect(JSON.stringify(p)).not.toMatch(/storage/);
  });

  it('hibernation is the CNPG annotation', () => {
    expect(hibernationPatch(true)).toEqual({ metadata: { annotations: { 'cnpg.io/hibernation': 'on' } } });
    expect(hibernationPatch(false)).toEqual({ metadata: { annotations: { 'cnpg.io/hibernation': 'off' } } });
  });

  it('reads health and hibernation from the cluster status', () => {
    expect(isClusterHealthy({ status: { phase: 'Cluster in healthy state', readyInstances: 1 } })).toBe(true);
    expect(isClusterHealthy({ status: { phase: 'Setting up primary', readyInstances: 0 } })).toBe(false);
    expect(isClusterHealthy({ status: { phase: 'Cluster in healthy state', readyInstances: 0 } })).toBe(false);
    expect(isClusterHealthy(null)).toBe(false);
    const hib = { status: { readyInstances: 0, conditions: [{ type: 'cnpg.io/hibernation', status: 'True' }] } };
    expect(isClusterHibernated(hib)).toBe(true);
    expect(isClusterHibernated({ status: { readyInstances: 1, conditions: hib.status.conditions } })).toBe(false);
  });

  it('a resize is done only when the pod runs the new size and is Ready', () => {
    const pod = (cpu: string, memory: string, ready = 'True') => ({
      spec: { containers: [{ name: 'postgres', resources: { limits: { cpu, memory } } }] },
      status: { conditions: [{ type: 'Ready', status: ready }] },
    });
    expect(podRunsSize(pod('500m', '1Gi'), 'small')).toBe(true);
    expect(podRunsSize(pod('0.5', '1024Mi'), 'small')).toBe(true);
    expect(podRunsSize(pod('250m', '512Mi'), 'small')).toBe(false);
    expect(podRunsSize(pod('500m', '1Gi', 'False'), 'small')).toBe(false);
    expect(podRunsSize(null, 'small')).toBe(false);
  });
});

describe('compute switches', () => {
  it('are off by default', () => {
    expect(dedicatedDbDriver({})).toBe('docker');
    expect(computeWorkerMode({})).toBe('off');
    expect(inlineComputeWorker({})).toBe(false);
    expect(dedicatedDbDriver({ DEDICATED_DB_DRIVER: 'k8s' })).toBe('docker');
  });

  it('inline needs both switches', () => {
    expect(inlineComputeWorker({ COMPUTE_WORKER: 'inline' })).toBe(false);
    expect(inlineComputeWorker({ COMPUTE_WORKER: 'inline', DEDICATED_DB_DRIVER: 'kubernetes' })).toBe(true);
    expect(inlineComputeWorker({ COMPUTE_WORKER: 'only', DEDICATED_DB_DRIVER: 'kubernetes' })).toBe(false);
  });

  it('defaults: namespace, storage class, 180 s to ready, 15 minutes before a cluster is reaped', () => {
    expect(computeSettings({})).toMatchObject({
      namespace: 'basefyio-compute',
      storageClass: 'basefyio-compute-block',
      pgImage: '',
      serverCaSecret: '',
      readyTimeoutMs: 180_000,
      reapAfterMs: 900_000,
    });
  });
});

describe('quota pre-check (the ResourceQuota is the hard stop behind the budget)', () => {
  const quota = (hard: Record<string, string>, used: Record<string, string>) => [{ metadata: { name: 'compute-quota' }, status: { hard, used } }];

  it('fits, or names the first resource that does not', () => {
    expect(quotaShortfall(quota({ 'requests.cpu': '2', 'limits.memory': '4Gi', persistentvolumeclaims: '6' }, { 'requests.cpu': '1', 'limits.memory': '2Gi', persistentvolumeclaims: '2' }), 'large')).toMatch(/^requests\.cpu/);
    expect(quotaShortfall(quota({ 'requests.cpu': '2', 'limits.memory': '4Gi' }, { 'requests.cpu': '1', 'limits.memory': '2Gi' }), 'medium')).toBeNull();
    expect(quotaShortfall(quota({ 'requests.storage': '60Gi' }, { 'requests.storage': '55Gi' }), 'micro')).toMatch(/^requests\.storage/);
    expect(quotaShortfall(quota({ persistentvolumeclaims: '6' }, { persistentvolumeclaims: '6' }), 'micro')).toMatch(/^persistentvolumeclaims/);
    expect(quotaShortfall(quota({ pods: '12' }, {}), 'xl')).toBeNull();
    expect(quotaShortfall([], 'xl')).toBeNull();
  });

  it('reads a quota refusal from the cluster status', () => {
    expect(clusterQuotaRefusal({ status: { phase: 'Setting up primary' } })).toBeNull();
    expect(clusterQuotaRefusal({ status: { conditions: [{ message: 'pods "p-1" is forbidden: exceeded quota: compute-quota' }] } })).toMatch(/exceeded quota/);
  });
});
