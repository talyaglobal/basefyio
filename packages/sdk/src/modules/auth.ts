import type { BasefyioFetchClient } from '../lib/fetch.js';
import type {
  BasefyioResponse,
  AuthTokens,
  SignUpCredentials,
  SignInCredentials,
  CaptchaOptions,
  User,
  Session,
  AuthChangeEvent,
  AuthChangeListener,
  VerifyEmailResult,
  ForgotPasswordResult,
  ResetPasswordResult,
  MagicLinkResult,
  MagicLinkVerifyResult,
  ChangeEmailResult,
  ConfirmChangeEmailResult,
  ReauthResult,
  ReauthVerifyResult,
  InviteUserResult,
  OAuthRedirectResult,
  OAuthProvider,
  BasefyioError,
  SignUpResult,
  SignInWithProviderOptions,
  RegisterPasskeyOptions,
  Passkey,
  ProviderCallbackError,
  SessionStorageAdapter,
} from '../lib/types.js';

/** What is written to the session store: enough to resume, refresh and sign out. */
interface StoredSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  idToken?: string;
  user?: Session['user'];
}

/** Where the session persists, resolved once by the client. */
export interface SessionPersistence {
  storage: SessionStorageAdapter;
  key: string;
}

function isPromise<T>(v: unknown): v is Promise<T> {
  return !!v && typeof (v as { then?: unknown }).then === 'function';
}

/**
 * The store for `persistSession` without one of your own: `localStorage` in a browser,
 * nothing elsewhere (a server keeps no session between requests by default).
 */
export function defaultSessionStorage(): SessionStorageAdapter | null {
  try {
    const ls = (globalThis as { localStorage?: SessionStorageAdapter }).localStorage;
    if (ls && typeof ls.getItem === 'function') return ls;
  } catch {
    // Access to localStorage can throw (privacy mode, sandboxed frames).
  }
  return null;
}

// ── Multi-factor authentication (TOTP) ─────────────────────

/**
 * Returned by signIn instead of tokens when the account has an enrolled
 * authenticator app, or when the project requires one to be enrolled first.
 */
export interface MfaChallenge {
  challengeId: string;
  /** 'totp' — a code from the authenticator app; 'recovery' — a one-time recovery code. */
  methods: Array<'totp' | 'recovery'>;
  /** Seconds until the challenge expires and the person must sign in again. */
  expiresIn: number;
  /** No factor yet but the project requires one: call enrollMfa({ challengeId }) next. */
  enrollmentRequired: boolean;
}

/**
 * The signIn result. `data`/`error` behave exactly as before; `mfa` is set
 * (and `data` is null) when a second step is needed.
 */
export type SignInResponse = BasefyioResponse<AuthTokens> & { mfa: MfaChallenge | null };

/** Password sign-in; `totp` is for accounts whose authenticator lives in the hosted login. */
export type SignInWithTotp = SignInCredentials & { totp?: string };

/** Adds `captchaToken` to a request body only when one was given. */
function withCaptcha<T extends object>(body: T, options?: CaptchaOptions): T & { captchaToken?: string } {
  return options?.captchaToken ? { ...body, captchaToken: options.captchaToken } : body;
}

export interface MfaEnrollment {
  /** Base32 secret, in case the app wants to show it for manual entry. */
  secret: string;
  /** Render this as a QR code for the authenticator app. */
  otpauthUrl: string;
  issuer: string;
  account: string;
  algorithm: string;
  digits: number;
  period: number;
}

export interface MfaEnrollmentResult {
  enabled: true;
  /** Shown once. Each works a single time in place of an authenticator code. */
  recoveryCodes: string[];
  // Present when enrollment completed a sign-in challenge: a session was started.
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  tokenType?: string;
  userId?: string;
  emailVerified?: boolean;
  /** Whether the user's other sessions were ended (the default; see verifyMfaEnrollment). */
  otherSessionsEnded?: boolean;
}

export interface MfaStatus {
  enrolled: boolean;
  /** An administrator asked this user to enroll. */
  enrollmentRequired: boolean;
  recoveryCodesLeft: number;
  verifiedAt: string | null;
}

export interface AnonymousUpgradeCredentials {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
}

type MfaChallengeBody = { mfaRequired: true } & MfaChallenge;

