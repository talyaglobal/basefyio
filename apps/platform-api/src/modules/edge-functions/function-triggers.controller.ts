import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FunctionTriggersService } from './function-triggers.service';

/**
 * Event triggers of a function and their deliveries (Stage 16). Like schedules: reading needs functions:read;
 * creating or changing a trigger and running events again make code run with the service key, so a token needs the
 * scopes that deploy code (functions:write + secrets:write); removing a trigger needs functions:write.
 */
const RUNS_CODE_SCOPES = ['functions:write', 'secrets:write'] as const;

function via(req: any): 'session' | 'token' {
  return req?.platformToken ? 'token' : 'session';
}

@Controller('projects/:projectId/functions/:slug')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class FunctionTriggersController {
  constructor(private readonly triggers: FunctionTriggersService) {}

  @Scopes('functions:read')
  @Get('triggers')
  list(@Param('projectId') projectId: string, @Param('slug') slug: string, @CurrentUser() user: JwtPayload) {
    return this.triggers.list(projectId, slug, user?.sub);
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Post('triggers')
  @HttpCode(201)
  create(@Param('projectId') projectId: string, @Param('slug') slug: string, @Body() body: unknown, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.triggers.create(projectId, slug, body, user?.sub, via(req));
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Patch('triggers/:id')
  update(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.triggers.update(projectId, slug, id, body, user?.sub, via(req));
  }

  @Scopes('functions:write')
  @Delete('triggers/:id')
  remove(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('id') id: string, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.triggers.remove(projectId, slug, id, user?.sub, via(req));
  }

  /** Deliveries of the function's triggers and asynchronous calls; `?status=dead` is the dead-letter list. */
  @Scopes('functions:read')
  @Get('events')
  events(@Param('projectId') projectId: string, @Param('slug') slug: string, @Query() q: Record<string, string>, @CurrentUser() user: JwtPayload) {
    return this.triggers.listEvents(projectId, slug, q, user?.sub);
  }

  /** Every dead event of the function runs again (500 at most per request). Declared before `events/:id`. */
  @Scopes(...RUNS_CODE_SCOPES)
  @Post('events/retry-dead')
  @HttpCode(200)
  retryDead(@Param('projectId') projectId: string, @Param('slug') slug: string, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.triggers.retry(projectId, slug, 'dead', user?.sub, via(req));
  }

  @Scopes('functions:read')
  @Get('events/:id')
  event(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.triggers.getEvent(projectId, slug, id, user?.sub);
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Post('events/:id/retry')
  @HttpCode(200)
  retry(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('id') id: string, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.triggers.retry(projectId, slug, id, user?.sub, via(req));
  }
}
