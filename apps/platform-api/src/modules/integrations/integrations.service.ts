import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { GitHubService, isRepoName } from './github.service';
import { VercelService } from './vercel.service';
import { BuildfyioEnvVar, BuildfyioProject, BuildfyioService, BuildfyioUnauthorizedException } from './buildfyio.service';
import { BuildfyioTeamTokenService } from './buildfyio-team-token.service';
import { openBuildfyioToken, sealBuildfyioToken } from './buildfyio-token';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from '../projects/project-activity.service';
import {
  buildPostgresUri,
  getPgbouncerClientEndpoints,
  getPostgresDirectClientEndpoints,
} from '../projects/postgres-uri.util';
import { roleAllows, roleMayRevealCredentials } from '../teams/role-permissions';
import { coded } from '../../common/errors/coded';
import { codeBeside, integrationNoticeCode } from '../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../common/text-codes/text-codes';

/** Synced variables that carry a credential: pushed only by callers who may reveal credentials. */
const CREDENTIAL_ENV_KEYS = new Set(['BASEFYIO_SERVICE_ROLE_KEY', 'DATABASE_URL', 'DIRECT_URL']);

/** The project columns the synced variables are built from. */
type EnvVarSource = {
  id: string;
  dbUser: string;
  dbPassword: string;
  dbName: string;
  anonKey: string;
  serviceKey: string;
};

