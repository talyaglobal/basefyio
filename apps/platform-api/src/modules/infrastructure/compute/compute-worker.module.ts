import { Module } from '@nestjs/common';
import { PrismaModule } from '../../../prisma/prisma.module';
import { COMPUTE_KUBE_CLIENT, HttpComputeKubeClient } from './compute-kube-client';
import { ComputeJobsService } from './compute-jobs.service';
import { ComputeWorkerService } from './compute-worker.service';

/**
 * The part of dedicated compute that talks to Kubernetes. Only the compute worker process
 * (COMPUTE_WORKER=only) loads it, or a test API with COMPUTE_WORKER=inline and
 * DEDICATED_DB_DRIVER=kubernetes; the factory below is the only place the ServiceAccount token
 * is read.
 */
@Module({
  imports: [PrismaModule],
  providers: [
    ComputeJobsService,
    ComputeWorkerService,
    { provide: COMPUTE_KUBE_CLIENT, useFactory: () => HttpComputeKubeClient.inCluster() },
  ],
  exports: [ComputeWorkerService],
})
export class ComputeWorkerModule {}
