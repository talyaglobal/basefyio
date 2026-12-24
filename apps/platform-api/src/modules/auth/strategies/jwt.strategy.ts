import { Injectable, Logger, Optional, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, ExtractJwt } from 'passport-jwt';
import { passportJwtSecret } from 'jwks-rsa';
import { keycloakJwksFetcher } from '../../../common/auth/keycloak-resilience';
import { JwtPayload } from '../../../common/decorators/current-user.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { isPlatformTokenRevoked } from '../../../common/auth/platform-session-revocation';
import { coded } from '../../../common/errors/coded';

/** Bound on the revocation lookup: past it the token is admitted (fail open). */
export const REVOCATION_LOOKUP_TIMEOUT_MS = 200;
const REVOCATION_WARN_EVERY_MS = 60_000;

/** `PLATFORM_SESSION_REVOCATION_CHECK=off` (or false/0/no) turns the check off; on by default. */
export function revocationCheckEnabled(raw: string | undefined): boolean {
  return !['off', 'false', '0', 'no'].includes(String(raw ?? '').trim().toLowerCase());
}

/**
 * `?access_token=` for the platform JWT, accepted only where a browser
 * EventSource cannot send a header: GET on an event stream (`.../stream`,
 * `.../events`). Everywhere else the token must come in the Authorization
 * header, so a token pasted into any other URL does not authenticate (#15).
 */
export function queryAccessToken(req: any): string | null {
  const v = req?.query?.access_token;
  if (typeof v !== 'string' || !v) return null;
  if (String(req?.method || '').toUpperCase() !== 'GET') return null;
  const path = String(req?.path ?? req?.originalUrl ?? req?.url ?? '').split('?')[0].replace(/\/+$/, '');
  return /\/(stream|events)$/.test(path) ? v : null;
}

/**
 * The address a token may be matched to an existing account by, when its `sub` is not a known
 * user (cross-provider social sign-in): only the `email` claim, and only when the token says the
 * address is verified. `JWT_EMAIL_FALLBACK=any` restores the former rule (any address in `email`
 * or an address-shaped `preferred_username`); `off` disables the match.
 */
export function fallbackEmailOf(payload: Record<string, any>, mode: string | undefined): string {
  const m = String(mode ?? '').trim().toLowerCase();
  if (m === 'off') return '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (m === 'any') {
    const preferred = typeof payload.preferred_username === 'string' ? payload.preferred_username.trim().toLowerCase() : '';
    return email || (preferred.includes('@') ? preferred : '');
  }
  const verified = payload.email_verified === true || payload.email_verified === 'true';
  return verified ? email : '';
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly logger = new Logger('JwtStrategy');
  private readonly emailFallbackMode: string | undefined;
  private readonly revocationCheck: boolean;
  private lastRevocationWarnAt = 0;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    // Ended sessions (SEC-61); without Redis a token stays valid until it expires.
    @Optional() private readonly redis?: RedisService,
  ) {
    const keycloakUrl = config.get<string>('keycloak.url');

    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        queryAccessToken,
      ]),
      secretOrKeyProvider: passportJwtSecret({
        cache: true,
        rateLimit: true,
        jwksRequestsPerMinute: 10,
        // Bounded by the Keycloak breaker (5 s); serves the last fetched keys while Keycloak does not answer.
        fetcher: keycloakJwksFetcher(),
        jwksUri: `${keycloakUrl}/realms/master/protocol/openid-connect/certs`,
      }),
      algorithms: ['RS256'],
    });
    this.emailFallbackMode = config.get<string>('JWT_EMAIL_FALLBACK') ?? process.env.JWT_EMAIL_FALLBACK;
    this.revocationCheck = revocationCheckEnabled(
      config.get<string>('PLATFORM_SESSION_REVOCATION_CHECK') ?? process.env.PLATFORM_SESSION_REVOCATION_CHECK,
    );
  }

  /**
   * Whether the token belongs to a session the API ended (password change, reset, sign out of all
   * devices). One Redis GET, bounded; Redis down or slow admits the token and warns at most once
   * a minute, so a Redis problem never signs anyone out.
   */
  private async sessionEnded(payload: Record<string, any>): Promise<boolean> {
    if (!this.revocationCheck || !this.redis) return false;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('revocation lookup timed out')), REVOCATION_LOOKUP_TIMEOUT_MS);
      });
      return await Promise.race([isPlatformTokenRevoked(this.redis.durable(), payload), timeout]);
    } catch (err: any) {
      const now = Date.now();
      if (now - this.lastRevocationWarnAt >= REVOCATION_WARN_EVERY_MS) {
        this.lastRevocationWarnAt = now;
        this.logger.warn(`Session revocation check skipped (token admitted): ${err?.message ?? err}`);
      }
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async validate(payload: Record<string, any>): Promise<JwtPayload> {
    if (await this.sessionEnded(payload)) {
      throw new UnauthorizedException(coded('SESSION_ENDED_BY_SERVER', 'Session ended'));
    }
    const tokenSub = String(payload.sub || '');
    const preferredUsername =
      typeof payload.preferred_username === 'string'
        ? payload.preferred_username.trim().toLowerCase()
        : '';
    const tokenEmail = fallbackEmailOf(payload, this.emailFallbackMode);

    let resolvedSub = tokenSub;
    if (tokenSub && tokenEmail) {
      const bySub = await this.prisma.user.findUnique({
        where: { id: tokenSub },
        select: { id: true },
      });
      if (!bySub) {
        const byEmail = await this.prisma.user.findUnique({
          where: { email: tokenEmail },
          select: { id: true },
        });
        if (byEmail?.id) {
          // Cross-provider social sign-in support: keep one app user per email.
          resolvedSub = byEmail.id;
        }
      }
    }

    return {
      sub: resolvedSub,
      email:
        (typeof payload.email === 'string' && payload.email.trim()) ||
        (preferredUsername.includes('@') ? preferredUsername : ''),
      preferred_username:
        (typeof payload.preferred_username === 'string' && payload.preferred_username) ||
        (typeof payload.email === 'string' ? payload.email : ''),
      roles: payload.realm_access?.roles ?? [],
      given_name: payload.given_name,
      family_name: payload.family_name,
      name: payload.name,
      sid:
        (typeof payload.sid === 'string' && payload.sid) ||
        (typeof payload.session_state === 'string' && payload.session_state) ||
        undefined,
    };
  }
}