/** What a sync without the credentials permission tells the caller. */
const SKIPPED_NOTICE =
  'The service role key and database URLs were not synced: your role cannot reveal this project\'s credentials.';

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GitHubService,
    private readonly vercel: VercelService,
    private readonly activity: ProjectActivityService,
    private readonly config: ConfigService,
    private readonly buildfyio: BuildfyioService,
    private readonly buildfyioTeamTokens: BuildfyioTeamTokenService,
  ) {}

  private async getProjectWithAccess(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));

    return project;
  }

  /**
   * Linking a project to a Vercel or Buildfyio project, and unlinking it, decides where its
   * variables are pushed, so it needs the team's "manage integrations" permission, as the team connections do.
   */
  private async assertCanManageIntegrations(teamId: string, userId: string): Promise<void> {
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
      select: { role: true },
    });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    if (!(await roleAllows(this.prisma, teamId, member.role, 'canManageIntegrations'))) {
      throw new ForbiddenException(
        coded('INTEGRATION_ROLE', 'Your role cannot connect or disconnect deployment integrations in this organization. Ask an owner or admin, or for the "Manage integrations" permission.'),
      );
    }
  }

  /**
   * May this caller push the project's credentials (service key, database URLs) to a deployment
   * target? The same rule as revealing them in the dashboard; an API token also needs the
   * secrets:read scope. `tokenScopes` is undefined for a dashboard session.
   */
  private async mayPushCredentials(teamId: string, userId: string, tokenScopes?: string[]): Promise<boolean> {
    if (tokenScopes && !tokenScopes.includes('secrets:read')) return false;
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
      select: { role: true },
    });
    if (!member) return false;
    return roleMayRevealCredentials(this.prisma, teamId, member.role);
  }

  /**
   * The variables a sync pushes: all of them when the caller may push credentials, otherwise the
   * public ones only (URL, anon key, project id); the rest are listed as skipped and left as they
   * are on the target.
   */
  private async varsForSync(
    project: EnvVarSource & { teamId: string },
    userId: string,
    tokenScopes?: string[],
  ): Promise<{ vars: Record<string, string>; skipped: string[] }> {
    const all = this.projectEnvVars(project);
    if (await this.mayPushCredentials(project.teamId, userId, tokenScopes)) {
      return { vars: all, skipped: [] };
    }
    const vars: Record<string, string> = {};
    const skipped: string[] = [];
    for (const [key, value] of Object.entries(all)) {
      if (CREDENTIAL_ENV_KEYS.has(key)) skipped.push(key);
      else vars[key] = value;
    }
    return { vars, skipped };
  }

  /**
   * The team whose stored OAuth token a project may borrow: only the project's own team.
   * The body names the team, so without this a caller could copy any team's GitHub or
   * Vercel token onto a project they belong to. Membership of the project's team is
   * already checked by getProjectWithAccess.
   */
  private async getOwnTeamForToken(projectTeamId: string, requestedTeamId?: string) {
    if (requestedTeamId && requestedTeamId !== projectTeamId) {
      throw new ForbiddenException(coded('INTEGRATION_OTHER_TEAM', "Only the project's own team connection can be used"));
    }
    const team = await this.prisma.team.findUnique({ where: { id: projectTeamId } });
    if (!team) throw new NotFoundException(coded('TEAM_NOT_FOUND', 'Team not found'));
    return team;
  }

  // ── GitHub ──────────────────────────────────────────

  async connectGitHub(
    projectId: string,
    userId: string,
    data: { token?: string; owner: string; repo: string; branch?: string; useTeamToken?: boolean; teamId?: string },
  ) {
    const project = await this.getProjectWithAccess(projectId, userId);
    if (!isRepoName(data.owner, data.repo)) {
      throw new BadRequestException(coded('GITHUB_REPOSITORY_NAME_INVALID', 'Enter the GitHub owner and repository name as they appear in the repository address.'));
    }

    let resolvedToken = data.token || '';

    if (data.useTeamToken) {
      const team = await this.getOwnTeamForToken(project.teamId, data.teamId);
      if (!team.githubOAuthToken) {
        throw new BadRequestException(coded('TEAM_GITHUB_NOT_CONNECTED', 'This team has no GitHub connection. Connect GitHub in the team settings first.'));
      }
      resolvedToken = team.githubOAuthToken;
    }

    if (resolvedToken) {
      await this.github.validateToken(resolvedToken);
    }

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        githubToken: resolvedToken || null,
        githubOwner: data.owner,
        githubRepo: data.repo,
        githubBranch: data.branch || 'main',
      },
    });

    this.logger.log(`GitHub connected: ${data.owner}/${data.repo} -> project ${projectId}`);

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_GITHUB_CONNECTED,
      title: 'GitHub connected',
      detail: `${data.owner}/${data.repo} (${data.branch || 'main'})`,
      metadata: { owner: data.owner, repo: data.repo, branch: data.branch || 'main' },
    });

    return { connected: true, owner: data.owner, repo: data.repo, branch: data.branch || 'main' };
  }

  async disconnectGitHub(projectId: string, userId: string) {
    await this.getProjectWithAccess(projectId, userId);

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        githubToken: null,
        githubOwner: null,
        githubRepo: null,
        githubBranch: null,
      },
    });

    this.logger.log(`GitHub disconnected from project ${projectId}`);

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_GITHUB_DISCONNECTED,
      title: 'GitHub disconnected',
    });

    return { connected: false };
  }

  async getGitHubStatus(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);

    if (!project.githubToken || !project.githubOwner || !project.githubRepo) {
      return { connected: false };
    }

    return {
      connected: true,
      owner: project.githubOwner,
      repo: project.githubRepo,
      branch: project.githubBranch || 'main',
      repoUrl: `https://github.com/${project.githubOwner}/${project.githubRepo}`,
      // The stored access token is never returned: any team member can read this status, and the
      // dashboard does not need it (the server uses the token itself).
    };
  }

  async listGitHubRepos(projectId: string, userId: string, token: string) {
    await this.getProjectWithAccess(projectId, userId);
    await this.github.validateToken(token);
    return this.github.listRepos(token);
  }

  async getGitHubCommits(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    if (!project.githubToken || !project.githubOwner || !project.githubRepo) {
      return [];
    }
    return this.github.getCommits(
      project.githubToken,
      project.githubOwner,
      project.githubRepo,
      project.githubBranch || 'main',
    );
  }

  async getGitHubBranches(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    if (!project.githubToken || !project.githubOwner || !project.githubRepo) {
      return [];
    }
    return this.github.getBranches(
      project.githubToken,
      project.githubOwner,
      project.githubRepo,
    );
  }

  async previewGitHubBranches(
    projectId: string,
    userId: string,
    token: string,
    owner: string,
    repo: string,
  ) {
    await this.getProjectWithAccess(projectId, userId);
    return this.github.getBranches(token, owner, repo);
  }

  /** The variables an app needs to talk to this project; pushed by the Vercel and Buildfyio syncs. */
  private projectEnvVars(project: EnvVarSource): Record<string, string> {
    const projectId = project.id;
    const publicApiUrl =
      this.config.get<string>('publicApiUrl') || 'http://localhost:4000';
    const publicBaseUrl = publicApiUrl.replace(/\/+$/, '');

    const { host: poolerHost, port: poolerPort } = getPgbouncerClientEndpoints(this.config);
    const { host: directHost, port: directPort } = getPostgresDirectClientEndpoints(
      this.config,
      poolerHost,
      poolerPort,
    );
    const pooledUrl = buildPostgresUri(
      poolerHost,
      poolerPort,
      project.dbUser,
      project.dbPassword,
      project.dbName,
    );
    const directUrl = buildPostgresUri(
      directHost,
      directPort,
      project.dbUser,
      project.dbPassword,
      project.dbName,
    );
    const restBaseUrl = `${publicBaseUrl}/api/proxy`;

    const vars: Record<string, string> = {
      NEXT_PUBLIC_BASEFYIO_URL: restBaseUrl,
      NEXT_PUBLIC_BASEFYIO_ANON_KEY: project.anonKey,
      BASEFYIO_SERVICE_ROLE_KEY: project.serviceKey,
      DATABASE_URL: pooledUrl,
      DIRECT_URL: directUrl,
      PROJECT_ID: projectId,
    };

    return vars;
  }

  // ── Vercel ──────────────────────────────────────────

  async connectVercel(
    projectId: string,
    userId: string,
    data: { token?: string; projectId: string; teamId?: string; useTeamToken?: boolean; sourceTeamId?: string },
  ) {
    const project = await this.getProjectWithAccess(projectId, userId);
    await this.assertCanManageIntegrations(project.teamId, userId);

    let resolvedToken = data.token || '';
    let resolvedTeamId = data.teamId;

    if (data.useTeamToken) {
      const team = await this.getOwnTeamForToken(project.teamId, data.sourceTeamId);
      if (!team.vercelOAuthToken) {
        throw new BadRequestException(coded('TEAM_VERCEL_NOT_CONNECTED', 'This team has no Vercel connection. Connect Vercel in the team settings first.'));
      }
      resolvedToken = team.vercelOAuthToken;
      resolvedTeamId = team.vercelOAuthTeamId || undefined;
    }

    if (resolvedToken) {
      await this.vercel.validateToken(resolvedToken);
    }

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        vercelToken: resolvedToken || null,
        vercelProjectId: data.projectId,
        vercelTeamId: resolvedTeamId || null,
      },
    });

    this.logger.log(`Vercel connected: ${data.projectId} -> project ${projectId}`);

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_VERCEL_CONNECTED,
      title: 'Vercel connected',
      detail: `Vercel project ${data.projectId}`,
      metadata: { vercelProjectId: data.projectId },
    });

    return { connected: true, projectId: data.projectId };
  }

  async disconnectVercel(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    await this.assertCanManageIntegrations(project.teamId, userId);

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        vercelToken: null,
        vercelProjectId: null,
        vercelTeamId: null,
      },
    });

    this.logger.log(`Vercel disconnected from project ${projectId}`);

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_VERCEL_DISCONNECTED,
      title: 'Vercel disconnected',
    });

    return { connected: false };
  }

  async getVercelStatus(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);

    if (!project.vercelToken || !project.vercelProjectId) {
      return { connected: false };
    }

    const projects = await this.vercel.listProjects(project.vercelToken, project.vercelTeamId);
    const vp = projects.find((p) => p.id === project.vercelProjectId);
    const projectName = vp?.name || project.vercelProjectId;

    const dashboardUrl = await this.vercel.getProjectDashboardUrl(
      project.vercelToken,
      project.vercelProjectId,
      project.vercelTeamId,
    );

    return {
      connected: true,
      projectId: project.vercelProjectId,
      projectName,
      projectUrl: vp?.url || null,
      dashboardUrl,
      // The stored access token is never returned (see getGitHubStatus).
      teamId: project.vercelTeamId || undefined,
    };
  }

  async listVercelProjects(projectId: string, userId: string, token: string, teamId?: string) {
    await this.getProjectWithAccess(projectId, userId);
    await this.vercel.validateToken(token);
    return this.vercel.listProjects(token, teamId);
  }

  async getVercelDeployments(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    if (!project.vercelToken || !project.vercelProjectId) {
      return [];
    }
    return this.vercel.getDeployments(
      project.vercelToken,
      project.vercelProjectId,
      project.vercelTeamId,
    );
  }

  async syncEnvToVercel(projectId: string, userId: string, tokenScopes?: string[]) {
    const project = await this.getProjectWithAccess(projectId, userId);

    if (!project.vercelToken || !project.vercelProjectId) {
      throw new BadRequestException(coded('PROJECT_VERCEL_NOT_CONNECTED', 'Vercel is not connected for this project'));
    }

    const { vars, skipped } = await this.varsForSync(project, userId, tokenScopes);

    const result = await this.vercel.upsertEnvVars(
      project.vercelToken,
      project.vercelProjectId,
      project.vercelTeamId,
      vars,
    );

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_VERCEL_CONNECTED,
      title: 'Vercel env vars synced',
      detail: `${result.created} created, ${result.updated} updated${skipped.length ? `, ${skipped.length} credential(s) skipped` : ''}`,
    });

    return { synced: true, ...result, keys: Object.keys(vars), ...this.skippedInfo(skipped) };
  }

  private skippedInfo(skipped: string[]): { skipped: string[]; notice?: string; noticeCode?: TextCode } {
    return skipped.length ? { skipped, notice: SKIPPED_NOTICE, ...codeBeside('noticeCode', integrationNoticeCode, SKIPPED_NOTICE) } : { skipped };
  }

  // ── Buildfyio ───────────────────────────────────────
  // A project uses its own API token when it has one; otherwise its team's Buildfyio
  // connection (Team -> Integrations). Tokens are stored encrypted (field-crypto, `enc:v1:`)
  // and never returned to the browser. A project linked through the team connection stores
  // no token of its own, so disconnecting the team never touches projects with their own.

  private storedBuildfyioToken(project: { buildfyioToken: string | null }): string | null {
    return openBuildfyioToken(project.buildfyioToken, this.logger);
  }

  /**
   * The token a project acts with: its own first, then its team's connection. The team token
   * comes from BuildfyioTeamTokenService.getTeamToken, which refreshes an OAuth access token
   * that is about to expire (the one place that reads the team token).
   */
  private async resolveBuildfyioToken(project: {
    teamId: string;
    buildfyioToken: string | null;
  }): Promise<{ token: string; source: 'project' | 'team' } | null> {
    const own = this.storedBuildfyioToken(project);
    if (own) return { token: own, source: 'project' };
    const team = await this.buildfyioTeamTokens.getTeamToken(project.teamId);
    return team ? { token: team, source: 'team' } : null;
  }

  /**
   * Runs a Buildfyio call with a resolved token. With the team's OAuth connection a 401 refreshes
   * the access token once and retries; a project's own token is used as is.
   */
  private callBuildfyio<T>(
    teamId: string,
    resolved: { token: string; source: 'project' | 'team' },
    fn: (token: string) => Promise<T>,
  ): Promise<T> {
    return resolved.source === 'team'
      ? this.buildfyioTeamTokens.retryOnUnauthorized(teamId, resolved.token, fn)
      : fn(resolved.token);
  }

  async connectBuildfyio(
    projectId: string,
    userId: string,
    data: { token?: string; orgId: string; projectId: string },
  ) {
    const project = await this.getProjectWithAccess(projectId, userId);
    await this.assertCanManageIntegrations(project.teamId, userId);

    // A typed token becomes the project's own; without one the stored project token is
    // kept, and failing that the team connection is used (no token copied to the project).
    const typed = data.token?.trim();
    const resolved = typed
      ? { token: typed, source: 'project' as const }
      : await this.resolveBuildfyioToken(project);
    if (!resolved) {
      throw new BadRequestException(coded('BUILDFYIO_TOKEN_REQUIRED', 'A Buildfyio API token is required'));
    }
    const orgId = BuildfyioService.assertId(data.orgId, 'workspace id');
    const bfProjectId = BuildfyioService.assertId(data.projectId, 'project id');

    const { token, projects } = await this.callBuildfyio(project.teamId, resolved, async (t) => {
      const me = await this.buildfyio.validateToken(t);
      if (!me.orgs.some((o) => o.id === orgId)) {
        throw new BadRequestException(coded('BUILDFYIO_WORKSPACE_NO_ACCESS', 'This Buildfyio token has no access to that workspace'));
      }
      return { token: t, projects: await this.buildfyio.fetchProjects(t, orgId) };
    });
    const bp = projects.find((p) => p.id === bfProjectId);
    if (!bp) {
      throw new BadRequestException(coded('BUILDFYIO_PROJECT_NOT_FOUND', 'Buildfyio project not found in that workspace'));
    }

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        buildfyioToken: resolved.source === 'project' ? sealBuildfyioToken(token) : null,
        buildfyioOrgId: orgId,
        buildfyioProjectId: bfProjectId,
      },
    });

    this.logger.log(`Buildfyio connected (${resolved.source} token): ${bfProjectId} -> project ${projectId}`);

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_BUILDFYIO_CONNECTED,
      title: 'Buildfyio connected',
      detail: `Buildfyio project ${bp.name}${resolved.source === 'team' ? ' (team connection)' : ''}`,
      metadata: { buildfyioOrgId: orgId, buildfyioProjectId: bfProjectId, tokenSource: resolved.source },
    });

    return {
      connected: true,
      orgId,
      projectId: bfProjectId,
      projectName: bp.name,
      tokenSource: resolved.source,
    };
  }

  async disconnectBuildfyio(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    await this.assertCanManageIntegrations(project.teamId, userId);

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        buildfyioToken: null,
        buildfyioOrgId: null,
        buildfyioProjectId: null,
      },
    });

    this.logger.log(`Buildfyio disconnected from project ${projectId}`);

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_BUILDFYIO_DISCONNECTED,
      title: 'Buildfyio disconnected',
    });

    return { connected: false };
  }

  async getBuildfyioStatus(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    if (!project.buildfyioOrgId || !project.buildfyioProjectId) {
      return { connected: false };
    }
    const resolved = await this.resolveBuildfyioToken(project);
    if (!resolved) {
      return { connected: false };
    }
    const orgId = project.buildfyioOrgId;
    // A status view degrades to the stored ids when Buildfyio cannot be read (as listProjects).
    const projects = await this.callBuildfyio(project.teamId, resolved, (t) =>
      this.buildfyio.fetchProjects(t, orgId),
    ).catch((err: any): BuildfyioProject[] => {
      this.logger.warn(`Failed to fetch Buildfyio projects: ${err?.message}`);
      return [];
    });
    const bp = projects.find((p) => p.id === project.buildfyioProjectId);

    return {
      connected: true,
      orgId: project.buildfyioOrgId,
      projectId: project.buildfyioProjectId,
      projectName: bp?.name || project.buildfyioProjectId,
      framework: bp?.framework || null,
      gitRepoFullName: bp?.gitRepoFullName || null,
      productionBranch: bp?.productionBranch || null,
      dashboardUrl: this.buildfyio.dashboardUrl(bp?.slug),
      /** `team`: the project has no token of its own and uses its team's connection. */
      tokenSource: resolved.source,
      // The stored access token is never returned (see getGitHubStatus).
    };
  }

  /**
   * The workspaces a token reaches and the projects of one of them, for the connect picker.
   * `token` comes from the X-Buildfyio-Token header (kept out of URLs and access logs);
   * without it the project's stored token is used, then its team's connection.
   */
  async listBuildfyioProjects(projectId: string, userId: string, token?: string, orgId?: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    const typed = token?.trim();
    const resolved = typed
      ? { token: typed, source: 'project' as const }
      : await this.resolveBuildfyioToken(project);
    if (!resolved) {
      throw new BadRequestException(coded('BUILDFYIO_TOKEN_REQUIRED', 'A Buildfyio API token is required'));
    }
    return this.callBuildfyio(project.teamId, resolved, async (t) => {
      const me = await this.buildfyio.validateToken(t);
      if (orgId && !me.orgs.some((o) => o.id === orgId)) {
        throw new BadRequestException(coded('BUILDFYIO_WORKSPACE_NO_ACCESS', 'This Buildfyio token has no access to that workspace'));
      }
      const selected = orgId || project.buildfyioOrgId || me.orgs[0]?.id || null;
      const chosen = selected && me.orgs.some((o) => o.id === selected) ? selected : me.orgs[0]?.id || null;
      const projects = chosen ? await this.buildfyio.fetchProjects(t, chosen) : [];
      return { orgs: me.orgs, orgId: chosen, projects };
    });
  }

  async getBuildfyioDeployments(projectId: string, userId: string) {
    const project = await this.getProjectWithAccess(projectId, userId);
    if (!project.buildfyioOrgId || !project.buildfyioProjectId) {
      return [];
    }
    const resolved = await this.resolveBuildfyioToken(project);
    if (!resolved) return [];
    const { buildfyioOrgId: orgId, buildfyioProjectId: bfProjectId } = project;
    return this.callBuildfyio(project.teamId, resolved, (t) =>
      this.buildfyio.getDeployments(t, orgId, bfProjectId),
    ).catch((err) => {
      // A rejected token shows no deployments, as before (the status says what is wrong).
      if (err instanceof BuildfyioUnauthorizedException) return [];
      throw err;
    });
  }

  async syncEnvToBuildfyio(projectId: string, userId: string, tokenScopes?: string[]) {
    const project = await this.getProjectWithAccess(projectId, userId);
    const resolved =
      project.buildfyioOrgId && project.buildfyioProjectId
        ? await this.resolveBuildfyioToken(project)
        : null;

    if (!resolved || !project.buildfyioOrgId || !project.buildfyioProjectId) {
      throw new BadRequestException(coded('PROJECT_BUILDFYIO_NOT_CONNECTED', 'Buildfyio is not connected for this project'));
    }
    const { buildfyioOrgId: orgId, buildfyioProjectId: bfProjectId } = project;

    const { vars, skipped } = await this.varsForSync(project, userId, tokenScopes);
    const list: BuildfyioEnvVar[] = Object.entries(vars).map(([key, value]) => ({
      key,
      value,
      secret: CREDENTIAL_ENV_KEYS.has(key),
    }));

    // Upserting is idempotent, so a retry after a 401 refresh writes the same values again.
    const result = await this.callBuildfyio(project.teamId, resolved, (t) =>
      this.buildfyio.upsertEnvVars(t, orgId, bfProjectId, list),
    );

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.INTEGRATION_BUILDFYIO_ENV_SYNCED,
      title: 'Buildfyio env vars synced',
      detail: `${result.created} created, ${result.updated} updated${skipped.length ? `, ${skipped.length} credential(s) skipped` : ''}`,
    });

    return { synced: true, ...result, keys: Object.keys(vars), ...this.skippedInfo(skipped) };
  }
}
