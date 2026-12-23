import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { createHash, randomBytes } from 'crypto';
import { firstValueFrom } from 'rxjs';
import { rethrowIfKeycloakDown } from '../../common/auth/keycloak-resilience';
import { sessionIdOf } from '../../common/auth/session-revocation';
import { PrismaService } from '../../prisma/prisma.service';
import { COUNT_HIT, RedisService } from '../redis/redis.service';
import { AuthService, CLI_NONCE_RE, sameSecret } from './auth.service';
import { KeycloakAdminService } from './keycloak-admin.service';
import { KeycloakSsoResetService } from './keycloak-sso-reset.service';

/** The phone that asks to sign in, as it describes itself. Shown to the user, never trusted. */
export interface MobileLoginDevice {
  platform: 'ios' | 'android';
  deviceName: string;
  appVersion: string;
}

/** Who a mobile login signs in, kept beside its tokens until the app exchanges the code. */
export interface MobileLogin extends MobileLoginDevice {
  /** The basefyio user (JwtPayload.sub). Can differ from `keycloakUserId`: JwtStrategy also matches by e-mail. */
  userId: string;
  keycloakUserId: string;
  /** Keycloak id of the device's own offline session. No browser has a session with this id. */
  sessionId: string;
}

/** `error` of the callback address. Stable: the apps show their own text for each. */
export type MobileLoginError =
  | 'access_denied'
  | 'account_locked'
  | 'too_many_attempts'
  | 'wrong_account'
  | 'no_sign_in_method'
  | 'session_not_created';

export type SocialProvider = 'google' | 'github';

/** What the page does after Allow. */
export type MobileLoginStep =
  | { next: 'password'; confirmId: string; totp: boolean; provider: SocialProvider | null }
  | { next: 'redirect'; url: string };

type KeycloakTokens = { access_token: string; refresh_token: string; expires_in: number; token_type?: string };
type Pending = MobileLoginDevice & { nonce: string; startedAt: number };
type Allowed = Omit<Pending, 'startedAt'> & {
  userId: string;
  keycloakUserId: string;
  /** Where a password can be confirmed; null when the account has none. */
  email: string | null;
  provider: SocialProvider | null;
  /** Session id of the dashboard that allowed this. The device must never get the same one. */
  webSessionId: string | null;
  tries: number;
};
type RoundTrip = { allowed: Allowed; pkceVerifier: string; startedAt: number };

/** The OAuth `state` of the provider round trip. Web states hold a dot, CLI states are bare hex, the reset hop has `kcsso-`. */
const TRIP_STATE_RE = /^mobile-[0-9a-f]{32}$/;
export const isMobileLoginTripState = (state: unknown): state is string => typeof state === 'string' && TRIP_STATE_RE.test(state);

const SCOPE = 'openid email profile offline_access';
const FORM = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };

/**
 * Browser sign-in of the mobile apps (modules/mobile/mobile-auth.controller.ts; docs/reference/mobile-api.md).
 *
 * The device always gets a Keycloak session of its own, or the sign-in fails; it never shares a browser's. That is
 * why the silent `prompt=none` round trip of `basefyio login` is not used here: Keycloak gives an offline session
 * made in a browser that is signed in the id of the browser session. Signing out of the dashboard would then refuse
 * the phone's access tokens, and ending the phone's session would end the browser's (both seen on 24.0.5).
 *
 * - An account with a password confirms it (and the authenticator code when it has one).
 * - Otherwise, or when the user prefers it, the linked provider signs the user in once more, after the browser's
 *   Keycloak session, if any, was ended (KeycloakSsoResetService), so Keycloak starts a new one.
 *
 * Both make an online session with the same id beside the offline one. It is ended at once, so that no later browser
 * sign-in can join it.
 */
@Injectable()
export class MobileLoginService {
  private readonly logger = new Logger(MobileLoginService.name);

