import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { createHash, randomBytes } from 'crypto';
import { firstValueFrom } from 'rxjs';
import { RedisService } from '../redis/redis.service';
import { KeycloakAdminService } from './keycloak-admin.service';

/** The OAuth `state` of the reset hop. Signed web states hold one dot and CLI states are bare hex, so neither matches. */
const STATE_PREFIX = 'kcsso-';
const REDIS_PREFIX = 'platform_kc_sso_reset';
/** Long enough for a user who reads the two-factor setup notice before pressing its button. */
const TTL_SECONDS = 900;

export function isKeycloakSsoResetState(state: unknown): state is string {
  return typeof state === 'string' && state.startsWith(STATE_PREFIX) && /^[0-9a-f]{32}$/.test(state.slice(STATE_PREFIX.length));
}

interface ResetAttempt {
  /** The Keycloak login URL the browser continues to. Built by the server, never taken from a request. */
  next: string;
  pkceVerifier: string;
  /** A session of this user is kept (two-factor setup for the account that is already signed in). */
  keepUserId?: string;
}

/**
 * Keycloak ends a login it renders on a dead-end page ("You are already authenticated as different
 * user 'x' in this session. Please sign out first.") when the browser still holds a master-realm
 * SSO session (KEYCLOAK_IDENTITY cookie) of user A and the login finishes as user B: a Keycloak
 * admin console sign-in, a social sign-in that was never signed out, and so on. `prompt=login` and
 * `max_age=0` do not avoid it: Keycloak re-authenticates *over* A's session, and the last step
 * (AuthenticationProcessor.attachSession) still compares B with the cookie's user and refuses.
 * Opening Keycloak's logout page instead would show its "Do you want to log out?" confirmation,
 * because no id_token of A's session is at hand.
 *
 * So every Keycloak-rendered platform login starts with a silent `prompt=none` hop through the
 * platform OAuth client and the OAuth callback it already uses. Without a browser session Keycloak
 * answers `login_required` at once. With one it returns a code for A's session: the code is
 * exchanged here (PKCE) and the session ended through the refresh-token logout endpoint, so the
 * cookie no longer counts. The browser then continues to the real login URL, which Keycloak starts
 * from scratch. Nothing is shown, no Keycloak setting is needed, the tokens are never handed out
 * or logged, and any failure continues to the login URL exactly as before.
 *
 * Switch: KEYCLOAK_SSO_RESET=false sends the browser straight to the login URL.
 */
@Injectable()
export class KeycloakSsoResetService {
  private readonly logger = new Logger(KeycloakSsoResetService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly http: HttpService,
    private readonly keycloak: KeycloakAdminService,
    private readonly redis: RedisService,
  ) {}

  private callbackUrl(): string {
    return `${this.config.get<string>('publicApiUrl')}/api/auth/oauth/callback`;
  }

  private loginPage(error?: string): string {
    const appUrl = (this.config.get<string>('appUrl') || 'http://localhost:3000').replace(/\/+$/, '');
    return error ? `${appUrl}/login?error=${encodeURIComponent(error)}` : `${appUrl}/login`;
  }

  /** The URL the browser opens in place of `next`: the silent hop, or `next` itself when switched off or Redis fails. */
  async wrap(next: string, opts: { keepUserId?: string } = {}): Promise<string> {
    if (this.config.get<boolean>('keycloakSsoReset') === false) return next;
    try {
      const id = randomBytes(16).toString('hex');
      const pkceVerifier = randomBytes(32).toString('base64url');
      const attempt: ResetAttempt = { next, pkceVerifier, ...(opts.keepUserId ? { keepUserId: opts.keepUserId } : {}) };
      await this.redis.set(`${REDIS_PREFIX}:${id}`, JSON.stringify(attempt), TTL_SECONDS);
      const keycloakPublicUrl =
        this.config.get<string>('keycloak.publicUrl') || this.config.get<string>('keycloak.url');
      const params = new URLSearchParams({
        client_id: this.keycloak.getPlatformOAuthClientId(),
        response_type: 'code',
        scope: 'openid',
        redirect_uri: this.callbackUrl(),
        state: `${STATE_PREFIX}${id}`,
        prompt: 'none',
        code_challenge: createHash('sha256').update(pkceVerifier).digest('base64url'),
        code_challenge_method: 'S256',
      });
      return `${keycloakPublicUrl}/realms/master/protocol/openid-connect/auth?${params.toString()}`;
    } catch (err: any) {
      this.logger.warn(`Keycloak SSO reset hop not used (${err?.message ?? err}); opening the login directly`);
      return next;
    }
  }

  /**
   * The hop came back to the OAuth callback. With a code, the browser's Keycloak session is ended
   * (unless it belongs to `keepUserId`); with an error (`login_required`: no session) there is
   * nothing to end. Returns where the browser goes next. An unknown or expired hop returns to the
   * sign-in page: its code is never treated as a sign-in.
   */
  async complete(state: string, code?: string): Promise<string> {
    let attempt: ResetAttempt | null = null;
    try {
      const raw = await this.redis.getdel(`${REDIS_PREFIX}:${state.slice(STATE_PREFIX.length)}`);
      attempt = raw ? (JSON.parse(raw) as ResetAttempt) : null;
    } catch (err: any) {
      this.logger.warn(`Keycloak SSO reset: attempt unreadable (${err?.message ?? err})`);
    }
    if (!attempt?.next) return this.loginPage('The sign-in link expired. Please try again.');
    if (code) await this.endBrowserSession(code, attempt);
    return attempt.next;
  }

  private async endBrowserSession(code: string, attempt: ResetAttempt): Promise<void> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const clientId = this.keycloak.getPlatformOAuthClientId();
    const form = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
    try {
      const { data } = await firstValueFrom(
        this.http.post(
          `${keycloakUrl}/realms/master/protocol/openid-connect/token`,
          new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            code,
            redirect_uri: this.callbackUrl(),
            code_verifier: attempt.pkceVerifier,
          }).toString(),
          form,
        ),
      );
      if (!data?.refresh_token) return;
      if (attempt.keepUserId && subjectOf(data.access_token) === attempt.keepUserId) return;
      await firstValueFrom(
        this.http.post(
          `${keycloakUrl}/realms/master/protocol/openid-connect/logout`,
          new URLSearchParams({ client_id: clientId, refresh_token: data.refresh_token }).toString(),
          form,
        ),
      );
    } catch (err: any) {
      // The login still opens; at worst Keycloak behaves as it did before this hop.
      const reason = err?.response?.data?.error || err?.response?.status || err?.message || 'unknown';
      this.logger.warn(`Keycloak SSO reset: browser session not ended (${reason})`);
    }
  }
}

function subjectOf(token: unknown): string | undefined {
  try {
    const [, payload] = String(token ?? '').split('.');
    const sub = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8'))?.sub;
    return typeof sub === 'string' ? sub : undefined;
  } catch {
    return undefined;
  }
}
