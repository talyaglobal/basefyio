import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { EntitlementService } from '../../entitlement/entitlement.service';
import { FeatureFlagsService } from '../../features/feature-flags.service';
import { PlatformAlertsService } from '../../platform-alerts/platform-alerts.service';
import { MetricsService } from '../../health/metrics.service';
import { RealtimeDataService } from '../realtime-data.service';
import { RealtimeFanoutService } from '../realtime-fanout.service';
import { RealtimePolicyService } from '../realtime-policy.service';
import { RealtimePresenceService } from '../realtime-presence.service';
import { RealtimeReplayService } from '../realtime-replay.service';
import { WalConsoleController } from './wal-console.controller';
import { WalDecoderService } from './wal-decoder.service';
import { WalGatesService } from './wal-gates.service';
import { WalLifecycleService } from './wal-lifecycle.service';
import { WalPublicationService } from './wal-publication.service';
import { WalSlotGuardService } from './wal-slot-guard.service';
import { WalSourceService } from './wal-source.service';

/** Every WAL provider resolves its dependencies the way the module wires them, and mode off stays inert. */
describe('realtime-from-the-log providers (dependency injection)', () => {
  it('compiles, injects the arbiter and publication hook into RealtimeDataService, and starts nothing with mode off', async () => {
    const redis = { isReady: jest.fn(() => true), get: jest.fn(), set: jest.fn(), del: jest.fn(), getClient: jest.fn(), createSubscriber: jest.fn(() => ({ on: jest.fn() })) };
    const mod = await Test.createTestingModule({
      controllers: [WalConsoleController],
      providers: [
        RealtimeDataService,
        RealtimeFanoutService,
        RealtimePolicyService,
        RealtimePresenceService,
        RealtimeReplayService,
        WalGatesService,
        WalSourceService,
        WalDecoderService,
        WalPublicationService,
        WalLifecycleService,
        WalSlotGuardService,
        { provide: ConfigService, useValue: { get: jest.fn((k: string) => (k === 'REALTIME_FANOUT' ? 'off' : undefined)) } },
        { provide: PrismaService, useValue: {} },
        { provide: RedisService, useValue: redis },
        { provide: EntitlementService, useValue: { can: jest.fn() } },
        { provide: FeatureFlagsService, useValue: { all: jest.fn() } },
        { provide: PlatformAlertsService, useValue: { raise: jest.fn(), resolve: jest.fn() } },
        { provide: MetricsService, useValue: { setGauge: jest.fn(), addCounter: jest.fn() } },
      ],
    }).compile();
    await mod.init();
    const data = mod.get(RealtimeDataService) as any;
    expect(data.walSource).toBeInstanceOf(WalSourceService);
    expect(data.walPublications).toBeInstanceOf(WalPublicationService);
    expect(mod.get(WalGatesService).mode).toBe('off');
    expect(redis.getClient).not.toHaveBeenCalled();
    expect((mod.get(WalDecoderService) as any).timer).toBeNull();
    await mod.close();
  });
});