function isMfaChallengeBody(data: unknown): data is MfaChallengeBody {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { mfaRequired?: unknown }).mfaRequired === true &&
    typeof (data as { challengeId?: unknown }).challengeId === 'string'
  );
}

export class AuthClient {
  private http: BasefyioFetchClient;
  private session: Session | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners: Set<AuthChangeListener> = new Set();
  private autoRefresh: boolean;
  private persistence: SessionPersistence | null;
  private restoring: Promise<Session | null>;

  constructor(http: BasefyioFetchClient, autoRefresh = true, persistence: SessionPersistence | null = null) {
    this.http = http;
    this.autoRefresh = autoRefresh;
    this.persistence = persistence;
    this.restoring = this.restore();
  }

  /**
   * Resolves once a persisted session has been read back (#329). With `localStorage` the
   * session is there synchronously, right after createClient(); an async store (cookies on a
   * server, AsyncStorage) needs `await bf.auth.initialize()` before the first signed-in call.
   */
  initialize(): Promise<Session | null> {
    return this.restoring;
  }

  private restore(): Promise<Session | null> {
    const p = this.persistence;
    if (!p) return Promise.resolve(null);
    let raw: ReturnType<SessionStorageAdapter['getItem']>;
    try {
      raw = p.storage.getItem(p.key);
    } catch {
      return Promise.resolve(null);
    }
    if (isPromise<string | null | undefined>(raw)) {
      return raw.then((v) => this.resume(v)).catch(() => null);
    }
    return Promise.resolve(this.resume(raw));
  }

  /** Take a stored session back: schedule its refresh, or refresh now when it has expired. */
  private resume(raw: string | null | undefined): Session | null {
    if (!raw || this.session) return this.session;
    let stored: StoredSession;
    try {
      stored = JSON.parse(raw);
    } catch {
      this.writeStore(null);
      return null;
    }
    if (!stored || typeof stored.accessToken !== 'string' || typeof stored.refreshToken !== 'string') return null;
    this.session = {
      user: stored.user ?? { sub: '', email: '', preferred_username: '' },
      accessToken: stored.accessToken,
      refreshToken: stored.refreshToken,
      expiresAt: Number(stored.expiresAt) || 0,
      ...(stored.idToken ? { idToken: stored.idToken } : {}),
    };
    const left = (this.session.expiresAt - Date.now()) / 1000;
    if (left > 30) this.scheduleRefresh(left);
    else if (this.session.refreshToken) void this.refreshSession();
    return this.session;
  }

  /** Write the session (or its absence) to the store; a failing store never breaks auth. */
  private writeStore(session: Session | null): void {
    const p = this.persistence;
    if (!p) return;
    try {
      const done = session
        ? p.storage.setItem(
            p.key,
            JSON.stringify({
              accessToken: session.accessToken,
              refreshToken: session.refreshToken,
              expiresAt: session.expiresAt,
              ...(session.idToken ? { idToken: session.idToken } : {}),
              user: session.user,
            } satisfies StoredSession),
          )
        : p.storage.removeItem(p.key);
      if (isPromise(done)) done.catch(() => undefined);
    } catch {
      // Quota, privacy mode or a read-only cookie store: the in-memory session still works.
    }
  }

