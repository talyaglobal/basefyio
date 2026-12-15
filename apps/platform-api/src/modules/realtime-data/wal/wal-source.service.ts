import { Injectable, Logger, Optional } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';
import { WalGatesService } from './wal-gates.service';
import { walLiveKey, WAL_LIVE_TTL_SEC } from './wal.constants';

/**
 * Source arbitration (plan 2.5): which path publishes a project's data changes.
 *
 * The decoder writes `rt:wal:live:<projectId>` (TTL 15 s, renewed every 5 s) while a stream for the
 * project is live. The API write path skips its own publish only while that key exists, so a stopped,
 * crashed or never-started stream falls back to today's behaviour within 15 s (plan 0.9).
 *
 * With the gates closed (REALTIME_WAL_MODE=off, or the runtime flag off) this makes no Redis call at
 * all. This hook ships at least one release before the first stream is switched on, so every API
 * instance that may run beside a decoder already honours the key (blue/green, plan 5).
 */
@Injectable()
export class WalSourceService {
  private readonly logger = new Logger(WalSourceService.name);

  constructor(
    private readonly gates: WalGatesService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  /** Whether the API layer should publish this change itself. True unless a live log stream covers the project. */
  async apiShouldPublish(projectId: string): Promise<boolean> {
    if (!this.gates.modeOn()) return true;
    if (!(await this.gates.platformMaybeOpen())) return true;
    if (!this.redis?.isReady()) return true;
    try {
      return (await this.redis.get(walLiveKey(projectId))) === null;
    } catch (err: any) {
      // Unknown: publishing twice is better than not at all.
      this.logger.debug(`live-key read failed: ${err?.message}`);
      return true;
    }
  }

  /** Decoder side: announce (or renew) a live stream for the project. */
  async markLive(projectId: string, holder: string): Promise<void> {
    if (!this.redis?.isReady()) return;
    await this.redis.set(walLiveKey(projectId), holder, WAL_LIVE_TTL_SEC);
  }

  /** Decoder side: the stream stopped; the API path takes over at once instead of after the TTL. */
  async clearLive(projectId: string): Promise<void> {
    if (!this.redis?.isReady()) return;
    await this.redis.del(walLiveKey(projectId)).catch(() => undefined);
  }
}
