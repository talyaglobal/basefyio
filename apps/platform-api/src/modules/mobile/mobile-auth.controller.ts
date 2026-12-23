import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiDefaultResponse, ApiExcludeEndpoint, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard, bearerOf } from '../../common/guards/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../../common/guards/rate-limit.guard';
import { AuthService } from '../auth/auth.service';
import {
  AuthorizeMobileLoginDto,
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
 * Sign-in of the mobile apps: the browser login of the CLI (AuthController `cli-*`) with the app as its target.
 * The app never sees the password and no token travels in a URL.
 *
 * 1. `start` (app): stores the app's nonce, answers with the dashboard page to open.
 * 2. `request`, `authorize`, `deny` (dashboard page /mobile-authorize, signed in): the user decides.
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
    private readonly devices: MobileDevicesService,
  ) {}

  @Post('start')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(20, 60) // per IP, as POST /auth/cli-login-state
  @ApiOperation({ summary: 'Start a sign-in' })
  @ApiOkResponse({ type: MobileLoginStartedDto })
  startMobileLogin(@Body() dto: StartMobileLoginDto): Promise<MobileLoginStartedDto> {
    const { nonce, platform, deviceName, appVersion } = dto;
    return this.auth.startMobileLogin(nonce, { platform, deviceName, appVersion });
  }

  @Get('request')
  @UseGuards(JwtAuthGuard)
  @ApiExcludeEndpoint()
  getMobileLoginRequest(@Query() query: MobileLoginStateDto) {
    return this.auth.getMobileLoginRequest(query.state);
  }

  @Post('authorize')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @UseGuards(JwtAuthGuard)
  @ApiExcludeEndpoint()
  async authorizeMobileLogin(
    @Body() dto: AuthorizeMobileLoginDto,
    @CurrentUser() user: JwtPayload,
    @Req() req: { headers?: Record<string, unknown> },
  ) {
    // As GET /auth/me: someone signing in for the first time has no account row yet, and the device needs one.
    await this.auth.ensureUserProfile(user.sub, user.email, {
      givenName: user.given_name,
      familyName: user.family_name,
      name: user.name,
    });
    return this.auth.authorizeMobileLogin(dto.state, user.sub, bearerOf(req), dto.refreshToken);
  }

  @Post('deny')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiExcludeEndpoint()
  denyMobileLogin(@Body() dto: MobileLoginStateDto) {
    return this.auth.denyMobileLogin(dto.state);
  }

  @Post('exchange')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Turn the one-time code into the session of this device',
    description: 'Any failure is 404 `login_code_invalid`, and the code is spent either way: start again.',
  })
  @ApiOkResponse({ type: MobileSessionDto })
  async exchangeMobileCode(@Body() dto: ExchangeMobileCodeDto): Promise<MobileSessionDto> {
    const { tokens, login } = await this.auth.exchangeMobileCode(dto.code, dto.nonce);
    try {
      return { deviceId: await this.devices.register(login, dto.device), ...tokens };
    } catch (err) {
      // The code is spent and the app gets no tokens: do not leave a session behind that no device list shows.
      if (login.sessionId) await this.auth.discardMobileSession(tokens.refreshToken);
      throw err;
    }
  }
}
