import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FunctionsRootService } from './functions-root.service';

/**
 * Root console for Functions (Stage 19): overview with top consumers and abuse signals, suspend and unsuspend a
 * project's Functions, the egress host log, and the platform flag that starts new projects with Functions on.
 * ROOT only. Works while the gates are closed, so an operator can act before and after opening.
 */
@Controller('admin/console/functions')
@UseGuards(JwtAuthGuard, RootRoleGuard)
export class FunctionsRootController {
  constructor(private readonly root: FunctionsRootService) {}

  @Get()
  overview() {
    return this.root.overview();
  }

  @Get('top-consumers')
  top(@Query('limit') limit?: string) {
    return this.root.topConsumers(Number(limit) || 20);
  }

  @Get('signals')
  signals() {
    return this.root.abuseSignals();
  }

  @Get('egress')
  egress(@Query('days') days?: string, @Query('projectId') projectId?: string) {
    if (projectId !== undefined && !/^[0-9a-f-]{36}$/i.test(projectId)) throw new BadRequestException('projectId must be a UUID');
    return this.root.egressLog({ days, projectId });
  }

  /** Body: `{ "reason": "..." }` (shown to the project owner). Effective on the next call on every replica. */
  @Post('projects/:id/suspend')
  @HttpCode(200)
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }, @CurrentUser() user: JwtPayload) {
    return this.root.suspend(id, body?.reason, user.sub);
  }

  @Post('projects/:id/unsuspend')
  @HttpCode(200)
  unsuspend(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.root.unsuspend(id, user.sub);
  }

  /** Body: `{ "enabled": true | false }`. Off by default; turned on at the GA gate (Stage 21). */
  @Put('default-on-for-new-projects')
  setDefaultOn(@Body() body: { enabled?: unknown }, @CurrentUser() user: JwtPayload) {
    return this.root.setDefaultOnForNewProjects(body?.enabled, user.sub);
  }
}
