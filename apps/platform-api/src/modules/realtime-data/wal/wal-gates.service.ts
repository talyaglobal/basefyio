import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../prisma/prisma.service';
import { FeatureFlagsService } from '../../features/feature-flags.service';
import { EntitlementService } from '../../entitlement/entitlement.service';
import { EntitlementKey } from '../../entitlement/entitlement-key';
import { RedisService } from '../../redis/redis.service';
import { parseWalMode, WAL_BREAKER_KEY, type RealtimeWalMode } from './wal.constants';

/**
 * The four gates in front of Realtime from the database log (plan 2.7). Each is closed by default and
 * each closes the feature on its own:
 *
 *  1. server   REALTIME_WAL_MODE is `inline` or `worker`, and Postgres reports wal_level=logical
 *  2. flag     runtime flag features.realtime_wal (global value only, 30 s cache)
 *  3. project  Project.modules.realtime_wal === true (absent or anything else: off)
 *  4. plan     plan features.realtime_wal === true (default-deny)
 *
 * The slot guard's breaker (plan 2.6 layer 3) closes gate 2 for everyone until a ROOT reopens it.
 * With mode `off` nothing here touches Postgres or Redis.
 */
export type WalGate = 'server' | 'wal_level' | 'flag' | 'breaker' | 'project' | 'plan';

export interface WalCapability {
  available: boolean;
  blockedBy: WalGate | null;
}

const WAL_LEVEL_TTL_MS = 5 * 60_000;

@Injectable()
export class WalGatesService {
  private readonly logger = new Logger(WalGatesService.name);
  readonly mode: RealtimeWalMode;
  private walLevel: { value: string | null; at: number } | null = null;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagsService,
    private readonly entitlement: EntitlementService,
    @Optional() private readonly redis?: RedisService,
  ) {
    this.mode = parseWalMode(config.get<string>('realtimeWal.mode') ?? process.env.REALTIME_WAL_MODE);
  }

  /** Gate 1, the part that needs no I/O. False means no replication code path may run. */
  modeOn(): boolean {
    return this.mode !== 'off';
  }

  /** What Postgres says about wal_level (cached 5 min); null when it could not be read. */
  async serverWalLevel(): Promise<string | null> {
    if (this.walLevel && Date.now() - this.walLevel.at < WAL_LEVEL_TTL_MS) return this.walLevel.value;
    let value: string | null = null;
    try {
      const rows = await this.prisma.$queryRawUnsafe<{ wal_level: string }[]>('SHOW wal_level');
      value = rows[0]?.wal_level ?? null;
    } catch (err: any) {
      this.logger.warn(`could not read wal_level: ${err?.message ?? err}`);
    }
    this.walLevel = { value, at: Date.now() };
    return value;
  }

  async breakerOpen(): Promise<boolean> {
    if (!this.redis?.isReady()) return false;
    try {
      return (await this.redis.get(WAL_BREAKER_KEY)) !== null;
    } catch {
      return false;
    }
  }

  /** Gates 1 and 2 (and the breaker), which do not depend on the project. Null when open. */
  async platformBlockedBy(): Promise<WalGate | null> {
    if (!this.modeOn()) return 'server';
    if ((await this.serverWalLevel()) !== 'logical') return 'wal_level';
    const all = await this.flags.all();
    if (all.realtime_wal !== true) return 'flag';
    if (await this.breakerOpen()) return 'breaker';
    return null;
  }

  /** Cheap check used on every API write: mode on and flag on. No Redis, no Postgres beyond the cached flag. */
  async platformMaybeOpen(): Promise<boolean> {
    if (!this.modeOn()) return false;
    try {
      return (await this.flags.all()).realtime_wal === true;
    } catch {
      return false;
    }
  }

  async projectSwitchOn(projectId: string): Promise<boolean> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { modules: true },
    });
    return walSwitchOn(project?.modules);
  }

  async evaluate(projectId: string): Promise<WalCapability> {
    const platform = await this.platformBlockedBy();
    if (platform) return { available: false, blockedBy: platform };
    if (!(await this.projectSwitchOn(projectId))) return { available: false, blockedBy: 'project' };
    if (!(await this.entitlement.can(projectId, EntitlementKey.REALTIME_WAL))) return { available: false, blockedBy: 'plan' };
    return { available: true, blockedBy: null };
  }
}

/** Gate 3 on a `Project.modules` value: only an explicit `true` opens it. */
export function walSwitchOn(modules: unknown): boolean {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return false;
  return (modules as Record<string, unknown>).realtime_wal === true;
}
