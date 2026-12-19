/**
 * Switches and settings of dedicated compute (a reserved PostgreSQL instance per project).
 *
 * Everything is off by default, so an install that sets none of these behaves exactly as before:
 *
 *  - DEDICATED_DB_DRIVER   `docker` (default): today's path, a container on the compose network.
 *                          `kubernetes`: one CloudNativePG `Cluster` per project, created by the
 *                          compute worker. The API only queues a job and waits for it; it never
 *                          holds a Kubernetes token.
 *  - COMPUTE_WORKER        unset (default): this process runs no compute jobs.
 *                          `only`: this process is the compute worker (see boot-mode.ts): it claims
 *                          and runs compute jobs and serves /api/health, nothing else.
 *                          `inline`: the API process also runs the worker. Tests only, and only
 *                          together with DEDICATED_DB_DRIVER=kubernetes.
 *  - DEDICATED_DB_ENABLED  unchanged: whether a dedicated size may be chosen at all.
 *  - COMPUTE_CANARY_TEAMS  kubernetes driver only: team ids (comma separated) offered dedicated
 *                          sizes while COMPUTE_PUBLIC is off. Empty (default): nobody.
 *  - COMPUTE_PUBLIC        kubernetes driver only: `on` offers them to every team whose plan
 *                          includes one. Off by default.
 *  - COMPUTE_DELETE_VOLUMES  read by the worker. Off (default): purging a project keeps its
 *                          instance hibernated and labelled `basefyio.com/retained=purged`
 *                          (volume and superuser secret kept, nothing irreversible; the reaper
 *                          leaves it alone). `on`: purge deletes the cluster, its volume and secret.
 *
 *  - COMPUTE_BUDGET_CPU_MILLIS / COMPUTE_BUDGET_MEMORY_MB / COMPUTE_BUDGET_VOLUMES  what the
 *                          compute pool may hold (default: the canary quota of plan 2.3, 2000m /
 *                          4096 MiB / 6 volumes). A size that would not fit is offered as "At
 *                          capacity" and refused at create. The namespace ResourceQuota stays the
 *                          hard stop behind it.
 *
 * Read on every call, so a ConfigMap change applies without a build.
 */
type Env = NodeJS.ProcessEnv;

export type DedicatedDbDriverName = 'docker' | 'kubernetes';
export type ComputeWorkerMode = 'off' | 'only' | 'inline';

export function dedicatedDbDriver(env: Env = process.env): DedicatedDbDriverName {
  return (env.DEDICATED_DB_DRIVER || '').trim().toLowerCase() === 'kubernetes' ? 'kubernetes' : 'docker';
}

export function computeWorkerMode(env: Env = process.env): ComputeWorkerMode {
  const v = (env.COMPUTE_WORKER || '').trim().toLowerCase();
  if (v === 'only') return 'only';
  if (v === 'inline') return 'inline';
  return 'off';
}

/** Whether this API process runs compute jobs itself (tests only: both switches must say so). */
export function inlineComputeWorker(env: Env = process.env): boolean {
  return computeWorkerMode(env) === 'inline' && dedicatedDbDriver(env) === 'kubernetes';
}

/** The canary list: team ids from COMPUTE_CANARY_TEAMS, comma separated. */
export function computeCanaryTeams(env: Env = process.env): Set<string> {
  return new Set(
    (env.COMPUTE_CANARY_TEAMS || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  );
}

export function computePublic(env: Env = process.env): boolean {
  return /^(on|true|1|yes)$/i.test((env.COMPUTE_PUBLIC || '').trim());
}

/** Whether the kubernetes driver may offer dedicated sizes to this team (public, or on the canary list). */
export function computeOpenToTeam(teamId: string, env: Env = process.env): boolean {
  return computePublic(env) || (!!teamId && computeCanaryTeams(env).has(teamId));
}

const intFrom = (env: Env, name: string, fallback: number) => {
  const n = Number.parseInt(env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const dnsLabel = (env: Env, name: string, fallback: string) => {
  const v = (env[name] || '').trim();
  return /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(v) ? v : fallback;
};

export interface ComputeSettings {
  /** Namespace of the per-project clusters. Must NOT carry the `ts.talya/project` label (spike 2026-12-02). */
  namespace: string;
  /** Storage class of their volumes (Hetzner CSI, reclaim Delete, expansion on). */
  storageClass: string;
  /** Operand image: the same PostgreSQL image as the shared server (pgvector, PostGIS). Empty = not configured. */
  pgImage: string;
  /**
   * Optional Secret in `namespace` with `ca.crt` and `ca.key`. When set, every cluster's server
   * certificate is signed by it, so the API and the pooler can verify one CA for all of them.
   * Empty: CNPG makes a CA per cluster.
   */
  serverCaSecret: string;
  /** How long a new or resized cluster may take to become healthy (spike: about 65 s). */
  readyTimeoutMs: number;
  /** How long hibernation may take (spike: about 2 minutes). */
  hibernateTimeoutMs: number;
  /** How long the API waits for a provision job end to end (queue + ready). */
  jobWaitMs: number;
  /** A job no worker has claimed after this is cancelled by the waiting API. */
  claimTimeoutMs: number;
  /** A cluster no project row claimed after this is removed by the reaper. */
  reapAfterMs: number;
  /** Jobs running at once, across all workers. */
  maxRunning: number;
  /** A job is tried this often before it fails (a worker that died mid-run counts as one try). */
  maxAttempts: number;
  /** COMPUTE_DELETE_VOLUMES: purge really deletes the volume. Off by default. */
  deleteVolumes: boolean;
  /** The compute pool's budget (one pool for now). */
  budget: ComputeBudget;
}

export interface ComputeBudget {
  cpuMillis: number;
  memoryMb: number;
  volumes: number;
}

export function computeSettings(env: Env = process.env): ComputeSettings {
  return {
    namespace: dnsLabel(env, 'COMPUTE_NAMESPACE', 'basefyio-compute'),
    storageClass: dnsLabel(env, 'COMPUTE_STORAGE_CLASS', 'basefyio-compute-block'),
    pgImage: (env.COMPUTE_PG_IMAGE || '').trim(),
    serverCaSecret: dnsLabel(env, 'COMPUTE_SERVER_CA_SECRET', ''),
    readyTimeoutMs: intFrom(env, 'COMPUTE_READY_TIMEOUT_MS', 180_000),
    hibernateTimeoutMs: intFrom(env, 'COMPUTE_HIBERNATE_TIMEOUT_MS', 300_000),
    jobWaitMs: intFrom(env, 'COMPUTE_JOB_WAIT_MS', 240_000),
    claimTimeoutMs: intFrom(env, 'COMPUTE_JOB_CLAIM_TIMEOUT_MS', 30_000),
    reapAfterMs: intFrom(env, 'COMPUTE_REAP_AFTER_MS', 15 * 60_000),
    maxRunning: intFrom(env, 'COMPUTE_JOBS_MAX_RUNNING', 3),
    maxAttempts: intFrom(env, 'COMPUTE_JOB_MAX_ATTEMPTS', 2),
    deleteVolumes: /^(on|true|1|yes)$/i.test((env.COMPUTE_DELETE_VOLUMES || '').trim()),
    budget: {
      cpuMillis: intFrom(env, 'COMPUTE_BUDGET_CPU_MILLIS', 2000),
      memoryMb: intFrom(env, 'COMPUTE_BUDGET_MEMORY_MB', 4096),
      volumes: intFrom(env, 'COMPUTE_BUDGET_VOLUMES', 6),
    },
  };
}
