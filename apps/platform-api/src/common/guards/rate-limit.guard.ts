import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SetMetadata } from '@nestjs/common';
import { COUNT_HIT, RedisService } from '../../modules/redis/redis.service';

export const RATE_LIMIT_KEY = 'rateLimit';

/**
 * Decorator: @RateLimit(maxRequests, windowSeconds)
 * Apply to a controller method to enforce per-IP rate limiting via Redis. With `by: 'user'` the signed-in user
 * counts instead of the IP; list JwtAuthGuard before RateLimitGuard then.
 */
export const RateLimit = (maxRequests: number, windowSeconds: number, by?: 'user') =>
  SetMetadata(RATE_LIMIT_KEY, { maxRequests, windowSeconds, ...(by ? { by } : {}) });

export { COUNT_HIT };

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const config = this.reflector.get<{ maxRequests: number; windowSeconds: number; by?: 'user' }>(
      RATE_LIMIT_KEY,
      context.getHandler(),
    );
    if (!config) return true;

    const request = context.switchToHttp().getRequest();
    // Express's view of the client behind the trusted proxies (`trust proxy`
    // in main.ts), never the left-most X-Forwarded-For hop the client supplies.
    const ip = request.ip || request.socket?.remoteAddress || 'unknown';

    const route = request.route?.path || request.url;
    const who = config.by === 'user' && request.user?.sub ? `user:${request.user.sub}` : ip;
    const key = `rl:${route}:${who}`;

    const count = Number(
      await this.redis.getClient().eval(COUNT_HIT, 1, key, String(config.windowSeconds)),
    );

    if (count > config.maxRequests) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many requests. Please try again later.',
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
