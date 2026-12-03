import { PITR_RUN_LABEL } from './pitr-job.manifest';

/**
 * Which restore Jobs nobody owns any more.
 *
 * A Job holds the reused scratch volume (and a full copy of every database
 * on it) for as long as it exists, so one left behind blocks every later
 * restore. A Job is an orphan when its run is not a running restore row, or
 * when it has outlived the hard age limit whatever its row says. A short
 * grace period covers the moment between creating the Job and the row
 * recording it. Only Jobs carrying our run label and name are ever selected.
 */
export const SWEEP_GRACE_MS = 10 * 60_000;

export interface JobSummary {
  name: string;
  runId: string | null;
  createdAt: Date | null;
}

export function summarizeJob(job: any): JobSummary {
  const createdRaw = job?.metadata?.creationTimestamp;
  const created = createdRaw ? new Date(createdRaw) : null;
  return {
    name: String(job?.metadata?.name ?? ''),
    runId: job?.metadata?.labels?.[PITR_RUN_LABEL] ?? null,
    createdAt: created && Number.isFinite(created.getTime()) ? created : null,
  };
}

export function selectOrphanJobs(
  jobs: JobSummary[],
  activeRunIds: Set<string>,
  now: Date,
  maxAgeMs: number,
  graceMs = SWEEP_GRACE_MS,
): string[] {
  const out: string[] = [];
  for (const j of jobs) {
    if (!j.runId || !/^[0-9a-f]{8}$/.test(j.runId) || j.name !== `pitr-${j.runId}`) continue;
    // Without a creation time the age is unknown; treat it as old.
    const age = j.createdAt ? now.getTime() - j.createdAt.getTime() : Number.POSITIVE_INFINITY;
    if (age > maxAgeMs) {
      out.push(j.name);
      continue;
    }
    if (!activeRunIds.has(j.runId) && age > graceMs) out.push(j.name);
  }
  return out;
}

/** Rollback copies (`<projectId>/pre-restore/<stamp>.dump`) older than the retention. */
export function selectExpiredRollbackCopies(
  objects: { name: string; takenAt: Date }[],
  now: Date,
  retentionDays: number,
): string[] {
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  return objects
    .filter((o) => /^[^/]+\/pre-restore\/[^/]+\.dump$/.test(o.name) && o.takenAt.getTime() < cutoff)
    .map((o) => o.name);
}
