import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { parseIntQuery } from '../../common/utils/query-int';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { ProjectOverviewService } from './project-overview.service';

/** What the dashboard's Overview lists across projects. `teamId` is an organization, or `all`. */
@Controller('overview')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class ProjectOverviewController {
  constructor(private readonly overview: ProjectOverviewService) {}

  @Scopes('projects:read')
  @Get('attention')
  attention(@CurrentUser() user: JwtPayload, @Query('teamId') teamId?: string) {
    return this.overview.attention(user.sub, teamId);
  }

  @Scopes('logs:read')
  @Get('activity')
  activity(@CurrentUser() user: JwtPayload, @Query('teamId') teamId?: string, @Query('limit') limit?: string) {
    return this.overview.activity(user.sub, teamId, parseIntQuery('limit', limit));
  }
}
