import { ProjectRateLimitGuard } from '../../common/throttling/project-rate-limit.guard';
import {
  Controller,
  Post,
  Get,
  Delete,
  Param,
  Body,
  Req,
  Res,
  Query,
  Headers,
  UseGuards,
  ForbiddenException,
  HttpCode,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { ProjectAnonymousAuthService } from './project-anonymous-auth.service';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';
import { ProjectCaptchaService } from './project-captcha.service';
import { ProjectPasskeyService } from './project-passkey.service';
import { PASSKEY_SIGNIN } from './project-sdk-auth.service';
import { ApiKeyGuard, ApiKeyPayload } from '../../common/guards/api-key.guard';
import { AuthenticatedKeyOnly } from '../../common/decorators/api-key-scope.decorator';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';
import { parseAppState, parseOAuthPrompt } from './oauth-return.util';
import { sessionIdOf } from '../../common/auth/session-revocation';
import { authResultPage } from './auth-result-page';
import { coded } from '../../common/errors/coded';

@Controller('rest/v1/auth')
@UseGuards(ApiKeyGuard, ProjectRateLimitGuard)
export class ProjectSdkAuthController {
  constructor(
    private readonly sdkAuth: ProjectSdkAuthService,
    private readonly anonymousAuth: ProjectAnonymousAuthService,
    private readonly gotrue: SupabaseAuthCompatService,
    private readonly captcha: ProjectCaptchaService,
    private readonly passkeys?: ProjectPasskeyService,
  ) {}

  /**
   * The project's CAPTCHA, when its owner turned one on: `captchaToken` in the body must be a
   * token the provider accepts. Off by default, and then a no-op.
   */
  private async assertHuman(req: Request, projectId: string, body: any): Promise<void> {
    await this.captcha.assertHuman(projectId, body?.captchaToken, this.clientIp(req));
  }

  /**
   * Real end-user IP: Express's answer behind the trusted proxies (`trust
   * proxy` in main.ts). The left-most X-Forwarded-For hop is whatever the
   * client chose to send, so it is not read.
   */
  private clientIp(req: Request): string | undefined {
    const ip = (req.ip || req.socket?.remoteAddress || '').trim();
    return ip || undefined;
  }

  @PlanGate('signup')
  @Post('signup')
  async signup(
    @Req() req: Request,
    @Body() body: { email: string; password: string; firstName?: string; lastName?: string; captchaToken?: string },
  ) {
    const { projectId } = this.getPayload(req);
    await this.assertHuman(req, projectId, body);
    const { captchaToken: _captcha, ...signup } = body ?? ({} as typeof body);
    return this.sdkAuth.signup(projectId, signup, this.clientIp(req));
  }

  /**
   * Answers with tokens, or — for a user with an enrolled authenticator — with
   * `{ mfaRequired: true, challengeId }` to be completed at /mfa/challenge.
   * `totp` is for accounts whose authenticator lives in the hosted login.
   */
  @Post('signin')
  async signin(
    @Req() req: Request,
    @Body() body: { email: string; password: string; totp?: string; captchaToken?: string },
  ) {
    const { projectId } = this.getPayload(req);
    if (
      !body ||
      typeof body.email !== 'string' || !body.email.trim() ||
      typeof body.password !== 'string' || !body.password ||
      (body.totp !== undefined && typeof body.totp !== 'string')
    ) {
      throw new BadRequestException('email and password are required');
    }
    await this.assertHuman(req, projectId, body);
    return this.sdkAuth.signin(projectId, body.email, body.password, this.clientIp(req), body.totp);
  }

  @Post('verify-email')
  async verifyEmail(
    @Req() req: Request,
    @Body() body: { otp: string; email?: string },
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.verifyEmail(projectId, body.otp, body.email, this.clientIp(req));
  }

  /**
   * Mail a new verification code. Always the same answer, whether or not the address has an
   * unconfirmed account; 429 after three requests for one address (or twenty from one IP) in
   * an hour.
   */
  @Post('verify-email/resend')
  @HttpCode(200)
  async resendVerification(@Req() req: Request, @Body() body: { email?: string; captchaToken?: string } = {}) {
    const { projectId } = this.getPayload(req);
    await this.assertHuman(req, projectId, body);
    return this.sdkAuth.resendEmailVerification(projectId, body?.email, this.clientIp(req));
  }

  /**
   * Target of the "Verify Email" button in the signup mail. A person opens this
   * in a browser, so it answers with a page rather than the JSON the SDK routes
   * return, and the key rides in the query string because a link cannot set
   * headers (the guard only honours the anon key there).
   */
  @Get('verify-email-callback')
  async verifyEmailCallback(
    @Req() req: Request,
    @Query('otp') otp: string,
    @Res() res: Response,
  ) {
    const { projectId } = this.getPayload(req);
    try {
      await this.sdkAuth.verifyEmail(projectId, otp, undefined, this.clientIp(req));
      res.type('html').send(
        this.resultPage(
          'Email verified',
          'Your address is confirmed. You can close this tab and sign in.',
          true,
        ),
      );
    } catch (err: any) {
      res
        .status(400)
        .type('html')
        .send(
          this.resultPage(
            'Verification failed',
            err?.message || 'This link is no longer valid. Request a new one and try again.',
            false,
          ),
        );
    }
  }

  /** Minimal self-contained confirmation page — no assets to fetch. */
  private resultPage(title: string, detail: string, ok: boolean): string {
    return authResultPage(title, detail, ok);
  }

  /**
   * Mail a password reset code. Same answer whether or not the address has an account; 429 after
   * three requests for one address (or twenty from one IP) in an hour (#563).
   */
  @Post('forgot-password')
  async forgotPassword(
    @Req() req: Request,
    @Body() body: { email: string; captchaToken?: string },
  ) {
    const { projectId } = this.getPayload(req);
    if (!body || typeof body.email !== 'string' || !body.email.trim()) {
      throw new BadRequestException('Field "email" is required');
    }
    await this.assertHuman(req, projectId, body);
    return this.sdkAuth.forgotPassword(projectId, body.email, this.clientIp(req));
  }

  @Post('reset-password')
  async resetPassword(
    @Req() req: Request,
    @Body() body: { otp?: string; code?: string; newPassword: string; email?: string },
  ) {
    const { projectId } = this.getPayload(req);
    const otp = body?.otp ?? body?.code;
    if (typeof otp !== 'string' || !otp.trim()) {
      throw new BadRequestException('Field "otp" (the reset code from the email) is required');
    }
    if (typeof body.newPassword !== 'string' || !body.newPassword) {
      throw new BadRequestException('Field "newPassword" is required');
    }
    if (body.email !== undefined && typeof body.email !== 'string') {
      throw new BadRequestException('Field "email" must be a string');
    }
    return this.sdkAuth.resetPassword(projectId, otp, body.newPassword, body.email, this.clientIp(req));
  }

  /** Mail a sign-in link; limited like forgot-password (#563). */
  @Post('magic-link')
  async sendMagicLink(
    @Req() req: Request,
    @Body() body: { email: string; captchaToken?: string },
  ) {
    const { projectId } = this.getPayload(req);
    await this.assertHuman(req, projectId, body);
    return this.sdkAuth.sendMagicLink(projectId, body?.email, this.clientIp(req));
  }

  @Post('magic-link/verify')
  async verifyMagicLink(
    @Req() req: Request,
    @Body() body: { otp: string; email?: string },
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.verifyMagicLink(projectId, body.otp, body.email, { clientIp: this.clientIp(req) });
  }

  /**
   * The link form mailed before links carried a long token (`?otp=&apikey=`), kept so a link
   * already sent works until it expires (ten minutes). It takes only codes mailed in that form;
   * new links go to GET magic-link/confirm (ProjectMagicLinkController), with no API key.
   */
  @Get('magic-link-callback')
  async magicLinkCallback(
    @Req() req: Request,
    @Query('otp') otp: string,
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.verifyMagicLink(projectId, otp, undefined, { clientIp: this.clientIp(req), legacyLink: true });
  }

  @Post('change-email')
  async changeEmail(
    @Req() req: Request,
    @Body() body: { newEmail: string; mfaCode?: string; recoveryCode?: string },
    @Headers('authorization') auth?: string,
  ) {
    const { projectId, jwtClaims } = this.getPayload(req);
    const token = auth?.replace('Bearer ', '');
    if (!token) throw new ForbiddenException('Missing Authorization header');
    // A user with MFA also sends a second factor, unless the session is aal2 (SEC-47).
    return this.sdkAuth.requestChangeEmail(projectId, token, body?.newEmail, {
      claims: jwtClaims,
      factor: { mfaCode: body?.mfaCode, recoveryCode: body?.recoveryCode },
    });
  }

  /** The code from the mail, with the access token of the user who asked for the change. */
  @Post('change-email/verify')
  async confirmChangeEmail(
    @Req() req: Request,
    @Body() body: { otp?: string; mfaCode?: string; recoveryCode?: string },
  ) {
    const { projectId, jwtClaims } = this.getPayload(req);
    return this.sdkAuth.confirmChangeEmail(projectId, body?.otp, jwtClaims, {
      mfaCode: body?.mfaCode,
      recoveryCode: body?.recoveryCode,
    });
  }

  /** Target of the link in the change-email mail; it carries a long random token. */
  @Get('change-email-callback')
  async changeEmailCallback(
    @Req() req: Request,
    @Query('token') token?: string,
    @Query('otp') otp?: string,
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.confirmChangeEmailLink(projectId, token, otp);
  }

  @Post('reauth')
  async requestReauth(
    @Req() req: Request,
    @Headers('authorization') auth?: string,
  ) {
    const { projectId } = this.getPayload(req);
    const token = auth?.replace('Bearer ', '');
    if (!token) throw new ForbiddenException('Missing Authorization header');
    return this.sdkAuth.requestReauth(projectId, token);
  }

  @Post('reauth/verify')
  async verifyReauth(
    @Req() req: Request,
    @Body() body: { otp: string },
    @Headers('authorization') auth?: string,
  ) {
    const { projectId } = this.getPayload(req);
    // The code is confirmed only for the signed-in user it was sent to.
    const token = auth?.replace('Bearer ', '');
    if (!token) throw new ForbiddenException('Missing Authorization header');
    return this.sdkAuth.verifyReauth(projectId, token, body?.otp);
  }

  /**
   * The invitation is the GoTrue one: a password-less user and a link that signs them in.
   * The older flow mailed a link to a route that never existed, so no invitation could be
   * accepted; the facade's invite is the working one, and both routes share it.
   */
  @Post('invite')
  async inviteUser(
    @Req() req: Request,
    @Body() body: { email: string },
  ) {
    const { projectId, role } = this.getPayload(req);
    if (role !== 'service') {
      throw new ForbiddenException('Invite requires service_role key');
    }
    const user = await this.gotrue.invite(projectId, { email: body?.email });
    return { message: `Invitation sent to ${body.email}`, userId: user.id };
  }

  @Post('refresh')
  async refresh(
    @Req() req: Request,
    @Body() body: { refreshToken: string },
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.refresh(projectId, body.refreshToken);
  }

  /** Ends the session on the server (#247); see SupabaseAuthCompatService.signOutSdk. */
  @Post('signout')
  @HttpCode(204)
  async signout(
    @Req() req: Request,
    @Body() body: { refreshToken?: string; scope?: string } = {},
  ): Promise<void> {
    const payload = this.getPayload(req);
    const scope = body?.scope === 'global' || body?.scope === 'others' ? body.scope : 'local';
    const refreshToken = typeof body?.refreshToken === 'string' && body.refreshToken ? body.refreshToken : undefined;
    await this.gotrue.signOutSdk(payload.projectId, payload.jwtClaims, scope, refreshToken);
  }

  @Get('me')
  async me(
    @Req() req: Request,
    @Headers('authorization') auth?: string,
  ) {
    const { projectId } = this.getPayload(req);
    const token = auth?.replace('Bearer ', '');
    if (!token) throw new UnauthorizedException('Missing Authorization header');
    return this.sdkAuth.me(projectId, token);
  }

  /**
   * Passkey sign-in: the project's hosted login page (no identity-provider hint), where the
   * browser offers the user's passkey; it lands on the same callback as social sign-in.
   * 400 while the project has passkeys off. Declared before signin/:provider.
   */
  @Get('signin/passkey')
  async signinWithPasskey(
    @Req() req: Request,
    @Query('redirect_to') redirectTo?: string,
    @Query('prompt') prompt?: string,
    @Query('state') state?: string,
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.getOAuthRedirectUrl(projectId, PASSKEY_SIGNIN, redirectTo, {
      prompt: parseOAuthPrompt(prompt),
      appState: parseAppState(state),
    });
  }

  /**
   * `prompt` (login | select_account | consent | none) goes to Keycloak and the provider;
   * `state` is the app's own value and comes back in the callback fragment unchanged.
   */
  @Get('signin/:provider')
  async signinWithProvider(
    @Req() req: Request,
    @Param('provider') provider: string,
    @Query('redirect_to') redirectTo?: string,
    @Query('prompt') prompt?: string,
    @Query('state') state?: string,
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.getOAuthRedirectUrl(projectId, provider, redirectTo, {
      prompt: parseOAuthPrompt(prompt),
      appState: parseAppState(state),
    });
  }

  /**
   * A URL that ends the browser's sign-in session (the one a social sign-in left behind) and
   * returns to `redirectTo`, a registered redirect URL. With the `idToken` from the OAuth
   * callback, no confirmation page is shown. Pair with POST signout, which ends the session's
   * tokens on the server.
   */
  @Post('logout-url')
  @HttpCode(200)
  async logoutUrl(
    @Req() req: Request,
    @Body() body: { redirectTo?: string; idToken?: string; state?: string } = {},
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.getLogoutUrl(projectId, {
      redirectTo: body?.redirectTo,
      idToken: body?.idToken,
      appState: parseAppState(body?.state),
    });
  }

  // ── Multi-factor authentication ──

  /** Second step of sign-in: the challenge plus a code (or recovery code) releases the parked tokens. */
  @Post('mfa/challenge')
  async completeMfaChallenge(
    @Req() req: Request,
    @Body() body: { challengeId: string; code?: string; recoveryCode?: string },
  ) {
    const { projectId } = this.getPayload(req);
    return this.sdkAuth.completeMfaChallenge(projectId, body?.challengeId, {
      code: body?.code,
      recoveryCode: body?.recoveryCode,
    });
  }

  @Get('mfa')
  @AuthenticatedKeyOnly()
  async mfaStatus(@Req() req: Request) {
    const payload = this.getPayload(req);
    return this.sdkAuth.mfaStatus(payload.projectId, this.requireUser(payload).userId);
  }

  /**
   * Start enrolling an authenticator app. Normally for the signed-in user; when
   * the project enforces enrollment, the sign-in challenge stands in for the
   * session (the password has already been checked).
   */
  @Post('mfa/enroll')
  async enrollMfa(@Req() req: Request, @Body() body: { challengeId?: string }) {
    const payload = this.getPayload(req);
    return this.sdkAuth.beginMfaEnrollment(payload.projectId, this.mfaActor(payload, body?.challengeId));
  }

  /**
   * Confirms the authenticator. The user's other sessions end (they never passed the new
   * factor) unless the body says `signOutOtherSessions: false`; the calling session stays.
   */
  @Post('mfa/verify-enrollment')
  async verifyMfaEnrollment(
    @Req() req: Request,
    @Body() body: { code: string; challengeId?: string; signOutOtherSessions?: boolean },
  ) {
    const payload = this.getPayload(req);
    const actor = this.mfaActor(payload, body?.challengeId);
    return this.sdkAuth.confirmMfaEnrollment(
      payload.projectId,
      'userId' in actor ? { ...actor, sid: sessionIdOf(payload.jwtClaims ?? {}) } : actor,
      body?.code ?? '',
      { signOutOtherSessions: body?.signOutOtherSessions !== false },
    );
  }

  /** Needs the factor itself (a code or a recovery code); the service key may reset a user by id. */
  @Post('mfa/disable')
  @AuthenticatedKeyOnly()
  async disableMfa(
    @Req() req: Request,
    @Body() body: { code?: string; recoveryCode?: string; userId?: string },
  ) {
    const payload = this.getPayload(req);
    if (payload.role === 'service' && body?.userId) {
      return this.sdkAuth.disableMfa(payload.projectId, body.userId, { force: true });
    }
    const { userId } = this.requireUser(payload);
    return this.sdkAuth.disableMfa(payload.projectId, userId, {
      code: body?.code,
      recoveryCode: body?.recoveryCode,
    });
  }

  @Post('mfa/recovery-codes')
  @AuthenticatedKeyOnly()
  async regenerateRecoveryCodes(@Req() req: Request, @Body() body: { code: string }) {
    const payload = this.getPayload(req);
    const { userId } = this.requireUser(payload);
    return this.sdkAuth.regenerateMfaRecoveryCodes(payload.projectId, userId, body?.code ?? '');
  }

  // ── Passkeys (hosted login) ──

  /**
   * The signed-in user registers a passkey: they are marked to do so at their next hosted-login
   * sign-in, and the answer is that sign-in URL (`redirectTo` must be registered). Needs the
   * user's own access token; the service key alone is refused.
   */
  @Post('passkey/register')
  @HttpCode(200)
  @AuthenticatedKeyOnly()
  async registerPasskey(@Req() req: Request, @Body() body: { redirectTo?: string; state?: string } = {}) {
    const payload = this.getPayload(req);
    const user = this.requireUser(payload);
    return this.passkeyService().beginRegistration(payload.projectId, user, {
      redirectTo: typeof body?.redirectTo === 'string' ? body.redirectTo : undefined,
      appState: parseAppState(body?.state),
    });
  }

  /** The signed-in user's passkeys (id, label, createdAt). */
  @Get('passkeys')
  @AuthenticatedKeyOnly()
  async listPasskeys(@Req() req: Request) {
    const payload = this.getPayload(req);
    return this.passkeyService().list(payload.projectId, this.requireUser(payload).userId);
  }

  /** Removes one of the signed-in user's passkeys. */
  @Delete('passkeys/:credentialId')
  @AuthenticatedKeyOnly()
  async removePasskey(@Req() req: Request, @Param('credentialId') credentialId: string) {
    const payload = this.getPayload(req);
    return this.passkeyService().remove(payload.projectId, this.requireUser(payload).userId, credentialId);
  }

  private passkeyService(): ProjectPasskeyService {
    if (!this.passkeys) throw new ForbiddenException(coded('PASSKEYS_NOT_AVAILABLE', 'Passkeys are not available'));
    return this.passkeys;
  }

  // ── Anonymous users ──

  /** A session without an account; off unless the project allows it. */
  @PlanGate('signup')
  @Post('signin/anonymous')
  async signInAnonymously(@Req() req: Request, @Body() body: { captchaToken?: string } = {}) {
    const { projectId } = this.getPayload(req);
    await this.assertHuman(req, projectId, body);
    return this.anonymousAuth.signInAnonymously(projectId, this.clientIp(req));
  }

  /** Turn the anonymous user behind the Bearer token into an email/password account. */
  @Post('anonymous/upgrade')
  @AuthenticatedKeyOnly()
  async upgradeAnonymous(
    @Req() req: Request,
    @Body() body: { email: string; password: string; firstName?: string; lastName?: string },
  ) {
    const payload = this.getPayload(req);
    this.requireUser(payload);
    return this.anonymousAuth.upgradeAnonymous(
      payload.projectId,
      payload.jwtClaims,
      body,
      this.clientIp(req),
    );
  }

  /** The verified end user behind the request, or a clear refusal. */
  private requireUser(payload: ApiKeyPayload): { userId: string; email?: string } {
    const sub = payload.jwtClaims?.sub;
    if (typeof sub !== 'string' || !sub) {
      throw new ForbiddenException(
        "This route acts on the signed-in user. Send the user's access token as a Bearer token alongside the anon key.",
      );
    }
    const email = payload.jwtClaims?.email;
    return { userId: sub, email: typeof email === 'string' ? email : undefined };
  }

  /** A signed-in user when there is one, otherwise the enrollment challenge the body names. */
  private mfaActor(payload: ApiKeyPayload, challengeId?: string) {
    const sub = payload.jwtClaims?.sub;
    if (typeof sub === 'string' && sub) {
      const anon = payload.jwtClaims?.is_anonymous;
      if (anon === true || anon === 'true') {
        throw new ForbiddenException(
          'Anonymous users cannot enroll multi-factor authentication; upgrade the account first.',
        );
      }
      const email = payload.jwtClaims?.email;
      return { userId: sub, email: typeof email === 'string' ? email : undefined };
    }
    return { challengeId };
  }

  private getPayload(req: Request): ApiKeyPayload {
    const payload = (req as any).apiKeyPayload as ApiKeyPayload | undefined;
    if (!payload) throw new ForbiddenException('API key required');
    return payload;
  }
}
