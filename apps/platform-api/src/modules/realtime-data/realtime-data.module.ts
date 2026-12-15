import { Global, Module } from '@nestjs/common';
import { RealtimeDataService } from './realtime-data.service';
import { RealtimeFanoutService } from './realtime-fanout.service';
import { RealtimePolicyService } from './realtime-policy.service';
import { RealtimePresenceService } from './realtime-presence.service';
import { RealtimeBroadcastService } from './realtime-broadcast.service';
import { RealtimeReplayService } from './realtime-replay.service';
import { RealtimeTicketService } from './realtime-ticket.service';
import { QueryAccessTokenGuard } from './query-access-token.guard';
import { FeaturesModule } from '../features/features.module';
import { WalGatesService } from './wal/wal-gates.service';
import { WalSourceService } from './wal/wal-source.service';
import { WalDecoderService } from './wal/wal-decoder.service';
import { WalPublicationService } from './wal/wal-publication.service';
import { WalLifecycleService } from './wal/wal-lifecycle.service';
import {
  RealtimeApiController,
  RealtimeBindingsController,
  RealtimeDataStreamController,
} from './realtime-data.controller';

/**
 * Global so any data write path (REST v1, table editor, collections) can
 * inject RealtimeDataService without module import cycles.
 */
@Global()
@Module({
  imports: [FeaturesModule],
  controllers: [
    RealtimeDataStreamController,
    RealtimeBindingsController,
    RealtimeApiController,
  ],
  providers: [
    RealtimeDataService,
    RealtimeFanoutService,
    RealtimePolicyService,
    RealtimePresenceService,
    RealtimeBroadcastService,
    RealtimeReplayService,
    RealtimeTicketService,
    QueryAccessTokenGuard,
    // Realtime from the database log: gates and source arbiter (REALTIME_WAL_MODE=off by default).
    WalGatesService,
    WalSourceService,
    WalDecoderService,
    WalPublicationService,
    WalLifecycleService,
  ],
  // The fan-out is exported for the metrics scrape, which counts the realtime
  // connections this process holds.
  exports: [RealtimeDataService, RealtimeFanoutService, WalLifecycleService],
})
export class RealtimeDataModule {}
