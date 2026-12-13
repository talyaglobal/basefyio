import { CanActivate, ExecutionContext, HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { RedisService } from '../../modules/redis/redis.service';
import { COUNT_HIT } from '../guards/rate-limit.guard';

/**
 * Per-client limits on a project's public edge: the REST data API and the project auth routes
 * (#321, #350).
 *
 * The platform already limits each project as a whole (admission: plan token bucket) and every
 * IP across the dashboard API (300 / min). Neither stops one client from spraying one project:
 * thousands of sign-ups from one address, password guessing spread over many accounts, or a
 * scraper on the anon key. This guard counts per project and client IP, in fixed windows in
 * Redis (shared by every replica), with a separate, small budget for the routes that create
 * accounts or check credentials.
 *
 * Off unless the deployment sets PROJECT_RATE_LIMIT=on. Calls with the service key (or a
 * secret key) are never counted: they come from the customer's own servers, often from one IP.
 * When Redis is unreachable the request is let through (fail open), as the platform's other
 * limiters do. Refusals are 429 with Retry-After and RateLimit-* headers; allowed responses
 * carry RateLimit-* too.
 */

export type ProjectRateClass = 'rest' | 'auth' | 'signup' | 'credential';

export interface RateRule {
  limit: number;
  windowSeconds: number;
}

/** Conservative defaults: far above what one person in a browser does, well below a script. */
export const DEFAULT_PROJECT_RATE_RULES: Record<ProjectRateClass, RateRule> = {
  rest: { limit: 1200, windowSeconds: 60 },
  auth: { limit: 120, windowSeconds: 60 },
  signup: { limit: 10, windowSeconds: 60 },
  credential: { limit: 30, windowSeconds: 60 },
};

const ENV_NAMES: Record<ProjectRateClass, string> = {
  rest: 'PROJECT_RATE_LIMIT_REST',
  auth: 'PROJECT_RATE_LIMIT_AUTH',
  signup: 'PROJECT_RATE_LIMIT_SIGNUP',
  credential: 'PROJECT_RATE_LIMIT_SIGNIN',
};

export function projectRateLimitEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = String(env.PROJECT_RATE_LIMIT ?? '').trim().toLowerCase();
  return v === 'on' || v === '1' || v === 'true' || v === 'yes';
}

/** `PROJECT_RATE_LIMIT_SIGNUP=10/60` (requests / seconds) overrides a class; a bad value keeps the default. */
export function projectRateRules(env: Record<string, string | undefined> = process.env): Record<ProjectRateClass, RateRule> {
  const out = { ...DEFAULT_PROJECT_RATE_RULES };
  for (const cls of Object.keys(ENV_NAMES) as ProjectRateClass[]) {
    const raw = env[ENV_NAMES[cls]];
    const m = raw ? /^\s*(\d{1,7})\s*\/\s*(\d{1,6})\s*$/.exec(raw) : null;
    if (!m) continue;
    const limit = Number(m[1]);
    const windowSeconds = Number(m[2]);
    if (limit >= 1 && windowSeconds >= 1 && windowSeconds <= 86_400) out[cls] = { limit, windowSeconds };
  }
  return out;
}

/** Liveness routes of the project auth service; never counted. */
const HEALTH_PATH = /\/auth\/v1\/health$/;

const SIGNUP = /\/(signup|invite)$/;
const CREDENTIAL = /\/(signin|token|otp|recover|forgot-password|reset-password|magic-link|reauth|verify|mfa\/challenge|factors\/[^/]+\/(challenge|verify))$/;

/** Which budget a request draws on, from its route path (without query) and method. */
export function classifyProjectRequest(method: string, path: string): ProjectRateClass {
  const p = path.replace(/\?.*$/, '').replace(/\/+$/, '');
  const isAuth = /\/rest\/v1\/auth(\/|$)/.test(p) || /\/auth\/v1(\/|$)/.test(p);
  if (!isAuth) return 'rest';
  if (method.toUpperCase() === 'POST') {
    if (SIGNUP.test(p)) return 'signup';
    if (CREDENTIAL.test(p)) return 'credential';
  }
  return 'auth';
}

export function rateLimitKey(cls: ProjectRateClass, projectId: string, ip: string, windowSeconds: number, nowMs = Date.now()): string {
  const window = Math.floor(nowMs / 1000 / windowSeconds);
  return `prl:${cls}:${projectId}:${ip}:${window}`;
}

@Injectable()
export class ProjectRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(ProjectRateLimitGuard.name);
  private readonly enabled = projectRateLimitEnabled();
  private readonly rules = projectRateRules();

  constructor(@Optional() private readonly redis?: RedisService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.enabled || !this.redis) return true;
    const req = context.switchToHttp().getRequest();
    const res = context.switchToHttp().getResponse();
    const payload = req?.apiKeyPayload as { projectId?: string; role?: string } | undefined;
    // The customer's own servers (service or secret key) are not limited here.
    if (payload?.role === 'service') return true;

    // A health probe is not a client action: monitors poll it often and must not use up the
    // budget that real sign-in requests from the same address draw on (#453).
    const probePath = String(req?.originalUrl ?? req?.url ?? '').replace(/\?.*$/, '').replace(/\/+$/, '');
    if (HEALTH_PATH.test(probePath)) return true;

    const projectId = payload?.projectId ?? 'unknown';
    // Express's view behind the trusted proxies (`trust proxy` in main.ts), never a client-chosen hop.
    const ip = String(req?.ip || req?.socket?.remoteAddress || 'unknown');
    const path = String(req?.originalUrl ?? req?.url ?? '');
    const cls = classifyProjectRequest(String(req?.method ?? 'GET'), path);
    const rule = this.rules[cls];
    const now = Date.now();
    const key = rateLimitKey(cls, projectId, ip, rule.windowSeconds, now);
    const resetIn = rule.windowSeconds - (Math.floor(now / 1000) % rule.windowSeconds);

    let count: number;
    try {
      count = Number(await this.redis.getClient().eval(COUNT_HIT, 1, key, String(rule.windowSeconds + 1)));
    } catch (err: any) {
      this.logger.warn(`project rate limit skipped (Redis): ${err?.message ?? err}`);
      return true;
    }

    const remaining = Math.max(0, rule.limit - count);
    res?.setHeader?.('RateLimit-Limit', String(rule.limit));
    res?.setHeader?.('RateLimit-Remaining', String(remaining));
    res?.setHeader?.('RateLimit-Reset', String(resetIn));
    if (count > rule.limit) {
      res?.setHeader?.('Retry-After', String(resetIn));
      throw new HttpException(
        {
          statusCode: 429,
          error: 'Too Many Requests',
          code: 'rate_limited',
          message: `Too many ${cls === 'rest' ? 'requests' : cls === 'signup' ? 'sign-ups' : cls === 'credential' ? 'sign-in attempts' : 'auth requests'} from this address. Retry after ${resetIn} s.`,
        },
        429,
      );
    }
    return true;
  }
}
