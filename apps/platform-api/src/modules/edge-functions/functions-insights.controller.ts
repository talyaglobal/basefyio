import { Body, Controller, Get, Param, Put, Query, Res, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FunctionsInsightsService } from './functions-insights.service';
import { sendStream } from '../../common/utils/send-stream';

/**
 * Usage, egress allow-list, version sources, invocations and logs of a project's functions. Registered
 * before EdgeFunctionsController so that `usage` and `egress` are not read as function names (both are
 * reserved slugs as well).
 */
@Controller('projects/:projectId/functions')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class FunctionsInsightsController {
  constructor(private readonly insights: FunctionsInsightsService) {}

  @Scopes('functions:read')
  @Get('usage')
  usage(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.insights.usage(projectId, user?.sub);
  }

  @Scopes('functions:read')
  @Get('egress')
  egress(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.insights.egress(projectId, user?.sub);
  }

  /** Changes what deployed code can reach, so it needs the credentials scope as well. */
  @Scopes('functions:write', 'secrets:write')
  @Put('egress')
  setEgress(@Param('projectId') projectId: string, @Body() body: unknown, @CurrentUser() user: JwtPayload) {
    return this.insights.setEgress(projectId, body, user?.sub);
  }

  /** Stage 17: the direct database path (BASEFYIO_DB_URL); `egress` is a reserved slug, so this path is ours. */
  @Scopes('functions:read')
  @Get('egress/database')
  database(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.insights.database(projectId, user?.sub);
  }

  /** Gives deployed code a database login: the credentials scope as well. */
  @Scopes('functions:write', 'secrets:write')
  @Put('egress/database')
  setDatabase(@Param('projectId') projectId: string, @Body() body: unknown, @CurrentUser() user: JwtPayload) {
    return this.insights.setDatabase(projectId, body, user?.sub);
  }

  @Scopes('functions:read')
  @Get(':slug/versions/:version/source')
  async source(
    @Param('projectId') projectId: string,
    @Param('slug') slug: string,
    @Param('version') version: string,
    @CurrentUser() user: JwtPayload,
    @Res() res: any,
  ) {
    const { stream, size } = await this.insights.source(projectId, slug, version, user?.sub);
    res.setHeader('content-type', 'application/gzip');
    res.setHeader('content-length', String(size));
    res.setHeader('content-disposition', `attachment; filename="${slug.replace(/[^a-z0-9_-]/g, '')}-v${Number(version)}.tar.gz"`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cache-control', 'private, no-store');
    sendStream(res, stream as any);
  }

  @Scopes('functions:read')
  @Get(':slug/invocations')
  list(@Param('projectId') projectId: string, @Param('slug') slug: string, @Query() q: Record<string, unknown>, @CurrentUser() user: JwtPayload) {
    return this.insights.list(projectId, slug, q, user?.sub);
  }

  @Scopes('functions:read')
  @Get(':slug/invocations/:invocationId')
  get(@Param('projectId') projectId: string, @Param('slug') slug: string, @Param('invocationId') id: string, @CurrentUser() user: JwtPayload) {
    return this.insights.get(projectId, slug, id, user?.sub);
  }

  @Scopes('functions:read')
  @Get(':slug/metrics')
  metrics(@Param('projectId') projectId: string, @Param('slug') slug: string, @Query('range') range: string, @CurrentUser() user: JwtPayload) {
    return this.insights.metrics(projectId, slug, range, user?.sub);
  }

  @Scopes('functions:read')
  @Get(':slug/logs')
  logs(@Param('projectId') projectId: string, @Param('slug') slug: string, @Query() q: Record<string, unknown>, @CurrentUser() user: JwtPayload) {
    return this.insights.logs(projectId, slug, q, user?.sub);
  }
}
