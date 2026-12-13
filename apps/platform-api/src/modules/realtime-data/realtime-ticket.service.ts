import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import type { ApiKeyPayload } from '../../common/guards/api-key.guard';
import { RedisService } from '../redis/redis.service';

/** Seconds a stream ticket stays redeemable. */
export const TICKET_TTL_SEC = 60;
const TICKET_RE = /^[A-Za-z0-9_-]{32,64}$/;
const KEY_PREFIX = 'rt:tk:';
const LOCAL_MAX = 10_000;

interface TicketBody {
  projectId: string;
  dbRole: ApiKeyPayload['dbRole'];
  jwtClaims?: Record<string, unknown>;
}

/**
 * Short-lived, single-use stream tickets (#433).
 *
 * A browser's EventSource cannot send headers, so a signed-in user's access
 * token used to travel in the stream URL (`?access_token=`), where proxies,
 * access logs and browser history keep it. Instead the client posts the token
 * in the Authorization header to `POST /realtime/v1/ticket` and opens the
 * stream with `?ticket=`: an opaque random value that names the verified user,
 * works once, and only within TICKET_TTL_SEC seconds. The user's claims stay
 * on the server (Redis, so any replica can redeem it; in memory while Redis
 * is unavailable, which is correct for one replica).
 */
@Injectable()
export class RealtimeTicketService {
  private readonly logger = new Logger(RealtimeTicketService.name);
  private readonly local = new Map<string, { body: TicketBody; expiresAt: number }>();

  constructor(private readonly redis: RedisService) {}

  async issue(payload: ApiKeyPayload): Promise<{ ticket: string; expiresIn: number }> {
    if (payload.dbRole !== 'authenticated' || !payload.jwtClaims) {
      throw new BadRequestException(
        'A stream ticket is for a signed-in user: send the access token as Authorization: Bearer <token> with the anon key',
      );
    }
    const ticket = randomBytes(32).toString('base64url');
    const body: TicketBody = { projectId: payload.projectId, dbRole: payload.dbRole, jwtClaims: payload.jwtClaims };
    if (this.redisReady()) {
      try {
        await this.redis.set(KEY_PREFIX + ticket, JSON.stringify(body), TICKET_TTL_SEC);
        return { ticket, expiresIn: TICKET_TTL_SEC };
      } catch (err: any) {
        this.logger.warn(`ticket store failed, keeping it in memory: ${err?.message}`);
      }
    }
    this.pruneLocal();
    this.local.set(ticket, { body, expiresAt: Date.now() + TICKET_TTL_SEC * 1000 });
    return { ticket, expiresIn: TICKET_TTL_SEC };
  }

  /**
   * The identity a ticket names, consuming it. A ticket that is malformed,
   * unknown, used, expired, or for another project is a 401.
   */
  async redeem(ticket: string, projectId: string): Promise<TicketBody> {
    const invalid = () => new UnauthorizedException('Invalid or expired stream ticket');
    if (!TICKET_RE.test(ticket)) throw invalid();
    let body: TicketBody | null = null;
    const local = this.local.get(ticket);
    if (local) {
      this.local.delete(ticket);
      if (local.expiresAt > Date.now()) body = local.body;
    } else if (this.redisReady()) {
      try {
        const raw = await this.redis.getdel(KEY_PREFIX + ticket);
        body = raw ? (JSON.parse(raw) as TicketBody) : null;
      } catch (err: any) {
        this.logger.warn(`ticket redeem failed: ${err?.message}`);
      }
    }
    if (!body || body.projectId !== projectId) throw invalid();
    return body;
  }

  private redisReady(): boolean {
    try {
      return this.redis.isReady();
    } catch {
      return false;
    }
  }

  private pruneLocal(): void {
    if (this.local.size < LOCAL_MAX) return;
    const now = Date.now();
    for (const [k, v] of this.local) if (v.expiresAt <= now) this.local.delete(k);
    if (this.local.size >= LOCAL_MAX) this.local.delete(this.local.keys().next().value as string);
  }
}
