import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FunctionSchedulesService } from './function-schedules.service';

/**
 * Cron schedules of a function (Stage 4). Changing one needs the credentials permission, as any function change.
 * A schedule runs the code with the service key, so a token creates or changes one only with the scopes that
 * deploy code (functions:write + secrets:write); removing one, like removing a function, needs functions:write.
 */
const RUNS_CODE_SCOPES = ['functions:write', 'secrets:write'] as const;
@Controller('projects/:projectId/functions/:slug/schedules')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class FunctionSchedulesController {
  constructor(private readonly schedules: FunctionSchedulesService) {}

  @Scopes('functions:read')
  @Get()
  list(@Param('projectId') projectId: string, @Param('slug') slug: string, @CurrentUser() user: JwtPayload) {
    return this.schedules.list(projectId, slug, user?.sub);
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Post()
  @HttpCode(201)
  create(@Param('projectId') projectId: string, @Param('slug') slug: string, @Body() body: unknown, @CurrentUser() user: JwtPayload) {
    return this.schedules.create(projectId, slug, body, user?.sub);
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Patch(':id')
  update(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() user: JwtPayload) {
    return this.schedules.update(projectId, slug, id, body, user?.sub);
  }

  /** Run a schedule now, in the background (202). It runs code with the service key, so it needs the deploy scopes. */
  @Scopes(...RUNS_CODE_SCOPES)
  @Post(':id/run')
  @HttpCode(202)
  run(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.schedules.runNow(projectId, slug, id, user?.sub);
  }

  @Scopes('functions:write')
  @Delete(':id')
  remove(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.schedules.remove(projectId, slug, id, user?.sub);
  }
}
