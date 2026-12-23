import type { ComputeTierId } from '../../projects/project-compute';
import type { ComputeSettings } from './compute-settings';

/**
 * The CloudNativePG `Cluster` of one project's reserved PostgreSQL instance, and the patches
 * that resize, hibernate and wake it. Pure: no Kubernetes calls.
 *
 * Sizes (plan 2026-12-01, section 2.2; Micro kept at 512Mi after the spike): requests equal
 * limits, so the pod is Guaranteed and the share of the node is really reserved for the project.
 */
export type DedicatedTier = Exclude<ComputeTierId, 'shared'>;

export interface ComputeSizeSpec {
  cpu: string;
  memory: string;
  cpuMillis: number;
  memoryMb: number;
  sharedBuffers: string;
  maxConnections: number;
  /** Starter disk; the volume only ever grows. */
  storage: string;
}

export const COMPUTE_SIZES: Record<DedicatedTier, ComputeSizeSpec> = {
  micro: { cpu: '250m', memory: '512Mi', cpuMillis: 250, memoryMb: 512, sharedBuffers: '128MB', maxConnections: 40, storage: '10Gi' },
  small: { cpu: '500m', memory: '1Gi', cpuMillis: 500, memoryMb: 1024, sharedBuffers: '256MB', maxConnections: 60, storage: '10Gi' },
  medium: { cpu: '1', memory: '2Gi', cpuMillis: 1000, memoryMb: 2048, sharedBuffers: '512MB', maxConnections: 100, storage: '20Gi' },
  large: { cpu: '2', memory: '4Gi', cpuMillis: 2000, memoryMb: 4096, sharedBuffers: '1GB', maxConnections: 200, storage: '40Gi' },
  xl: { cpu: '4', memory: '8Gi', cpuMillis: 4000, memoryMb: 8192, sharedBuffers: '2GB', maxConnections: 300, storage: '80Gi' },
};

export function isDedicatedTier(tier: unknown): tier is DedicatedTier {
  return typeof tier === 'string' && Object.prototype.hasOwnProperty.call(COMPUTE_SIZES, tier);
}

export const CNPG_API = '/apis/postgresql.cnpg.io/v1';
export const LABEL_MANAGED = 'basefyio.com/managed-by';
export const LABEL_MANAGED_VALUE = 'compute-worker';
export const LABEL_PROJECT = 'basefyio.com/project-id';
export const LABEL_SIZE = 'basefyio.com/compute-size';
/** On the instance pods; the namespace's NetworkPolicies select on it. */
export const LABEL_POD_ROLE = 'basefyio.com/compute';
export const HIBERNATION_ANNOTATION = 'cnpg.io/hibernation';
/** On a purged project's cluster kept while COMPUTE_DELETE_VOLUMES is off; the reaper skips it. */
export const LABEL_RETAINED = 'basefyio.com/retained';
export const ANNOTATION_PURGED_AT = 'basefyio.com/purged-at';
export const ADMIN_USER = 'postgres';

/** `p-<first 12 hex of the project id>`: short enough for every name CNPG derives from it. */
export function clusterNameFor(projectId: string): string {
  const hex = projectId.toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 12);
  if (hex.length !== 12) throw new Error(`project id "${projectId}" has fewer than 12 hex digits`);
  return `p-${hex}`;
}

export const superuserSecretName = (cluster: string) => `${cluster}-superuser`;
/** The volume CNPG creates for the first (only) instance. */
export const instancePvcName = (cluster: string) => `${cluster}-1`;
/** Its pod has the same name. */
export const instancePodName = instancePvcName;
/**
 * Where the API reaches the instance: the read-write Service, inside the cluster. The `.svc`
 * form is in the certificate CNPG issues, so verify-full works against it.
 */
export const clusterHost = (cluster: string, namespace: string) => `${cluster}-rw.${namespace}.svc`;

