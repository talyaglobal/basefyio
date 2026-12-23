import {
  Controller,
  Get,
  Put,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Headers,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IntegrationsService } from './integrations.service';
import { ConnectGitHubDto } from './dto/connect-github.dto';
import { ConnectVercelDto } from './dto/connect-vercel.dto';
import { ConnectBuildfyioDto } from './dto/connect-buildfyio.dto';
import { RepoMigrationsSelectionDto } from './dto/repo-migrations.dto';
import { RepoMigrationsService } from './repo-migrations.service';
import { ProviderToken } from '../../common/decorators/provider-token.decorator';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';

/**
 * The scopes of the platform API token behind a request; undefined for a dashboard session. A sync
 * pushes the project's credentials only for a token that also holds secrets:read.
 */
function tokenScopes(req: { platformToken?: { scopes: string[] } }): string[] | undefined {
  return req?.platformToken ? req.platformToken.scopes ?? [] : undefined;
}

@Controller('projects/:projectId/integrations')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class IntegrationsController {
  constructor(
    private readonly service: IntegrationsService,
    private readonly repoMigrations: RepoMigrationsService,
  ) {}

  // ── GitHub ──────────────────────────────────────────

  @Scopes('integrations:write')
  @Put('github')
  async connectGitHub(
    @Param('projectId') projectId: string,
    @Body() body: ConnectGitHubDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.connectGitHub(projectId, user.sub, {
      token: body.token,
      owner: body.owner,
      repo: body.repo,
      branch: body.branch,
      useTeamToken: body.useTeamToken,
      teamId: body.teamId,
    });
  }

  @Scopes('integrations:write')
  @Delete('github')
  async disconnectGitHub(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.disconnectGitHub(projectId, user.sub);
  }

  @Scopes('integrations:read')
  @Get('github')
  async getGitHubStatus(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getGitHubStatus(projectId, user.sub);
  }

  @Scopes('integrations:read')
  @Get('github/repos')
  async listGitHubRepos(
    @Param('projectId') projectId: string,
    @ProviderToken() token: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.listGitHubRepos(projectId, user.sub, token);
  }

  @Scopes('integrations:read')
  @Get('github/commits')
  async getGitHubCommits(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getGitHubCommits(projectId, user.sub);
  }

  @Scopes('integrations:read')
  @Get('github/branches')
  async getGitHubBranches(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getGitHubBranches(projectId, user.sub);
  }

  @Scopes('integrations:read')
  @Get('github/branches/preview')
  async previewGitHubBranches(
    @Param('projectId') projectId: string,
    @ProviderToken() token: string,
    @Query('owner') owner: string,
    @Query('repo') repo: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.previewGitHubBranches(projectId, user.sub, token, owner, repo);
  }

  // ── GitHub migrations (#330) ────────────────────────
  // Never applied automatically: list, dry-run and apply are separate calls, and apply
  // runs the dry run of the whole selection first.

  @Scopes('integrations:read')
  @Get('github/migrations')
  async listRepoMigrations(
    @Param('projectId') projectId: string,
    @Query('path') path: string | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.repoMigrations.list(projectId, user.sub, path);
  }

  // The dry run executes the scripts against the database too: same gate as apply.
  @PlanGate('db_write')
  @Scopes('integrations:write', 'sql:run')
  @Post('github/migrations/dry-run')
  async dryRunRepoMigrations(
    @Param('projectId') projectId: string,
    @Body() body: RepoMigrationsSelectionDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.repoMigrations.dryRun(projectId, user.sub, body.path, body.files);
  }

  @PlanGate('db_write')
  @Scopes('integrations:write', 'sql:run')
  @Post('github/migrations/apply')
  async applyRepoMigrations(
    @Param('projectId') projectId: string,
    @Body() body: RepoMigrationsSelectionDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.repoMigrations.apply(projectId, user.sub, body.path, body.files);
  }

  // ── Vercel ──────────────────────────────────────────

  @Scopes('integrations:write')
  @Put('vercel')
  async connectVercel(
    @Param('projectId') projectId: string,
    @Body() body: ConnectVercelDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.connectVercel(projectId, user.sub, {
      token: body.token,
      projectId: body.projectId,
      teamId: body.teamId,
      useTeamToken: body.useTeamToken,
      sourceTeamId: body.sourceTeamId,
    });
  }

  @Scopes('integrations:write')
  @Delete('vercel')
  async disconnectVercel(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.disconnectVercel(projectId, user.sub);
  }

  @Scopes('integrations:read')
  @Get('vercel')
  async getVercelStatus(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getVercelStatus(projectId, user.sub);
  }

  @Scopes('integrations:read')
  @Get('vercel/projects')
  async listVercelProjects(
    @Param('projectId') projectId: string,
    @ProviderToken() token: string,
    @Query('teamId') teamId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.listVercelProjects(projectId, user.sub, token, teamId);
  }

  @Scopes('integrations:read')
  @Get('vercel/deployments')
  async getVercelDeployments(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getVercelDeployments(projectId, user.sub);
  }

  @Scopes('integrations:write')
  @Post('vercel/sync-env')
  async syncEnvToVercel(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
    @Req() req: { platformToken?: { scopes: string[] } },
  ) {
    return this.service.syncEnvToVercel(projectId, user.sub, tokenScopes(req));
  }

  // ── Buildfyio ───────────────────────────────────────

  @Scopes('integrations:write')
  @Put('buildfyio')
  async connectBuildfyio(
    @Param('projectId') projectId: string,
    @Body() body: ConnectBuildfyioDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.connectBuildfyio(projectId, user.sub, {
      token: body.token,
      orgId: body.orgId,
      projectId: body.projectId,
    });
  }

  @Scopes('integrations:write')
  @Delete('buildfyio')
  async disconnectBuildfyio(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.disconnectBuildfyio(projectId, user.sub);
  }

  @Scopes('integrations:read')
  @Get('buildfyio')
  async getBuildfyioStatus(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getBuildfyioStatus(projectId, user.sub);
  }

  /** The token travels in the X-Buildfyio-Token header, never in the URL. */
  @Scopes('integrations:read')
  @Get('buildfyio/projects')
  async listBuildfyioProjects(
    @Param('projectId') projectId: string,
    @Headers('x-buildfyio-token') token: string | undefined,
    @Query('orgId') orgId: string | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.listBuildfyioProjects(projectId, user.sub, token, orgId);
  }

  @Scopes('integrations:read')
  @Get('buildfyio/deployments')
  async getBuildfyioDeployments(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getBuildfyioDeployments(projectId, user.sub);
  }

  @Scopes('integrations:write')
  @Post('buildfyio/sync-env')
  async syncEnvToBuildfyio(
    @Param('projectId') projectId: string,
    @CurrentUser() user: JwtPayload,
    @Req() req: { platformToken?: { scopes: string[] } },
  ) {
    return this.service.syncEnvToBuildfyio(projectId, user.sub, tokenScopes(req));
  }
}