  static readonly STATE_PREFIX = 'platform_mobile_login_state';
  static readonly CONFIRM_PREFIX = 'platform_mobile_login_confirm';
  static readonly TRIP_PREFIX = 'platform_mobile_login_trip';
  static readonly EXCHANGE_PREFIX = 'platform_mobile_login_exchange';
  /** Longer than the CLI's: the browser step may be a sign-up with a mail code. */
  static readonly STATE_TTL = 15 * 60;
  static readonly CONFIRM_TTL = 5 * 60;
  static readonly TRIP_TTL = 10 * 60;
  static readonly EXCHANGE_TTL = 120;
  /** Keycloak counts session starts in whole seconds, on its own clock. */
  static readonly CLOCK_TOLERANCE_MS = 5_000;
  static readonly MAX_TRIES = 3;
  /** Password confirmations of one user, over all requests. */
  static readonly USER_MAX = 10;
  static readonly USER_WINDOW_S = 15 * 60;

  constructor(
    private readonly config: ConfigService,
    private readonly http: HttpService,
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    private readonly keycloak: KeycloakAdminService,
    private readonly auth: AuthService,
    private readonly ssoReset: KeycloakSsoResetService,
  ) {}

  /** `MOBILE_API_ENABLED`. For GET /auth/oauth/callback, which is no mobile route and has no guard for it. */
  get enabled(): boolean {
    return this.config.get<boolean>('mobile.apiEnabled') === true;
  }

  // ── 1. The app asks ──

  async start(nonce: string, device: MobileLoginDevice): Promise<{ state: string; authorizeUrl: string }> {
    if (typeof nonce !== 'string' || !CLI_NONCE_RE.test(nonce)) {
      throw new BadRequestException({ code: 'invalid_nonce', message: 'The nonce must be 32 random bytes in lower-case hex.' });
    }
    const state = randomBytes(16).toString('hex');
    const { platform, deviceName, appVersion } = device;
    const pending: Pending = { nonce, platform, deviceName, appVersion, startedAt: Date.now() };
    await this.put(MobileLoginService.STATE_PREFIX, state, pending, MobileLoginService.STATE_TTL);
    return { state, authorizeUrl: `${this.appUrl()}/mobile-authorize?state=${state}` };
  }

  /** The device behind a pending request, for the page that asks the user. Does not consume it. */
  async request(state: string): Promise<MobileLoginDevice & { startedAt: string }> {
    const pending = await this.peek<Pending>(MobileLoginService.STATE_PREFIX, state);
    if (!pending) throw this.expired();
    const { platform, deviceName, appVersion, startedAt } = pending;
    return { platform, deviceName, appVersion, startedAt: new Date(startedAt).toISOString() };
  }

  // ── 2. The user decides, on the dashboard ──

  async deny(state: string): Promise<{ redirectUrl: string }> {
    if (!(await this.take<Pending>(MobileLoginService.STATE_PREFIX, state))) throw this.expired();
    return { redirectUrl: this.failed('access_denied') };
  }

  /** `accessToken`: the dashboard's, already verified by JwtAuthGuard. */
  async allow(state: string, userId: string, accessToken: string): Promise<MobileLoginStep> {
    const keycloakUserId = claim(accessToken, 'sub');
    if (!keycloakUserId) throw this.expired();
    // Read before the request is spent: with Keycloak or the database down the user can press Allow again.
    const methods = await this.methodsOf(userId, keycloakUserId);
    const pending = await this.take<Pending>(MobileLoginService.STATE_PREFIX, state);
    if (!pending) throw this.expired();
    const { nonce, platform, deviceName, appVersion } = pending;
    const { email, provider, totp, locked } = methods;
    const webSessionId = sessionIdOf(claims(accessToken)) ?? null;
    const allowed: Allowed = {
      nonce, platform, deviceName, appVersion, userId, keycloakUserId, email, provider, webSessionId, tries: 0,
    };

    if (email && !locked) {
      const confirmId = randomBytes(16).toString('hex');
      await this.put(MobileLoginService.CONFIRM_PREFIX, confirmId, allowed, MobileLoginService.CONFIRM_TTL);
      return { next: 'password', confirmId, totp, provider };
    }
    if (provider) return { next: 'redirect', url: await this.providerUrl(allowed, provider) };
    return { next: 'redirect', url: this.failed(locked ? 'account_locked' : 'no_sign_in_method') };
  }

