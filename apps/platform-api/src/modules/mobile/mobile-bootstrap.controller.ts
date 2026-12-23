import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { MobileBootstrapDto } from './dto/bootstrap.dto';
import type { MobileClient } from './mobile-client';
import { MobileApi } from './mobile-api.decorator';
import { MobileBootstrapService } from './mobile-bootstrap.service';
import { MobileApiEnabledGuard, MobileClientGuard } from './mobile.guards';

@ApiTags('Session')
@Controller('mobile/v1')
@UseGuards(MobileApiEnabledGuard, MobileClientGuard, JwtAuthGuard)
@MobileApi()
export class MobileBootstrapController {
  constructor(private readonly service: MobileBootstrapService) {}

  @Get('bootstrap')
  @ApiOperation({ summary: 'Supported versions, feature flags, the signed-in user and their teams' })
  @ApiOkResponse({ type: MobileBootstrapDto })
  getBootstrap(@CurrentUser() user: JwtPayload, @Req() req: { mobileClient?: MobileClient }): Promise<MobileBootstrapDto> {
    return this.service.bootstrap(user, req.mobileClient);
  }
}
