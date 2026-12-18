import type { Job, Queue } from 'bullmq';

/**
 * Queue-side pieces every migration job shares, lifted out of the Supabase import unchanged (stage 0): the boot
 * sweep of orphaned jobs, the status read with its team check, and stopping a job that a user cancels.
 */

export interface JobLogger {
  log(message: string): void;
  warn(message: string): void;
}

/** The fields of a job's data the shared pieces read. */
export interface MigrationJobOwner {
  projectId?: string;
  userId?: string;
  projectName?: string;
}

export interface StaleSweepOptions {
  logger: JobLogger;
  /** Only jobs active this long are orphans; a younger one may be a sibling replica's. */
  staleAfterMs: number;
  /** Tell the project's owner the job was stopped. */
  notify: (job: Job, reason: string) => Promise<void>;
  /** Claims the once-per-boot sweep across replicas; resolves false when another replica has it. */
  claim?: () => Promise<boolean>;
}

/**
 * Jobs a dead process left "active" are failed and their owners told —
 * but only jobs active long enough to be orphans. A job a sibling replica
 * started a minute ago is not stale, and failing every active job on boot
 * would cancel a running import on every deploy once there is more than
 * one process. The first replica to boot does the sweep; the others skip.
 */
export async function cleanStaleActiveJobs(queue: Pick<Queue, 'getActive'>, opts: StaleSweepOptions): Promise<number> {
  if (opts.claim && !(await opts.claim())) return 0;
  let cleaned = 0;
  try {
    const active = await queue.getActive();
    if (active.length === 0) {
      opts.logger.log('Import queue: no stale active jobs on startup');
      return 0;
    }
    for (const job of active) {
      const startedAt = job.processedOn ?? job.timestamp ?? 0;
      if (Date.now() - startedAt < opts.staleAfterMs) continue; // a sibling is probably still on it
      try {
        await job.moveToFailed(new Error('Stale import job recovered after server restart'), job.token || '0', true);
        cleaned++;
        await opts.notify(
          job,
          'A previous import worker instance stopped unexpectedly. This queued import was auto-cancelled and can be retried safely.',
        );
        opts.logger.warn(
          `Cleaned stale active import job ${job.id} (project: ${(job.data as MigrationJobOwner)?.projectName ?? 'unknown'})`,
        );
      } catch {
        // Job may have already been handled by the worker's stalled checker
      }
    }
    if (cleaned > 0) {
      opts.logger.warn(`Cleaned ${cleaned} stale active import job(s) on startup`);
    }
  } catch (err: any) {
    opts.logger.warn(`Failed to clean stale active jobs on startup: ${err.message}`);
  }
  return cleaned;
}

export interface JobReadAccess {
  project: { findUnique(args: any): Promise<{ teamId: string } | null> };
  teamMember: { findUnique(args: any): Promise<unknown> };
}

/**
 * The user who started the job, or a member of its project's team, may read it. The project row is read whatever
 * its status, so a failed import whose project was removed still reports why to its team.
 */
export async function mayReadJob(
  prisma: JobReadAccess,
  data: MigrationJobOwner | undefined,
  userId: string,
): Promise<boolean> {
  if (!userId || !data?.projectId) return false;
  if (data.userId && data.userId === userId) return true;
  const project = await prisma.project.findUnique({
    where: { id: data.projectId },
    select: { teamId: true },
  });
  if (!project) return false;
  const member = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId: project.teamId, userId } },
  });
  return !!member;
}

/**
 * The job's status for `userId`, or null when the job is unknown or not theirs. A stranger gets the same null as
 * for an unknown id, so a guessed id is not confirmed. Never returns the job's data (sealed credentials live there).
 */
export async function readJobStatus(
  queue: Pick<Queue, 'getJob'>,
  jobId: string,
  userId: string,
  mayRead: (data: MigrationJobOwner | undefined, userId: string) => Promise<boolean>,
) {
  const job = await queue.getJob(jobId);
  if (!job) return null;
  if (!(await mayRead(job.data as MigrationJobOwner, userId))) return null;

  const state = await job.getState();
  return {
    id: job.id,
    state,
    progress: job.progress,
    result: state === 'completed' ? job.returnvalue : undefined,
    failedReason: state === 'failed' ? job.failedReason : undefined,
  };
}

/**
 * Stop a job the user cancelled: a waiting one is removed, an active one gets `graceMs` to notice the
 * cancellation flag and is then failed. Returns what was done.
 */
export async function stopJob(job: Job, graceMs = 3000): Promise<'removed' | 'failed' | 'none'> {
  const state = await job.getState();
  if (state === 'waiting' || state === 'delayed') {
    await job.remove();
    return 'removed';
  } else if (state === 'active') {
    await new Promise((r) => setTimeout(r, graceMs));
    try {
      await job.moveToFailed(new Error('Cancelled by user'), job.token || '0', true);
    } catch {
      // Job may have already finished or been moved
    }
    return 'failed';
  }
  return 'none';
}
