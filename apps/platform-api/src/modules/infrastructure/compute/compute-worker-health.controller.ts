import { Controller, Get, Header, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../../../prisma/prisma.service';
import { drainState } from '../../../common/utils/drain-state';
import { ComputeWorkerService } from './compute-worker.service';

/**
 * The compute worker's only HTTP routes: `/api/health` (liveness, always 200 with a status word)
 * and `/api/health/ready` (503 while draining, without a Kubernetes client, or without the
 * platform database). No Service or Ingress points at the worker; the kubelet probes them.
 */
@Controller('health')
export class ComputeWorkerHealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: ComputeWorkerService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  health() {
    return {
      status: this.worker.driver ? 'ok' : 'degraded',
      mode: 'compute-worker',
      instance: { id: this.worker.workerId, imageTag: process.env.IMAGE_TAG || 'unknown' },
    };
  }

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready(@Res() res: Response) {
    if (drainState.isDraining()) return res.status(503).json({ ready: false, reason: 'draining' });
    if (!this.worker.driver) return res.status(503).json({ ready: false, reason: 'kubernetes' });
    try {
      await this.prisma.$queryRawUnsafe('SELECT 1');
    } catch {
      return res.status(503).json({ ready: false, reason: 'database' });
    }
    return res.status(200).json({ ready: true });
  }
}