/** Whether a project's `db_host` is a compute cluster's read-write Service (`p-<12 hex>-rw.<ns>.svc`). */
export function isComputeClusterHost(host: string | null | undefined): boolean {
  return typeof host === 'string' && /^p-[0-9a-f]{12}-rw\.[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\.svc$/.test(host);
}

/**
 * TLS only. CNPG appends a catch-all `host all all all scram-sha-256` after these lines, which
 * would accept plaintext (spike 2026-12-02), so plaintext is rejected explicitly first.
 * The operator's own lines (local socket, streaming replica by certificate) come before ours.
 */
export const PG_HBA = [
  'hostnossl all all 0.0.0.0/0 reject',
  'hostnossl all all ::/0 reject',
  'hostssl all all 0.0.0.0/0 scram-sha-256',
  'hostssl all all ::/0 scram-sha-256',
];

function resourcesFor(size: ComputeSizeSpec) {
  const q = { cpu: size.cpu, memory: size.memory };
  return { requests: { ...q }, limits: { ...q } };
}

function parametersFor(size: ComputeSizeSpec) {
  return { shared_buffers: size.sharedBuffers, max_connections: String(size.maxConnections) };
}

export interface ClusterManifestInput {
  projectId: string;
  tier: DedicatedTier;
  settings: Pick<ComputeSettings, 'namespace' | 'storageClass' | 'pgImage' | 'serverCaSecret'>;
}

export function buildClusterManifest({ projectId, tier, settings }: ClusterManifestInput) {
  const size = COMPUTE_SIZES[tier];
  if (!size) throw new Error(`no compute size "${tier}"`);
  if (!settings.pgImage) throw new Error('COMPUTE_PG_IMAGE is not set');
  const name = clusterNameFor(projectId);
  const labels = { [LABEL_MANAGED]: LABEL_MANAGED_VALUE, [LABEL_PROJECT]: projectId, [LABEL_SIZE]: tier };
  return {
    apiVersion: 'postgresql.cnpg.io/v1',
    kind: 'Cluster',
    metadata: { name, namespace: settings.namespace, labels },
    spec: {
      instances: 1,
      imageName: settings.pgImage,
      // The API creates the project database and roles as the superuser, as on the Docker path.
      enableSuperuserAccess: true,
      superuserSecret: { name: superuserSecretName(name) },
      inheritedMetadata: { labels: { [LABEL_POD_ROLE]: 'dedicated', [LABEL_PROJECT]: projectId } },
      resources: resourcesFor(size),
      postgresql: { parameters: parametersFor(size), pg_hba: [...PG_HBA] },
      storage: { size: size.storage, storageClass: settings.storageClass, resizeInUseVolumes: true },
      ...(settings.serverCaSecret ? { certificates: { serverCASecret: settings.serverCaSecret } } : {}),
    },
  };
}

export function buildSuperuserSecret(cluster: string, namespace: string, projectId: string, password: string) {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'kubernetes.io/basic-auth',
    metadata: {
      name: superuserSecretName(cluster),
      namespace,
      labels: { [LABEL_MANAGED]: LABEL_MANAGED_VALUE, [LABEL_PROJECT]: projectId },
    },
    stringData: { username: ADMIN_USER, password },
  };
}

/** Merge patch for a resize: resources and the size's parameters, one restart. Storage is left alone. */
export function resizePatch(tier: DedicatedTier) {
  const size = COMPUTE_SIZES[tier];
  if (!size) throw new Error(`no compute size "${tier}"`);
  return {
    metadata: { labels: { [LABEL_SIZE]: tier } },
    spec: { resources: resourcesFor(size), postgresql: { parameters: parametersFor(size) } },
  };
}

export function hibernationPatch(on: boolean) {
  return { metadata: { annotations: { [HIBERNATION_ANNOTATION]: on ? 'on' : 'off' } } };
}

/** Wake: hibernation off, and a retained mark (a purge that a restore overtook) cleared. */
export function wakePatch() {
  return {
    metadata: {
      labels: { [LABEL_RETAINED]: null },
      annotations: { [HIBERNATION_ANNOTATION]: 'off', [ANNOTATION_PURGED_AT]: null },
    },
  };
}

/**
 * Kept instead of deleted while COMPUTE_DELETE_VOLUMES is off: hibernated, labelled retained, stamped.
 * `purged`: the purge of a project in the trash; `reaped`: a cluster no project row claims.
 */
export function retainPatch(now: Date, reason: 'purged' | 'reaped' = 'purged') {
  return {
    metadata: {
      labels: { [LABEL_RETAINED]: reason },
      annotations: { [HIBERNATION_ANNOTATION]: 'on', [ANNOTATION_PURGED_AT]: now.toISOString() },
    },
  };
}

/** Healthy: the one instance is ready and the operator says so. */
export function isClusterHealthy(cluster: any): boolean {
  const st = cluster?.status ?? {};
  return st.phase === 'Cluster in healthy state' && Number(st.readyInstances ?? 0) >= 1;
}

