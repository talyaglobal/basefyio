// An idle PostgreSQL connection whose server restarts must log, not end the process (as in main.ts).
import './common/pg/install-pg-idle-error-guard';
import { installProcessErrorHandlers } from './common/process-error-handlers';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { drainState } from './common/utils/drain-state';
import { ComputeWorkerAppModule } from './modules/infrastructure/compute/compute-worker-app.module';

installProcessErrorHandlers();

/**
 * Start a COMPUTE_WORKER=only process: the compute worker and `/api/health`, on PORT. Started
 * from main.ts; nothing of the API (routes, middleware, schedulers) is created.
 */
export async function bootstrapComputeWorker(): Promise<void> {
  const app = await NestFactory.create(ComputeWorkerAppModule);
  app.setGlobalPrefix('api');
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => drainState.start());
  }
  app.enableShutdownHooks();
  const port = app.get(ConfigService).get<number>('PORT', 4000);
  await app.listen(port);
  console.log(`Compute worker running on port ${port}`);
}
