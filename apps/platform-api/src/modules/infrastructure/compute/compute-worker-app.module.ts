import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import configuration from '../../../config/configuration';
import { PrismaModule } from '../../../prisma/prisma.module';
import { ComputeWorkerHealthController } from './compute-worker-health.controller';
import { ComputeWorkerModule } from './compute-worker.module';

/**
 * Root module of a COMPUTE_WORKER=only process: configuration, the platform database, the
 * compute worker and its health routes. No public routes, no schedulers, no other consumers.
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, load: [configuration] }), PrismaModule, ComputeWorkerModule],
  controllers: [ComputeWorkerHealthController],
})
export class ComputeWorkerAppModule {}