/** Hibernated: the operator reports the hibernation condition and no instance is running. */
export function isClusterHibernated(cluster: any): boolean {
  const conditions: any[] = Array.isArray(cluster?.status?.conditions) ? cluster.status.conditions : [];
  const cond = conditions.find((c) => c?.type === HIBERNATION_ANNOTATION);
  return cond?.status === 'True' && Number(cluster?.status?.readyInstances ?? 0) === 0;
}

/**
 * The namespace ResourceQuota is the hard stop behind the software budget (compute-capacity.ts):
 * two creates can both pass the budget check, and only the quota refuses the second. Before a
 * cluster is made, the worker reads the quotas and refuses a size that does not fit what they
 * still allow, so nothing is created; the reason is null when it fits (or nothing is readable).
 */
export function quotaShortfall(quotas: any[], tier: DedicatedTier): string | null {
  const size = COMPUTE_SIZES[tier];
  const need: Record<string, [number, (q: unknown) => number]> = {
    'requests.cpu': [size.cpuMillis, cpuMillis],
    'limits.cpu': [size.cpuMillis, cpuMillis],
    'requests.memory': [size.memoryMb, memoryMb],
    'limits.memory': [size.memoryMb, memoryMb],
    'requests.storage': [memoryMb(size.storage), memoryMb],
    persistentvolumeclaims: [1, (q) => Number(q)],
    pods: [1, (q) => Number(q)],
  };
  for (const q of quotas) {
    const hard = q?.status?.hard ?? {};
    const used = q?.status?.used ?? {};
    for (const [key, [amount, parse]] of Object.entries(need)) {
      if (hard[key] === undefined) continue;
      const h = parse(hard[key]);
      const u = used[key] === undefined ? 0 : parse(used[key]);
      if (!Number.isFinite(h) || !Number.isFinite(u)) continue;
      if (u + amount > h) return `${key} (${q?.metadata?.name ?? 'quota'}: ${used[key] ?? 0} used of ${hard[key]})`;
    }
  }
  return null;
}

/** The operator reporting that the namespace quota refused part of the cluster (a race the pre-check missed). */
export function clusterQuotaRefusal(cluster: any): string | null {
  const st = cluster?.status ?? {};
  const texts = [st.phase, st.phaseReason, ...(Array.isArray(st.conditions) ? st.conditions.map((c: any) => c?.message) : [])];
  const hit = texts.find((t) => typeof t === 'string' && /exceeded quota/i.test(t));
  return hit ? String(hit).slice(0, 300) : null;
}

/** CPU in millicores from a Kubernetes quantity (`250m`, `1`, `0.5`); NaN when unreadable. */
export function cpuMillis(q: unknown): number {
  const s = String(q ?? '').trim();
  if (/^[0-9]+m$/.test(s)) return Number(s.slice(0, -1));
  if (/^[0-9]+(\.[0-9]+)?$/.test(s)) return Math.round(Number(s) * 1000);
  return NaN;
}

/** Memory in MiB from a Kubernetes quantity (`512Mi`, `1Gi`); NaN when unreadable. */
export function memoryMb(q: unknown): number {
  const m = /^([0-9]+(?:\.[0-9]+)?)(Ki|Mi|Gi|Ti)?$/.exec(String(q ?? '').trim());
  if (!m) return NaN;
  const unit = { Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1024 * 1024 }[m[2] ?? ''] ?? 1 / (1024 * 1024);
  return Math.round(Number(m[1]) * unit);
}

/**
 * Whether the instance pod already runs with the size's resources and is Ready. A resize is done
 * only then: right after the patch the cluster may still report the old, healthy state.
 */
export function podRunsSize(pod: any, tier: DedicatedTier): boolean {
  const size = COMPUTE_SIZES[tier];
  const containers: any[] = Array.isArray(pod?.spec?.containers) ? pod.spec.containers : [];
  const pg = containers.find((c) => c?.name === 'postgres') ?? containers[0];
  const lim = pg?.resources?.limits ?? {};
  const ready = (pod?.status?.conditions ?? []).some((c: any) => c?.type === 'Ready' && c?.status === 'True');
  return ready && cpuMillis(lim.cpu) === size.cpuMillis && memoryMb(lim.memory) === size.memoryMb;
}