  /** The user prefers the linked provider to the password. */
  async useProvider(confirmId: string, userId: string): Promise<{ redirectUrl: string }> {
    const allowed = await this.confirmation(confirmId, userId);
    if (!allowed.provider) throw this.expired();
    if (!(await this.take(MobileLoginService.CONFIRM_PREFIX, confirmId))) throw this.expired();
    return { redirectUrl: await this.providerUrl(allowed, allowed.provider) };
  }

  /**
   * The password (and authenticator code) makes the device's session: a grant on the dashboard sign-in's client. A
   * wrong one counts as a failed sign-in of the account and may be tried three times. Never logged.
   */
  async confirmPassword(confirmId: string, userId: string, password: string, totp?: string): Promise<{ redirectUrl: string }> {
    const allowed = await this.confirmation(confirmId, userId);
    const hits = Number(
      await this.redis.getClient().eval(COUNT_HIT, 1, `rl:mobile-password:${userId}`, String(MobileLoginService.USER_WINDOW_S)),
    );
    if (hits > MobileLoginService.USER_MAX) {
      throw new HttpException({ code: 'rate_limited', message: 'Too many attempts. Try again in a few minutes.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const email = allowed.email;
    if (!email || (await this.isLocked(email))) return this.giveUp(confirmId, 'account_locked');

    const clientId = this.config.get<string>('keycloak.adminClientId') || 'admin-cli';
    const params = new URLSearchParams({ grant_type: 'password', client_id: clientId, username: email, password, scope: SCOPE });
    if (totp) params.set('totp', totp);
    let tokens: KeycloakTokens;
    try {
      tokens = await this.tokenRequest(params);
    } catch (err: any) {
      rethrowIfKeycloakDown(err);
      const { error, error_description: description } = err?.response?.data ?? {};
      if (error !== 'invalid_grant' || !/invalid user credentials/i.test(String(description ?? ''))) {
        this.logger.warn(`Mobile sign-in: password grant refused (${error || err?.response?.status || 'unknown'})`);
        return this.giveUp(confirmId, 'session_not_created');
      }
      await this.auth.registerFailedLogin(email).catch(() => undefined);
      const tries = allowed.tries + 1;
      if (tries >= MobileLoginService.MAX_TRIES) return this.giveUp(confirmId, 'too_many_attempts');
      await this.put(MobileLoginService.CONFIRM_PREFIX, confirmId, { ...allowed, tries }, MobileLoginService.CONFIRM_TTL);
      // 400, not 401: the dashboard answers a 401 by refreshing its session and sending the request again.
      throw new BadRequestException({
        code: 'password_invalid',
        message: 'The password or the authenticator code is wrong.',
        details: { triesLeft: MobileLoginService.MAX_TRIES - tries },
      });
    }

    if (!(await this.take(MobileLoginService.CONFIRM_PREFIX, confirmId))) {
      // Pressed twice, and the other one finished first.
      await this.discard(tokens.refresh_token, clientId);
      throw this.expired();
    }
    await this.prisma.loginSecurityState
      .update({ where: { email }, data: { failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null } })
      .catch(() => undefined);
    return { redirectUrl: await this.accept(allowed, tokens, clientId) };
  }

  /** The provider round trip came back to GET /auth/oauth/callback. Returns where the browser goes; never throws. */
  async finishRoundTrip(state: string, code?: string): Promise<string> {
    try {
      const trip = await this.take<RoundTrip>(MobileLoginService.TRIP_PREFIX, state);
      if (!trip) return this.failed('session_not_created');
      if (!code) return this.failed('access_denied');
      const clientId = this.keycloak.getPlatformOAuthClientId();
      const tokens = await this.tokenRequest(
        new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: this.callbackUrl(),
          code_verifier: trip.pkceVerifier,
        }),
      );
      return await this.accept(trip.allowed, tokens, clientId, trip.startedAt - MobileLoginService.CLOCK_TOLERANCE_MS);
    } catch (err: any) {
      this.logger.warn(`Mobile sign-in: round trip failed (${err?.response?.data?.error || err?.response?.status || err?.message || 'unknown'})`);
      return this.failed('session_not_created');
    }
  }

  // ── 3. The app collects its session ──

  /**
   * The code is spent by the first attempt, right or wrong, and every failure is the same 404. The caller must keep
   * `login` to itself.
   */
  async exchange(code: string, nonce: string) {
    const stored = await this.take<{ tokens: KeycloakTokens; expiresAt: number; clientId: string; nonce: string; login: MobileLogin }>(
      MobileLoginService.EXCHANGE_PREFIX,
      code,
    );
    if (!stored || !sameSecret(stored.nonce, nonce)) {
      // Nobody can use these tokens now: end the session instead of leaving it open for 30 days.
      if (stored) await this.discard(stored.tokens.refresh_token, stored.clientId);
      throw new NotFoundException({
        code: 'login_code_invalid',
        message: 'This sign-in code is not valid any more. Start again in the app.',
      });
    }
    const { tokens, login, clientId } = stored;
    return {
      tokens: {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        // The code may have waited a while.
        expiresIn: Math.max(0, Math.floor((stored.expiresAt - Date.now()) / 1000)),
        tokenType: tokens.token_type || 'Bearer',
      },
      login,
      /** Ends the session when the app cannot be given it after all. */
      discard: () => this.discard(tokens.refresh_token, clientId),
    };
  }

  // ── Parts ──

  /** Puts a new session under a one-time code, when it is what was asked for: offline, of this user, and not a browser's. */
  private async accept(allowed: Allowed, tokens: KeycloakTokens, clientId: string, notBefore?: number): Promise<string> {
    const { nonce, platform, deviceName, appVersion, userId, keycloakUserId } = allowed;
    const owner = claim(tokens.access_token, 'sub');
    const sessionId = sessionIdOf(claims(tokens.access_token));
    const offline = claim(tokens.refresh_token, 'typ') === 'Offline';
    // Without the reset hop (switched off, or it failed) Keycloak answers from the browser's session. Ending that
    // would sign the browser out, so it is left alone and the sign-in fails.
    const separate = !!owner && !!sessionId && sessionId !== allowed.webSessionId;
    const own = separate ? await this.keycloak.separatePlatformOfflineSession(owner, sessionId, notBefore) : false;
    if (!own || !offline || !sessionId || owner !== keycloakUserId) {
      if (own) await this.discard(tokens.refresh_token, clientId);
      const wrongUser = !!owner && owner !== keycloakUserId;
      this.logger.warn(
        `Mobile sign-in: ${wrongUser ? 'another account answered' : !offline ? 'Keycloak issued no offline token' : 'no session of its own'}`,
      );
      return this.failed(wrongUser ? 'wrong_account' : 'session_not_created');
    }
    const login: MobileLogin = { userId, keycloakUserId, platform, deviceName, appVersion, sessionId };
    const code = randomBytes(32).toString('hex');
    const expiresAt = Date.now() + tokens.expires_in * 1000;
    await this.put(MobileLoginService.EXCHANGE_PREFIX, code, { tokens, expiresAt, clientId, nonce, login }, MobileLoginService.EXCHANGE_TTL);
    return `${this.appUrl()}/mobile-callback?code=${code}`;
  }

  /** How this user can make a new session. */
  private async methodsOf(userId: string, keycloakUserId: string) {
    const [user, methods, totp] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
      this.keycloak.getPlatformUserSignInMethodsById(keycloakUserId),
      this.keycloak.userHasOtpCredential('master', keycloakUserId),
    ]);
    const enabled = this.keycloak.getEnabledPlatformProviders();
    const provider = methods.linkedProviders.find((p) => enabled.includes(p)) ?? null;
    const email = methods.hasPasswordAuth && user?.email ? user.email.trim().toLowerCase() : null;
    return { email, provider, totp, locked: !!email && (await this.isLocked(email)) };
  }

  /** Locked, or at the point where the dashboard's sign-in asks for a human check, which this step does not have. */
  private async isLocked(email: string): Promise<boolean> {
    const s = await this.prisma.loginSecurityState.findUnique({
      where: { email },
      select: { lockedUntil: true, consecutiveFailed: true },
    });
    return (!!s?.lockedUntil && s.lockedUntil > new Date()) || (s?.consecutiveFailed ?? 0) >= AuthService.CAPTCHA_AFTER_CONSECUTIVE_FAILED;
  }

  /** A pending confirmation of this user, or 404 (no difference between missing and foreign). */
  private async confirmation(confirmId: string, userId: string): Promise<Allowed> {
    const allowed = await this.peek<Allowed>(MobileLoginService.CONFIRM_PREFIX, confirmId);
    if (!allowed || allowed.userId !== userId) throw this.expired();
    return allowed;
  }

  private async giveUp(confirmId: string, error: MobileLoginError): Promise<{ redirectUrl: string }> {
    await this.take(MobileLoginService.CONFIRM_PREFIX, confirmId);
    return { redirectUrl: this.failed(error) };
  }

  private async providerUrl(allowed: Allowed, provider: SocialProvider): Promise<string> {
    const state = `mobile-${randomBytes(16).toString('hex')}`;
    const pkceVerifier = randomBytes(32).toString('base64url');
    const trip: RoundTrip = { allowed, pkceVerifier, startedAt: Date.now() };
    await this.put(MobileLoginService.TRIP_PREFIX, state, trip, MobileLoginService.TRIP_TTL);
    const base = this.config.get<string>('keycloak.publicUrl') || this.config.get<string>('keycloak.url');
    const params = new URLSearchParams({
      client_id: this.keycloak.getPlatformOAuthClientId(),
      response_type: 'code',
      scope: SCOPE,
      redirect_uri: this.callbackUrl(),
      state,
      kc_idp_hint: provider,
      code_challenge: createHash('sha256').update(pkceVerifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return this.ssoReset.wrap(`${base}/realms/master/protocol/openid-connect/auth?${params.toString()}`);
  }

  private async tokenRequest(params: URLSearchParams): Promise<KeycloakTokens> {
    const url = `${this.config.get<string>('keycloak.url')}/realms/master/protocol/openid-connect/token`;
    return (await firstValueFrom(this.http.post(url, params.toString(), FORM))).data;
  }

  /** Ends a session that no app was given. Best effort, never throws. */
  private async discard(refreshToken: string, clientId: string): Promise<void> {
    const url = `${this.config.get<string>('keycloak.url')}/realms/master/protocol/openid-connect/logout`;
    const body = new URLSearchParams({ client_id: clientId, refresh_token: refreshToken }).toString();
    await firstValueFrom(this.http.post(url, body, FORM)).catch((err: any) => {
      this.logger.warn(`Mobile sign-in: an unused session was not ended (${err?.response?.status ?? err?.code ?? 'unknown'})`);
    });
  }

  private failed(error: MobileLoginError): string {
    return `${this.appUrl()}/mobile-callback?error=${error}`;
  }

  private expired(): NotFoundException {
    return new NotFoundException({
      code: 'login_request_expired',
      message: 'This sign-in request has expired. Start again in the app.',
    });
  }

  private appUrl(): string {
    return (this.config.get<string>('appUrl') || 'http://localhost:3000').replace(/\/+$/, '');
  }

  private callbackUrl(): string {
    return `${this.config.get<string>('publicApiUrl')}/api/auth/oauth/callback`;
  }

  private put(prefix: string, id: string, value: unknown, ttl: number): Promise<void> {
    return this.redis.set(`${prefix}:${id}`, JSON.stringify(value), ttl);
  }

  private async peek<T>(prefix: string, id: string): Promise<T | null> {
    const raw = await this.redis.get(`${prefix}:${id}`);
    return raw ? (JSON.parse(raw) as T) : null;
  }

  private async take<T>(prefix: string, id: string): Promise<T | null> {
    const raw = await this.redis.getdel(`${prefix}:${id}`);
    return raw ? (JSON.parse(raw) as T) : null;
  }
}

/** Claims of a token that came from Keycloak itself or that a guard verified. */
function claims(token: string | undefined): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from((token ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) ?? {};
  } catch {
    return {};
  }
}

function claim(token: string | undefined, name: string): string | null {
  const v = claims(token)[name];
  return typeof v === 'string' && v ? v : null;
}
