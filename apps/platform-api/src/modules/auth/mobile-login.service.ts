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
import { isPlatformTokenRevoked } from '../../common/auth/platform-session-revocation';
import { sessionIdOf } from '../../common/auth/session-revocation';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AuthService, CLI_NONCE_RE, LoginChallenge, LoginChallengeAnswer, sameSecret } from './auth.service';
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
  | { next: 'password'; confirmId: string; totp: boolean; challenge: LoginChallenge | null }
  | { next: 'redirect'; url: string };

type KeycloakTokens = { access_token: string; refresh_token: string; expires_in: number; token_type?: string };
type Pending = MobileLoginDevice & { nonce: string; startedAt: number };
type Allowed = Omit<Pending, 'startedAt'> & {
  userId: string;
  keycloakUserId: string;
  /** Whose password confirms; null for an account that signs in through a provider. */
  email: string | null;
  /** Session id of the dashboard that allowed this. The device must never get the same one. */
  webSessionId: string | null;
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
 * The user confirms in the one way the dashboard's own sign-in accepts for the account (AuthService.login):
 *
 * - An account without a linked provider: its password, and the authenticator code when it has one. After repeated
 *   failures the same human check comes first.
 * - An account with a linked provider: that provider, never a password. It signs the user in once more, after the
 *   browser's Keycloak session, if any, was ended (KeycloakSsoResetService), so Keycloak starts a new one.
 *
 * Both make an online session with the same id beside the offline one. It is ended at once, so that no later browser
 * sign-in can join it.
 */
@Injectable()
export class MobileLoginService {
  private readonly logger = new Logger(MobileLoginService.name);

  static readonly STATE_PREFIX = 'platform_mobile_login_state';
  static readonly CONFIRM_PREFIX = 'platform_mobile_login_confirm';
  static readonly TRIES_PREFIX = 'platform_mobile_login_tries';
  static readonly TRIP_PREFIX = 'platform_mobile_login_trip';
  static readonly EXCHANGE_PREFIX = 'platform_mobile_login_exchange';
  /** Longer than the CLI's: the browser step may be a sign-up with a mail code. */
  static readonly STATE_TTL = 15 * 60;
  static readonly CONFIRM_TTL = 5 * 60;
  static readonly TRIP_TTL = 10 * 60;
  static readonly EXCHANGE_TTL = 120;
  /** Keycloak counts session starts in whole seconds, on its own clock. */
  static readonly CLOCK_TOLERANCE_MS = 5_000;
  /** How old a session may be when the provider's round trip comes back with it. */
  static readonly FRESH_SESSION_MS = 30_000;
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
    const { email, provider, totp, locked, challenge } = methods;
    const webSessionId = sessionIdOf(claims(accessToken)) ?? null;
    const allowed: Allowed = {
      nonce, platform, deviceName, appVersion, userId, keycloakUserId, email, webSessionId,
    };

    if (email && !locked) {
      const confirmId = randomBytes(16).toString('hex');
      await this.put(MobileLoginService.CONFIRM_PREFIX, confirmId, allowed, MobileLoginService.CONFIRM_TTL);
      return { next: 'password', confirmId, totp, challenge };
    }
    if (provider) return { next: 'redirect', url: await this.providerUrl(allowed, provider) };
    return { next: 'redirect', url: this.failed(locked ? 'account_locked' : 'no_sign_in_method') };
  }

  /**
   * The password (and authenticator code) makes the device's session: a grant on the dashboard sign-in's client. It is
   * admitted as a sign-in on the dashboard would be (AuthService.openPasswordCheck). A wrong one counts as a failed
   * sign-in of the account and may be tried three times. Never logged.
   */
  async confirmPassword(
    confirmId: string,
    userId: string,
    password: string,
    { totp, ...answer }: LoginChallengeAnswer & { totp?: string } = {},
  ): Promise<{ redirectUrl: string }> {
    const { email } = await this.confirmation(confirmId, userId);
    if (!email) throw this.expired();
    if ((await this.redis.hit(`rl:mobile-password:${userId}`, MobileLoginService.USER_WINDOW_S)) > MobileLoginService.USER_MAX) {
      throw new HttpException({ code: 'rate_limited', message: 'Too many attempts. Try again in a few minutes.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const check = await this.auth.openPasswordCheck(email, answer).catch((err) => this.humanCheckRefused(err, email));
    if (check.state === 'locked') return this.giveUp(confirmId, 'account_locked');
    if (check.state === 'challenge') {
      throw await this.badRequest('human_check_required', 'Complete the human check, then confirm again.', email);
    }

    const clientId = this.config.get<string>('keycloak.adminClientId') || 'admin-cli';
    let allowed: Allowed | null;
    let tokens: KeycloakTokens;
    try {
      // Another press may have finished while this one waited.
      await this.confirmation(confirmId, userId);
      // Counted before the password is looked at, in one step, so simultaneous guesses cannot share a try.
      const triesKey = `${MobileLoginService.TRIES_PREFIX}:${confirmId}`;
      const tries = await this.redis.hit(triesKey, MobileLoginService.CONFIRM_TTL);
      if (tries > MobileLoginService.MAX_TRIES) return await this.giveUp(confirmId, 'too_many_attempts');

      const params = new URLSearchParams({ grant_type: 'password', client_id: clientId, username: email, password, scope: SCOPE });
      if (totp) params.set('totp', totp);
      try {
        tokens = await this.tokenRequest(params);
      } catch (err: any) {
        try {
          rethrowIfKeycloakDown(err);
        } catch (down) {
          // The password was not looked at.
          await this.redis.incrby(triesKey, -1).catch(() => undefined);
          throw down;
        }
        const { error, error_description: description } = err?.response?.data ?? {};
        if (error !== 'invalid_grant' || !/invalid user credentials/i.test(String(description ?? ''))) {
          this.logger.warn(`Mobile sign-in: password grant refused (${error || err?.response?.status || 'unknown'})`);
          return await this.giveUp(confirmId, 'session_not_created');
        }
        const failure = await this.auth.registerFailedLogin(email).catch((e: any) => {
          this.logger.error(`Mobile sign-in: a wrong password was not counted for the account (${e?.message ?? e})`);
          return null;
        });
        if (failure?.locked) return await this.giveUp(confirmId, 'account_locked');
        if (tries >= MobileLoginService.MAX_TRIES) return await this.giveUp(confirmId, 'too_many_attempts');
        throw await this.badRequest('password_invalid', 'The password or the authenticator code is wrong.', email, {
          triesLeft: MobileLoginService.MAX_TRIES - tries,
        });
      }

      try {
        allowed = await this.take<Allowed>(MobileLoginService.CONFIRM_PREFIX, confirmId);
      } catch (err) {
        await this.discard(tokens.refresh_token, clientId);
        throw err;
      }
      await this.prisma.loginSecurityState
        .updateMany({
          where: { email },
          data: { failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null, captchaQuestion: null, captchaAnswer: null, captchaExpiresAt: null },
        })
        .catch(() => undefined);
    } finally {
      check.release();
    }
    if (!allowed) {
      // Pressed twice, and the other one finished first.
      await this.discard(tokens.refresh_token, clientId);
      throw this.expired();
    }
    return { redirectUrl: await this.accept(allowed, tokens, clientId) };
  }

  /** The provider round trip came back to GET /auth/oauth/callback. Returns where the browser goes; never throws. */
  async finishRoundTrip(state: string, code?: string): Promise<string> {
    try {
      const trip = await this.take<RoundTrip>(MobileLoginService.TRIP_PREFIX, state);
      if (!trip) return this.failed('session_not_created');
      if (!code) return this.failed('access_denied');
      const clientId = this.keycloak.getPlatformOAuthClientId();
      const notBefore = MobileLoginService.earliestStart(trip.startedAt, Date.now());
      const tokens = await this.tokenRequest(
        new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: this.callbackUrl(),
          code_verifier: trip.pkceVerifier,
        }),
      );
      return await this.accept(trip.allowed, tokens, clientId, notBefore);
    } catch (err: any) {
      this.logger.warn(`Mobile sign-in: round trip failed (${err?.response?.data?.error || err?.response?.status || err?.message || 'unknown'})`);
      return this.failed('session_not_created');
    }
  }

  /**
   * The earliest start (epoch ms) of a session that this round trip can have made. Newer than the trip is not enough:
   * a dashboard sign-in through the same provider in another tab, while the trip is open, is that too, and Keycloak
   * then answers from it. The trip's own session starts moments before the browser is back here.
   */
  static earliestStart(tripStartedAt: number, returnedAt: number): number {
    return Math.max(tripStartedAt - MobileLoginService.CLOCK_TOLERANCE_MS, returnedAt - MobileLoginService.FRESH_SESSION_MS);
  }

  // ── 3. The app collects its session ──

  /**
   * The code is spent by the first attempt, right or wrong, and every failure is the same 404, also when the session was
   * ended while the code waited ("Sign out of all devices", a new password). The caller must keep `login` to itself.
   */
  async exchange(code: string, nonce: string) {
    const stored = await this.take<{ tokens: KeycloakTokens; expiresAt: number; clientId: string; nonce: string; login: MobileLogin }>(
      MobileLoginService.EXCHANGE_PREFIX,
      sha256(code),
    );
    if (!stored || !sameSecret(stored.nonce, nonce) || (await this.ended(stored.tokens.access_token))) {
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

  /** Whether the API ended this session. When that cannot be read the answer is yes: the app starts again. */
  private async ended(accessToken: string): Promise<boolean> {
    try {
      return await isPlatformTokenRevoked(this.redis.durable(), claims(accessToken));
    } catch (err: any) {
      this.logger.warn(`Mobile sign-in: could not read whether the session was ended (${err?.message ?? err})`);
      return true;
    }
  }

  /**
   * Puts a new session under a one-time code, when it is what was asked for: offline, of this user, and not a browser's.
   * Returns where the browser goes; never throws. A session that no app will get is ended, unless it is or may be a
   * browser's: Keycloak would end the browser's with it. Then only the token is dropped, and the log says so.
   *
   * `notBefore`: for a session from a browser round trip. A password always makes a new one.
   */
  private async accept(allowed: Allowed, tokens: KeycloakTokens, clientId: string, notBefore?: number): Promise<string> {
    const { nonce, platform, deviceName, appVersion, userId, keycloakUserId } = allowed;
    const owner = claim(tokens.access_token, 'sub');
    const sessionId = sessionIdOf(claims(tokens.access_token));
    const offline = claim(tokens.refresh_token, 'typ') === 'Offline';
    // Without the reset hop (switched off, or it failed) Keycloak answers from the browser's session. Ending that
    // would sign the browser out, so it is left alone and the sign-in fails.
    const separate = !!owner && !!sessionId && sessionId !== allowed.webSessionId;
    let own = separate && notBefore === undefined;
    const drop = async () => {
      if (own) return this.discard(tokens.refresh_token, clientId);
      this.logger.warn(
        `Mobile sign-in: an offline token of user ${owner ?? 'unknown'} was dropped without ending its session, which may be a browser's. ` +
          'Nobody holds it; it ends after its idle time or with "Sign out of all devices".',
      );
    };
    try {
      own = separate && (await this.keycloak.separatePlatformOfflineSession(owner, sessionId, notBefore));
    } catch (err: any) {
      this.logger.warn(`Mobile sign-in: the new session could not be separated (${err?.response?.status ?? err?.message ?? err})`);
      await drop();
      return this.failed('session_not_created');
    }
    if (!own || !offline || !sessionId || owner !== keycloakUserId) {
      await drop();
      const wrongUser = !!owner && owner !== keycloakUserId;
      this.logger.warn(
        `Mobile sign-in: ${wrongUser ? 'another account answered' : !offline ? 'Keycloak issued no offline token' : 'no session of its own'}`,
      );
      return this.failed(wrongUser ? 'wrong_account' : 'session_not_created');
    }
    const login: MobileLogin = { userId, keycloakUserId, platform, deviceName, appVersion, sessionId };
    const code = randomBytes(32).toString('hex');
    const expiresAt = Date.now() + tokens.expires_in * 1000;
    try {
      const waiting = { tokens, expiresAt, clientId, nonce, login };
      await this.put(MobileLoginService.EXCHANGE_PREFIX, sha256(code), waiting, MobileLoginService.EXCHANGE_TTL);
    } catch (err: any) {
      this.logger.warn(`Mobile sign-in: the new session could not be kept for the app (${err?.message ?? err})`);
      await drop();
      return this.failed('session_not_created');
    }
    return `${this.appUrl()}/mobile-callback?code=${code}`;
  }

  /** How this user can make a new session. */
  private async methodsOf(userId: string, keycloakUserId: string) {
    const [user, methods, totp] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
      this.keycloak.getPlatformUserSignInMethodsById(keycloakUserId),
      this.keycloak.userHasOtpCredential('master', keycloakUserId),
    ]);
    // The dashboard's rule (AuthService.login): with a linked provider the account signs in through one, never by password.
    const enabled = this.keycloak.getEnabledPlatformProviders();
    const social = methods.signOnMethod === 'local' ? [] : [methods.signOnMethod, ...methods.linkedProviders];
    const provider = social.find((p) => enabled.includes(p)) ?? null;
    const email = !social.length && methods.hasPasswordAuth && user?.email ? user.email.trim().toLowerCase() : null;
    const locked = !!email && (await this.isLocked(email));
    return { email, provider, totp, locked, challenge: email && !locked ? await this.auth.loginChallenge(email) : null };
  }

  private async isLocked(email: string): Promise<boolean> {
    const s = await this.prisma.loginSecurityState.findUnique({ where: { email }, select: { lockedUntil: true } });
    return !!s?.lockedUntil && s.lockedUntil > new Date();
  }

  /**
   * 400, never 401: the dashboard answers a 401 by refreshing its session and sending the request again. The human
   * check that is due for the next try goes along, because an answer works once.
   */
  private async badRequest(code: string, message: string, email: string, details: Record<string, unknown> = {}) {
    return new BadRequestException({ code, message, details: { ...details, challenge: await this.auth.loginChallenge(email) } });
  }

  /** A human check that was wrong or expired. Anything else (Cloudflare not set up right, another check running) as it is. */
  private async humanCheckRefused(err: unknown, email: string): Promise<never> {
    if (err instanceof HttpException && [400, 401].includes(err.getStatus())) {
      throw await this.badRequest('human_check_failed', 'The human check failed or expired. Complete it again.', email);
    }
    throw err;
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

/** The one-time code opens the tokens, so Redis holds only its hash: a list of keys is no list of codes. */
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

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
