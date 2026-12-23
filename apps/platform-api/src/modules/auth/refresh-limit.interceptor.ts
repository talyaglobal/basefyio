import { CallHandler, ExecutionContext, HttpStatus, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { createHash } from 'crypto';
import { Observable, from, lastValueFrom } from 'rxjs';
import { rateLimited, windowLeft } from '../../common/errors/auth-errors';
import { COUNT_HIT, RedisService } from '../redis/redis.service';

export const REFRESH_WINDOW_S = 60;
/** One session refreshes every few minutes; an app that loops is stopped here. */
export const REFRESH_PER_TOKEN = 30;
/** Refused or unproven tokens from one address. The limit every refresh had before, so guessing is no easier. */
export const REFRESH_REFUSED_PER_IP = 30;
/** All refreshes from one address. High, because an office or a mobile carrier puts many people behind one. */
export const REFRESH_PER_IP = 300;

/** How long a token that worked is remembered; every success renews it. */
export const REFRESH_KNOWN_TTL_S = 7 * 24 * 60 * 60;

/** Takes one from a counter, never below zero, and leaves a window that has ended alone. */
const GIVE_BACK = `
if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then return redis.call('DECR', KEYS[1]) end
return 0
`;

const knownKey = (hash: string) => `rl:auth-refresh:known:${hash}`;
// Hashed: a token must not be readable in Redis.
const hashOf = (token: unknown) => (typeof token === 'string' && token ? createHash('sha256').update(token).digest('hex') : null);

/**
 * Limits of POST /auth/refresh, which the dashboard, the CLI and the mobile apps share. It used to be 30 a minute per
 * address, which phones behind one carrier address use up together. Now that number holds for one token and for what
 * an attacker sends: tokens that never worked. Everything else has a high ceiling. A 429 never signs anyone out.
 *
 * A token that has not worked before takes a slot of its address before Keycloak is asked, so a burst cannot get past
 * the limit. It keeps the slot when it is refused. A token that has worked needs none, so refused tokens from the same
 * address do not stop it.
 */
@Injectable()
export class RefreshLimitInterceptor implements NestInterceptor {
  private readonly logger = new Logger(RefreshLimitInterceptor.name);

  constructor(private readonly redis: RedisService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return from(this.run(context.switchToHttp().getRequest(), next));
  }

  private async run(req: any, next: CallHandler): Promise<unknown> {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const refusedKey = `rl:auth-refresh:refused:${ip}`;
    const hash = hashOf(req.body?.refreshToken);
    const known = !!hash && Number(await this.redis.getClient().exists(knownKey(hash))) > 0;

    if (!known && (await this.hit(refusedKey)) > REFRESH_REFUSED_PER_IP) {
      // It got no slot, so the counter stays the number of slots taken.
      this.giveBack(refusedKey);
      await this.refuse(refusedKey);
    }
    try {
      await this.limit(`rl:auth-refresh:ip:${ip}`, REFRESH_PER_IP);
      if (hash) await this.limit(`rl:auth-refresh:token:${hash}`, REFRESH_PER_TOKEN);
    } catch (err) {
      // Keycloak was not asked, so nothing was refused.
      if (!known) this.giveBack(refusedKey);
      throw err;
    }

    try {
      const answer = await lastValueFrom(next.handle());
      if (!known) this.giveBack(refusedKey);
      this.remember(hash, hashOf((answer as { refreshToken?: unknown } | undefined)?.refreshToken));
      return answer;
    } catch (err: any) {
      const status = err?.getStatus?.() ?? HttpStatus.INTERNAL_SERVER_ERROR;
      // Keycloak being away says nothing about the token.
      if (!known && status >= HttpStatus.INTERNAL_SERVER_ERROR) this.giveBack(refusedKey);
      if (hash && status === HttpStatus.UNAUTHORIZED) this.later(this.redis.getClient().del(knownKey(hash)));
      throw err;
    }
  }

  private remember(...hashes: Array<string | null>): void {
    for (const hash of new Set(hashes)) {
      if (hash) this.later(this.redis.getClient().set(knownKey(hash), '1', 'EX', REFRESH_KNOWN_TTL_S));
    }
  }

  private giveBack(key: string): void {
    this.later(this.redis.getClient().eval(GIVE_BACK, 1, key));
  }

  /** Bookkeeping after the decision: the answer neither waits for it nor fails with it. */
  private later(work: Promise<unknown>): void {
    work.catch((err: any) => this.logger.warn(`Refresh limits: bookkeeping failed (${err?.message ?? err})`));
  }

  private async limit(key: string, max: number): Promise<void> {
    if ((await this.hit(key)) > max) await this.refuse(key);
  }

  /** The 429 of every rate limit (RateLimitGuard), with what is left of this counter's window. */
  private async refuse(key: string): Promise<never> {
    throw rateLimited('Too many requests. Please try again later.', await windowLeft(this.redis.getClient(), key));
  }

  private async hit(key: string): Promise<number> {
    return Number(await this.redis.getClient().eval(COUNT_HIT, 1, key, String(REFRESH_WINDOW_S)));
  }
}
