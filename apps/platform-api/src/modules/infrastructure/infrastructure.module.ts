import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { InfrastructureService } from './infrastructure.service';
import { ComputeJobsService } from './compute/compute-jobs.service';

@Module({
  imports: [PrismaModule],
  // ComputeJobsService only reads and writes rows (no Kubernetes token in the API); it is used
  // only with DEDICATED_DB_DRIVER=kubernetes.
  providers: [InfrastructureService, ComputeJobsService],
  exports: [InfrastructureService],
})
export class InfrastructureModule {}
