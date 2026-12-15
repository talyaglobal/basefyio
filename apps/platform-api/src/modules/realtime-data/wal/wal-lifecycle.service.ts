import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Client } from 'pg';
import { RedisService } from '../../redis/redis.service';
import { dropWalSlotsInDatabase, type AdminTarget } from './wal-admin';
import { WalDecoderService } from './wal-decoder.service';
import { WalGatesService } from './wal-gates.service';
import { walHoldKey, WAL_HOLD_TTL_SEC } from './wal.constants';

/**
 * Project lifecycle around streams from the database log (plan Stage 2, R12): before a project database
 * is renamed, dropped, restored or paused, its stream stops and its slot is dropped, and a hold key
 * `rt:wal:hold:<projectId>` keeps the decoder (in whichever process holds the lease) from reconnecting
 * until the operation is done.
 *
 * A logical slot also blocks DROP DATABASE and makes RENAME fail while its walsender is connected, so
 * `beforeDatabaseGone` removes our slots in that database whatever the gates say. With no slot there it
 * is one read of pg_replication_slots on a connection the caller already holds.
 */
@Injectable()
export class WalLifecycleService {
  private readonly logger = new Logger(WalLifecycleService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly gates: WalGatesService,
    @Optional() private readonly decoder?: WalDecoderService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  private admin(): AdminTarget {
    return {
      host: this.config.get<string>('database.host')!,
      port: Number(this.config.get<number>('database.port')),
      user: this.config.get<string>('database.user')!,
      password: this.config.get<string>('database.password')!,
    };
  }

  /** Keep the project's stream closed. No-op (no Redis call) with REALTIME_WAL_MODE=off. */
  async hold(projectId: string, ttlSec = WAL_HOLD_TTL_SEC): Promise<void> {
    if (!this.gates.modeOn()) return;
    if (this.redis?.isReady()) await this.redis.set(walHoldKey(projectId), '1', ttlSec).catch(() => undefined);
    await this.decoder?.stopProject(projectId, 'lifecycle_hold', false).catch(() => undefined);
  }

  async release(projectId: string): Promise<void> {
    if (!this.gates.modeOn()) return;
    if (this.redis?.isReady()) await this.redis.del(walHoldKey(projectId)).catch(() => undefined);
  }

  /** Run `fn` with the stream held; the hold is released afterwards, success or not. */
  async withHold<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    await this.hold(projectId);
    try {
      return await fn();
    } finally {
      await this.release(projectId);
    }
  }

  /**
   * Before RENAME or DROP of a database: drop our slots in it (terminating their walsenders). `c` is the
   * caller's superuser connection. Never throws; a failure is logged and the caller's own step reports.
   */
  async beforeDatabaseGone(c: Pick<Client, 'query'>, dbName: string): Promise<string[]> {
    try {
      const dropped = await dropWalSlotsInDatabase(c, this.admin(), dbName);
      if (dropped.length) this.logger.log(`dropped ${dropped.join(', ')} before database ${dbName} goes away`);
      return dropped;
    } catch (err: any) {
      this.logger.warn(`could not drop log slots in ${dbName}: ${err?.message ?? err}`);
      return [];
    }
  }
}
