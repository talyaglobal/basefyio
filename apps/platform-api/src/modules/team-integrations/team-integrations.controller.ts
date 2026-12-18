import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { TeamIntegrationsService } from './team-integrations.service';
import { CompleteTeamOAuthDto } from './dto/complete-oauth.dto';
import { TeamsService } from '../teams/teams.service';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { JwtOnly, Scopes } from '../api-tokens/scopes.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';

// Every route that reads a team's integration (and so uses its stored provider token) requires
// membership of that team; the routes that change it require canManageIntegrations.
@Controller('team-integrations')
export class TeamIntegrationsController {
  constructor(
    private readonly service: TeamIntegrationsService,
    private readonly teams: TeamsService,
  ) {}

  /**
   * Finishes a GitHub, Vercel or Buildfyio connection. The provider sends the browser to the unauthenticated
   * callback, which only checks the state and passes the code on to the dashboard; the dashboard
   * posts it here with the user's session. The state must name this same user, and the user must
   * still be allowed to manage the team's integrations.
   */
  @Post('oauth/complete')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @JwtOnly()
  async completeOAuth(
    @Body() body: CompleteTeamOAuthDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.completeOAuth(
      body?.provider,
      body?.code,
      body?.state,
      user.sub,
      (teamId, userId) => this.teams.assertPermission(teamId, userId, 'canManageIntegrations').then(() => undefined),
    );
  }

  // ── GitHub ──────────────────────────────────────────────────

  @Get(':teamId/github/status')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async getGitHubStatus(@Param('teamId') teamId: string, @CurrentUser() user: JwtPayload) {
    await this.teams.assertMember(teamId, user.sub);
    return this.service.getGitHubStatus(teamId);
  }

  @Get(':teamId/github/connect-url')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async getGitHubConnectUrl(
    @Param('teamId') teamId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    const url = await this.service.getGitHubConnectUrl(teamId, user.sub);
    return { url };
  }

  @Get('github/callback')
  async githubCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    // `error=access_denied` is the user pressing Cancel on GitHub's screen (#309).
    const redirectUrl = await this.service.handleGitHubCallback(code, state, error);
    return res.redirect(redirectUrl);
  }

  @Post(':teamId/github/connect-pat')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:write')
  async connectGitHubWithPat(
    @Param('teamId') teamId: string,
    @Body('token') token: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    await this.service.connectGitHubWithPat(teamId, token);
    return { connected: true };
  }

  @Delete(':teamId/github')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:write')
  async disconnectGitHub(
    @Param('teamId') teamId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    return this.service.disconnectGitHub(teamId);
  }

  @Get(':teamId/github/repos')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async listGitHubRepos(@Param('teamId') teamId: string, @CurrentUser() user: JwtPayload) {
    await this.teams.assertMember(teamId, user.sub);
    return this.service.listGitHubRepos(teamId);
  }

  @Get(':teamId/github/branches')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async listGitHubBranches(
    @Param('teamId') teamId: string,
    @Query('owner') owner: string,
    @Query('repo') repo: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertMember(teamId, user.sub);
    return this.service.listGitHubBranches(teamId, owner, repo);
  }

  // ── Vercel ──────────────────────────────────────────────────

  @Get(':teamId/vercel/status')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async getVercelStatus(@Param('teamId') teamId: string, @CurrentUser() user: JwtPayload) {
    await this.teams.assertMember(teamId, user.sub);
    return this.service.getVercelStatus(teamId);
  }

  @Get(':teamId/vercel/connect-url')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async getVercelConnectUrl(
    @Param('teamId') teamId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    const url = await this.service.getVercelConnectUrl(teamId, user.sub);
    return { url };
  }

  @Get('vercel/callback')
  async vercelCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const redirectUrl = await this.service.handleVercelCallback(code, state);
    return res.redirect(redirectUrl);
  }

  @Post(':teamId/vercel/connect')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:write')
  async connectVercel(
    @Param('teamId') teamId: string,
    @Body('token') token: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    return this.service.connectVercelWithToken(teamId, token);
  }

  @Delete(':teamId/vercel')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:write')
  async disconnectVercel(
    @Param('teamId') teamId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    return this.service.disconnectVercel(teamId);
  }

  @Get(':teamId/vercel/projects')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async listVercelProjects(@Param('teamId') teamId: string, @CurrentUser() user: JwtPayload) {
    await this.teams.assertMember(teamId, user.sub);
    return this.service.listVercelProjects(teamId);
  }

  // ── Buildfyio ───────────────────────────────────────────────

  @Get(':teamId/buildfyio/status')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async getBuildfyioStatus(@Param('teamId') teamId: string, @CurrentUser() user: JwtPayload) {
    await this.teams.assertMember(teamId, user.sub);
    return this.service.getBuildfyioStatus(teamId);
  }

  /** "Connect with Buildfyio": the authorize URL (PKCE S256; the verifier stays in the sealed state). */
  @Get(':teamId/buildfyio/connect-url')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async getBuildfyioConnectUrl(
    @Param('teamId') teamId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    const url = await this.service.getBuildfyioConnectUrl(teamId, user.sub);
    return { url };
  }

  @Get('buildfyio/callback')
  async buildfyioCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    // The user who started the flow must still be allowed to change the team's integrations.
    const redirectUrl = await this.service.handleBuildfyioCallback(code, state, error, (teamId, userId) =>
      this.teams.assertPermission(teamId, userId, 'canManageIntegrations').then(() => undefined),
    );
    return res.redirect(redirectUrl);
  }

  @Post(':teamId/buildfyio/connect')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:write')
  async connectBuildfyio(
    @Param('teamId') teamId: string,
    @Body('token') token: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    return this.service.connectBuildfyioWithToken(teamId, token);
  }

  @Delete(':teamId/buildfyio')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:write')
  async disconnectBuildfyio(
    @Param('teamId') teamId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertPermission(teamId, user.sub, 'canManageIntegrations');
    return this.service.disconnectBuildfyio(teamId);
  }

  /** Workspaces and projects reachable with the team's stored token (never returned). */
  @Get(':teamId/buildfyio/projects')

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)

  @Scopes('integrations:read')
  async listBuildfyioProjects(
    @Param('teamId') teamId: string,
    @Query('orgId') orgId: string | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.teams.assertMember(teamId, user.sub);
    return this.service.listBuildfyioProjects(teamId, orgId);
  }
}
