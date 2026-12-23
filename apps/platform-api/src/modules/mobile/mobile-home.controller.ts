import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { MobileHomeDto } from './dto/home.dto';
import { TeamQueryDto } from './dto/team-query.dto';
import { MobileApi } from './mobile-api.decorator';
import { MobileHomeService } from './mobile-home.service';
import { MobileApiEnabledGuard, MobileClientGuard } from './mobile.guards';

@ApiTags('Home')
@Controller('mobile/v1/home')
@UseGuards(MobileApiEnabledGuard, MobileClientGuard, JwtAuthGuard)
@MobileApi()
export class MobileHomeController {
  constructor(private readonly service: MobileHomeService) {}

  @Get()
  @ApiOperation({
    summary: 'Project counts, unread notifications, plan usage and platform status',
    description:
      '`usage` is left out when the role of the user may not see billing, `platform` when the status could not be read. `unreadNotifications` counts every team of the user.',
  })
  @ApiOkResponse({ type: MobileHomeDto })
  getHome(@Query() query: TeamQueryDto, @CurrentUser() user: JwtPayload): Promise<MobileHomeDto> {
    return this.service.home(query.teamId, user.sub);
  }
}
