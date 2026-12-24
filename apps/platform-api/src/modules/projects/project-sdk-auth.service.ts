import { sendViaTsmartsend } from '../email/tsmartsend.client';
import { projectMailHtml } from '../email/project-mail-html';
import { sesSmtpPassword } from '../email/ses-smtp-password';
import { decryptField } from '../../common/crypto/field-crypto';
import {
  Optional,
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
  NotFoundException,
  InternalServerErrorException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import * as nodemailer from 'nodemailer';
import { resolveSafeUrl } from '../flows/flow-url-guard';
import { PrismaService } from '../../prisma/prisma.service';
import { KeycloakAdminService, VERIFIED_EMAIL_PROVIDERS } from '../auth/keycloak-admin.service';
import { EmailService } from '../email/email.service';
import { RedisService } from '../redis/redis.service';
import { ProjectAuthConfigService } from './project-auth-config.service';
import { describeAllowedRedirects, resolveOAuthRedirect } from './oauth-redirect.util';
import { MfaChallengeResponse, MfaTokens, ProjectMfaService } from './project-mfa.service';
import { ImportedPasswordService } from './imported-password.service';
import { decodeJwtPayload } from './gotrue-shapes';
import { MauTracker } from '../billing/mau-tracker.service';
import { emitAuthUserEvent, subjectOf } from '../../common/events/function-event-hooks';
import { classifyKeycloakUserError, setRealmPassword, validateSignupInput } from './project-signup-validation';
import {
  DEFAULT_PROVIDER_PROMPT,
  OAuthPrompt,
  OAuthReturnError,
  isValidAppState,
  mapOAuthError,
  withFragmentParams,
} from './oauth-return.util';
import { revokeSessions, revokeUser, sessionIdOf } from '../../common/auth/session-revocation';
import {
  claimsCarryUnverifiedEmail,
  EMAIL_VERIFIED_TOKEN_CHECK_ENV,
  emailVerifiedTokenCheckMode,
} from '../../common/auth/unverified-email-token';
/** `SDK_EMAIL_VERIFY_ENFORCE=on` makes SDK sign-up, sign-in and refresh refuse unconfirmed addresses (#580); off = log only. */
export const SDK_EMAIL_VERIFY_ENFORCE_ENV = 'SDK_EMAIL_VERIFY_ENFORCE';
import { escapeHtml, subjectLine } from '../email/html-to-text';
import { REFRESH_REUSE_REVOKE_ENV, RefreshInFlightError, ReuseStore, refreshWithReuseDetection } from './refresh-reuse';
import {
  installKeycloakGuard,
  KeycloakUnavailableError,
  optionalKeycloakLookup,
  rethrowIfKeycloakDown,
  withKeycloakDeadline,
} from '../../common/auth/keycloak-resilience';
import { coded } from '../../common/errors/coded';

/**
 * Ports a project's own mail server may use (SEC-1218-38): the standard mail ports and any
 * unprivileged port (providers use 2525, 2587, 2465 and others). The address itself is resolved and
 * pinned to a public IP before connecting, so the port is not what keeps the platform's own
 * services out of reach; the low ports other than mail stay closed.
 */
export function isAllowedSmtpPort(port: number): boolean {
  if (!Number.isInteger(port)) return false;
  return [25, 465, 587, 588].includes(port) || (port >= 1024 && port <= 65535);
}

/**
 * Kill switches for the credential-change hardening (each `off` restores the earlier behaviour):
 * - CHANGE_EMAIL_CODE_BINDING: the change-email code is bound to the user and the new address,
 *   needs the same user's access token and is attempt-limited; the mailed link carries a long
 *   random token. `off` also accepts the code alone again.
 * - SESSION_REVOKE_ON_CREDENTIAL_CHANGE: a password change or reset, and a confirmed email change,
 *   end the user's other sessions.
 * - UNPROVEN_PASSWORD_DROP: a magic link that is the first proof of an unconfirmed address removes
 *   the password set before that proof and ends the account's sessions.
 * - MFA_STEP_UP_FOR_CREDENTIAL_CHANGE: a user with a verified MFA factor changes the password, the
 *   address or the phone number only with an aal2 session or a fresh second factor
 *   (SEC-1218-43, SEC-47).
 */
export const CHANGE_EMAIL_CODE_BINDING_ENV = 'CHANGE_EMAIL_CODE_BINDING';
export const MFA_STEP_UP_FOR_CREDENTIAL_CHANGE_ENV = 'MFA_STEP_UP_FOR_CREDENTIAL_CHANGE';
export const SESSION_REVOKE_ON_CREDENTIAL_CHANGE_ENV = 'SESSION_REVOKE_ON_CREDENTIAL_CHANGE';
export const UNPROVEN_PASSWORD_DROP_ENV = 'UNPROVEN_PASSWORD_DROP';

/** A kill switch reads `off` (any case, surrounding blanks ignored); anything else keeps the protection on. */
export function isSwitchedOff(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'off';
}

export type EmailType = 'verify' | 'reset' | 'welcome' | 'invite' | 'magic_link' | 'change_email' | 'reauth';

/** A second factor sent with an address change by a user who has MFA (SEC-47). */
export interface ChangeFactorInput {
  mfaCode?: unknown;
  recoveryCode?: unknown;
}

/** What a social sign-in started by the GoTrue facade remembers across the provider round trip. */
export interface OAuthStateExtras {
  /** Started by `GET /auth/v1/authorize`; the callback answers in GoTrue's shape. */
  gotrue?: boolean;
  codeChallenge?: string;
  codeChallengeMethod?: 's256' | 'plain';
}

/** What the provider callback produced: a session, or an error code for the app. */
export type OAuthCallbackResult =
  | ({
      ok: true;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      tokenType: string;
      /** Keycloak's id_token: `id_token_hint` for a sign-out without a confirmation page. */
      idToken?: string;
      redirectTo: string;
      /** The app's own `state`, returned unchanged. */
      appState?: string;
    } & OAuthStateExtras)
  | ({
      ok: false;
      error: OAuthReturnError;
      redirectTo: string;
      appState?: string;
      /** With `mfa_required`: the challenge that releases the parked session (#561). */
      mfa?: MfaChallengeResponse;
    } & OAuthStateExtras);

/** The `provider` value of a passkey sign-in on the hosted login (no identity provider). */
export const PASSKEY_SIGNIN = 'passkey';

/**
 * The social providers the project owner switches on and off in Auth > Providers. Turning one
 * off removes it from the realm, so a sign-in that still named it opened the realm's own login
 * page (#441). Any other name is left to Keycloak as before.
 */
export const SWITCHABLE_OAUTH_PROVIDERS = [
  'google', 'microsoft', 'apple', 'github', 'gitlab', 'linkedin', 'facebook', 'twitter',
] as const;

export function oauthProviderDisabled(provider: string, cfg: Record<string, unknown> | null | undefined): boolean {
  if (!(SWITCHABLE_OAUTH_PROVIDERS as readonly string[]).includes(provider)) return false;
  return cfg?.[`${provider}Enabled`] !== true;
}

export const OAUTH_PROVIDER_DISABLED_MESSAGE = 'Unsupported provider: provider is not enabled';

const SUBJECT_FIELDS: Record<EmailType, string> = {
  verify: 'verifyEmailSubject',
  reset: 'resetPasswordSubject',
  welcome: 'welcomeSubject',
  invite: 'inviteUserSubject',
  magic_link: 'magicLinkSubject',
  change_email: 'changeEmailSubject',
  reauth: 'reauthSubject',
};

const BODY_FIELDS: Record<EmailType, string> = {
  verify: 'verifyEmailBody',
  reset: 'resetPasswordBody',
  welcome: 'welcomeBody',
  invite: 'inviteUserBody',
  magic_link: 'magicLinkBody',
  change_email: 'changeEmailBody',
  reauth: 'reauthBody',
};

const DEFAULT_SUBJECTS: Record<EmailType, string> = {
  verify: '[{{project_name}}] Verify your email',
  reset: '[{{project_name}}] Reset your password',
  welcome: 'Welcome to {{project_name}}!',
  invite: "You've been invited to {{project_name}}",
  magic_link: 'Sign in to {{project_name}}',
  change_email: '[{{project_name}}] Confirm your new email',
  reauth: '[{{project_name}}] Confirm your identity',
};

@Injectable()
export class ProjectSdkAuthService {
  private readonly logger = new Logger(ProjectSdkAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly keycloak: KeycloakAdminService,
    private readonly email: EmailService,
    private readonly redis: RedisService,
    private readonly http: HttpService,
    private readonly config: ConfigService,
    private readonly authConfig: ProjectAuthConfigService,
    private readonly mfa: ProjectMfaService,
    private readonly importedPasswords: ImportedPasswordService,
    // Monthly active users: every session the realm issues or refreshes counts (fire-and-forget).
    @Optional() private readonly mau?: MauTracker,
  ) {
    installKeycloakGuard(this.http?.axiosRef, this.config);
  }

  private getRealmAnonClientId(realmName: string): string {
    return `${realmName}-anon`;
  }

  /** Returns the public-facing API base URL including the /api prefix. */
  getPublicApiBase(): string {
    const raw = this.config.get<string>('publicApiUrl') || 'http://localhost:4000';
    const base = raw.replace(/\/+$/, '');
    return base.endsWith('/api') ? base : `${base}/api`;
  }

  /* ───────── Sign Up ───────── */
  async signup(
    projectId: string,
    data: { email: string; password: string; firstName?: string; lastName?: string },
    clientIp?: string,
  ) {
    // Malformed input is a 400 naming the field, before anything reaches Keycloak (#332).
    data = validateSignupInput(data);
    const project = await this.getProject(projectId);
    const cfg = await this.authConfig.getOrCreate(projectId);

    if (!cfg.allowSignup) {
      throw new ForbiddenException(coded('SELF_SIGNUP_DISABLED', 'Self-signup is disabled for this project'));
    }

    const existing = await this.keycloak.findUserInRealm(project.keycloakRealm, data.email);
    if (existing) {
      throw new ConflictException('Email already registered');
    }

    if (data.password.length < cfg.minPasswordLength) {
      throw new BadRequestException({
        message: `Password must be at least ${cfg.minPasswordLength} characters`,
        code: 'weak_password',
      });
    }

    let userId: string;
    try {
      userId = await this.keycloak.createProjectUser(
        project.keycloakRealm, data, !cfg.requireEmailVerify,
      );
    } catch (err: any) {
      // The realm's password policy (uppercase, digits, ...) is enforced by Keycloak: name the
      // rule with a 400 instead of a 500 carrying Keycloak's text (#319).
      const policies = await Promise.resolve()
        .then(() => this.keycloak.getRealmPolicies(project.keycloakRealm))
        .catch(() => null);
      const known = classifyKeycloakUserError(err, { password: data.password, passwordPolicy: policies?.passwordPolicy });
      if (known?.status === 409) throw new ConflictException({ message: known.message, code: known.code });
      if (known) {
        throw new BadRequestException({
          message: known.message,
          code: known.code,
          ...(known.field ? { details: { field: known.field } } : {}),
        });
      }
      this.logger.error(`Sign-up on ${projectId}: Keycloak refused the new user: ${err?.message ?? err}`);
      throw new InternalServerErrorException('Could not create the user right now; please try again');
    }

    if (cfg.requireEmailVerify) {
      await this.issueEmailVerification(project, userId, data.email);
    } else {
      await this.keycloak.setEmailVerified(project.keycloakRealm, userId);
    }

    // #580: the address is not confirmed yet, so no session starts. The app calls verify-email
    // (no token needed) and then signs in.
    if (cfg.requireEmailVerify && this.holdsUnconfirmedSessions(projectId, 'sign-up')) {
      return { userId, emailVerified: false, verificationRequired: true };
    }

    const kcClientId = this.getRealmAnonClientId(project.keycloakRealm);
    let tokens: Awaited<ReturnType<ProjectSdkAuthService['authenticateInRealm']>>;
    try {
      tokens = await this.authenticateInRealm(
        project.keycloakRealm, kcClientId, data.email, data.password, false, clientIp,
      );
    } catch (err) {
      // A realm that holds sign-in until the address is confirmed refuses the grant. The
      // account exists and the code is on its way, so this is not a failed sign-up: answer
      // without tokens and let the app sign in after verify-email.
      if (!cfg.requireEmailVerify || !(err instanceof UnauthorizedException)) throw err;
      this.logger.warn(`Sign-up on ${projectId}: no session until the address is verified (${(err as Error).message})`);
      return { userId, emailVerified: false, verificationRequired: true };
    }

    return {
      ...tokens,
      userId,
      emailVerified: !cfg.requireEmailVerify,
      verificationRequired: !!cfg.requireEmailVerify,
    };
  }

  /* ───────── Sign In ───────── */
  /**
   * Password sign-in. For a user with an enrolled authenticator the tokens are
   * not returned here: they are parked under a challenge that
   * completeMfaChallenge releases on a valid code. Everyone else gets the
   * response this always produced, plus `mfaEnrollmentRequired` when an
   * administrator asked them to enroll.
   */
  /** A sign-in token was just issued: tell Functions auth triggers (never blocks or fails the sign-in). */
  private signedIn(realm: string | null | undefined, accessToken: string | null | undefined): void {
    const sub = subjectOf(accessToken);
    if (realm && sub) emitAuthUserEvent({ realm, userId: sub, event: 'user.signed_in' });
  }

  async signin(
    projectId: string,
    email: string,
    password: string,
    clientIp?: string,
    totp?: string,
  ) {
    // Every Keycloak call of one sign-in together is bounded (KEYCLOAK_SIGNIN_DEADLINE_MS).
    return withKeycloakDeadline(() => this.signinWithinDeadline(projectId, email, password, clientIp, totp));
  }

  private async signinWithinDeadline(
    projectId: string,
    email: string,
    password: string,
    clientIp?: string,
    totp?: string,
  ) {
    const project = await this.getProject(projectId);
    const kcClientId = this.getRealmAnonClientId(project.keycloakRealm);
    const grant = () =>
      this.authenticateInRealm(
        project.keycloakRealm, kcClientId, email, password, false, clientIp, { projectId, totp },
      );
    let tokens: Awaited<ReturnType<typeof grant>>;
    try {
      try {
        tokens = await grant();
      } catch (err) {
        // An account imported from another provider has no password in Keycloak
        // until its owner first signs in with the one they always used.
        if (
          !(err instanceof UnauthorizedException) ||
          !(await this.importedPasswords.adoptOnSignIn(projectId, project.keycloakRealm, email, password))
        ) {
          throw err;
        }
        tokens = await grant();
      }
    } catch (err) {
      if (err instanceof UnauthorizedException && err.message === 'Invalid email or password') {
        await this.throwIfLockedOut(projectId, project.keycloakRealm, email);
      }
      throw err;
    }
    this.clearFailedSignins(projectId, email);
    const user = await this.keycloak.findUserInRealm(project.keycloakRealm, email);
    const claims = this.decodeJwtPayload(tokens.accessToken);
    const sub = claims?.sub;
    const userId: string | undefined = typeof sub === 'string' && sub ? sub : user?.id;
    const emailVerified = user?.emailVerified ?? false;

    // #580: the password was right, but a project that requires email verification gives no
    // session to an unconfirmed address. The session Keycloak just opened ends at once. Before
    // the MFA branch, so no tokens are parked under a challenge either.
    if (claimsCarryUnverifiedEmail(claims) && user?.emailVerified !== true) {
      const cfg = await this.authConfig.getOrCreate(projectId);
      if (cfg.requireEmailVerify !== false && this.holdsUnconfirmedSessions(projectId, 'sign-in')) {
        await this.revokeRefreshToken(project.keycloakRealm, kcClientId, tokens.refreshToken);
        throw this.emailNotConfirmed(HttpStatus.FORBIDDEN);
      }
    }

    const response = { ...tokens, userId, emailVerified };
    if (!userId) return { ...response, mfaEnrollmentRequired: false };

    // Signed in with a password Keycloak holds, so an imported hash still
    // waiting for this user (say, after a reset) will never be needed.
    void this.importedPasswords.settleForUser(projectId, userId).catch(() => undefined);

    const mfa = await this.mfa.getState(projectId, userId);
    const account = user?.email ?? email;
    if (mfa?.verifiedAt) {
      return this.mfa.createChallenge(
        projectId, project.keycloakRealm, userId, tokens, 'verify', { emailVerified, account },
      );
    }
    if (mfa?.enrollmentRequiredAt) {
      const cfg = await this.authConfig.getOrCreate(projectId);
      if (cfg.mfaEnforceEnrollment) {
        return this.mfa.createChallenge(
          projectId, project.keycloakRealm, userId, tokens, 'enroll', { emailVerified, account },
        );
      }
    }
    return { ...response, mfaEnrollmentRequired: !!mfa?.enrollmentRequiredAt };
  }

  private failedSigninKey(projectId: string, email: string): string {
    return `sdk-auth:signin-fail:${projectId}:${String(email).trim().toLowerCase()}`;
  }

  /** Best effort: a Redis hiccup never fails a sign-in that Keycloak accepted. */
  clearFailedSignins(projectId: string, email: string): void {
    try {
      Promise.resolve(this.redis.del(this.failedSigninKey(projectId, email))).catch(() => undefined);
    } catch {
      /* no counter store */
    }
  }

  /**
   * Lockout messaging (#319). The realm's brute-force detection answers a
   * locked account's correct password with the same "invalid credentials", so
   * the user believes their password is wrong. After a failed password grant:
   * a 429 with Retry-After when the realm reports the account locked. So that
   * the 429 does not reveal which addresses have accounts, an address without
   * an account gets the same 429 after as many failures (counted here).
   */
  /**
   * Public for the GoTrue facade's `/token`, so both sign-in routes answer a locked account the
   * same way (#439).
   */
  async throwIfLockedOut(projectId: string, realm: string, email: string): Promise<void> {
    let locked = false;
    let waitSeconds = 60;
    try {
      const policies = await this.keycloak.getRealmPolicies(realm);
      if (!policies.bruteForceProtected) return;
      waitSeconds = Math.max(1, policies.waitIncrementSeconds || 60);
      const key = this.failedSigninKey(projectId, email);
      const failures = await this.redis.incr(key);
      await this.redis.expire(key, Math.max(waitSeconds, policies.maxFailureWaitSeconds || 900));

      const user = await this.keycloak.findUserInRealm(realm, email);
      locked = user?.id
        ? await this.keycloak.isUserLockedOut(realm, user.id)
        : failures >= (policies.failureFactor || 30);
    } catch (err) {
      // Keycloak or Redis unavailable: keep the plain 401.
      this.logger.debug(`Lockout check skipped: ${(err as Error).message}`);
      return;
    }
    if (!locked) return;
    throw new HttpException(
      {
        message: `Too many failed sign-in attempts. Try again in ${waitSeconds} seconds.`,
        code: 'too_many_attempts',
        details: { retryAfterSeconds: waitSeconds },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /* ───────── Multi-factor authentication ───────── */

  /**
   * Who an MFA management call acts for: the signed-in user, or — when the
   * project enforces enrollment and the user has no session yet — the user
   * named by an enrollment challenge, whose password was already checked.
   */
  private async resolveMfaActor(
    projectId: string,
    actor: { userId?: string; email?: string; challengeId?: string },
  ): Promise<{ userId: string; account: string; challengeId?: string }> {
    if (actor.userId) return { userId: actor.userId, account: actor.email ?? actor.userId };
    if (actor.challengeId) {
      const stored = await this.mfa.peekChallenge(projectId, actor.challengeId);
      if (stored.kind !== 'enroll') {
        throw new BadRequestException(
          'This challenge expects a code from the enrolled authenticator; call /mfa/challenge instead.',
        );
      }
      return {
        userId: stored.userId,
        account: stored.account ?? stored.userId,
        challengeId: actor.challengeId,
      };
    }
    throw new ForbiddenException(
      "This route acts on the signed-in user. Send the user's access token as a Bearer token alongside the anon key, or the enrollment challengeId.",
    );
  }

  async mfaStatus(projectId: string, userId: string) {
    return this.mfa.status(projectId, userId);
  }

  async beginMfaEnrollment(
    projectId: string,
    actor: { userId?: string; email?: string; challengeId?: string },
  ) {
    const project = await this.getProject(projectId);
    const who = await this.resolveMfaActor(projectId, actor);
    return this.mfa.beginEnrollment(projectId, who.userId, {
      issuer: project.name,
      account: who.account,
    });
  }

  /**
   * Confirms the new factor; through an enrollment challenge it also releases the parked tokens.
   *
   * #561: sessions opened before the factor existed never passed it, so they end here: every
   * session of the user except the one that enrolled (`actor.sid`, or the session the challenge
   * releases). On by default; `signOutOtherSessions: false` keeps them, and
   * SESSION_REVOKE_ON_CREDENTIAL_CHANGE=off turns it off for the installation.
   */
  async confirmMfaEnrollment(
    projectId: string,
    actor: { userId?: string; email?: string; challengeId?: string; sid?: string | null },
    code: string,
    opts: { signOutOtherSessions?: boolean } = {},
  ) {
    const who = await this.resolveMfaActor(projectId, actor);
    const result = await this.mfa.confirmEnrollment(projectId, who.userId, code);
    const signOutOthers = opts.signOutOtherSessions !== false;
    if (!who.challengeId) {
      if (signOutOthers) await this.endSessionsAfterEnrollment(projectId, who.userId, actor.sid ?? null);
      return { ...result, otherSessionsEnded: signOutOthers };
    }
    const released = await this.mfa.consumeChallenge(projectId, who.challengeId);
    if (signOutOthers) {
      const sid = sessionIdOf(this.decodeJwtPayload(released.tokens?.accessToken) ?? {});
      await this.endSessionsAfterEnrollment(projectId, released.userId, sid);
    }
    return {
      ...result,
      ...released.tokens,
      userId: released.userId,
      emailVerified: released.emailVerified,
      otherSessionsEnded: signOutOthers,
    };
  }

  /** Best-effort, like the other credential changes: the factor is enrolled either way. */
  private async endSessionsAfterEnrollment(projectId: string, userId: string, keepSid: string | null): Promise<void> {
    try {
      const project = await this.getProject(projectId);
      await this.endSessionsAfterCredentialChange(project.keycloakRealm, userId, keepSid);
    } catch (err: any) {
      this.logger.warn(`Sessions of ${userId} not ended after MFA enrollment on ${projectId}: ${err?.message ?? err}`);
    }
  }

  /** Second step of sign-in: a valid code (or recovery code) releases the parked tokens. */
  async completeMfaChallenge(
    projectId: string,
    challengeId: string,
    input: { code?: string; recoveryCode?: string },
  ) {
    return this.mfa.verifyChallenge(projectId, challengeId, input, async (stored) => {
      await this.revokeRefreshToken(
        stored.realm,
        this.getRealmAnonClientId(stored.realm),
        stored.tokens.refreshToken,
      );
    });
  }

  async disableMfa(
    projectId: string,
    userId: string,
    input: { code?: string; recoveryCode?: string; force?: boolean },
  ) {
    return this.mfa.disable(projectId, userId, input);
  }

  async regenerateMfaRecoveryCodes(projectId: string, userId: string, code: string) {
    return this.mfa.regenerateRecoveryCodes(projectId, userId, code);
  }

  /**
   * End the Keycloak session behind tokens that will never be handed out (a
   * challenge destroyed after too many wrong codes). Best-effort: the tokens
   * are gone from Redis either way.
   *
   * `failIfUnavailable` (sign-out): a 5xx, a timeout or no answer says nothing about the token, so
   * it becomes a 503 instead of `false`; only Keycloak refusing the token (4xx) is `false` (L1).
   */
  async revokeRefreshToken(
    realmName: string,
    clientId: string,
    refreshToken: string,
    opts: { failIfUnavailable?: boolean } = {},
  ): Promise<boolean> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const logoutUrl = `${keycloakUrl}/realms/${realmName}/protocol/openid-connect/logout`;
    try {
      await firstValueFrom(
        this.http.post(
          logoutUrl,
          new URLSearchParams({ client_id: clientId, refresh_token: refreshToken }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        ),
      );
      // Keycloak checked the token's signature and session before ending it.
      return true;
    } catch (err: any) {
      this.logger.warn(`Could not revoke a session by its refresh token in realm "${realmName}": ${err?.message ?? err}`);
      if (opts.failIfUnavailable) {
        rethrowIfKeycloakDown(err);
        if (typeof err?.response?.status !== 'number') throw new KeycloakUnavailableError('keycloak-auth', 'unreachable', 5, realmName);
      }
      return false;
    }
  }

  /**
   * Claims of a token Keycloak just handed us over the internal network: read,
   * not verified — verification is the guard's job on the way back in.
   */
  private decodeJwtPayload(token: string | undefined): Record<string, unknown> | null {
    return decodeJwtPayload(token);
  }

  /* ───────── One-time codes (verify e-mail, reset password) ───────── */

  /** Wrong codes allowed per address and code lifetime when the address is sent with the code. */
  static readonly CODE_ATTEMPTS_PER_ADDRESS = 5;
  /** Wrong codes allowed per project and hour when a client sends only the code (older SDKs). */
  static readonly LEGACY_CODE_FAILURES_PER_HOUR = 20;

  private emailHash(email: string): string {
    return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32);
  }

  /** Wrong codes allowed per client IP and window on one project and code kind (#564). */
  static readonly CODE_FAILURES_PER_IP = 10;
  static readonly CODE_FAILURE_IP_WINDOW_SECONDS = 900;
  static readonly LEGACY_CODE_WINDOW_SECONDS = 3600;

  /** A 429; with `retryAfterSeconds` the exception filter sends Retry-After. */
  private tooManyCodes(message: string, retryAfterSeconds?: number): HttpException {
    const details = retryAfterSeconds && retryAfterSeconds > 0 ? { details: { retryAfterSeconds: Math.ceil(retryAfterSeconds) } } : {};
    return new HttpException(
      { statusCode: 429, error: 'Too Many Requests', code: 'too_many_attempts', message, ...details },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** A fixed-window counter key and the seconds until its window ends (the Retry-After). */
  private fixedWindow(base: string, windowSeconds: number, nowMs = Date.now()): { key: string; resetIn: number } {
    const nowS = Math.floor(nowMs / 1000);
    return { key: `${base}:${Math.floor(nowS / windowSeconds)}`, resetIn: windowSeconds - (nowS % windowSeconds) };
  }

  /** The per-IP failure window for one kind of code on one project; null without an IP. */
  private ipFailureWindow(kind: string, projectId: string, clientIp?: string) {
    const ip = typeof clientIp === 'string' ? clientIp.trim() : '';
    if (!ip) return null;
    return this.fixedWindow(`${kind}_fail_ip:${projectId}:${ip}`, ProjectSdkAuthService.CODE_FAILURE_IP_WINDOW_SECONDS);
  }

  private async countFailure(key: string, windowSeconds: number): Promise<void> {
    await this.redis.hit(key, windowSeconds + 1);
  }

  /**
   * Find the pending code. A six-digit code alone was enough to
   * reset whichever account it belonged to, and nothing limited the guesses. With
   * the address, a code only works for that address and five wrong tries end it.
   * Without the address (clients before basefyio-js 2.6), the old path still works,
   * but twenty wrong codes in an hour close it for the project; the address path
   * stays open.
   *
   * #564: wrong codes from one client IP are also counted (CODE_FAILURES_PER_IP per window, on
   * both paths), and every refusal for too many tries is a 429 with Retry-After.
   */
  private async takeCode(
    kind: 'reset_password' | 'verify_email' | 'magic_link',
    projectId: string,
    otp: string,
    email: string | undefined,
    invalid: string,
    clientIp?: string,
  ): Promise<{ key: string; data: { userId: string; realmName: string; emailHash?: string; linkHash?: string } }> {
    const code = String(otp ?? '').trim();
    const key = `${kind}:${projectId}:${code}`;
    const ipWindow = this.ipFailureWindow(kind, projectId, clientIp);
    if (ipWindow && Number((await this.redis.get(ipWindow.key)) ?? 0) >= ProjectSdkAuthService.CODE_FAILURES_PER_IP) {
      throw this.tooManyCodes('Too many wrong codes from this address. Try again later.', ipWindow.resetIn);
    }
    const failedFromIp = async () => {
      if (ipWindow) await this.countFailure(ipWindow.key, ProjectSdkAuthService.CODE_FAILURE_IP_WINDOW_SECONDS);
    };
    if (email && email.trim()) {
      const hash = this.emailHash(email);
      const attemptsKey = `${kind}_attempts:${projectId}:${hash}`;
      const attempts = await this.redis.hit(attemptsKey, 3600);
      if (attempts > ProjectSdkAuthService.CODE_ATTEMPTS_PER_ADDRESS) {
        // The counter lives an hour from the first wrong code: at most that long.
        throw this.tooManyCodes('Too many wrong codes for this address. Request a new code.', 3600);
      }
      const raw = /^\d{6}$/.test(code) ? await this.redis.get(key) : null;
      const data = raw ? JSON.parse(raw) : null;
      if (!data || !(await this.codeBelongsTo(data, hash))) {
        await failedFromIp();
        throw new BadRequestException(invalid);
      }
      await this.redis.del(attemptsKey);
      return { key, data };
    }
    const project = this.fixedWindow(`${kind}_legacy_fail:${projectId}`, ProjectSdkAuthService.LEGACY_CODE_WINDOW_SECONDS);
    const failures = Number((await this.redis.get(project.key)) ?? 0);
    if (failures >= ProjectSdkAuthService.LEGACY_CODE_FAILURES_PER_HOUR) {
      throw this.tooManyCodes(
        'Too many wrong codes. Send the e-mail address together with the code, or request a new code.',
        project.resetIn,
      );
    }
    const raw = /^\d{6}$/.test(code) ? await this.redis.get(key) : null;
    if (!raw) {
      await this.countFailure(project.key, ProjectSdkAuthService.LEGACY_CODE_WINDOW_SECONDS);
      await failedFromIp();
      throw new BadRequestException(invalid);
    }
    return { key, data: JSON.parse(raw) };
  }

  /** Codes issued before the address was recorded: compare with the user's current address. */
  private async codeBelongsTo(data: { userId: string; realmName: string; emailHash?: string }, hash: string): Promise<boolean> {
    if (data.emailHash) return data.emailHash === hash;
    const user = await this.keycloak.getRealmUserById(data.realmName, data.userId).catch(() => null);
    return !!user?.email && this.emailHash(user.email) === hash;
  }

  /* ───────── Email verification ───────── */
  /** The one-time code and link that prove an address; shared by sign-up and the anonymous upgrade. */
  async issueEmailVerification(
    project: { id: string; name: string; keycloakRealm: string; anonKey: string },
    userId: string,
    email: string,
  ): Promise<void> {
    const otp = await this.freshCode('verify_email', project.id);
    const tokenData = JSON.stringify({
      userId,
      realmName: project.keycloakRealm,
      projectId: project.id,
      emailHash: this.emailHash(email),
    });
    await this.redis.set(`verify_email:${project.id}:${otp}`, tokenData, 86400);

    const apiBase = this.getPublicApiBase();
    const verifyUrl = `${apiBase}/rest/v1/auth/verify-email-callback?otp=${otp}&apikey=${project.anonKey}`;

    this.sendEmail(project.id, email, project.name, 'verify', {
      otp, verify_url: verifyUrl,
    }).catch((err) => this.logger.warn(`Verification email failed: ${err.message}`));
  }

  /* ───────── Verify Email ───────── */
  async verifyEmail(projectId: string, otp: string, email?: string, clientIp?: string) {
    const { key, data } = await this.takeCode('verify_email', projectId, otp, email, 'Invalid or expired verification code', clientIp);
    const { userId, realmName } = data;
    await this.keycloak.setEmailVerified(realmName, userId);
    await this.redis.del(key);

    const project = await this.getProject(projectId);
    const user = await this.keycloak.getRealmUserById(realmName, userId);
    if (user?.email) {
      this.sendEmail(projectId, user.email, project.name, 'welcome', {})
        .catch((err) => this.logger.warn(`Welcome email failed: ${err.message}`));
    }

    return { message: 'Email verified successfully' };
  }

  /**
   * Mails per address and hour, and per client IP and hour, for each route that mails a code or
   * link to an address the caller names (verify-email/resend, forgot-password, magic-link).
   */
  static readonly RESEND_PER_ADDRESS_PER_HOUR = 3;
  static readonly RESEND_PER_IP_PER_HOUR = 20;

  /**
   * Counts one request to mail `kind` to `address` (and from `clientIp`) and answers which limit
   * it went over, if any. The address is counted normalised (trimmed, lower case) and whether or
   * not an account holds it, so a 429 reveals nothing about accounts (#563). Each kind has its own
   * counters; the GoTrue routes share them with the SDK routes that send the same mail.
   */
  async overMailLimit(
    kind: 'verify_resend' | 'reset_send' | 'magic_send',
    projectId: string,
    address: string,
    clientIp?: string,
  ): Promise<'address' | 'ip' | null> {
    const hit = async (key: string, limit: number) => {
      const n = await this.redis.hit(key, 3600);
      return n > limit;
    };
    if (await hit(`${kind}:${projectId}:${this.emailHash(address)}`, ProjectSdkAuthService.RESEND_PER_ADDRESS_PER_HOUR)) {
      return 'address';
    }
    if (clientIp && (await hit(`${kind}_ip:${projectId}:${clientIp}`, ProjectSdkAuthService.RESEND_PER_IP_PER_HOUR))) {
      return 'ip';
    }
    return null;
  }

  /** The SDK routes' 429 for {@link overMailLimit}: same body for known and unknown addresses. */
  private async assertMailLimit(
    kind: 'verify_resend' | 'reset_send' | 'magic_send',
    projectId: string,
    address: string,
    clientIp: string | undefined,
    what: string,
  ): Promise<void> {
    const over = await this.overMailLimit(kind, projectId, address, clientIp);
    if (over === 'address') throw this.tooManyCodes(`Too many ${what} e-mails for this address. Try again later.`);
    if (over === 'ip') throw this.tooManyCodes(`Too many ${what} e-mails. Try again later.`);
  }

  /** A trimmed address, or a 400 naming the field. */
  private requireAddress(email: unknown): string {
    const address = typeof email === 'string' ? email.trim() : '';
    if (!address) throw new BadRequestException('Field "email" is required');
    if (address.length > 320 || !address.includes('@')) {
      throw new BadRequestException('Field "email" must be an e-mail address');
    }
    return address;
  }

  /**
   * A new verification code for an address that signed up and has not confirmed it yet.
   * The answer is the same whether or not such an account exists; the limits count the address
   * asked for (and the caller's IP), not the account, so they do not reveal one either.
   * Issuing a new code leaves earlier ones valid until they expire.
   */
  async resendEmailVerification(projectId: string, email: unknown, clientIp?: string) {
    const address = typeof email === 'string' ? email.trim() : '';
    if (!address || address.length > 320 || !address.includes('@')) {
      throw new BadRequestException('email is required');
    }
    const project = await this.getProject(projectId);
    const answer = { message: 'If the address is waiting for verification, a new code has been sent' };

    await this.assertMailLimit('verify_resend', projectId, address, clientIp, 'verification');

    const user = await this.keycloak.findUserInRealm(project.keycloakRealm, address).catch(() => null);
    if (!user?.id || this.keycloak.isAnonymousUser(user) || user.emailVerified) return answer;
    await this.issueEmailVerification(project, user.id, user.email || address);
    return answer;
  }

  /* ───────── Forgot Password ───────── */
  async forgotPassword(projectId: string, rawEmail: unknown, clientIp?: string) {
    const email = this.requireAddress(rawEmail);
    const project = await this.getProject(projectId);
    // Counted before the lookup, so known and unknown addresses meet the same limit (#563).
    await this.assertMailLimit('reset_send', projectId, email, clientIp, 'password reset');
    const user = await this.keycloak.findUserInRealm(project.keycloakRealm, email);
    // An anonymous identity has no reachable address; answer as for an unknown one.
    if (!user || this.keycloak.isAnonymousUser(user)) {
      return { message: 'If an account exists, a reset code has been sent' };
    }

    const otp = await this.freshCode('reset_password', projectId);
    const tokenData = JSON.stringify({
      userId: user.id,
      realmName: project.keycloakRealm,
      projectId,
      emailHash: this.emailHash(email),
    });
    await this.redis.set(`reset_password:${projectId}:${otp}`, tokenData, 3600);

    this.sendEmail(projectId, email, project.name, 'reset', { otp })
      .catch((err) => this.logger.warn(`Reset email failed: ${err.message}`));

    return { message: 'If an account exists, a reset code has been sent' };
  }

  /* ───────── Reset Password ───────── */
  async resetPassword(projectId: string, otp: string, newPassword: string, email?: string, clientIp?: string) {
    const cfg = await this.authConfig.getOrCreate(projectId);
    if (newPassword.length < cfg.minPasswordLength) {
      throw new BadRequestException(`Password must be at least ${cfg.minPasswordLength} characters`);
    }

    const { key, data } = await this.takeCode('reset_password', projectId, otp, email, 'Invalid or expired reset code', clientIp);
    const { userId, realmName } = data;
    // Refused by the realm's password policy: the code stays valid for another try.
    await setRealmPassword(this.keycloak, realmName, userId, newPassword, (message) => new BadRequestException({ message, code: 'weak_password' }));
    await this.redis.del(key);
    // The code reached the mailbox, so the address is proven, and the password set before is replaced.
    const user = await this.keycloak.getRealmUserById(realmName, userId).catch(() => null);
    if (user?.email && !user.emailVerified && data.emailHash === this.emailHash(user.email)) {
      await this.keycloak
        .setEmailVerified(realmName, userId)
        .catch((err: any) => this.logger.warn(`Address of ${userId} not confirmed after a password reset: ${err?.message ?? err}`));
    }
    // The reset is done without a session: every session of the account ends.
    await this.endSessionsAfterCredentialChange(realmName, userId);

    return { message: 'Password reset successfully' };
  }

  /* ───────── Magic Link ───────── */
  async sendMagicLink(projectId: string, rawEmail: unknown, clientIp?: string) {
    const email = this.requireAddress(rawEmail);
    const project = await this.getProject(projectId);
    await this.assertMailLimit('magic_send', projectId, email, clientIp, 'sign-in link');
    const user = await this.keycloak.findUserInRealm(project.keycloakRealm, email);
    if (!user || this.keycloak.isAnonymousUser(user)) {
      return { message: 'If an account exists, a magic link has been sent' };
    }

    // The code is for typing into the app; the link carries a long random token instead
    // (#564), and no API key (#566): the token names the project on the server side.
    const otp = await this.freshCode('magic_link', projectId);
    const linkToken = randomBytes(32).toString('base64url');
    const linkHash = this.sha256(linkToken);
    const ttl = ProjectSdkAuthService.MAGIC_LINK_TTL_SECONDS;
    const tokenData = JSON.stringify({
      userId: user.id,
      email,
      realmName: project.keycloakRealm,
      projectId,
      emailHash: this.emailHash(email),
      linkHash,
    });
    await this.redis.set(`magic_link:${projectId}:${otp}`, tokenData, ttl);
    await this.redis.set(this.magicLinkTokenKey(linkHash), JSON.stringify({ projectId, otp }), ttl);

    const apiBase = this.getPublicApiBase();
    const magicLinkUrl = `${apiBase}/rest/v1/auth/magic-link/confirm?token=${linkToken}`;

    this.sendEmail(projectId, email, project.name, 'magic_link', {
      otp, magic_link_url: magicLinkUrl,
    }).catch((err) => this.logger.warn(`Magic link email failed: ${err.message}`));

    return { message: 'If an account exists, a magic link has been sent' };
  }

  static readonly MAGIC_LINK_TTL_SECONDS = 600;
  /** Unknown link tokens allowed per client IP and window on the key-less link route. */
  static readonly MAGIC_LINK_TOKEN_MISSES_PER_IP = 20;
  static readonly MAGIC_LINK_TOKEN_MISS_WINDOW_SECONDS = 900;

  private magicLinkTokenKey(linkHash: string): string {
    return `magic_link_token:${linkHash}`;
  }

  /**
   * The code typed into the app (POST magic-link/verify), or the bare code of a link mailed
   * before links carried a token (`legacyLink`, GET magic-link-callback).
   *
   * #564: the user's id and address go back only to a caller that sent the address with the
   * code (it already knows the address, and the pair proves the mailbox). A caller with the
   * bare code learns nothing about whose code it was. A code mailed with a token link is not
   * accepted on the bare-code link route: only its own link, or the code typed into the app.
   */
  async verifyMagicLink(
    projectId: string,
    otp: string,
    email?: string,
    opts: { clientIp?: string; legacyLink?: boolean } = {},
  ) {
    const invalid = 'Invalid or expired magic link';
    const bound = typeof email === 'string' && !!email.trim();
    const { key, data } = await this.takeCode('magic_link', projectId, otp, email, invalid, opts.clientIp);
    if (opts.legacyLink && data.linkHash) throw new BadRequestException(invalid);
    await this.redis.del(key);
    if (data.linkHash) await this.redis.del(this.magicLinkTokenKey(data.linkHash));

    const user = await this.completeMagicLink(data);
    return bound
      ? { message: 'Magic link verified', userId: data.userId, email: user.email, emailVerified: true }
      : { message: 'Magic link verified', emailVerified: true };
  }

  /**
   * The link from the mail: `token` alone, no API key. One use; the code it belongs to is
   * spent with it. The answer names no user (#564). Unknown tokens are counted per client IP.
   */
  async confirmMagicLinkToken(token: unknown, clientIp?: string): Promise<{ message: string; emailVerified: true }> {
    const invalid = () => new BadRequestException('This link is no longer valid. Request a new one.');
    const misses = this.fixedWindow(
      `magic_link_token_miss:${typeof clientIp === 'string' && clientIp.trim() ? clientIp.trim() : 'unknown'}`,
      ProjectSdkAuthService.MAGIC_LINK_TOKEN_MISS_WINDOW_SECONDS,
    );
    if (Number((await this.redis.get(misses.key)) ?? 0) >= ProjectSdkAuthService.MAGIC_LINK_TOKEN_MISSES_PER_IP) {
      throw this.tooManyCodes('Too many invalid sign-in links from this address. Try again later.', misses.resetIn);
    }
    const miss = async () => {
      await this.countFailure(misses.key, ProjectSdkAuthService.MAGIC_LINK_TOKEN_MISS_WINDOW_SECONDS);
      return invalid();
    };
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw await miss();

    const linkHash = this.sha256(token);
    const ref = await this.redis.getdel(this.magicLinkTokenKey(linkHash));
    if (!ref) throw await miss();
    const { projectId, otp } = JSON.parse(ref) as { projectId: string; otp: string };
    // A project deactivated since the mail went out serves no sign-in (as the API key would not).
    await this.getProject(projectId);
    const key = `magic_link:${projectId}:${otp}`;
    const raw = await this.redis.get(key);
    const data = raw ? (JSON.parse(raw) as { userId: string; realmName: string; linkHash?: string }) : null;
    // The code may since belong to another mail (codes are six digits); only this link's counts.
    if (!data || !this.sameHash(linkHash, data.linkHash)) throw invalid();
    await this.redis.del(key);
    await this.completeMagicLink(data);
    return { message: 'Magic link verified', emailVerified: true };
  }

  /** What a redeemed magic link does: the address is proven (SEC-1218-44 first). */
  private async completeMagicLink(data: { userId: string; realmName: string }) {
    const { userId, realmName } = data;
    const user = await this.keycloak.getRealmUserById(realmName, userId);
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND', 'User not found'));

    if (!user.emailVerified) {
      await this.dropUnprovenPassword(realmName, userId);
      await this.keycloak.setEmailVerified(realmName, userId);
    }
    return user;
  }

  /* ───────── Change Email ───────── */

  /** Wrong change-email codes allowed per user, and per new address, within an hour. */
  static readonly CHANGE_EMAIL_ATTEMPTS = 5;
  static readonly CHANGE_EMAIL_TTL_SECONDS = 3600;

  private switchedOff(env: string): boolean {
    return isSwitchedOff(this.config?.get?.<string>(env));
  }

  private sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private sameHash(a: string, b: unknown): boolean {
    if (typeof b !== 'string' || a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
  }

  private changeEmailPendingKey(projectId: string, userId: string) {
    return `change_email_pending:${projectId}:${userId}`;
  }
  private changeEmailLinkKey(projectId: string, linkHash: string) {
    return `change_email_link:${projectId}:${linkHash}`;
  }
  private changeEmailUserAttemptsKey(projectId: string, userId: string) {
    return `change_email_attempts:${projectId}:u:${userId}`;
  }
  private changeEmailAddressAttemptsKey(projectId: string, newEmail: string) {
    return `change_email_attempts:${projectId}:a:${this.emailHash(newEmail)}`;
  }

  /**
   * One pending change per user: the code and the link are bound to that user and that new
   * address, and a new request replaces the earlier one (its code and link stop working).
   */
  async requestChangeEmail(
    projectId: string,
    accessToken: string,
    newEmail: string,
    /** The guard-verified claims of `accessToken` (their `aal`), and a second factor if the caller sent one. */
    stepUp: { claims?: Record<string, unknown>; factor?: ChangeFactorInput } = {},
  ) {
    const wanted = typeof newEmail === 'string' ? newEmail.trim() : '';
    if (!wanted || wanted.length > 320 || !wanted.includes('@')) {
      throw new BadRequestException('Field "newEmail" is required');
    }
    const project = await this.getProject(projectId);
    const currentUser = await this.getUserFromToken(project, accessToken);
    await this.assertStepUpForEmailChange(projectId, currentUser.id, stepUp.claims, stepUp.factor);
    // Recorded so the confirmation knows this request passed the step-up; a change pending from
    // before it existed (no marker) must pass it at confirmation.
    const stepUpDone = !this.switchedOff(MFA_STEP_UP_FOR_CREDENTIAL_CHANGE_ENV);

    const existingNew = await this.keycloak.findUserInRealm(project.keycloakRealm, wanted);
    if (existingNew) throw new ConflictException('Email already in use');

    const otp = this.generateOtp();
    const linkToken = randomBytes(32).toString('base64url');
    const linkHash = this.sha256(linkToken);
    const ttl = ProjectSdkAuthService.CHANGE_EMAIL_TTL_SECONDS;

    const previous = await this.redis.get(this.changeEmailPendingKey(projectId, currentUser.id));
    if (previous) {
      const old = JSON.parse(previous) as { linkHash?: string };
      if (old.linkHash) await this.redis.del(this.changeEmailLinkKey(projectId, old.linkHash));
    }
    await this.redis.set(
      this.changeEmailPendingKey(projectId, currentUser.id),
      JSON.stringify({
        userId: currentUser.id,
        realmName: project.keycloakRealm,
        projectId,
        newEmail: wanted,
        codeHash: this.sha256(otp),
        linkHash,
        stepUp: stepUpDone,
      }),
      ttl,
    );
    await this.redis.set(this.changeEmailLinkKey(projectId, linkHash), JSON.stringify({ userId: currentUser.id }), ttl);
    // A fresh code gets fresh tries for this user; the count per new address stays.
    await this.redis.del(this.changeEmailUserAttemptsKey(projectId, currentUser.id));
    if (this.switchedOff(CHANGE_EMAIL_CODE_BINDING_ENV)) {
      // The earlier code-only form, read only while the binding is switched off.
      await this.redis.set(
        `change_email:${projectId}:${otp}`,
        JSON.stringify({ userId: currentUser.id, realmName: project.keycloakRealm, projectId, newEmail: wanted, stepUp: stepUpDone }),
        ttl,
      );
    }

    const apiBase = this.getPublicApiBase();
    const confirmUrl = `${apiBase}/rest/v1/auth/change-email-callback?token=${linkToken}&apikey=${project.anonKey}`;

    this.sendEmail(projectId, wanted, project.name, 'change_email', {
      otp, confirm_url: confirmUrl, new_email: wanted, email: currentUser.email,
    }).catch((err) => this.logger.warn(`Change email failed: ${err.message}`));

    return { message: 'Confirmation code sent to new email' };
  }

  /**
   * The code from the mail, sent by the same signed-in user who asked for the change. Five wrong
   * codes for the user (or for the new address) within an hour end the pending change.
   */
  async confirmChangeEmail(projectId: string, otp: unknown, claims?: Record<string, unknown>, factor?: ChangeFactorInput) {
    const userId = typeof claims?.sub === 'string' && claims.sub ? claims.sub : null;
    if (!userId) {
      if (this.switchedOff(CHANGE_EMAIL_CODE_BINDING_ENV)) return this.confirmChangeEmailLegacy(projectId, otp);
      throw new UnauthorizedException(
        "Send the signed-in user's access token as a Bearer token together with the code, or open the link from the email.",
      );
    }
    const code = String(otp ?? '').trim();
    const limit = ProjectSdkAuthService.CHANGE_EMAIL_ATTEMPTS;
    const pendingKey = this.changeEmailPendingKey(projectId, userId);
    const tooMany = async () => {
      await this.discardPendingChange(projectId, userId);
      return this.tooManyCodes('Too many wrong codes. Request a new email change.');
    };

    const userAttemptsKey = this.changeEmailUserAttemptsKey(projectId, userId);
    if ((await this.countAttempt(userAttemptsKey)) > limit) throw await tooMany();

    const raw = await this.redis.get(pendingKey);
    const pending = raw
      ? (JSON.parse(raw) as { userId: string; realmName: string; newEmail: string; codeHash?: string; linkHash?: string; stepUp?: boolean })
      : null;
    if (!pending || pending.userId !== userId) throw new BadRequestException('Invalid or expired confirmation code');

    const addressAttemptsKey = this.changeEmailAddressAttemptsKey(projectId, pending.newEmail);
    if ((await this.countAttempt(addressAttemptsKey)) > limit) throw await tooMany();

    if (!/^\d{6}$/.test(code) || !this.sameHash(this.sha256(code), pending.codeHash)) {
      throw new BadRequestException('Invalid or expired confirmation code');
    }
    // SEC-47: a change requested before the step-up existed passes it here.
    if (!pending.stepUp) await this.assertStepUpForEmailChange(projectId, userId, claims, factor);
    await this.discardPendingChange(projectId, userId, pending.linkHash);
    await this.redis.del(userAttemptsKey);
    await this.redis.del(addressAttemptsKey);

    const sid = claims ? sessionIdOf(claims) : null;
    return this.applyEmailChange(pending.realmName, userId, pending.newEmail, sid);
  }

  /**
   * The link from the mail: a long random token, bound to the user and the new address of the
   * latest request. The earlier link form (`otp=`) works only while the binding is switched off.
   */
  async confirmChangeEmailLink(projectId: string, token: unknown, legacyOtp?: unknown) {
    const invalid = () => new BadRequestException('This link is no longer valid. Request a new email change.');
    if (typeof token !== 'string' || token.length < 32 || token.length > 128) {
      if (legacyOtp !== undefined && this.switchedOff(CHANGE_EMAIL_CODE_BINDING_ENV)) {
        return this.confirmChangeEmailLegacy(projectId, legacyOtp);
      }
      throw invalid();
    }
    const linkHash = this.sha256(token);
    const ref = await this.redis.get(this.changeEmailLinkKey(projectId, linkHash));
    if (!ref) throw invalid();
    const { userId } = JSON.parse(ref) as { userId: string };
    const raw = await this.redis.get(this.changeEmailPendingKey(projectId, userId));
    const pending = raw
      ? (JSON.parse(raw) as { userId: string; realmName: string; newEmail: string; linkHash?: string; stepUp?: boolean })
      : null;
    if (!pending || !this.sameHash(linkHash, pending.linkHash)) {
      await this.redis.del(this.changeEmailLinkKey(projectId, linkHash));
      throw invalid();
    }
    // SEC-47: the link carries no session, so a change requested without the step-up is refused.
    if (!pending.stepUp && (await this.stepUpRequired(projectId, userId))) {
      await this.discardPendingChange(projectId, userId, linkHash);
      throw invalid();
    }
    await this.discardPendingChange(projectId, userId, linkHash);
    return this.applyEmailChange(pending.realmName, userId, pending.newEmail, null);
  }

  /** The code-only confirmation used before the binding (kill switch only). */
  private async confirmChangeEmailLegacy(projectId: string, otp: unknown) {
    const code = String(otp ?? '').trim();
    const key = `change_email:${projectId}:${code}`;
    const raw = /^\d{6}$/.test(code) ? await this.redis.get(key) : null;
    if (!raw) throw new BadRequestException('Invalid or expired confirmation code');
    const { userId, realmName, newEmail, stepUp } = JSON.parse(raw);
    await this.redis.del(key);
    await this.discardPendingChange(projectId, userId);
    if (!stepUp && (await this.stepUpRequired(projectId, userId))) {
      throw new BadRequestException('Invalid or expired confirmation code');
    }
    return this.applyEmailChange(realmName, userId, newEmail, null);
  }

  /**
   * Whether a change of this user's address needs the step-up: the switch is on and the user has
   * a verified MFA factor. A failed lookup counts as no factor, as on `PUT /auth/v1/user`.
   */
  private async stepUpRequired(projectId: string, userId: string): Promise<boolean> {
    if (this.switchedOff(MFA_STEP_UP_FOR_CREDENTIAL_CHANGE_ENV)) return false;
    const row = await this.mfa.getState(projectId, userId).catch(() => null);
    return !!row?.verifiedAt;
  }

  /**
   * SEC-47: a user with a verified MFA factor changes the address only from an aal2 session (the
   * guard-verified `aal` claim of the same user) or with a fresh second factor (an authenticator
   * code or a recovery code). The password alone opens an aal1 session, so it is not enough.
   */
  private async assertStepUpForEmailChange(
    projectId: string,
    userId: string,
    claims: Record<string, unknown> | undefined,
    factor: ChangeFactorInput | undefined,
  ): Promise<void> {
    if (!(await this.stepUpRequired(projectId, userId))) return;
    if (claims?.sub === userId && claims.aal === 'aal2') return;
    const code = typeof factor?.mfaCode === 'string' ? factor.mfaCode.trim() : '';
    const recoveryCode = typeof factor?.recoveryCode === 'string' ? factor.recoveryCode.trim() : '';
    if (code || recoveryCode) {
      await this.mfa.verifyFactor(projectId, userId, code ? { code } : { recoveryCode });
      return;
    }
    throw new ForbiddenException({
      message:
        'This account uses multi-factor authentication. Send the authenticator code as "mfaCode" (or a recovery code as "recoveryCode"), or use an aal2 session.',
      code: 'insufficient_aal',
    });
  }

  private async countAttempt(key: string): Promise<number> {
    const n = await this.redis.hit(key, ProjectSdkAuthService.CHANGE_EMAIL_TTL_SECONDS);
    return n;
  }

  private async discardPendingChange(projectId: string, userId: string, linkHash?: string): Promise<void> {
    let hash = linkHash;
    if (!hash) {
      const raw = await this.redis.get(this.changeEmailPendingKey(projectId, userId));
      hash = raw ? (JSON.parse(raw) as { linkHash?: string }).linkHash : undefined;
    }
    await this.redis.del(this.changeEmailPendingKey(projectId, userId));
    if (hash) await this.redis.del(this.changeEmailLinkKey(projectId, hash));
  }

  /**
   * Writes the confirmed address. It is checked again right before the write: another account
   * may have taken it since the request. The user's other sessions end (`keepSid` stays).
   */
  private async applyEmailChange(realmName: string, userId: string, newEmail: string, keepSid: string | null) {
    const holder = await this.keycloak.findUserInRealm(realmName, newEmail);
    if (holder && holder.id !== userId) throw new ConflictException('Email already in use');
    await this.keycloak.updateRealmUserEmail(realmName, userId, newEmail);
    await this.endSessionsAfterCredentialChange(realmName, userId, keepSid);
    return { message: 'Email changed successfully', newEmail };
  }

  /* ───────── Sessions after a credential change ───────── */

  /**
   * SEC-1218-43: once the password or the address changed, sessions opened before the change end.
   * `keepSid` is the session that made the change and stays; without one every session ends
   * (tokens issued up to the start of this second), so a session minted right after, by the
   * link that made the change, keeps working. Best-effort: the change itself is done.
   */
  async endSessionsAfterCredentialChange(realmName: string, userId: string, keepSid?: string | null): Promise<void> {
    if (this.switchedOff(SESSION_REVOKE_ON_CREDENTIAL_CHANGE_ENV)) return;
    await this.endUserSessions(realmName, userId, keepSid);
  }

  private async endUserSessions(realmName: string, userId: string, keepSid?: string | null): Promise<void> {
    try {
      if (keepSid) {
        const sessions = await this.keycloak.listUserSessions(realmName, userId);
        const ended: string[] = [];
        for (const s of sessions ?? []) {
          if (s?.id && s.id !== keepSid) {
            await this.keycloak.revokeUserSession(realmName, s.id).catch(() => undefined);
            ended.push(s.id);
          }
        }
        if (ended.length) await revokeSessions(this.redis.durable(), realmName, ended);
      } else {
        await this.keycloak.logoutAllUserSessions(realmName, userId);
        await revokeUser(this.redis.durable(), realmName, userId, Math.floor(Date.now() / 1000) * 1000 - 1);
      }
    } catch (err: any) {
      this.logger.warn(`Could not end the sessions of ${userId} in realm "${realmName}": ${err?.message ?? err}`);
    }
  }

  /**
   * SEC-1218-44: a magic link that is the first proof of an unconfirmed address. A password set
   * on the account before anyone proved the address was never shown to belong to its owner: it is
   * removed and the account's sessions end. An account without a password is untouched.
   */
  async dropUnprovenPassword(realmName: string, userId: string): Promise<void> {
    if (this.switchedOff(UNPROVEN_PASSWORD_DROP_ENV)) return;
    const creds = await this.keycloak.getUserCredentials(realmName, userId);
    const passwords = (creds ?? []).filter((c: { type?: string }) => c?.type === 'password');
    if (!passwords.length) return;
    for (const c of passwords) await this.keycloak.removeUserCredential(realmName, userId, c.id);
    await this.endUserSessions(realmName, userId);
    this.logger.log(`Removed a password set before the address was confirmed (user ${userId}, realm "${realmName}")`);
  }

  /* ───────── Reauthentication ───────── */
  async requestReauth(projectId: string, accessToken: string) {
    const project = await this.getProject(projectId);
    const currentUser = await this.getUserFromToken(project, accessToken);

    const otp = await this.freshCode('reauth', projectId);
    const tokenData = JSON.stringify({ userId: currentUser.id, realmName: project.keycloakRealm, projectId });
    await this.redis.set(`reauth:${projectId}:${otp}`, tokenData, 600);

    this.sendEmail(projectId, currentUser.email, project.name, 'reauth', { otp })
      .catch((err) => this.logger.warn(`Reauth email failed: ${err.message}`));

    return { message: 'Reauthentication code sent' };
  }

  /**
   * Confirm the caller's own reauthentication code. The code alone used to be enough: any
   * caller with the anon key got `verified: true` (and the user id) for whichever user's code
   * matched, with no limit on guesses. Now the user's access token is required, the code must
   * be one issued to that user (another user's code is neither confirmed nor used up), and
   * five wrong codes per user end the attempts for the code's lifetime.
   */
  async verifyReauth(projectId: string, accessToken: string, otp: string) {
    const project = await this.getProject(projectId);
    const currentUser = await this.getUserFromToken(project, accessToken);
    const attemptsKey = `reauth_attempts:${projectId}:${currentUser.id}`;
    const attempts = await this.redis.hit(attemptsKey, 600);
    if (attempts > ProjectSdkAuthService.CODE_ATTEMPTS_PER_ADDRESS) {
      throw this.tooManyCodes('Too many wrong codes. Request a new reauthentication code.', 600);
    }

    const code = String(otp ?? '').trim();
    const key = `reauth:${projectId}:${code}`;
    const raw = /^\d{6}$/.test(code) ? await this.redis.get(key) : null;
    const data = raw ? JSON.parse(raw) : null;
    if (!data || data.userId !== currentUser.id) {
      throw new BadRequestException('Invalid or expired reauthentication code');
    }
    await this.redis.del(key);
    await this.redis.del(attemptsKey);

    return { message: 'Reauthentication successful', userId: currentUser.id, verified: true };
  }

  /* ───────── Invite User ───────── */
  async inviteUser(projectId: string, email: string) {
    const project = await this.getProject(projectId);
    const existing = await this.keycloak.findUserInRealm(project.keycloakRealm, email);
    if (existing) throw new ConflictException(coded('PROJECT_USER_EXISTS', 'User already exists in this project'));

    const otp = await this.freshCode('invite_user', projectId);
    const tokenData = JSON.stringify({ email, realmName: project.keycloakRealm, projectId });
    await this.redis.set(`invite_user:${projectId}:${otp}`, tokenData, 86400 * 7);

    const apiBase = this.getPublicApiBase();
    const inviteUrl = `${apiBase}/rest/v1/auth/invite-callback?otp=${otp}&apikey=${project.anonKey}`;

    this.sendEmail(projectId, email, project.name, 'invite', { invite_url: inviteUrl })
      .catch((err) => this.logger.warn(`Invite email failed: ${err.message}`));

    return { message: `Invitation sent to ${email}` };
  }

  /* ───────── OAuth Provider Sign In ───────── */
  /** ProjectAuthConfig.redirectUrls — the app URLs this project registered. */
  private async allowedRedirectUrls(projectId: string): Promise<string[]> {
    const config = (await this.authConfig.getRaw(projectId)) as { redirectUrls?: unknown };
    return Array.isArray(config?.redirectUrls)
      ? config.redirectUrls.filter((url): url is string => typeof url === 'string')
      : [];
  }

  async getOAuthRedirectUrl(
    projectId: string,
    provider: string,
    redirectTo?: string,
    /**
     * `extras` ride in the state for the callback; `fallbackRedirect` sends an unregistered
     * `redirect_to` to the first registered URL instead of refusing (what the GoTrue facade
     * does, since supabase-js never shows that 400 to anyone). `prompt` and `appState` are the
     * caller's, already checked by parseOAuthPrompt / parseAppState.
     */
    opts: {
      extras?: OAuthStateExtras;
      fallbackRedirect?: boolean;
      prompt?: OAuthPrompt;
      appState?: string;
      /** Prefills the hosted login's username field (passkey registration). */
      loginHint?: string;
    } = {},
  ) {
    const project = await this.getProject(projectId);
    // `passkey` is not an identity provider: it opens the realm's own hosted login (no
    // kc_idp_hint), whose browser flow offers the passkey. Only when the owner turned it on.
    const isPasskey = provider === PASSKEY_SIGNIN;
    if (isPasskey) {
      const cfg = (await this.authConfig.getRaw(projectId)) as { passkeyEnabled?: boolean };
      if (cfg?.passkeyEnabled !== true) {
        throw new BadRequestException('Passkeys are off for this project. The project owner can turn them on in Auth settings.');
      }
    }
    if (!isPasskey) {
      const cfg = (await this.authConfig.getRaw(projectId)) as Record<string, unknown>;
      if (oauthProviderDisabled(provider, cfg)) {
        throw new BadRequestException({ message: OAUTH_PROVIDER_DISABLED_MESSAGE, code: 'provider_disabled' });
      }
    }
    // The only Keycloak URL in this service that a browser opens, so the only
    // one that must be the public hostname. The rest are server-to-server
    // token and userinfo calls and stay on the internal address. This returned
    // http://keycloak:8080, which resolves inside the Docker network and
    // nowhere else, so the address handed to the customer's app was
    // unreachable even once the redirect URI was registered.
    const keycloakUrl =
      this.config.get<string>('keycloak.publicUrl') || this.config.get<string>('keycloak.url');
    const apiBase = this.getPublicApiBase();
    const callbackUrl = `${apiBase}/rest/v1/auth/callback/${projectId}/${provider}`;
    const kcClientId = this.getRealmAnonClientId(project.keycloakRealm);

    // Keycloak refuses an authorization request whose redirect_uri matches
    // nothing, and the anon client is created without any — so this has to be
    // registered before the caller is sent there, not after. One wildcard
    // covers every provider for this project; see the method for why it is not
    // broader than that.
    await this.keycloak.ensureAnonClientRedirectUri(
      project.keycloakRealm,
      `${apiBase}/rest/v1/auth/callback/${projectId}/*`,
    );

    // Checked here, where the caller still holds the project's API key, so a
    // wrong URL is a clear 400 instead of a browser that comes back from the
    // provider with nowhere to land.
    const allowed = await this.allowedRedirectUrls(projectId);
    let resolvedRedirect = resolveOAuthRedirect(redirectTo, allowed);
    if (!resolvedRedirect && opts.fallbackRedirect) {
      this.logger.warn(
        `OAuth redirect_to is not registered on project ${projectId}; sending the browser to the first registered URL instead: ${String(redirectTo).slice(0, 200)}`,
      );
      resolvedRedirect = resolveOAuthRedirect(allowed[0], allowed) ?? '/';
    }
    if (!resolvedRedirect) {
      throw new BadRequestException(
        `redirect_to is not a registered redirect URL for this project (allowed: ${describeAllowedRedirects(allowed)})`,
      );
    }

    const stateData = JSON.stringify({
      redirectTo: resolvedRedirect,
      ...(opts.appState ? { appState: opts.appState } : {}),
      ...(opts.extras ?? {}),
    });
    const state = Buffer.from(stateData).toString('base64url');

    const authUrl = `${keycloakUrl}/realms/${project.keycloakRealm}/protocol/openid-connect/auth`;
    const params = new URLSearchParams({
      client_id: kcClientId,
      response_type: 'code',
      scope: 'openid email profile',
      redirect_uri: callbackUrl,
      state,
    });
    if (!isPasskey) params.set('kc_idp_hint', provider);
    const loginHint = typeof opts.loginHint === 'string' ? opts.loginHint.trim() : '';
    if (loginHint && loginHint.length <= 320) params.set('login_hint', loginHint);
    // Keycloak applies `prompt` itself (login: sign in again; none: no page at all, an error
    // back when there is no session) and forwards it to the provider, whose config no longer
    // fixes one. Without the caller's value, the default the provider config used to force.
    const prompt = opts.prompt ?? DEFAULT_PROVIDER_PROMPT[provider];
    if (prompt) params.set('prompt', prompt);

    return { url: `${authUrl}?${params.toString()}`, provider };
  }

  /**
   * The OAuth state that came back through the browser, read defensively: anyone can call the
   * callback URL, so a malformed value is a 400, and the redirect inside it is measured against
   * the project's allowlist again (a value no longer registered falls back to the API host).
   */
  private async readOAuthState(
    projectId: string,
    state: string | undefined,
  ): Promise<{ redirectTo: string; appState?: string; extras: OAuthStateExtras }> {
    let requestedRedirect = '/';
    let appState: string | undefined;
    const extras: OAuthStateExtras = {};
    try {
      const parsed = JSON.parse(Buffer.from(state ?? '', 'base64url').toString());
      if (parsed && typeof parsed.redirectTo === 'string') requestedRedirect = parsed.redirectTo;
      if (isValidAppState(parsed?.appState)) appState = parsed.appState;
      if (parsed?.gotrue === true) extras.gotrue = true;
      if (typeof parsed?.codeChallenge === 'string' && parsed.codeChallenge) {
        extras.codeChallenge = parsed.codeChallenge;
        extras.codeChallengeMethod = parsed.codeChallengeMethod === 'plain' ? 'plain' : 's256';
      }
    } catch {
      throw new BadRequestException('Invalid OAuth state');
    }

    // Signing the state would not help: it travelled through the browser, so
    // the allowlist is what decides.
    const redirectTo =
      resolveOAuthRedirect(requestedRedirect, await this.allowedRedirectUrls(projectId)) ?? '/';
    if (redirectTo !== requestedRedirect) {
      this.logger.warn(
        `OAuth state asked for an unregistered redirect on project ${projectId}: ${requestedRedirect.slice(0, 200)}`,
      );
    }
    return { redirectTo, appState, extras };
  }

  /**
   * Keycloak came back with `?error=` instead of a code (the user cancelled, `prompt=none`
   * without a session, the provider refused). The browser goes back to the app with our code
   * for it — never to a Keycloak page and never with the upstream free text.
   */
  async handleOAuthError(projectId: string, state: string | undefined, rawError: unknown): Promise<OAuthCallbackResult> {
    await this.getProject(projectId);
    const { redirectTo, appState, extras } = await this.readOAuthState(projectId, state);
    const error = mapOAuthError(rawError);
    this.logger.warn(`OAuth sign-in on project ${projectId} came back with ${String(rawError).slice(0, 80)} (${error})`);
    return { ok: false, error, redirectTo, appState, ...extras };
  }

  async handleOAuthCallback(
    projectId: string,
    provider: string,
    code: string,
    state: string,
  ): Promise<OAuthCallbackResult> {
    const project = await this.getProject(projectId);
    const { redirectTo, appState, extras } = await this.readOAuthState(projectId, state);

    const keycloakUrl = this.config.get<string>('keycloak.url');
    const apiBase = this.getPublicApiBase();
    const callbackUrl = `${apiBase}/rest/v1/auth/callback/${projectId}/${provider}`;
    const tokenUrl = `${keycloakUrl}/realms/${project.keycloakRealm}/protocol/openid-connect/token`;
    const kcClientId = this.getRealmAnonClientId(project.keycloakRealm);

    if (typeof code !== 'string' || !code) {
      return { ok: false, error: 'oauth_failed', redirectTo, appState, ...extras };
    }

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: kcClientId,
      code,
      redirect_uri: callbackUrl,
    });

    let data: any;
    try {
      ({ data } = await firstValueFrom(
        this.http.post(tokenUrl, params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      ));
    } catch (err: any) {
      // Back to the app with a code, not a 500 page on the API host.
      this.logger.error(`OAuth callback failed: ${err.message}`);
      return { ok: false, error: 'oauth_failed', redirectTo, appState, ...extras };
    }

    let tokens = {
      accessToken: data.access_token as string,
      refreshToken: data.refresh_token as string,
      expiresIn: data.expires_in as number,
      tokenType: data.token_type as string,
      idToken: typeof data.id_token === 'string' ? (data.id_token as string) : undefined,
    };
    const claims = this.decodeJwtPayload(tokens.accessToken) ?? {};

    // Google and GitHub always hand over an address. Without one the account cannot be used
    // by the app, and the alternative is a Keycloak form: end the session, say so instead.
    if ((VERIFIED_EMAIL_PROVIDERS as readonly string[]).includes(provider)) {
      const email = typeof claims.email === 'string' ? claims.email.trim() : '';
      if (!email) {
        await this.revokeRefreshToken(project.keycloakRealm, kcClientId, tokens.refreshToken);
        return { ok: false, error: 'missing_profile', redirectTo, appState, ...extras };
      }
      const settled = await this.settleProviderAddress(project.keycloakRealm, provider, claims);
      if (settled === 'refused') {
        await this.revokeRefreshToken(project.keycloakRealm, kcClientId, tokens.refreshToken).catch(() => undefined);
        return { ok: false, error: 'email_not_confirmed', redirectTo, appState, ...extras };
      }
      if (settled === 'verified') {
        // Once, so the token the app receives already says email_verified: true.
        const refreshed = await this.refreshInRealm(project.keycloakRealm, kcClientId, tokens.refreshToken).catch(() => null);
        if (refreshed) tokens = { ...tokens, ...refreshed, idToken: refreshed.idToken ?? tokens.idToken };
      }
    }

    this.mau?.recordFromAccessToken(project.keycloakRealm, tokens.accessToken);
    this.signedIn(project.keycloakRealm, tokens.accessToken);
    // A first social sign-in creates the user inside Keycloak, out of the platform's sight:
    // the auth.users copy (#328, when the project turned it on) hears about it here.
    if (typeof claims.sub === 'string') this.keycloak.realmUserChanged?.(project.keycloakRealm, claims.sub, 'upsert');

    // #561: a user with a verified factor gets no session from a social or passkey sign-in
    // either. The tokens are parked under the same challenge the password sign-in uses and the
    // browser goes back to the app with `error=mfa_required` and the challenge id; POST
    // /mfa/challenge with a code releases them. The GoTrue facade keeps GoTrue's model (an aal1
    // session, step-up through /factors), as its password sign-in does.
    if (!extras.gotrue) {
      let mfa: MfaChallengeResponse | null;
      try {
        mfa = await this.mfaGateForOAuth(projectId, project.keycloakRealm, tokens);
      } catch (err: any) {
        // Unknown is not "no factor": end the session and refuse rather than let it through.
        this.logger.error(`OAuth sign-in on project ${projectId}: MFA state unreadable, sign-in refused: ${err?.message ?? err}`);
        await this.revokeRefreshToken(project.keycloakRealm, kcClientId, tokens.refreshToken).catch(() => undefined);
        return { ok: false, error: 'oauth_failed', redirectTo, appState, ...extras };
      }
      if (mfa) return { ok: false, error: 'mfa_required', mfa, redirectTo, appState, ...extras };
    }
    return { ok: true, ...tokens, redirectTo, appState, ...extras };
  }

  /**
   * The second step a social or passkey sign-in owes, as for the password sign-in: a 'verify'
   * challenge for a user with a verified factor, an 'enroll' one when the project enforces
   * enrollment and an administrator asked this user to enroll, otherwise null (tokens go out).
   * Throws when the user or their MFA state cannot be determined; the caller refuses then.
   */
  private async mfaGateForOAuth(
    projectId: string,
    realm: string,
    tokens: MfaTokens,
  ): Promise<MfaChallengeResponse | null> {
    const claims = this.decodeJwtPayload(tokens.accessToken) ?? {};
    const email = typeof claims.email === 'string' ? claims.email.trim() : '';
    let userId = typeof claims.sub === 'string' && claims.sub ? claims.sub : '';
    if (!userId && email) userId = (await this.keycloak.findUserInRealm(realm, email))?.id ?? '';
    if (!userId) throw new Error('the token names no user');

    const state = await this.mfa.getState(projectId, userId);
    const extra = { emailVerified: claims.email_verified === true, account: email || userId };
    if (state?.verifiedAt) {
      return this.mfa.createChallenge(projectId, realm, userId, tokens, 'verify', extra);
    }
    if (state?.enrollmentRequiredAt) {
      const cfg = await this.authConfig.getOrCreate(projectId);
      if (cfg.mfaEnforceEnrollment) return this.mfa.createChallenge(projectId, realm, userId, tokens, 'enroll', extra);
    }
    return null;
  }

  /**
   * After a Google or GitHub sign-in whose account says `email_verified: false`.
   *
   * Such a provider trusts the address and auto-links (identityProviderLinkPolicy), and Keycloak
   * marks a user it creates from it verified at once. So an unconfirmed account linked to it is
   * one that existed before the link: Keycloak matched it by address and linked it without
   * asking (it cannot look at the existing account's emailVerified itself).
   *
   * SEC-1218-8: if that account has any other way in, a password or passkey or another
   * provider's link, somebody may have registered the address before its owner did (account
   * pre-hijacking): the owner's Google sign-in would land in, and confirm, an account a stranger
   * can open. The link just made is removed, the account's sessions are ended and the sign-in is
   * refused ('refused'); the owner confirms the address (or resets the password) and signs in
   * with the provider again. SOCIAL_AUTO_LINK_UNVERIFIED=allow restores the earlier behaviour
   * (mark verified) for an emergency; the default is to refuse.
   *
   * An account with no other way in is the provider's own (only its holder can open it): the
   * address is marked verified as before ('verified') — for Google, whose linked username is the
   * address, only while it is still the one Google gave.
   */
  private async settleProviderAddress(
    realm: string,
    provider: string,
    claims: Record<string, unknown>,
  ): Promise<'unchanged' | 'verified' | 'refused'> {
    if (claims.email_verified === true) return 'unchanged';
    const sub = typeof claims.sub === 'string' ? claims.sub : '';
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    if (!sub || !email) return 'unchanged';
    let links: Array<{ identityProvider: string; userName?: string }>;
    try {
      if (!(await this.keycloak.identityProviderTrustsEmail(realm, provider))) return 'unchanged';
      links = await this.keycloak.listUserFederatedIdentityLinks(realm, sub);
    } catch (err: any) {
      // An unconfirmed account signing in through Google/GitHub is the rare case this exists for;
      // when it cannot be checked, the sign-in is refused (nothing is changed) rather than let in.
      this.logger.warn(`Could not check the ${provider} link of ${sub}: ${err?.message ?? err}`);
      return 'refused';
    }
    const link = links.find((l) => l.identityProvider === provider);
    if (!link) return 'unchanged';

    const allowLegacy = String(this.config.get<string>('SOCIAL_AUTO_LINK_UNVERIFIED') ?? '').trim().toLowerCase() === 'allow';
    if (!allowLegacy) {
      let otherWayIn: boolean;
      try {
        const credentials = await this.keycloak.getUserCredentials(realm, sub);
        otherWayIn =
          credentials.some((c) => c.type !== 'otp') || links.some((l) => l.identityProvider !== provider);
      } catch (err: any) {
        // Unknown is treated as "there may be": refusing costs the owner one confirmation.
        this.logger.warn(`Could not read the sign-in methods of ${sub}: ${err?.message ?? err}`);
        otherWayIn = true;
      }
      if (otherWayIn) {
        this.logger.warn(
          `SEC-1218-8: ${provider} sign-in refused for ${sub} in realm "${realm}": linked to an existing account whose address is not confirmed`,
        );
        await this.keycloak
          .removeUserFederatedIdentity(realm, sub, provider)
          .catch((err: any) => this.logger.error(`Could not remove the ${provider} link of ${sub}: ${err?.message ?? err}`));
        await this.keycloak
          .logoutAllUserSessions(realm, sub)
          .catch((err: any) => this.logger.warn(`Could not end the sessions of ${sub}: ${err?.message ?? err}`));
        return 'refused';
      }
    }

    if (provider === 'google' && link.userName && link.userName.trim().toLowerCase() !== email) return 'unchanged';
    try {
      await this.keycloak.setEmailVerified(realm, sub);
      return 'verified';
    } catch (err: any) {
      this.logger.warn(`Could not mark the ${provider} address verified for ${sub}: ${err?.message ?? err}`);
      return 'unchanged';
    }
  }

  /* ───────── Browser sign-out ───────── */

  /** Where Keycloak sends the browser after a sign-out; registered on the anon client. */
  private logoutCallbackUrl(projectId: string): string {
    return `${this.getPublicApiBase()}/rest/v1/auth/logout-callback/${projectId}`;
  }

  /**
   * A URL that ends the browser's Keycloak session and lands on the app.
   *
   * `redirectTo` must be one of the project's registered redirect URLs (the same allowlist as
   * the OAuth return), and is checked again when the browser comes back, so the URL cannot be
   * turned into an open redirect. Keycloak only skips its "Do you want to log out?" page when
   * it gets `id_token_hint`, so pass the `id_token` the OAuth callback delivered.
   */
  async getLogoutUrl(
    projectId: string,
    input: { redirectTo?: unknown; idToken?: unknown; appState?: string },
  ): Promise<{ url: string; confirmationSkipped: boolean }> {
    const project = await this.getProject(projectId);
    const requested = typeof input.redirectTo === 'string' ? input.redirectTo.trim() : '';
    if (!requested) throw new BadRequestException('redirectTo is required');
    const allowed = await this.allowedRedirectUrls(projectId);
    const redirectTo = resolveOAuthRedirect(requested, allowed);
    if (!redirectTo) {
      throw new BadRequestException(
        `redirectTo is not a registered redirect URL for this project (allowed: ${describeAllowedRedirects(allowed)})`,
      );
    }

    const kcClientId = this.getRealmAnonClientId(project.keycloakRealm);
    let idToken: string | undefined;
    if (input.idToken !== undefined && input.idToken !== null && input.idToken !== '') {
      const raw = typeof input.idToken === 'string' ? input.idToken.trim() : '';
      const payload = raw.length <= 16384 && raw.split('.').length === 3 ? this.decodeJwtPayload(raw) : null;
      const iss = typeof payload?.iss === 'string' ? payload.iss : '';
      const aud = payload?.aud;
      const forClient =
        payload?.azp === kcClientId || aud === kcClientId || (Array.isArray(aud) && aud.includes(kcClientId));
      if (!payload || !iss.endsWith(`/realms/${project.keycloakRealm}`) || !forClient) {
        throw new BadRequestException('idToken was not issued by this project');
      }
      idToken = raw;
    }

    const callback = this.logoutCallbackUrl(projectId);
    await this.keycloak.ensureAnonClientPostLogoutRedirectUri(project.keycloakRealm, callback);

    const state = Buffer.from(
      JSON.stringify({ redirectTo, ...(input.appState ? { appState: input.appState } : {}) }),
    ).toString('base64url');
    const keycloakUrl =
      this.config.get<string>('keycloak.publicUrl') || this.config.get<string>('keycloak.url');
    const params = new URLSearchParams({
      client_id: kcClientId,
      post_logout_redirect_uri: callback,
      state,
    });
    if (idToken) params.set('id_token_hint', idToken);
    return {
      url: `${keycloakUrl}/realms/${project.keycloakRealm}/protocol/openid-connect/logout?${params.toString()}`,
      confirmationSkipped: !!idToken,
    };
  }

  /** After Keycloak ended the session: back to the app, allowlist checked again. */
  async handleLogoutCallback(projectId: string, state: string | undefined): Promise<string> {
    await this.getProject(projectId);
    let redirectTo = '/';
    let appState: string | undefined;
    try {
      const read = await this.readOAuthState(projectId, state);
      redirectTo = read.redirectTo;
      appState = read.appState;
    } catch {
      redirectTo = '/';
    }
    return withFragmentParams(redirectTo, { signed_out: 'true', ...(appState ? { state: appState } : {}) });
  }

  /* ───────── Refresh & Me ───────── */
  /** `clientId` names the client the token was issued to (an aal2 session refreshes on its own client). */
  async refresh(projectId: string, refreshToken: string, clientId?: string) {
    const project = await this.getProject(projectId);
    const kcClientId = clientId || this.getRealmAnonClientId(project.keycloakRealm);
    const tokens = await this.refreshInRealm(project.keycloakRealm, kcClientId, refreshToken);
    // #580: a session opened before the project required verification (or before sign-in
    // refused unconfirmed addresses) does not live on through refreshes. Keycloak writes the
    // account's current state into the refreshed token, so a confirmed address passes here.
    if (claimsCarryUnverifiedEmail(this.decodeJwtPayload(tokens.accessToken))) {
      const cfg = await this.authConfig.getOrCreate(projectId);
      if (cfg.requireEmailVerify !== false && this.holdsUnconfirmedSessions(projectId, 'refresh')) {
        await this.revokeRefreshToken(project.keycloakRealm, kcClientId, tokens.refreshToken);
        throw this.emailNotConfirmed(HttpStatus.UNAUTHORIZED);
      }
    }
    return tokens;
  }

  /**
   * #580: whether a project that requires email verification refuses a session to an unconfirmed
   * address. Rollout in two steps: until `SDK_EMAIL_VERIFY_ENFORCE=on` is set, a session is
   * admitted and logged (so the number of affected sign-ins can be read from the logs before
   * anyone is locked out). `EMAIL_VERIFIED_TOKEN_CHECK=log` (the API-key guard's switch) also
   * admits and logs.
   */
  private holdsUnconfirmedSessions(projectId: string, where: string): boolean {
    const enforce = String(this.config?.get?.<string>(SDK_EMAIL_VERIFY_ENFORCE_ENV) ?? '').trim().toLowerCase() === 'on';
    if (!enforce || emailVerifiedTokenCheckMode(this.config?.get?.<string>(EMAIL_VERIFIED_TOKEN_CHECK_ENV)) === 'log') {
      this.logger.warn(
        `UNCONFIRMED EMAIL SESSION: project ${projectId} issued a session to an unconfirmed address on ${where} — allowed because ${SDK_EMAIL_VERIFY_ENFORCE_ENV} is not "on" (or ${EMAIL_VERIFIED_TOKEN_CHECK_ENV}=log)`,
      );
      return false;
    }
    return true;
  }

  private emailNotConfirmed(status: HttpStatus.FORBIDDEN | HttpStatus.UNAUTHORIZED): HttpException {
    return new HttpException(
      {
        statusCode: status,
        code: 'email_not_confirmed',
        message: 'Email not confirmed. Enter the code from the verification email (verify-email), then sign in again.',
      },
      status,
    );
  }

  /**
   * The profile behind the token, plus how the account signs in: `providers` are the social
   * providers linked to it, `provider` the first of them, else `password` (`anonymous` for an
   * anonymous user). Best-effort: when the link lookup fails the profile still answers.
   */
  async me(projectId: string, accessToken: string) {
    const project = await this.getProject(projectId);
    const user = await this.getUserFromToken(project, accessToken);
    let providers: string[] = [];
    if (user.id) {
      providers = await this.keycloak
        .listUserFederatedIdentities(project.keycloakRealm, user.id)
        .catch(() => []);
    }
    const provider = providers[0] ?? (user.isAnonymous ? 'anonymous' : 'password');
    return { ...user, provider, providers };
  }

  /* ═══════════════════ Private Helpers ═══════════════════ */

  /** The user behind a token according to the realm's userinfo — a 401 once the session is gone. */
  async getUserFromToken(
    project: { keycloakRealm: string },
    accessToken: string,
  ) {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const userinfoUrl = `${keycloakUrl}/realms/${project.keycloakRealm}/protocol/openid-connect/userinfo`;

    try {
      const { data } = await firstValueFrom(
        this.http.get(userinfoUrl, { headers: { Authorization: `Bearer ${accessToken}` } }),
      );
      return {
        id: data.sub,
        email: data.email,
        emailVerified: data.email_verified,
        username: data.preferred_username,
        firstName: data.given_name,
        lastName: data.family_name,
        isAnonymous: data.is_anonymous === true || data.is_anonymous === 'true',
      };
    } catch (err) {
      // No answer (or a 5xx) from Keycloak is not a verdict on the token: 503, never a 401 and never a user.
      rethrowIfKeycloakDown(err);
      throw new UnauthorizedException(coded('ACCESS_TOKEN_INVALID', 'Invalid or expired access token'));
    }
  }

  /**
   * Build token-request headers, forwarding the real end-user IP so Keycloak
   * records it on the session (it trusts X-Forwarded-For via KC_PROXY_HEADERS).
   * Without this, sessions show the platform-api container IP, since the SDK
   * auth is proxied server-side.
   */
  private tokenHeaders(clientIp?: string): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (clientIp) {
      headers['X-Forwarded-For'] = clientIp;
      headers['X-Real-IP'] = clientIp;
    }
    return headers;
  }

  /**
   * The password grant against a realm's anon client. `opts.totp` is passed on
   * for accounts with a Keycloak-side authenticator; `opts.projectId` lets the
   * self-heal below record an administrator's MFA request before clearing it.
   * Public so the anonymous sign-in can mint tokens the same way.
   */
  async authenticateInRealm(
    realmName: string,
    clientId: string,
    email: string,
    password: string,
    retried = false,
    clientIp?: string,
    opts: { projectId?: string; totp?: string; gotrueClaims?: boolean } = {},
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; tokenType: string }> {
    // Bounded as a whole (nested calls keep the tightest deadline).
    return withKeycloakDeadline(() =>
      this.authenticateInRealmWithinDeadline(realmName, clientId, email, password, retried, clientIp, opts),
    );
  }

  private async authenticateInRealmWithinDeadline(
    realmName: string,
    clientId: string,
    email: string,
    password: string,
    retried: boolean,
    clientIp: string | undefined,
    opts: { projectId?: string; totp?: string; gotrueClaims?: boolean },
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; tokenType: string }> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const tokenUrl = `${keycloakUrl}/realms/${realmName}/protocol/openid-connect/token`;

    // Before the grant, so the very first token already carries auth_time. Best-effort (the
    // mapper is cached once set): skipped while the realm's admin circuit is not closed.
    await optionalKeycloakLookup(
      'admin',
      realmName,
      () => this.keycloak.ensureRealmClientAuthTimeMapper(realmName, clientId),
      undefined,
    );
    // Likewise the GoTrue claims (role, aal, app_metadata…), but only for the Supabase-compatible
    // sign-in (`opts.gotrueClaims`, a project with the switch on): every other sign-in leaves the
    // realm and its tokens as they were. Best-effort: a failure costs the claims, never the sign-in.
    if (opts.gotrueClaims) {
      try {
        await optionalKeycloakLookup(
          'admin',
          realmName,
          () => this.keycloak.ensureRealmClientGoTrueMappers(realmName, clientId),
          undefined,
        );
      } catch (err: any) {
        this.logger.warn(
          `Could not ensure GoTrue claim mappers for "${clientId}" in "${realmName}": ${err?.message ?? err}`,
        );
      }
    }

    const params = new URLSearchParams({
      grant_type: 'password', client_id: clientId, username: email, password,
      scope: 'openid email profile',
    });
    if (opts.totp) params.set('totp', opts.totp);

    try {
      const { data } = await firstValueFrom(
        this.http.post(tokenUrl, params.toString(), {
          headers: this.tokenHeaders(clientIp),
        }),
      );
      this.mau?.recordFromAccessToken(realmName, data?.access_token);
      this.signedIn(realmName, data?.access_token);
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
        tokenType: data.token_type,
      };
    } catch (err: any) {
      // Keycloak did not answer or answered 5xx: a 503, not "invalid credentials", and no self-heal attempts.
      rethrowIfKeycloakDown(err);
      const kcError: string = err?.response?.data?.error ?? '';
      const kcDesc: string = err?.response?.data?.error_description ?? '';

      // Legacy realm whose anon client lacks direct access grants — enable it
      // once and retry, so SDK email/password signin self-heals instead of
      // failing forever.
      if (
        !retried &&
        (kcError === 'unauthorized_client' || /direct access grants/i.test(kcDesc))
      ) {
        const fixed = await this.keycloak.ensureRealmClientDirectGrant(realmName, clientId);
        if (fixed) {
          return this.authenticateInRealm(realmName, clientId, email, password, true, clientIp, opts);
        }
        throw new UnauthorizedException(
          'Auth is misconfigured for this project (direct access grants). Please retry shortly.',
        );
      }

      // The grant sends the email in the username field. Keycloak's password
      // grant resolves the literal username, so a user whose KC username drifted
      // from their email (e.g. an email change) fails here even with the right
      // password. Resolve the real username by email and retry once.
      type RealmUserLite = {
        id?: string;
        username?: string;
        emailVerified?: boolean;
        requiredActions?: string[];
        firstName?: string;
        lastName?: string;
      };
      let user: RealmUserLite | null = null;
      if (kcError === 'invalid_grant' && !retried) {
        user = (await this.keycloak
          .findUserInRealm(realmName, email)
          .catch(() => null)) as RealmUserLite | null;
        if (user?.id) {
          // A fully-set-up account can still fail the grant ("Account is not fully
          // set up") when realm-default required actions or — on Keycloak 24 —
          // missing firstName/lastName (User Profile) got left at creation. Heal
          // those and retry with the SAME password (a wrong password still 401s).
          //
          // Only when Keycloak says that is the reason. A wrong password is also
          // invalid_grant, and healing on it let anyone who typed any password
          // change the account. The email's verified flag is never healed: an
          // unverified address is not a login blocker (the token just says
          // email_verified: false), it is a fact consumers rely on.
          const blocked =
            /not fully set up/i.test(kcDesc) &&
            ((user.requiredActions?.length ?? 0) > 0 ||
              !user.firstName?.trim() ||
              !user.lastName?.trim());
          if (blocked) {
            // Clearing the required actions also drops CONFIGURE_TOTP, which is
            // how an administrator asks for MFA enrollment. Keep that request
            // on our side first, so it survives the heal, shows up in the
            // sign-in response, and is enforced when the project opts in.
            if (opts.projectId && user.requiredActions?.includes('CONFIGURE_TOTP')) {
              await this.mfa
                .setEnrollmentRequired(opts.projectId, user.id, true)
                .catch((e: any) =>
                  this.logger.warn(`Could not record the MFA enrollment request: ${e?.message ?? e}`),
                );
            }
            await this.keycloak
              .clearRealmUserLoginBlockers(realmName, user.id)
              .catch(() => {});
          }
          // Also handle a username that drifted from the email.
          const realUsername =
            user.username && user.username.toLowerCase() !== email.toLowerCase()
              ? user.username
              : email;
          if (blocked || realUsername !== email) {
            try {
              const retry = await firstValueFrom(
                this.http.post(
                  tokenUrl,
                  new URLSearchParams({
                    grant_type: 'password', client_id: clientId, username: realUsername, password,
                    scope: 'openid email profile',
                    ...(opts.totp ? { totp: opts.totp } : {}),
                  }).toString(),
                  { headers: this.tokenHeaders(clientIp) },
                ),
              );
              const d = retry.data;
              this.mau?.recordFromAccessToken(realmName, d?.access_token);
              this.signedIn(realmName, d?.access_token);
              return {
                accessToken: d.access_token,
                refreshToken: d.refresh_token,
                expiresIn: d.expires_in,
                tokenType: d.token_type,
              };
            } catch (retryErr) {
              rethrowIfKeycloakDown(retryErr);
              /* fall through to invalid-credentials below */
            }
          }
        }
      }

      // An authenticator enrolled through the hosted login lives in Keycloak,
      // and makes the direct grant demand a `totp` parameter; its absence looks
      // exactly like a wrong password. Say what is actually missing so the app
      // can ask for the code and send it with the next sign-in.
      if (kcError === 'invalid_grant' && !opts.totp && user?.id) {
        const hasOtp = await this.keycloak
          .userHasOtpCredential(realmName, user.id)
          .catch(() => false);
        if (hasOtp) {
          throw new UnauthorizedException({
            message:
              'This account uses an authenticator app. Send its current code as `totp` together with the email and password.',
            code: 'totp_required',
          });
        }
      }

      // Genuine bad email/password — the common case. Anything else surfaces
      // its real reason instead of a blanket "Invalid credentials".
      if (kcError === 'invalid_grant') {
        throw new UnauthorizedException('Invalid email or password');
      }
      throw new UnauthorizedException(kcDesc || 'Authentication failed');
    }
  }

  private async refreshInRealm(
    realmName: string,
    clientId: string,
    refreshToken: string,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; idToken?: string }> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const tokenUrl = `${keycloakUrl}/realms/${realmName}/protocol/openid-connect/token`;

    const params = new URLSearchParams({
      grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken,
    });

    const call = async () => {
      const { data } = await firstValueFrom(
        this.http.post(tokenUrl, params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
      this.mau?.recordFromAccessToken(realmName, data?.access_token);
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
        ...(typeof data.id_token === 'string' ? { idToken: data.id_token as string } : {}),
      };
    };

    try {
      // Single-use refresh tokens: concurrent refreshes of one token share one Keycloak call, and
      // a replay after it ends the session (#445, #543, see refresh-reuse.ts).
      return await refreshWithReuseDetection(realmName, refreshToken, call, {
        store: this.reuseStore(),
        endSession: (sid) => this.endReusedSession(realmName, sid),
        revokeOnReuse: !this.switchedOff(REFRESH_REUSE_REVOKE_ENV),
        warn: (msg) => this.logger.warn(msg),
      });
    } catch (err) {
      // A concurrent refresh of this token is still running: transient, never a sign-out.
      if (err instanceof RefreshInFlightError) {
        throw new HttpException(
          { message: 'A refresh of this token is already in progress. Retry in a moment.', code: 'refresh_in_progress' },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      // A 5xx is not a verdict on the refresh token either: never end the session on it.
      rethrowIfKeycloakDown(err);
      throw new UnauthorizedException(coded('REFRESH_TOKEN_INVALID', 'Invalid or expired refresh token'));
    }
  }

  /**
   * Ends a session whose refresh token was reused. The revocation record is written first, so a
   * failing Keycloak delete still leaves the session's access tokens refused; a failing record
   * write still ends the Keycloak session, and either error reaches the caller as before.
   */
  private async endReusedSession(realmName: string, sid: string): Promise<void> {
    let recordError: unknown = null;
    try {
      await revokeSessions(this.redis.durable(), realmName, [sid]);
    } catch (e) {
      recordError = e;
    }
    await this.keycloak.revokeUserSession(realmName, sid);
    if (recordError) throw recordError;
  }

  /** The cache Redis for refresh-token rotation records, or null when there is none (tests). */
  private reuseStore(): ReuseStore | null {
    try {
      return (this.redis?.getClient?.() as unknown as ReuseStore) ?? null;
    } catch {
      return null;
    }
  }

  async getProject(projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { id: true, name: true, keycloakRealm: true, anonKey: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    return project;
  }

  /* ───────── Unified Email Sender ───────── */
  /**
   * The project's lifecycle mail, for callers outside this service (the GoTrue facade). The
   * template variables are the ones listed in sendEmail; `default_html` is the body used when
   * the project has no template of its own for `type`.
   */
  async sendProjectEmail(
    projectId: string,
    to: string,
    projectName: string,
    type: EmailType,
    extraVars: Record<string, string>,
  ): Promise<void> {
    return this.sendEmail(projectId, to, projectName, type, extraVars);
  }

  private async sendEmail(
    projectId: string,
    to: string,
    projectName: string,
    type: EmailType,
    extraVars: Record<string, string>,
  ): Promise<void> {
    const rawCfg = await this.authConfig.getRaw(projectId);
    // The project sends its own mail (emailProvider "none"): the platform sends nothing at all.
    if ((rawCfg as any).emailProvider === 'none') {
      this.logger.debug(`Project ${projectId} sends its own mail; "${type}" not sent`);
      return;
    }

    const customSubject = (rawCfg as any)[SUBJECT_FIELDS[type]] as string | null;
    const customBody = (rawCfg as any)[BODY_FIELDS[type]] as string | null;

    const confirmationUrl =
      extraVars.verify_url || extraVars.magic_link_url || extraVars.confirm_url || extraVars.invite_url || '';
    const vars: Record<string, string> = {
      '{{otp}}': extraVars.otp || '',
      '{{project_name}}': projectName,
      '{{verify_url}}': extraVars.verify_url || '',
      '{{email}}': to,
      '{{invite_url}}': extraVars.invite_url || '',
      '{{magic_link_url}}': extraVars.magic_link_url || '',
      '{{confirm_url}}': extraVars.confirm_url || '',
      '{{new_email}}': extraVars.new_email || '',
      // GoTrue's template variables, so a template written for Supabase works unchanged.
      '{{ .ConfirmationURL }}': confirmationUrl,
      '{{ .TokenHash }}': extraVars.token_hash || '',
      '{{ .Token }}': extraVars.otp || '',
      '{{ .SiteURL }}': extraVars.site_url || '',
      '{{ .RedirectTo }}': extraVars.redirect_to || '',
      '{{ .Email }}': to,
      '{{ .NewEmail }}': extraVars.new_email || '',
      '{{.ConfirmationURL}}': confirmationUrl,
      '{{.TokenHash}}': extraVars.token_hash || '',
      '{{.Token}}': extraVars.otp || '',
      '{{.SiteURL}}': extraVars.site_url || '',
      '{{.RedirectTo}}': extraVars.redirect_to || '',
      '{{.Email}}': to,
      '{{.NewEmail}}': extraVars.new_email || '',
    };

    const resolvedSubject = subjectLine(this.applyVars(customSubject || DEFAULT_SUBJECTS[type], vars));
    const resolvedBody = customBody
      ? this.applyVars(customBody, vars, true)
      : extraVars.default_html
        ? this.applyVars(extraVars.default_html, vars, true)
        : null;

    // Without a template of its own the project's provider sends the mail basefyio would send.
    const ownBody = () => projectMailHtml(type, to, projectName, extraVars);

    if ((rawCfg as any).emailProvider === 'tsmartsend' && (rawCfg as any).tsmartsendApiKey) {
      await this.sendViaTsmartsendApi(rawCfg, to, projectName, resolvedSubject, resolvedBody ?? ownBody());
      return;
    }

    const smtpOpts = this.resolveSmtpConfig(rawCfg);

    if (smtpOpts) {
      await this.sendViaSmtp(rawCfg, smtpOpts, to, projectName, resolvedSubject, resolvedBody ?? ownBody());
      return;
    }

    if (resolvedBody) {
      await this.email.sendRawHtml(to, resolvedSubject, resolvedBody);
      return;
    }

    await this.sendDefaultEmail(to, projectName, type, extraVars);
  }

  /** The project's own tsmartsend account: HTTP API, the key is stored encrypted. */
  private async sendViaTsmartsendApi(
    rawCfg: any, to: string, projectName: string,
    subject: string, html: string,
  ) {
    const from = rawCfg.senderEmail
      ? `${rawCfg.senderName || projectName} <${rawCfg.senderEmail}>`
      : `${projectName} <noreply@basefyio.com>`;
    await sendViaTsmartsend({
      apiKey: decryptField(rawCfg.tsmartsendApiKey) as string,
      from, to, subject, html,
    });
  }

  private resolveSmtpConfig(rawCfg: any): { host: string; port: number; user: string; pass: string } | null {
    const provider = rawCfg.emailProvider as string | null;

    if (provider === 'resend' && rawCfg.resendApiKey) {
      return { host: 'smtp.resend.com', port: 465, user: 'resend', pass: rawCfg.resendApiKey };
    }
    if (provider === 'sendgrid' && rawCfg.sendgridApiKey) {
      return { host: 'smtp.sendgrid.net', port: 465, user: 'apikey', pass: rawCfg.sendgridApiKey };
    }
    if (provider === 'ses' && rawCfg.sesAccessKey && rawCfg.sesSecretKey) {
      const region = rawCfg.sesRegion || 'us-east-1';
      return { host: `email-smtp.${region}.amazonaws.com`, port: 465, user: rawCfg.sesAccessKey, pass: sesSmtpPassword(rawCfg.sesSecretKey, region) };
    }
    if ((provider === 'smtp' || !provider) && rawCfg.smtpHost) {
      return { host: rawCfg.smtpHost, port: rawCfg.smtpPort || 587, user: rawCfg.smtpUser, pass: rawCfg.smtpPass };
    }
    return null;
  }

  private async sendViaSmtp(
    rawCfg: any, smtp: { host: string; port: number; user: string; pass: string },
    to: string, projectName: string,
    subject: string, html: string,
  ) {
    // The host and port come from the project's own settings (SEC-1218-13): a mail server on a public
    // address and a mail port, resolved once and connected to by address, with the name kept for TLS.
    const port = Number(smtp.port);
    if (!isAllowedSmtpPort(port)) throw new Error('SMTP port must be 25, 465, 587, 588 or 1024 and above');
    const pinned = await resolveSafeUrl(`https://${String(smtp.host).trim()}`).catch(() => {
      throw new Error('SMTP host must be a public address');
    });
    const transporter = nodemailer.createTransport({
      host: pinned.address,
      port,
      secure: port === 465,
      tls: { servername: String(smtp.host).trim() },
      auth: smtp.pass ? { user: smtp.user, pass: smtp.pass } : undefined,
    } as nodemailer.TransportOptions);

    const from = rawCfg.senderEmail
      ? `${rawCfg.senderName || projectName} <${rawCfg.senderEmail}>`
      : `${projectName} <noreply@basefyio.com>`;

    await transporter.sendMail({
      from, to, subject, html,
    });
  }

  private async sendDefaultEmail(to: string, projectName: string, type: EmailType, vars: Record<string, string>) {
    switch (type) {
      case 'verify':
        return this.email.sendProjectVerifyEmail(to, projectName, vars.otp, vars.verify_url);
      case 'reset':
        return this.email.sendProjectResetPassword(to, projectName, vars.otp);
      case 'welcome':
        return this.email.sendProjectWelcome(to, projectName);
      case 'invite':
        return this.email.sendProjectInviteUser(to, projectName, vars.invite_url);
      case 'magic_link':
        return this.email.sendProjectMagicLink(to, projectName, vars.magic_link_url, vars.otp);
      case 'change_email':
        return this.email.sendProjectChangeEmail(to, vars.new_email, projectName, vars.otp, vars.confirm_url);
      case 'reauth':
        return this.email.sendProjectReauth(to, projectName, vars.otp);
    }
  }

  /**
   * Fills `{{…}}` placeholders. Values that go into an HTML body are escaped, so a value that came from a
   * request (redirect_to, site_url, a name) can never add markup to a mail the platform sends.
   */
  private applyVars(template: string, vars: Record<string, string>, html = false): string {
    // A function as the replacement: `$&` and `` $` `` in a value are text, not patterns.
    return Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(k, () => (html ? escapeHtml(v) : v)), template);
  }

  /**
   * A six-digit code nobody else on the project holds right now: codes are stored under the code itself,
   * so the same one drawn twice would take it from the first user.
   */
  private async freshCode(kind: string, projectId: string): Promise<string> {
    let otp = this.generateOtp();
    for (let i = 0; i < 5 && (await this.redis.get(`${kind}:${projectId}:${otp}`)); i++) otp = this.generateOtp();
    return otp;
  }

  private generateOtp(): string {
    return String(randomInt(100000, 999999));
  }
}
