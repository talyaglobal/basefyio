import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiDefaultResponse, ApiExcludeEndpoint, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard, bearerOf } from '../../common/guards/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../../common/guards/rate-limit.guard';
import { AuthService } from '../auth/auth.service';
import type { AuditAs } from '../../common/interceptors/audit-log.interceptor';
import { MobileLoginService } from '../auth/mobile-login.service';
import {
  ConfirmMobileLoginDto,
  ExchangeMobileCodeDto,
  MobileLoginStartedDto,
  MobileLoginStateDto,
  MobileSessionDto,
  StartMobileLoginDto,
} from './dto/auth.dto';
import { MobileErrorDto } from './dto/error.dto';
import { MobileDevicesService } from './mobile-devices.service';
import { MobileExceptionFilter } from './mobile-exception.filter';
import { MobileApiEnabledGuard } from './mobile.guards';

/**
 * Sign-in of the mobile apps through the browser (MobileLoginService). The app never sees the password and no token
 * travels in a URL.
 *
 * 1. `start` (app): stores the app's nonce, answers with the dashboard page to open.
 * 2. `request`, `authorize`, `deny`, `confirm` (dashboard page /mobile-authorize, signed in): the user decides, and
 *    proves once more who they are, which makes the device's own session.
 * 3. `exchange` (app): one-time code + nonce for the tokens.
 */
@ApiTags('Sign-in')
@Controller('auth/mobile')
@UseFilters(MobileExceptionFilter)
@UseGuards(MobileApiEnabledGuard)
@ApiDefaultResponse({ type: MobileErrorDto, description: 'Any failure. `code` is stable; `message` is English.' })
export class MobileAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly login: MobileLoginService,
    private readonly devices: MobileDevicesService,
  ) {}

  @Post('start')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(120, 60) // per IP; high, because a mobile carrier puts many phones behind one
  @ApiOperation({ summary: 'Start a sign-in' })
  @ApiOkResponse({ type: MobileLoginStartedDto })
  startMobileLogin(@Body() dto: StartMobileLoginDto): Promise<MobileLoginStartedDto> {
    const { nonce, platform, deviceName, appVersion } = dto;
    return this.login.start(nonce, { platform, deviceName, appVersion });
  }

  @Get('request')
  @UseGuards(JwtAuthGuard, RateLimitGuard)
  @RateLimit(120, 60)
  @ApiExcludeEndpoint()
  getMobileLoginRequest(@Query() query: MobileLoginStateDto) {
    return this.login.request(query.state);
  }

  @Post('authorize')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @UseGuards(JwtAuthGuard, RateLimitGuard)
  @RateLimit(20, 60, 'user')
  @ApiExcludeEndpoint()
  async authorizeMobileLogin(
    @Body() dto: MobileLoginStateDto,
    @CurrentUser() user: JwtPayload,
    @Req() req: { headers?: Record<string, unknown> },
  ) {
    // As GET /auth/me: someone signing in for the first time has no account row yet, and the device needs one.
    await this.auth.ensureUserProfile(user.sub, user.email, {
      givenName: user.given_name,
      familyName: user.family_name,
      name: user.name,
    });
    return this.login.allow(dto.state, user.sub, bearerOf(req));
  }

  @Post('deny')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RateLimitGuard)
  @RateLimit(120, 60)
  @ApiExcludeEndpoint()
  denyMobileLogin(@Body() dto: MobileLoginStateDto) {
    return this.login.deny(dto.state);
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @UseGuards(JwtAuthGuard, RateLimitGuard)
  @RateLimit(10, 60, 'user')
  @ApiExcludeEndpoint()
  confirmMobileLogin(@Body() dto: ConfirmMobileLoginDto, @CurrentUser() user: JwtPayload, @Req() req: { ip?: string }) {
    const { id, password, totp, captchaAnswer, turnstileToken } = dto;
    return this.login.confirmPassword(id, user.sub, password, { totp, captchaAnswer, turnstileToken, ip: req.ip });
  }

  @Post('exchange')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @UseGuards(RateLimitGuard)
  @RateLimit(120, 60) // per IP, as `start`
  @ApiOperation({
    summary: 'Turn the one-time code into the session of this device',
    description:
      'A refused code is 404 `login_code_invalid`, and it is spent either way: start again. 429 `rate_limited` does not spend it: send it again after `Retry-After`.',
  })
  @ApiOkResponse({ type: MobileSessionDto })
  async exchangeMobileCode(@Body() dto: ExchangeMobileCodeDto, @Req() req: { ip?: string; auditAs?: AuditAs }): Promise<MobileSessionDto> {
    const { tokens, login, discard } = await this.login.exchange(dto.code, dto.nonce);
    req.auditAs = { actorUserId: login.userId };
    try {
      const { id, isNew } = await this.devices.register(login, dto.device);
      req.auditAs.resourceId = id;
      // Not awaited: the sign-in does not depend on it.
      if (isNew) void this.devices.announce(login, req.ip);
      return { deviceId: id, ...tokens };
    } catch (err) {
      // The code is spent and the app gets no tokens: do not leave a session behind that no device list shows.
      await discard();
      throw err;
    }
  }
}
