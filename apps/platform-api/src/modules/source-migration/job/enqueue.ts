import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { migrationRefusal } from '../migration-error-codes';

export const MIGRATION_NOT_QUEUED = 'The migration cannot be started right now. Try again shortly.';

const logger = new Logger('MigrationEnqueue');

/**
 * Queue a migration run. When the queue does not take the job, the project the start has just created is
 * removed again (`discardProject`), so a failed start never leaves an empty project that uses a plan slot.
 * A start into a project that existed before passes no `discardProject`.
 */
export async function enqueueMigration<T>(
  queue: Queue,
  name: string,
  data: T,
  discardProject?: () => Promise<unknown>,
): Promise<Job<T>> {
  try {
    return (await queue.add(name, data, {
      attempts: 1,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 7200 },
    })) as Job<T>;
  } catch (err: any) {
    logger.error(`${name} could not be queued: ${err?.message ?? err}`);
    await discardProject?.().catch((e: any) =>
      logger.error(`Could not remove the new project of a ${name} start that was not queued: ${e?.message ?? e}`),
    );
    throw new ServiceUnavailableException(migrationRefusal(MIGRATION_NOT_QUEUED));
  }
}
