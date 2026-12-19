import type { ComputeTierId } from '../../projects/project-compute';
import { COMPUTE_SIZES, DedicatedTier, isComputeClusterHost, isDedicatedTier } from './cnpg-cluster';
import type { ComputeBudget } from './compute-settings';

/**
 * What the compute pool holds now, measured from the database alone (the API has no Kubernetes
 * token): plan 2026-12-01 section 2.5, "budget minus the sum of provisioning and active rows".
 *
 *  - an instance with an infrastructure row: CPU and memory unless it is hibernated (STOPPED),
 *    and its volume in every state;
 *  - a provision queued or running whose cluster has no row yet: CPU, memory and a volume;
 *  - a retained instance (a purge or the reaper kept it while COMPUTE_DELETE_VOLUMES is off; no row
 *    any more): its volume, counted apart in `retainedVolumes`, as long as the latest finished
 *    delete job of that cluster says `retained: true`. An operator frees it by removing the cluster
 *    (and its volume claim); the worker sees it gone within one housekeeping round (5 minutes) and
 *    records `retained: false` (ComputeWorkerService.releaseRemovedRetained).
 */
export interface ComputeUsage {
  cpuMillis: number;
  memoryMb: number;
  /** Volumes of live and hibernated instances that still have a project. */
  volumes: number;
  /** Volumes of retained instances (no project any more). */
  retainedVolumes: number;
}

export interface CapacityInfraRow {
  pgContainerName: string | null;
  pgContainerHost: string | null;
  pgCpuMillis: number;
  pgMemoryMb: number;
  status: string;
}

export interface CapacityJobRow {
  kind: string;
  clusterName: string;
  status: string;
  payload: unknown;
  result: unknown;
  createdAt: Date;
}

export function measureComputeUsage(rows: CapacityInfraRow[], jobs: CapacityJobRow[]): ComputeUsage {
  const usage: ComputeUsage = { cpuMillis: 0, memoryMb: 0, volumes: 0, retainedVolumes: 0 };
  const seen = new Set<string>();
  for (const r of rows) {
    if (!isComputeClusterHost(r.pgContainerHost)) continue;
    if (r.pgContainerName) seen.add(r.pgContainerName);
    usage.volumes += 1;
    if (r.status === 'STOPPED') continue;
    usage.cpuMillis += Number(r.pgCpuMillis) || 0;
    usage.memoryMb += Number(r.pgMemoryMb) || 0;
  }

  // Newest first: the latest finished delete of a cluster decides whether its volume is still kept.
  // Same instant: a release (`retained: false`) is always written after the retain it ends.
  const ordered = [...jobs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || retainedRank(a) - retainedRank(b));
  const decided = new Set<string>();
  for (const j of ordered) {
    if (seen.has(j.clusterName)) continue;
    const payload = (j.payload ?? {}) as Record<string, unknown>;
    if (j.kind === 'provision' && (j.status === 'queued' || j.status === 'running')) {
      const tier = payload.tier;
      if (!isDedicatedTier(tier)) continue;
      seen.add(j.clusterName);
      usage.cpuMillis += COMPUTE_SIZES[tier].cpuMillis;
      usage.memoryMb += COMPUTE_SIZES[tier].memoryMb;
      usage.volumes += 1;
      continue;
    }
    const retained = (j.result as Record<string, unknown> | null)?.retained;
    if (j.kind === 'delete' && j.status === 'succeeded' && typeof retained === 'boolean' && !decided.has(j.clusterName)) {
      decided.add(j.clusterName);
      if (retained) usage.retainedVolumes += 1;
    }
  }
  return usage;
}

function retainedRank(j: CapacityJobRow): number {
  return (j.result as Record<string, unknown> | null)?.retained === false ? 0 : 1;
}

/** Sizes that would not fit the budget next to what the pool holds now. */
export function fullComputeTiers(usage: ComputeUsage, budget: ComputeBudget): ComputeTierId[] {
  return (Object.keys(COMPUTE_SIZES) as DedicatedTier[]).filter((tier) => {
    const size = COMPUTE_SIZES[tier];
    return (
      usage.cpuMillis + size.cpuMillis > budget.cpuMillis ||
      usage.memoryMb + size.memoryMb > budget.memoryMb ||
      usage.volumes + usage.retainedVolumes + 1 > budget.volumes
    );
  });
}
