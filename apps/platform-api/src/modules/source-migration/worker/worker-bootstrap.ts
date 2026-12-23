import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { drainState } from '../../../common/utils/drain-state';
import { MigrationWorkerModule } from './migration-worker.module';

/** Below the worker Deployment's 60 s termination grace period. MIGRATION_WORKER_DRAIN_MS overrides it. */
export function workerDrainMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseInt(env.MIGRATION_WORKER_DRAIN_MS ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 45_000;
}

/**
 * MIGRATION_WORKER=only: boot the migration worker instead of the api (same image). Only `/api/health` is served;
 * the process consumes the import queue.
 *
 * On SIGTERM the consumer stops taking new jobs and the process exits within the drain budget. A job still running
 * then is left to the queue as on an api pod today: its lock lapses and the next consumer's stalled check takes it.
 */
export async function bootstrapMigrationWorker(): Promise<void> {
  const logger = new Logger('MigrationWorker');
  const app = await NestFactory.create<NestExpressApplication>(MigrationWorkerModule);
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');

  const drainMs = workerDrainMs();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      drainState.start();
      setTimeout(() => process.exit(0), drainMs).unref();
    });
  }
  app.enableShutdownHooks();

  const port = Number(process.env.PORT || 4000);
  await app.listen(port);
  logger.log(`Migration worker running (health on :${port}/api/health); consuming the import queue`);
}
