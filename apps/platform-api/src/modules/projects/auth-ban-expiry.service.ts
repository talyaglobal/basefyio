import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { RedisService } from '../redis/redis.service';

/** Bans with an end, scored by that time (ms). Members are `<realm>|<user id>`. */
const KEY = 'bf:auth:ban-ends';
const PER_RUN = 200;

/** When a `banned_until` value ends: ms, Infinity for a ban without an end, null when it bans nobody now. */
export function banEnd(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  if (value.trim().toLowerCase() === 'infinity') return Infinity;
  const at = Date.parse(value);
  return at > now ? at : null;
}

/**
 * Lifts a ban when its time is over. The realm only knows "enabled" and "disabled", so without this
 * a ban of one hour would keep the user out for good.
 *
 * Only a user whose `banned_until` has passed is enabled again: lifting a ban, or enabling or disabling
 * the user in the dashboard, removes that attribute, and the user is then left as they are.
 */
@Injectable()
export class AuthBanExpiryService {
  private readonly logger = new Logger(AuthBanExpiryService.name);
  private running = false;

  constructor(
    private readonly redis: RedisService,
    private readonly keycloak: KeycloakAdminService,
  ) {}

  async schedule(realm: string, userId: string, endsAt: number): Promise<void> {
    if (!Number.isFinite(endsAt)) return;
    await this.redis.getDurableClient().zadd(KEY, endsAt, `${realm}|${userId}`);
  }

  async forget(realm: string, userId: string): Promise<void> {
    await this.redis.getDurableClient().zrem(KEY, `${realm}|${userId}`);
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async liftEnded(now = Date.now()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let lifted = 0;
    try {
      const store = this.redis.getDurableClient();
      const due = await store.zrangebyscore(KEY, '-inf', now, 'LIMIT', 0, PER_RUN);
      for (const member of due) {
        const at = member.indexOf('|');
        const realm = member.slice(0, at);
        const userId = member.slice(at + 1);
        try {
          const rep = await this.keycloak.getRealmUserRepresentation(realm, userId);
          const raw = (rep?.attributes as Record<string, unknown> | undefined)?.banned_until;
          const until = Array.isArray(raw) ? raw[0] : raw;
          if (rep?.id && typeof until === 'string' && until) {
            const end = banEnd(until, now);
            if (end !== null) {
              // Banned again for longer since.
              if (Number.isFinite(end)) await store.zadd(KEY, end, member);
              else await store.zrem(KEY, member);
              continue;
            }
            // Also removes `banned_until`.
            await this.keycloak.updateRealmUser(realm, userId, { enabled: true });
            lifted++;
          }
          await store.zrem(KEY, member);
        } catch (err: any) {
          if (err?.response?.status === 404) {
            // The user or the whole project is gone.
            await store.zrem(KEY, member).catch(() => undefined);
            continue;
          }
          // Tried again later, behind the others, so one realm that fails cannot hold up the rest.
          this.logger.warn(`Ended ban of ${userId} not lifted yet: ${err?.message ?? err}`);
          await store.zadd(KEY, now + 5 * 60_000, member).catch(() => undefined);
        }
      }
    } catch (err: any) {
      this.logger.warn(`Ended bans not read: ${err?.message ?? err}`);
    } finally {
      this.running = false;
    }
    if (lifted) this.logger.log(`Lifted ${lifted} ended ban(s)`);
    return lifted;
  }
}
