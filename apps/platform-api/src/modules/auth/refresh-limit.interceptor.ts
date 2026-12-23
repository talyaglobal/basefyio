import { CallHandler, ExecutionContext, HttpException, HttpStatus, Injectable, NestInterceptor } from '@nestjs/common';
import { createHash } from 'crypto';
import { Observable, catchError, from, switchMap, throwError } from 'rxjs';
import { COUNT_HIT, RedisService } from '../redis/redis.service';

export const REFRESH_WINDOW_S = 60;
/** One session refreshes every few minutes; an app that loops is stopped here. */
export const REFRESH_PER_TOKEN = 30;
/** Refused tokens from one address. The limit every refresh had before, so guessing is no easier. */
export const REFRESH_REFUSED_PER_IP = 30;
/** All refreshes from one address. High, because an office or a mobile carrier puts many people behind one. */
export const REFRESH_PER_IP = 300;

/**
 * Limits of POST /auth/refresh, which the dashboard, the CLI and the mobile apps share. It used to be 30 a minute per
 * address, which phones behind one carrier address use up together. Now that number holds for what an attacker sends
 * (tokens that are refused) and for one token; everything else has a high ceiling. A 429 never signs anyone out.
 */
@Injectable()
export class RefreshLimitInterceptor implements NestInterceptor {
  constructor(private readonly redis: RedisService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const refusedKey = `rl:auth-refresh:refused:${ip}`;
    return from(this.check(ip, refusedKey, req.body?.refreshToken)).pipe(
      switchMap(() => next.handle()),
      catchError((err) => {
        // 401 is the only answer that says the token itself is bad; Keycloak being away is a 503.
        if (err?.getStatus?.() !== HttpStatus.UNAUTHORIZED) return throwError(() => err);
        return from(this.hit(refusedKey).catch(() => 0)).pipe(switchMap(() => throwError(() => err)));
      }),
    );
  }

  private async check(ip: string, refusedKey: string, token: unknown): Promise<void> {
    const refused = Number((await this.redis.getClient().get(refusedKey)) ?? 0);
    if (refused >= REFRESH_REFUSED_PER_IP) throw tooMany();
    if ((await this.hit(`rl:auth-refresh:ip:${ip}`)) > REFRESH_PER_IP) throw tooMany();
    if (typeof token !== 'string' || !token) return;
    // Hashed: a token must not be readable in Redis.
    const hash = createHash('sha256').update(token).digest('hex');
    if ((await this.hit(`rl:auth-refresh:token:${hash}`)) > REFRESH_PER_TOKEN) throw tooMany();
  }

  private async hit(key: string): Promise<number> {
    return Number(await this.redis.getClient().eval(COUNT_HIT, 1, key, String(REFRESH_WINDOW_S)));
  }
}

function tooMany(): HttpException {
  return new HttpException(
    { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: 'Too many requests. Please try again later.', error: 'Too Many Requests' },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
