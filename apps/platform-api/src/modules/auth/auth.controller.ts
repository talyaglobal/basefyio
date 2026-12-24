import { Controller, Post, Body, Get, Param, Query, Res, UseGuards, Req, Put, Patch, UploadedFile, UseInterceptors, BadRequestException, Delete, HttpCode, HttpStatus, Inject, Optional } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { platformReturnOrigins, safeReturnUrl } from './oauth-redirect';
import { isKeycloakSsoResetState } from './keycloak-sso-reset.service';
import { MobileLoginService, isMobileLoginTripState } from './mobile-login.service';
import { RefreshLimitInterceptor } from './refresh-limit.interceptor';
import { TurnstileService } from './turnstile.service';
import { KeycloakAdminService } from './keycloak-admin.service';
import { LoginDto } from './dto/login.dto';
import { SignupDto } from './dto/signup.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyResetTokenDto } from './dto/verify-reset-token.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdateTourPreferencesDto } from './dto/update-tour-preferences.dto';
import { TourPreferencesService } from './tour-preferences.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { VerifySignupOtpDto } from './dto/verify-signup-otp.dto';
import { ResendSignupOtpDto } from './dto/resend-signup-otp.dto';
import { JwtAuthGuard, bearerOf } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { ManagementPermissionGuard } from '../../common/guards/management-permission.guard';
import { RequireManagementPermission } from '../../common/decorators/management-permission.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { ObservabilityService } from '../observability/observability.service';
import { RequestWithTraceId } from '../../common/middleware/trace-id.middleware';
import { RateLimitGuard, RateLimit } from '../../common/guards/rate-limit.guard';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly keycloak: KeycloakAdminService,
    private readonly observability: ObservabilityService,
    private readonly tourPreferences: TourPreferencesService,
    private readonly turnstile: TurnstileService,
    @Optional() private readonly mobileLogin?: MobileLoginService,
  ) {}

  @Post('signup')
  @UseGuards(RateLimitGuard)
  @RateLimit(5, 60) // 5 requests per minute per IP
  async signup(@Body() dto: SignupDto, @Req() req: Request) {
    await this.turnstile.assertHuman(dto.turnstileToken, req.ip);
    return this.authService.initiateSignup(dto);
  }

  /** Public sign-up settings the pages need before they render (the Turnstile site key is public by design). */
  @Get('config')
  getPublicConfig() {
    return { turnstileSiteKey: this.turnstile.siteKey };
  }

  @Post('signup/verify-otp')
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60) // per IP; the service also caps wrong codes per address
  async verifySignupOtp(@Body() dto: VerifySignupOtpDto) {
    return this.authService.verifySignupOtp(dto.email, dto.otp, dto.password);
  }

  @Post('signup/resend-otp')
  @UseGuards(RateLimitGuard)
  @RateLimit(5, 60)
  async resendSignupOtp(@Body() dto: ResendSignupOtpDto) {
    return this.authService.resendSignupOtp(dto.email);
  }

  @Post('login')
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60) // 10 login attempts per minute per IP
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    // Express resolves the client behind the trusted proxies (`trust proxy`
    // in main.ts); the left-most X-Forwarded-For hop is whatever the client
    // chose to send.
    const ipAddress = req.ip || req.socket?.remoteAddress;
    const userAgent = req.headers['user-agent'];
    return this.authService.login(dto.email, dto.password, {
      ipAddress,
      userAgent,
    }, dto.captchaAnswer, dto.totp, dto.turnstileToken);
  }

  @Get('captcha')
  async getLoginCaptcha(@Query('email') email: string) {
    return this.authService.getLoginCaptcha(email);
  }

  @Post('refresh')
  @UseInterceptors(RefreshLimitInterceptor)
  async refresh(@Body('refreshToken') refreshToken: string) {
    return this.authService.refresh(refreshToken);
  }

  /**
   * Dashboard sign-out. Not behind JwtAuthGuard on purpose: it must work with an expired access
   * token or none. The Authorization bearer (verified in the service) and/or the refresh token name
   * the session; its access tokens are refused from then on (JwtStrategy).
   */
  @Post('logout')
  async logout(
    @Req() req: Request,
    @Body('refreshToken') refreshToken?: unknown,
    @Body('postLogoutRedirectUri') postLogoutRedirectUri?: unknown,
    @Body('idToken') idToken?: unknown,
  ) {
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const bearer = bearerOf(req as any);
    const refresh = str(refreshToken);
    if (!refresh && !bearer) return { message: 'Logged out' };
    return this.authService.logout(refresh, str(postLogoutRedirectUri), str(idToken), bearer || undefined);
  }

  @Post('forgot-password')
  @UseGuards(RateLimitGuard)
  @RateLimit(3, 60) // 3 requests per minute per IP
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto.email);
  }

  @Post('reset-password/verify')
  @HttpCode(HttpStatus.OK)
  async verifyResetToken(@Body() dto: VerifyResetTokenDto) {
    return this.authService.verifyResetToken(dto.token);
  }

  @Post('reset-password')
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto.token, dto.password);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@CurrentUser() user: JwtPayload) {
    await this.authService.ensureUserProfile(
      user.sub,
      user.email,
      {
        givenName: user.given_name,
        familyName: user.family_name,
        name: user.name,
      },
    );
    return user;
  }

  @UseGuards(JwtAuthGuard)
  @Get('profile')
  async getProfile(@CurrentUser() user: JwtPayload) {
    return this.authService.getProfile(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Put('profile')
  async updateProfile(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.authService.updateProfile(user.sub, dto);
  }

  /**
   * Guided-tour preferences of the signed-in user. Prisma only (no Keycloak
   * call); JwtAuthGuard alone, so personal API tokens cannot reach it. Stays
   * under /api/auth so frozen accounts can still save.
   */
  @UseGuards(JwtAuthGuard)
  @Patch('profile/tours')
  async updateTourPreferences(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateTourPreferencesDto,
  ) {
    return this.tourPreferences.update(user.sub, dto);
  }

  @UseGuards(JwtAuthGuard, RateLimitGuard)
  @RateLimit(10, 60) // per IP; the service also caps wrong current passwords per account
  @Post('change-password')
  async changePassword(
    @CurrentUser() user: JwtPayload,
    @Body() body: ChangePasswordDto,
  ) {
    return this.authService.changePassword(
      user.sub,
      user.email,
      body.newPassword,
      !!body.allowIdentityEdit,
      user.sid,
      { currentPassword: body.currentPassword, totp: body.totp },
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('complete-forced-password-change')
  async completeForcedPasswordChange(
    @CurrentUser() user: JwtPayload,
    @Body() body: ChangePasswordDto,
  ) {
    return this.authService.completeForcedPasswordChange(user.sub, body.newPassword);
  }

  /** Sign out of all devices: every browser session and every CLI session of the account. */
  @UseGuards(JwtAuthGuard)
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  async logoutAll(@CurrentUser() user: JwtPayload) {
    return this.authService.signOutEverywhere(user.sub, user.email);
  }

  @UseGuards(JwtAuthGuard)
  @Post('avatar')
  @UseInterceptors(FileInterceptor('file', { storage: undefined, limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async uploadAvatar(
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.authService.uploadAvatar(user.sub, file);
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUsers')
  @Get('management/users')
  async managementUsers(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
  ) {
    const p = page != null && page.trim() !== '' ? Number(page) : 1;
    const ps = pageSize != null && pageSize.trim() !== '' ? Number(pageSize) : 20;
    return this.authService.listManagementUsersPage({
      page: Number.isFinite(p) && p > 0 ? p : 1,
      pageSize: Number.isFinite(ps) && ps > 0 ? ps : 20,
      q: q?.trim() || undefined,
    });
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUsers')
  @Patch('management/users/:id/role')
  async updateManagementUserRole(
    @CurrentUser() user: JwtPayload,
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Body('role') role: string,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.authService.updateUserRoleByRoot(user.sub, id, role);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: role === 'ROOT' ? 'AUTH_ROLE_UPDATED_TO_ROOT' : 'AUTH_ROLE_UPDATED',
        resourceType: 'user',
        resourceId: id,
        severity: role === 'ROOT' ? 'CRITICAL' : 'MEDIUM',
        success: true,
        latencyMs: Date.now() - startedAt,
        afterJson: { role: result.role },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_ROLE_UPDATED',
        resourceType: 'user',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
        metadataJson: { targetRole: role },
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUsers')
  @Post('management/users/:id/reset-password')
  async resetManagementUserPassword(
    @CurrentUser() user: JwtPayload,
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Body('newPassword') newPassword: string,
    @Body('forceChangeOnFirstLogin') forceChangeOnFirstLogin?: boolean,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.authService.resetManagementUserPasswordByRoot(
        user.sub,
        id,
        newPassword,
        !!forceChangeOnFirstLogin,
      );
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_PASSWORD_RESET_BY_ROOT',
        resourceType: 'user',
        resourceId: id,
        severity: 'HIGH',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { forceChangeOnFirstLogin: !!forceChangeOnFirstLogin },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_PASSWORD_RESET_BY_ROOT',
        resourceType: 'user',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUsers')
  @Post('management/users/:id/unlock')
  async unlockManagementUser(
    @CurrentUser() user: JwtPayload,
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.authService.unlockManagementUserAccount(id, user.sub);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_USER_UNLOCKED',
        resourceType: 'user',
        resourceId: id,
        severity: 'MEDIUM',
        success: true,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_USER_UNLOCKED',
        resourceType: 'user',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUsers')
  @Patch('management/users/:id/active')
  async updateManagementUserActive(
    @CurrentUser() user: JwtPayload,
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Body('isActive') isActive: boolean,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.authService.setManagementUserActiveByRoot(
        user.sub,
        id,
        !!isActive,
      );
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: !!isActive ? 'AUTH_USER_ACTIVATED' : 'AUTH_USER_DEACTIVATED',
        resourceType: 'user',
        resourceId: id,
        severity: !!isActive ? 'MEDIUM' : 'CRITICAL',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { isActive: !!isActive },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_USER_ACTIVE_UPDATED',
        resourceType: 'user',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
        metadataJson: { isActive: !!isActive },
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUsers')
  @Patch('management/users/:id/sign-in-method')
  async updateManagementUserSignInMethod(
    @CurrentUser() user: JwtPayload,
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Body('method') method: 'local' | 'google' | 'github',
  ) {
    if (method !== 'local' && method !== 'google' && method !== 'github') {
      throw new BadRequestException('Invalid sign-in method');
    }
    const startedAt = Date.now();
    try {
      const result = await this.authService.setManagementUserSignInMethodByRoot(id, method, user.sub);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_SIGNIN_METHOD_UPDATED',
        resourceType: 'user',
        resourceId: id,
        severity: 'MEDIUM',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { method },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'AUTH_SIGNIN_METHOD_UPDATED',
        resourceType: 'user',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
        metadataJson: { method },
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageTeams')
  @Get('management/teams')
  async managementTeams() {
    return this.authService.listManagementTeams();
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageTeams')
  @Delete('management/teams/:id')
  async deleteManagementTeam(
    @CurrentUser() user: JwtPayload,
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.authService.deleteManagementTeamByRoot(id);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_DELETED',
        resourceType: 'team',
        resourceId: id,
        severity: 'CRITICAL',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { teamName: result.name },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_DELETED',
        resourceType: 'team',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canAccessManagement')
  @Get('management/my-permissions')
  async managementMyPermissions(@CurrentUser() user: JwtPayload) {
    return this.authService.getManagementPermissionsForUser(user.sub);
  }

  @UseGuards(JwtAuthGuard, RootRoleGuard)
  @Get('management/role-permissions')
  async managementRolePermissions() {
    return this.authService.getRolePermissionsByRoot();
  }

  @UseGuards(JwtAuthGuard, RootRoleGuard)
  @Patch('management/role-permissions/:role')
  async updateManagementRolePermissions(
    @Param('role') role: string,
    @Body()
    patch: {
      canAccessManagement?: boolean;
      canManageUsers?: boolean;
      canManageTeams?: boolean;
      canManagePlans?: boolean;
      canManageUserPackages?: boolean;
      canModerateFeedback?: boolean;
      canViewAuditLogs?: boolean;
      canViewRootAlerts?: boolean;
    },
  ) {
    const normalizedRole = (role || '').toUpperCase();
    if (
      normalizedRole !== 'USER' &&
      normalizedRole !== 'ADMIN' &&
      normalizedRole !== 'ROOT'
    ) {
      throw new BadRequestException('Invalid role');
    }
    return this.authService.updateRolePermissionsByRoot(
      normalizedRole as 'USER' | 'ADMIN' | 'ROOT',
      patch,
    );
  }

  /**
   * CLI browser-based login — step 1 (legacy redirect).
   * Stores state in Redis and redirects the browser to the admin-ui
   * /cli-authorize page (branded login + grant screen, no raw Keycloak UI).
   */
  @Get('cli-login')
  @UseGuards(RateLimitGuard)
  @RateLimit(20, 60) // 20 per minute per IP; a login needs one
  async cliLogin(
    @Res() res: Response,
    @Query('port') portStr: string,
    @Query('nonce') nonce: string,
  ) {
    const port = parseInt(portStr, 10);
    if (!nonce || isNaN(port)) {
      return (res as any).status(400).json({ message: 'port and nonce are required' });
    }
    const authorizeUrl = await this.authService.startCliLogin(port, nonce);
    return res.redirect(authorizeUrl);
  }

  /**
   * CLI browser-based login — step 1 (JSON).
   * Returns the state ID so the CLI can build the authorize URL itself and
   * open the browser directly to app.basefyio.com (avoids Safe Browsing
   * warnings on the API domain).
   */
  @Post('cli-login-state')
  @UseGuards(RateLimitGuard)
  @RateLimit(20, 60) // 20 per minute per IP; a login needs one
  async cliLoginState(
    @Body() body: { port: number; nonce: string },
  ) {
    const port = Number(body?.port);
    const nonce = body?.nonce;
    if (!nonce || !port || isNaN(port)) {
      throw new BadRequestException('port and nonce are required');
    }
    const authorizeUrl = await this.authService.startCliLogin(port, nonce);
    // Extract cli_state param from the URL
    const url = new URL(authorizeUrl);
    const cliState = url.searchParams.get('cli_state');
    return { cliState, authorizeUrl };
  }

  /**
   * CLI browser-based login — step 2a (info).
   * Returns the loopback port for the given CLI state, so the frontend can
   * build the deny redirect without consuming the state.
   */
  @Get('cli-state')
  @UseGuards(JwtAuthGuard)
  async getCliState(@Query('state') stateId: string) {
    if (!stateId) throw new BadRequestException('state is required');
    const port = await this.authService.getCliStatePort(stateId);
    return { port };
  }

  /**
   * CLI browser-based login — step 2b (grant).
   * The user clicked Allow on /cli-authorize. Consumes the state, wraps the
   * user's current tokens in a one-time exchange code, and returns it to the
   * frontend so it can redirect the loopback server.
   */
  @Post('cli-authorize')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async cliAuthorize(
    @Body('state') stateId: string,
    @Body('refreshToken') refreshToken: string,
    @Req() req: Request,
  ) {
    if (!stateId || !refreshToken) {
      throw new BadRequestException('state and refreshToken are required');
    }
    // Extract the raw access token from the Authorization header
    const accessToken = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    return this.authService.authorizeCliAccess(stateId, accessToken, refreshToken);
  }

  /**
   * CLI login without a Keycloak browser session (dashboard password sign-in):
   * whether this user can confirm the password for a separate CLI session.
   */
  @Get('cli/password-session')
  @UseGuards(JwtAuthGuard)
  async cliPasswordSession(@Query('id') id: string, @CurrentUser() user: JwtPayload) {
    if (!id) throw new BadRequestException('id is required');
    return this.authService.getCliPasswordConfirm(id, user.sub);
  }

  /**
   * The password confirmation itself: a separate (offline) CLI session, or the
   * shared session when that is not possible. Rate limited per IP here and per
   * user in the service; the password is never logged.
   */
  @Post('cli/password-session')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RateLimitGuard)
  @RateLimit(5, 60)
  async cliPasswordSessionConfirm(
    @Body('id') id: string,
    @Body('password') password: string,
    @CurrentUser() user: JwtPayload,
  ) {
    if (!id || typeof password !== 'string' || !password) {
      throw new BadRequestException('id and password are required');
    }
    return this.authService.confirmCliPassword(id, user.sub, password);
  }

  /** "Skip: use shared session" — the CLI gets the dashboard session, as before. */
  @Post('cli/password-session/skip')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async cliPasswordSessionSkip(@Body('id') id: string, @CurrentUser() user: JwtPayload) {
    if (!id) throw new BadRequestException('id is required');
    return this.authService.skipCliPasswordConfirm(id, user.sub);
  }

  /**
   * CLI browser-based login — step 3.
   * Exchanges the one-time code (received at the loopback server) for real tokens.
   * Returns 404 for any failure to avoid leaking state.
   */
  @Post('cli/exchange')
  @HttpCode(HttpStatus.OK)
  async cliExchange(
    @Body('code') code: string,
    @Body('nonce') nonce: string,
  ) {
    if (!code || !nonce) {
      // Return 404, not 400, to avoid distinguishing error types
      return this.authService.exchangeCliCode('', '');
    }
    return this.authService.exchangeCliCode(code, nonce);
  }

  @Get('oauth/providers')
  getOAuthProviders() {
    return { providers: this.keycloak.getEnabledPlatformProviders() };
  }

  @Get('oauth/callback')
  async oauthCallback(
    @Res() res: Response,
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') error: string,
    @Query('error_description') errorDescription: string,
  ) {
    const baseAppUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

    // The silent hop that ends a leftover Keycloak browser session before a
    // Keycloak-rendered login: continue to that login, with or without a code.
    if (isKeycloakSsoResetState(state)) {
      try {
        return res.redirect(await this.authService.continueAfterSsoReset(state, error ? undefined : code));
      } catch {
        return res.redirect(`${baseAppUrl}/login?error=${encodeURIComponent('OAuth authentication failed')}`);
      }
    }

    // A phone's sign-in through Google or GitHub (MobileLoginService): always ends at /mobile-callback.
    if (this.mobileLogin?.enabled && isMobileLoginTripState(state)) {
      return res.redirect(await this.mobileLogin.finishRoundTrip(state, error ? undefined : code));
    }

    if (error || !code) {
      const msg = errorDescription || error || 'OAuth authentication failed';

      // If this was a CLI flow, redirect the error to the loopback so the CLI doesn't hang
      if (state) {
        // The CLI's prompt=none offline round trip found no Keycloak browser
        // session (login_required): offer the optional password confirmation,
        // or hand the CLI the dashboard session.
        const offlineFallback = await this.authService.resolveCliOfflineFallback(state, error);
        if (offlineFallback) return res.redirect(offlineFallback);
        const cliState = await this.authService.resolveCliState(state);
        if (cliState) {
          return res.redirect(`http://127.0.0.1:${cliState.port}/callback?error=${encodeURIComponent(msg)}`);
        }
      }

      const loginUrl = `${baseAppUrl}/login?error=${encodeURIComponent(msg)}`;
      return res.redirect(loginUrl);
    }

    try {
      const result = await this.authService.handleOAuthCallback(code, state);

      // CLI flow: redirect browser to the loopback server with the exchange code
      if ((result as any).cliRedirectUrl) {
        return res.redirect((result as any).cliRedirectUrl);
      }

      // Two-factor setup required by a team (#196): no tokens, straight to Keycloak's setup page.
      if ((result as any).mfaEnrollUrl) {
        return res.redirect((result as any).mfaEnrollUrl);
      }

      // Standard web flow: embed tokens in the fragment so the frontend can read them.
      // SECURITY: the fragment carries the tokens, so the target must be on our
      // own app/admin origin. safeReturnUrl accepts only a single-slash path or
      // an absolute URL on an allowed origin, builds it with `new URL` and checks
      // the origin; anything else (`@host`, `.host`, `//host`, `/\\host`,
      // encoded or control-character variants) falls back to /login.
      const allowedOrigins = platformReturnOrigins(baseAppUrl);
      const target =
        safeReturnUrl(result.redirectTo, allowedOrigins) ?? new URL('/login', allowedOrigins[0] ?? baseAppUrl);
      if (!allowedOrigins.includes(target.origin)) {
        throw new Error('OAuth return address is not on an allowed origin');
      }

      const params = new URLSearchParams({
        access_token: result.accessToken,
        refresh_token: result.refreshToken,
        expires_in: String(result.expiresIn),
        token_type: result.tokenType || 'Bearer',
      });

      target.hash = params.toString();
      res.redirect(target.toString());
    } catch (err: any) {
      const loginUrl = `${baseAppUrl}/login?error=${encodeURIComponent('OAuth authentication failed')}`;
      res.redirect(loginUrl);
    }
  }

  @Get('oauth/:provider')
  getOAuthRedirect(
    @Param('provider') provider: string,
    @Query('redirect_to') redirectTo?: string,
  ) {
    return this.authService.getOAuthRedirectUrl(provider, redirectTo);
  }
}
