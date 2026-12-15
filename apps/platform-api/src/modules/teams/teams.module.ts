import { Module } from '@nestjs/common';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { RealtimeStreamService } from '../../common/realtime/realtime-stream.service';
import { ObservabilityModule } from '../observability/observability.module';
import { EdgeFunctionsModule } from '../edge-functions/edge-functions.module';

@Module({
  imports: [AuthModule, BillingModule, ObservabilityModule, EdgeFunctionsModule],
  controllers: [TeamsController],
  providers: [TeamsService, RealtimeEventsService, RealtimeStreamService],
  exports: [TeamsService],
})
export class TeamsModule {}
