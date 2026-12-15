import { Body, Controller, Get, Param, Put, Req, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FunctionsPlansService } from './functions-plans.service';
import { viaOf } from './edge-functions.controller';

/**
 * The project switch of Functions (project settings) and its plan facts. Registered before
 * EdgeFunctionsController so `settings` is never read as a function name (also a reserved slug).
 * 404 while the server switch or the kill flag is off, like every functions route.
 */
@Controller('projects/:projectId/functions')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class FunctionsSwitchController {
  constructor(private readonly plans: FunctionsPlansService) {}

  @Scopes('functions:read')
  @Get('settings')
  settings(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.plans.settings(projectId, user?.sub);
  }

  /** Body: `{ "enabled": true | false }`. */
  @Scopes('functions:write')
  @Put('settings')
  setSwitch(@Param('projectId') projectId: string, @Body() body: { enabled?: unknown }, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.plans.setSwitch(projectId, body?.enabled, user?.sub, viaOf(req));
  }
}

/** The Functions line of the Billing / Usage page: plan limits and this month's calls per project. */
@Controller('teams/:teamId/functions')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class TeamFunctionsUsageController {
  constructor(private readonly plans: FunctionsPlansService) {}

  @Scopes('functions:read')
  @Get('usage')
  usage(@Param('teamId') teamId: string, @CurrentUser() user: JwtPayload) {
    return this.plans.teamUsage(teamId, user?.sub);
  }
}
