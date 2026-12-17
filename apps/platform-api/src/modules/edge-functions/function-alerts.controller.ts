import { Body, Controller, Get, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FunctionAlertsService } from './function-alerts.service';

/**
 * Alert settings of a project's functions (Stage 18): mail to the owners and extra addresses, a signed webhook,
 * error rate, failed schedules and quota. A path of its own (like function-secrets), so no function name is reserved.
 */
@Controller('projects/:projectId/function-alerts')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class FunctionAlertsController {
  constructor(private readonly alerts: FunctionAlertsService) {}

  @Scopes('functions:read')
  @Get()
  get(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.alerts.settings(projectId, user?.sub);
  }

  @Scopes('functions:write')
  @Put()
  update(@Param('projectId') projectId: string, @Body() body: unknown, @CurrentUser() user: JwtPayload) {
    return this.alerts.update(projectId, body, user?.sub);
  }

  @Scopes('functions:write')
  @Post('rotate-secret')
  @HttpCode(200)
  rotate(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.alerts.rotateSecret(projectId, user?.sub);
  }

  @Scopes('functions:write')
  @Post('test')
  @HttpCode(200)
  test(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.alerts.test(projectId, user?.sub);
  }
}
