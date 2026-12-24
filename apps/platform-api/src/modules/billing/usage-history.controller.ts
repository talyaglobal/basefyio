import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { UsageHistoryService } from './usage-history.service';

/** Usage over time and against the plan, with the permission of `GET /billing/usage`. */
@Controller('billing')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class UsageHistoryController {
  constructor(private readonly history: UsageHistoryService) {}

  /** `teamId`: an organization, or `all` for every one of the caller's. `projectId` instead: one project. */
  @Scopes('billing:read')
  @Get('usage-history')
  getHistory(@Req() req: any, @Query('teamId') teamId?: string, @Query('projectId') projectId?: string, @Query('range') range?: string) {
    return this.history.history(req.user.sub, { teamId, projectId, range });
  }

  /** What is used of each plan limit, per organization. */
  @Scopes('billing:read')
  @Get('plan-usage')
  getPlanUsage(@Req() req: any, @Query('teamId') teamId?: string) {
    return this.history.planUsage(req.user.sub, { teamId });
  }
}
