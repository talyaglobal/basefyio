import { ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerLimitDetail, throttlerMessage } from '@nestjs/throttler';
import {
  SigningKeyLookup,
  jwksSigningKeyLookup,
  platformJwksUri,
  verifiedSessionClaims,
} from '../auth/platform-signout-token';
import { rateLimited } from '../errors/auth-errors';
import { ENFORCED_KEY_PREFIX } from '../throttling/redis-throttler-storage';
import { bearerOf } from './jwt-auth.guard';

/** The versioned mobile surface, as Express matches it (without regard to case). */
const MOBILE_API_PATH = /^\/api\/mobile\/v1(\/|$)/i;
/** Past this the request is counted by IP: a slow key fetch must not hold every request. */
const TOKEN_CHECK_TIMEOUT_MS = 1_000;

/**
 * Rate-limit by the real client IP. The API runs behind Traefik, so the direct
 * peer is the proxy — without this, every request would share one bucket and
 * a single tenant could exhaust the limit for everyone.
 *
 * `req.ip` is Express's answer once `trust proxy` is set to the number of
 * proxies in front of the API (`TRUSTED_PROXY_HOPS`, see main.ts): the
 * right-most hop of X-Forwarded-For that a trusted proxy did not add. The
 * left-most hop, which this guard used to read, is whatever the client chose
 * to send, so a client could pick its own bucket.
 *
 * Under `/api/mobile/v1`, and only there, a signed-in user has a bucket of
 * their own: mobile carriers put thousands of phones behind one IP. This
 * guard runs before the route's own guards, so it checks the token itself
 * (signature and expiry). A token that does not verify counts by IP, so
 * made-up tokens cannot be used to get fresh buckets. It is also the only
 * part of the API where this limit refuses requests (RedisThrottlerStorage).
 */
@Injectable()
export class ProxyThrottlerGuard extends ThrottlerGuard {
  // Property injection: ThrottlerGuard's constructor stays as it is.
  @Optional()
  @Inject(ConfigService)
  private readonly config?: ConfigService;

  private keyLookup?: SigningKeyLookup;

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const ip = req?.ip || req?.socket?.remoteAddress || 'unknown';
    if (!MOBILE_API_PATH.test(String(req?.path ?? ''))) return ip;
    const userId = await this.mobileUserId(req);
    return userId ? `user:${userId}` : ip;
  }

  protected generateKey(context: ExecutionContext, suffix: string, name: string): string {
    const key = super.generateKey(context, suffix, name);
    const mobile = MOBILE_API_PATH.test(String(context.switchToHttp().getRequest()?.path ?? ''));
    return mobile ? `${ENFORCED_KEY_PREFIX}${key}` : key;
  }

  private async mobileUserId(req: Record<string, any>): Promise<string | null> {
    if (!this.config || this.config.get<boolean>('mobile.apiEnabled') !== true) return null;
    const token = bearerOf(req);
    if (!token) return null;
    this.keyLookup ??= jwksSigningKeyLookup(platformJwksUri(this.config.get<string>('keycloak.url')));
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TOKEN_CHECK_TIMEOUT_MS);
    });
    // Never throws (verifiedSessionClaims answers null for anything it cannot verify).
    const claims = await Promise.race([verifiedSessionClaims(token, this.keyLookup), timeout]).finally(() =>
      clearTimeout(timer),
    );
    return typeof claims?.sub === 'string' && claims.sub ? claims.sub : null;
  }

  /** The same status and sentence as the library's exception, with the code of all rate limits. */
  protected async throwThrottlingException(_context: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    throw rateLimited(throttlerMessage, detail.timeToBlockExpire);
  }
}