  /**
   * Create an account. When the project requires e-mail verification, `verificationRequired`
   * is true; if the project also holds sign-in until the address is confirmed, no tokens come
   * back and no session starts — call verifyEmail, then signIn (resendVerification mails a new code).
   */
  async signUp(credentials: SignUpCredentials): Promise<BasefyioResponse<SignUpResult>> {
    if (!credentials?.email || !credentials?.password) {
      return { data: null, error: { message: 'Email and password are required', status: 400 } };
    }
    try {
      const data = await this.http.json<SignUpResult>('/rest/v1/auth/signup', {
        method: 'POST',
        body: JSON.stringify(credentials),
      });
      if (data?.accessToken && data?.refreshToken) this.setSession(data as AuthTokens);
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  /**
   * Sign in with email and password.
   *
   * When the account has an enrolled authenticator app the response carries
   * `mfa` instead of `data`: keep the `challengeId`, ask for the code and call
   * `verifyMfa(challengeId, code)` to finish. Code that only reads `data` and
   * `error` keeps working: it sees a sign-in that did not produce a session.
   */
  async signIn(credentials: SignInWithTotp): Promise<SignInResponse> {
    try {
      const data = await this.http.json<AuthTokens | MfaChallengeBody>('/rest/v1/auth/signin', {
        method: 'POST',
        body: JSON.stringify(credentials),
      });
      if (isMfaChallengeBody(data)) {
        const { mfaRequired: _required, ...mfa } = data;
        return {
          data: null,
          error: { message: 'Multi-factor authentication required', code: 'mfa_required' },
          mfa,
        };
      }
      this.setSession(data);
      return { data, error: null, mfa: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err), mfa: null };
    }
  }

  /**
   * Second step of sign-in: trade the challenge from signIn and the
   * authenticator code — or, with `{ recovery: true }`, a recovery code — for
   * a session.
   */
  async verifyMfa(
    challengeId: string,
    code: string,
    options?: { recovery?: boolean },
  ): Promise<BasefyioResponse<AuthTokens>> {
    try {
      const body = options?.recovery ? { challengeId, recoveryCode: code } : { challengeId, code };
      const data = await this.http.json<AuthTokens>('/rest/v1/auth/mfa/challenge', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      this.setSession(data);
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /** Whether the signed-in user has an authenticator app enrolled, and whether one is required. */
  async getMfaStatus(): Promise<BasefyioResponse<MfaStatus>> {
    try {
      const data = await this.http.json<MfaStatus>('/rest/v1/auth/mfa');
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /**
   * Start enrolling an authenticator app (TOTP) for the signed-in user. Show
   * `otpauthUrl` as a QR code, then pass the first code the app displays to
   * `verifyMfaEnrollment`. With `{ challengeId }` from a signIn whose
   * `mfa.enrollmentRequired` was true, no session is needed.
   */
  async enrollMfa(options?: { challengeId?: string }): Promise<BasefyioResponse<MfaEnrollment>> {
    try {
      const data = await this.http.json<MfaEnrollment>('/rest/v1/auth/mfa/enroll', {
        method: 'POST',
        body: JSON.stringify(options?.challengeId ? { challengeId: options.challengeId } : {}),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /**
   * Confirm the new authenticator with its first code. Returns the recovery codes — shown once.
   * The user's other sessions end (they never passed the new factor); this session stays.
   * `{ signOutOtherSessions: false }` keeps them.
   */
  async verifyMfaEnrollment(
    code: string,
    options?: { challengeId?: string; signOutOtherSessions?: boolean },
  ): Promise<BasefyioResponse<MfaEnrollmentResult>> {
    try {
      const body: Record<string, unknown> = options?.challengeId ? { code, challengeId: options.challengeId } : { code };
      if (options?.signOutOtherSessions === false) body.signOutOtherSessions = false;
      const data = await this.http.json<MfaEnrollmentResult>('/rest/v1/auth/mfa/verify-enrollment', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (data.accessToken && data.refreshToken) {
        this.setSession({
          accessToken: data.accessToken,
          refreshToken: data.refreshToken,
          expiresIn: data.expiresIn ?? 300,
          tokenType: data.tokenType ?? 'Bearer',
          userId: data.userId,
          emailVerified: data.emailVerified,
        });
      }
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /** Turn the authenticator off. Needs a current code, or a recovery code with `{ recovery: true }`. */
  async disableMfa(code: string, options?: { recovery?: boolean }): Promise<BasefyioResponse<{ enabled: false }>> {
    try {
      const body = options?.recovery ? { recoveryCode: code } : { code };
      const data = await this.http.json<{ enabled: false }>('/rest/v1/auth/mfa/disable', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /** Replace the recovery codes; the old ones stop working. Needs a current authenticator code. */
  async regenerateRecoveryCodes(code: string): Promise<BasefyioResponse<{ recoveryCodes: string[] }>> {
    try {
      const data = await this.http.json<{ recoveryCodes: string[] }>('/rest/v1/auth/mfa/recovery-codes', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  // ── Anonymous users ─────────────────────────────────────

  /**
   * Start a session without an account. The project must allow anonymous
   * sign-in. The access token carries `is_anonymous: true`, which row-level
   * policies can read; `upgradeAnonymous` later turns it into a real account
   * with the same user id.
   */
  async signInAnonymously(options?: CaptchaOptions): Promise<BasefyioResponse<AuthTokens & { isAnonymous: true }>> {
    try {
      const data = await this.http.json<AuthTokens & { isAnonymous: true }>('/rest/v1/auth/signin/anonymous', {
        method: 'POST',
        body: JSON.stringify(withCaptcha({}, options)),
      });
      this.setSession(data);
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /** Give the current anonymous session an email and password. The session is replaced with a normal one. */
  async upgradeAnonymous(credentials: AnonymousUpgradeCredentials): Promise<BasefyioResponse<AuthTokens>> {
    try {
      const data = await this.http.json<AuthTokens>('/rest/v1/auth/anonymous/upgrade', {
        method: 'POST',
        body: JSON.stringify(credentials),
      });
      this.setSession(data);
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /** Whether the current session belongs to an anonymous user (read from the token; the server verifies). */
  isAnonymous(): boolean {
    const value = this.accessTokenClaims()?.is_anonymous;
    return value === true || value === 'true';
  }

  /**
   * Ends the session on the server as well (#247): the refresh token is revoked,
   * so it cannot mint new tokens. `scope: 'others'` signs out every other device,
   * `'global'` every session including this one. Without a session nothing is
   * sent and no SIGNED_OUT event fires. The local session is cleared even when
   * the server cannot be reached; `error` then says so.
   */
  async signOut(options?: {
    scope?: 'local' | 'others' | 'global';
    /**
     * Also end the browser's sign-in session left by a social sign-in, then land here (a
     * registered redirect URL). In a browser the page navigates; the URL is also returned as
     * `data.url`. Without the session's id token Keycloak asks the user to confirm.
     */
    redirectTo?: string;
    /** Your own value, returned in the fragment of `redirectTo` as `state`. */
    state?: string;
  }): Promise<BasefyioResponse<null | { url: string }>> {
    const session = this.session;
    if (!session) return { data: null, error: null };
    if (options?.redirectTo && options.scope !== 'others') {
      const idToken = session.idToken;
      const result = await this.signOut({ scope: options.scope });
      let url: string | null = null;
      try {
        const data = await this.http.json<{ url: string }>('/rest/v1/auth/logout-url', {
          method: 'POST',
          body: JSON.stringify({ redirectTo: options.redirectTo, idToken, state: options.state }),
        });
        url = data.url;
      } catch (err: any) {
        return { data: null, error: result.error ?? this.toError(err) };
      }
      if (typeof window !== 'undefined' && url) window.location.href = url;
      return { data: url ? { url } : null, error: result.error };
    }
    const scope = options?.scope ?? 'local';
    const refreshToken = session.refreshToken || undefined;
    let error: BasefyioResponse<null>['error'] = null;
    const send = async (body: Record<string, unknown>) => {
      try {
        await this.http.json('/rest/v1/auth/signout', { method: 'POST', body: JSON.stringify(body) });
      } catch (err: any) {
        error = { message: err?.message ?? 'Sign-out request failed', status: err?.status };
      }
    };
    if (scope === 'others') {
      // Keep this session: the access token proves who is asking.
      await send({ scope });
      return { data: null, error };
    }
    if (scope === 'global') {
      await send({ scope, refreshToken });
      this.clearSession();
      return { data: null, error };
    }
    // Local: forget the session first, so an expired access token is not sent;
    // the refresh token alone identifies the session to end.
    this.clearSession();
    if (refreshToken) await send({ refreshToken });
    return { data: null, error };
  }

  /** Pass the address with the code (2.6.0): the code then only works for it, and wrong guesses are limited. */
  async verifyEmail(otp: string, options?: { email?: string }): Promise<BasefyioResponse<VerifyEmailResult>> {
    try {
      const data = await this.http.json<VerifyEmailResult>('/rest/v1/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify(options?.email ? { otp, email: options.email } : { otp }),
      });
      // The session's access token still says email_verified: false, and a project that requires
      // confirmation treats such a token as the anon key outside the auth routes. Refresh it now
      // rather than at its next scheduled refresh.
      if (this.session?.refreshToken) await this.refreshSession();
      this.emit('EMAIL_VERIFIED');
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  /**
   * Mail a new verification code. The answer is the same whether or not the address has an
   * unconfirmed account; a 429 after three requests for one address in an hour.
   */
  async resendVerification(email: string, options?: CaptchaOptions): Promise<BasefyioResponse<VerifyEmailResult>> {
    try {
      const data = await this.http.json<VerifyEmailResult>('/rest/v1/auth/verify-email/resend', {
        method: 'POST',
        body: JSON.stringify(withCaptcha({ email }, options)),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  async forgotPassword(email: string, options?: CaptchaOptions): Promise<BasefyioResponse<ForgotPasswordResult>> {
    try {
      const data = await this.http.json<ForgotPasswordResult>('/rest/v1/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify(withCaptcha({ email }, options)),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  /** Pass the address the code was sent to (2.6.0): the code then only works for that account. */
  async resetPassword(
    otp: string,
    newPassword: string,
    options?: { email?: string },
  ): Promise<BasefyioResponse<ResetPasswordResult>> {
    try {
      const data = await this.http.json<ResetPasswordResult>('/rest/v1/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify(options?.email ? { otp, newPassword, email: options.email } : { otp, newPassword }),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  async sendMagicLink(email: string, options?: CaptchaOptions): Promise<BasefyioResponse<MagicLinkResult>> {
    try {
      const data = await this.http.json<MagicLinkResult>('/rest/v1/auth/magic-link', {
        method: 'POST',
        body: JSON.stringify(withCaptcha({ email }, options)),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  /** Pass the address the link was sent to (2.6.0), as for the other codes. */
  async verifyMagicLink(otp: string, options?: { email?: string }): Promise<BasefyioResponse<MagicLinkVerifyResult>> {
    try {
      const data = await this.http.json<MagicLinkVerifyResult>('/rest/v1/auth/magic-link/verify', {
        method: 'POST',
        body: JSON.stringify(options?.email ? { otp, email: options.email } : { otp }),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  /**
   * A user with multi-factor authentication confirms with a second factor: `mfaCode` from the
   * authenticator, or a `recoveryCode`.
   */
  async changeEmail(
    newEmail: string,
    options?: { mfaCode?: string; recoveryCode?: string },
  ): Promise<BasefyioResponse<ChangeEmailResult>> {
    try {
      const data = await this.http.json<ChangeEmailResult>('/rest/v1/auth/change-email', {
        method: 'POST',
        body: JSON.stringify({ newEmail, ...options }),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  async confirmChangeEmail(
    otp: string,
    options?: { mfaCode?: string; recoveryCode?: string },
  ): Promise<BasefyioResponse<ConfirmChangeEmailResult>> {
    try {
      const data = await this.http.json<ConfirmChangeEmailResult>('/rest/v1/auth/change-email/verify', {
        method: 'POST',
        body: JSON.stringify({ otp, ...options }),
      });
      this.emit('EMAIL_CHANGED');
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  async requestReauth(): Promise<BasefyioResponse<ReauthResult>> {
    try {
      const data = await this.http.json<ReauthResult>('/rest/v1/auth/reauth', {
        method: 'POST',
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  async verifyReauth(otp: string): Promise<BasefyioResponse<ReauthVerifyResult>> {
    try {
      const data = await this.http.json<ReauthVerifyResult>('/rest/v1/auth/reauth/verify', {
        method: 'POST',
        body: JSON.stringify({ otp }),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  async inviteUser(email: string): Promise<BasefyioResponse<InviteUserResult>> {
    try {
      const data = await this.http.json<InviteUserResult>('/rest/v1/auth/invite', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  async signInWithProvider(
    provider: OAuthProvider | string,
    options?: SignInWithProviderOptions,
  ): Promise<BasefyioResponse<OAuthRedirectResult>> {
    try {
      const params = new URLSearchParams();
      if (options?.redirectTo) params.set('redirect_to', options.redirectTo);
      if (options?.prompt) params.set('prompt', options.prompt);
      if (options?.state) params.set('state', options.state);
      const qs = params.toString();
      const url = `/rest/v1/auth/signin/${provider}${qs ? `?${qs}` : ''}`;
      const data = await this.http.json<OAuthRedirectResult>(url);
      if (typeof window !== 'undefined' && data.url) {
        window.location.href = data.url;
      }
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  /**
   * Passkey sign-in on the project's hosted login page (the project must have passkeys on).
   * In a browser, navigates there; the session comes back like a social sign-in, so finish
   * with handleProviderCallback(). The passkey belongs to the hosted page's hostname.
   */
  async signInWithPasskey(options?: SignInWithProviderOptions): Promise<BasefyioResponse<OAuthRedirectResult>> {
    return this.signInWithProvider('passkey', options);
  }

  /**
   * Register a passkey for the signed-in user: in a browser, navigates to the hosted login,
   * where the user signs in once more and creates the passkey, then comes back to `redirectTo`.
   */
  async registerPasskey(options?: RegisterPasskeyOptions): Promise<BasefyioResponse<OAuthRedirectResult>> {
    try {
      const body: Record<string, string> = {};
      if (options?.redirectTo) body.redirectTo = options.redirectTo;
      if (options?.state) body.state = options.state;
      const data = await this.http.json<OAuthRedirectResult>('/rest/v1/auth/passkey/register', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (typeof window !== 'undefined' && data.url) {
        window.location.href = data.url;
      }
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /** The signed-in user's passkeys. */
  async listPasskeys(): Promise<BasefyioResponse<Passkey[]>> {
    try {
      const data = await this.http.json<Passkey[]>('/rest/v1/auth/passkeys');
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /** Remove one of the signed-in user's passkeys. */
  async removePasskey(id: string): Promise<BasefyioResponse<{ removed: true; id: string }>> {
    try {
      const data = await this.http.json<{ removed: true; id: string }>(
        `/rest/v1/auth/passkeys/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: this.toError(err) };
    }
  }

  /**
   * Read the session the provider callback put in the URL fragment, start it and clear the
   * fragment. Returns null when there is none — check providerCallbackError() then.
   */
  handleProviderCallback(): AuthTokens | null {
    if (typeof window === 'undefined') return null;
    const hash = window.location.hash.substring(1);
    if (!hash) return null;

    const params = new URLSearchParams(hash);
    const accessToken = params.get('access_token');
    const refreshToken = params.get('refresh_token');
    const expiresIn = params.get('expires_in');

    if (!accessToken || !refreshToken) return null;

    const tokens: AuthTokens = {
      accessToken,
      refreshToken,
      expiresIn: parseInt(expiresIn || '300', 10),
      tokenType: params.get('token_type') || 'Bearer',
      ...(params.get('id_token') ? { idToken: params.get('id_token')! } : {}),
      ...(params.get('state') ? { state: params.get('state')! } : {}),
    };

    this.setSession(tokens);
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return tokens;
  }

  /**
   * A social sign-in that came back with an error (cancelled, prompt=none without a session,
   * missing_profile…) instead of a session. Clears the fragment when it finds one.
   *
   * `mfa_required`: the account has an authenticator app. `mfa` carries the challenge; finish
   * with `verifyMfa(mfa.challengeId, code)` (or enrollMfa first when `mfa.enrollmentRequired`).
   */
  providerCallbackError(): ProviderCallbackError | null {
    if (typeof window === 'undefined') return null;
    const hash = window.location.hash.substring(1);
    if (!hash) return null;
    const params = new URLSearchParams(hash);
    const error = params.get('error');
    if (!error) return null;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    const challengeId = params.get('mfa_challenge_id');
    const mfa: MfaChallenge | undefined =
      error === 'mfa_required' && challengeId
        ? {
            challengeId,
            methods: (params.get('mfa_methods') || 'totp')
              .split(',')
              .filter((m): m is 'totp' | 'recovery' => m === 'totp' || m === 'recovery'),
            expiresIn: parseInt(params.get('mfa_expires_in') || '300', 10),
            enrollmentRequired: params.get('mfa_enrollment_required') === 'true',
          }
        : undefined;
    return {
      error,
      ...(params.get('error_description') ? { description: params.get('error_description')! } : {}),
      ...(params.get('state') ? { state: params.get('state')! } : {}),
      ...(mfa ? { mfa } : {}),
    };
  }

  async getUser(): Promise<BasefyioResponse<User>> {
    if (!this.session?.accessToken) {
      return { data: null, error: { message: 'Not signed in', status: 401 } };
    }
    try {
      const data = await this.http.json<User>('/rest/v1/auth/me');
      if (this.session) {
        this.session.user = data;
        this.writeStore(this.session);
      }
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err.message, status: err.status } };
    }
  }

  getSession(): Session | null {
    return this.session;
  }

  getAccessToken(): string | null {
    return this.session?.accessToken ?? null;
  }

  /**
   * Refreshes the session. Calls made while a refresh is in flight share it, so
   * one refresh token is never sent twice (a project with single-use refresh
   * tokens would refuse the second use and sign the user out). Only a refusal
   * (400/401) ends the session; a network error or 5xx keeps it for a retry.
   */
  refreshSession(): Promise<BasefyioResponse<AuthTokens>> {
    if (!this.session?.refreshToken) {
      return Promise.resolve({ data: null, error: { message: 'No refresh token available' } });
    }
    const refreshToken = this.session.refreshToken;
    if (this.refreshInFlight?.refreshToken !== refreshToken) {
      const started = { refreshToken, answer: this.doRefresh(refreshToken) };
      this.refreshInFlight = started;
      void started.answer.finally(() => {
        if (this.refreshInFlight === started) this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight!.answer;
  }

  private refreshInFlight: { refreshToken: string; answer: Promise<BasefyioResponse<AuthTokens>> } | null = null;

  private async doRefresh(refreshToken: string): Promise<BasefyioResponse<AuthTokens>> {
    // Signed out, or somebody else signed in, while the request was under way: the answer
    // belongs to a session that no longer exists and must not touch the current one.
    const over = () => this.session?.refreshToken !== refreshToken;
    const ended = { data: null, error: { message: 'The session has ended' } };
    try {
      const data = await this.http.json<AuthTokens>('/rest/v1/auth/refresh', {
        method: 'POST',
        body: JSON.stringify({ refreshToken }),
      });
      if (over()) return ended;
      // A refresh may omit the id token; keep the one the sign-in delivered.
      this.setSession({ ...data, idToken: data.idToken ?? this.session?.idToken });
      this.emit('TOKEN_REFRESHED');
      return { data, error: null };
    } catch (err: any) {
      if (over()) return ended;
      if (err?.status === 400 || err?.status === 401) this.clearSession();
      // A transient failure keeps the session and tries again in ~15 s.
      else this.scheduleRefresh(45);
      return { data: null, error: { message: err?.message, status: err?.status } };
    }
  }

  setAccessToken(token: string): void {
    if (!this.session) {
      this.session = {
        user: { sub: '', email: '', preferred_username: '' },
        accessToken: token,
        refreshToken: '',
        expiresAt: 0,
      };
    } else {
      this.session.accessToken = token;
    }
  }

  onAuthStateChange(listener: AuthChangeListener): { unsubscribe: () => void } {
    this.listeners.add(listener);
    return {
      unsubscribe: () => {
        this.listeners.delete(listener);
      },
    };
  }

  // ── Internal ───────────────────────────────────────────

  private toError(err: any): BasefyioError {
    return {
      message: err?.message ?? 'Request failed',
      status: err?.status,
      code: typeof err?.code === 'string' ? err.code : undefined,
    };
  }

  /** The access token's claims, read without verification — for display decisions only. */
  private accessTokenClaims(): Record<string, unknown> | null {
    const part = this.session?.accessToken?.split('.')[1];
    if (!part) return null;
    try {
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return null;
    }
  }

  private setSession(tokens: AuthTokens): void {
    const expiresAt = Date.now() + tokens.expiresIn * 1000;
    this.session = {
      user: { sub: '', email: '', preferred_username: '' },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt,
      ...(tokens.idToken ? { idToken: tokens.idToken } : {}),
    };
    this.writeStore(this.session);

    this.emit('SIGNED_IN');
    this.scheduleRefresh(tokens.expiresIn);
    this.getUser().catch(() => {});
  }

  private clearSession(): void {
    this.session = null;
    this.writeStore(null);
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.emit('SIGNED_OUT');
  }

  private scheduleRefresh(expiresInSec: number): void {
    if (!this.autoRefresh) return;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);

    const delay = Math.max((expiresInSec - 30) * 1000, 5000);
    this.refreshTimer = setTimeout(() => this.refreshSession(), delay);
  }

  private emit(event: AuthChangeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event, this.session);
      } catch {}
    }
  }
}
