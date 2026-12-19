import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { drainState } from '../../../common/utils/drain-state';
import { ImportProcessor } from '../../queue/import.processor';

/**
 * The migration worker's only route, `GET /api/health`, for the kubelet's probes. 200 while the import consumer is
 * running, 503 while the process drains or before the consumer has started. Nothing else is served.
 */
@Controller('health')
export class MigrationWorkerHealthController {
  constructor(private readonly processor: ImportProcessor) {}

  @Get()
  @HttpCode(200)
  health(@Res({ passthrough: true }) res: Response) {
    const draining = drainState.isDraining();
    let consuming = false;
    try {
      consuming = this.processor.worker.isRunning();
    } catch {
      consuming = false; // the worker is created at init; before that the getter throws
    }
    const ok = consuming && !draining;
    if (!ok) res.status(503);
    return {
      status: ok ? 'ok' : 'unavailable',
      role: 'migration-worker',
      consuming,
      ...(draining ? { draining: true as const } : {}),
      imageTag: process.env.IMAGE_TAG || 'unknown',
    };
  }
}
