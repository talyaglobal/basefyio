import { Controller, Get, Headers, Query, Req, Res, UseFilters } from '@nestjs/common';
import { Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';
import { GoTrueError, GoTrueExceptionFilter } from './supabase-auth-compat.filter';
import { SUPABASE_COMPAT_DISABLED } from '../../common/guards/supabase-compat.guard';
import { PROJECT_DEACTIVATED_MESSAGE, isProjectHeld } from '../../common/project-hold';
import { ensureOpenForRequest, type MaybeRefusedRequest } from '../../common/project-wake/closed-project-answer';
import { ProjectWakeService } from '../../common/project-wake/project-wake.service';

/**
 * `GET /api/auth/v1/authorize` — where `signInWithOAuth` sends the browser.
 *
 * No guard, on purpose and in its own file (the reasoning in
 * project-oauth-callback.controller.ts applies). The browser arrives by
 * navigation, so the only key it can carry is one in the query string; an app
 * whose `supabaseUrl` is `https://api.basefyio.com/api/p/<projectId>` carries
 * none at all, and names the project through the path instead (main.ts turns
 * that prefix into the `x-bf-project` header). The project is taken from one
 * of those two and nothing else — never from `redirect_to` or the Referer,
 * which anyone can set.
 *
 * The anon key opens a closed project (asleep, or deactivated by a team member),
 * as it does on every keyed route: the sign-in page needs the project's realm.
 * The path alone opens nothing, because project ids are not secret.
 */
@Controller('auth/v1')
@UseFilters(GoTrueExceptionFilter)
export class SupabaseAuthOpenController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: SupabaseAuthCompatService,
    private readonly wake: ProjectWakeService,
  ) {}

  @Get('authorize')
  async authorize(
    @Req() req: Request,
    @Res() res: Response,
    @Query('provider') provider?: string,
    @Query('redirect_to') redirectTo?: string,
    @Query('code_challenge') codeChallenge?: string,
    @Query('code_challenge_method') codeChallengeMethod?: string,
    @Query('prompt') prompt?: string,
    @Query('apikey') queryKey?: string,
    @Headers('apikey') headerKey?: string,
    @Headers('x-bf-project') projectHeader?: string,
  ) {
    const projectId = await this.resolveProject(req, headerKey || queryKey, projectHeader);
    const url = await this.auth.authorizeUrl(projectId, {
      provider,
      redirect_to: redirectTo,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
      prompt,
    });
    res.redirect(302, url);
  }

  private async resolveProject(req: Request, apiKey: string | undefined, projectHeader: string | undefined): Promise<string> {
    if (apiKey) {
      // Only the anon key: the service key must never travel in a URL, and a browser is
      // the only caller here.
      const project = await this.prisma.project.findFirst({
        where: { anonKey: apiKey, status: { in: ['ACTIVE', 'PAUSED'] } },
        select: { id: true, supabaseCompat: true, status: true, deactivatedAt: true, keycloakRealm: true },
      });
      if (!project) throw new GoTrueError(401, 'no_api_key', 'Invalid API key');
      if (!project.supabaseCompat) throw new GoTrueError(404, 'not_found', SUPABASE_COMPAT_DISABLED);
      if (project.status !== 'ACTIVE' && (await ensureOpenForRequest(this.wake, req, project, 'sign_in')) === 'gone') {
        throw new GoTrueError(401, 'no_api_key', 'Invalid API key');
      }
      return project.id;
    }
    if (projectHeader) {
      const project = await this.prisma.project.findFirst({
        where: { id: projectHeader, status: { in: ['ACTIVE', 'PAUSED'] } },
        select: { id: true, supabaseCompat: true, status: true, deactivatedAt: true },
      });
      if (!project) throw new GoTrueError(404, 'not_found', 'Project not found');
      if (isProjectHeld(project)) {
        (req as MaybeRefusedRequest).projectStayedClosed = true;
        throw new GoTrueError(423, 'project_deactivated', PROJECT_DEACTIVATED_MESSAGE);
      }
      if (!project.supabaseCompat) throw new GoTrueError(404, 'not_found', SUPABASE_COMPAT_DISABLED);
      return project.id;
    }
    throw new GoTrueError(401, 'no_api_key', 'No API key found in request');
  }
}
