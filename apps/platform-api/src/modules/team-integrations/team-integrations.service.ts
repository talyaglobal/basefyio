import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  BadGatewayException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { BuildfyioService } from '../integrations/buildfyio.service';
import { openBuildfyioToken, sealBuildfyioToken } from '../integrations/buildfyio-token';

export interface TeamGitHubStatus {
  connected: boolean;
  /** GitHub rejected the stored token (401/403): reconnect needed. */
  expired: boolean;
  login?: string;
  avatarUrl?: string;
  oauthConfigured: boolean;
}

export interface TeamVercelStatus {
  connected: boolean;
  user?: string;
  teamId?: string;
  oauthConfigured: boolean;
}

export interface TeamBuildfyioStatus {
  connected: boolean;
  /** The Buildfyio account the token belongs to (email, else its first workspace). */
  user?: string;
}

@Injectable()
export class TeamIntegrationsService {
  private readonly logger = new Logger(TeamIntegrationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly http: HttpService,
    private readonly buildfyio: BuildfyioService,
  ) {}

  // ── Helpers ──────────────────────────────────────────────────

  private get appUrl(): string {
    return this.config.get<string>('appUrl') || 'http://localhost:3000';
  }

  private get publicApiUrl(): string {
    return this.config.get<string>('publicApiUrl') || 'http://localhost:4000';
  }

  /** How long a connect link's state is accepted: the GitHub / Vercel consent screen, not a day. */
  private static readonly STATE_TTL_MS = 60 * 60_000;

  /**
   * The OAuth `state`: the team and return address, signed with the provider's client secret.
   * The callback is unauthenticated, so an unsigned state let anyone who completed an OAuth
   * flow write their token into another team by naming it, and send the browser anywhere.
   */
  private encodeState(data: Record<string, string>, key: string): string {
    const payload = Buffer.from(JSON.stringify({ ...data, iat: String(Date.now()) })).toString('base64url');
    return `${payload}.${this.sign(payload, key)}`;
  }

  private decodeState(state: string, key: string): Record<string, string> {
    try {
      const [payload, mac] = String(state ?? '').split('.');
      if (!payload || !mac || !key) return {};
      const expected = Buffer.from(this.sign(payload, key));
      const given = Buffer.from(mac);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return {};
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!(Date.now() - Number(data.iat) <= TeamIntegrationsService.STATE_TTL_MS)) return {};
      return data;
    } catch {
      return {};
    }
  }

  private sign(payload: string, key: string): string {
    return createHmac('sha256', key).update(payload).digest('base64url');
  }

  /** `base?query#hash`: the query goes before a fragment, never after it. */
  private withQuery(target: string, query: string): string {
    const [path, hash] = target.split('#');
    return `${path}${path.includes('?') ? '&' : '?'}${query}${hash ? `#${hash}` : ''}`;
  }

  /** A return address inside the dashboard, or the fallback: never another site. */
  private safeReturn(returnUrl: string | undefined, fallbackUrl: string): string {
    const base = this.appUrl.replace(/\/+$/, '');
    return returnUrl && (returnUrl === base || returnUrl.startsWith(`${base}/`)) ? returnUrl : fallbackUrl;
  }

  /**
   * The GitHub OAuth client id as configured, cleaned of the quotes and whitespace an env file
   * can leave around it. A number is a GitHub App's *App ID*, not its client id: GitHub answers
   * an authorize link carrying one with "Page not found" (#379), so it counts as not configured.
   */
  private githubClientId(): string {
    const raw = String(this.config.get<string>('oauth.githubTeamsClientId') ?? '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    if (!raw || /^\d+$/.test(raw)) return '';
    return raw;
  }

  private githubClientSecret(): string {
    return String(this.config.get<string>('oauth.githubTeamsClientSecret') ?? '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
  }

  private async getTeamOrThrow(teamId: string) {
    const team = await this.prisma.team.findUnique({ where: { id: teamId } });
    if (!team) throw new NotFoundException('Team not found');
    return team;
  }

  /**
   * Translate a provider (GitHub/Vercel) HTTP failure into a clean client-
   * facing error. Without this, a stored token that the provider later
   * rejected (401/403) surfaced as an opaque 500 "Internal server error" —
   * e.g. opening the Integrations page with an expired team Vercel token.
   */
  private providerError(provider: 'GitHub' | 'Vercel', err: any): never {
    const status = err?.response?.status;
    if (status === 401 || status === 403) {
      throw new BadRequestException(
        `${provider} connection for this team is expired or invalid. ` +
          `Reconnect ${provider} under Team → Integrations.`,
      );
    }
    this.logger.warn(
      `${provider} API request failed: ${status ?? ''} ${err?.message ?? ''}`,
    );
    throw new BadGatewayException(
      `Could not reach ${provider}. Please try again in a moment.`,
    );
  }

  // ── GitHub ────────────────────────────────────────────────────

  getGitHubOAuthConfigured(): boolean {
    return !!this.githubClientId() && !!this.githubClientSecret();
  }

  async getGitHubConnectUrl(teamId: string): Promise<string> {
    const clientId = this.githubClientId();
    const clientSecret = this.githubClientSecret();
    if (!clientId || !clientSecret) {
      const raw = String(this.config.get<string>('oauth.githubTeamsClientId') ?? '').trim();
      throw new BadRequestException(
        /^\d+$/.test(raw)
          ? 'GitHub sign-in is misconfigured: GITHUB_TEAMS_CLIENT_ID holds a GitHub App ID. Use the client ID shown on the app page instead.'
          : 'GitHub OAuth is not configured. Set GITHUB_TEAMS_CLIENT_ID and GITHUB_TEAMS_CLIENT_SECRET.',
      );
    }
    await this.getTeamOrThrow(teamId);

    const state = this.encodeState(
      { teamId, returnUrl: `${this.appUrl}/dashboard/team#integrations` },
      clientSecret,
    );
    const callbackUrl = `${this.publicApiUrl}/api/team-integrations/github/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      scope: 'repo read:org',
      state,
    });
    return `https://github.com/login/oauth/authorize?${params}`;
  }

  async handleGitHubCallback(code: string, state: string, error?: string): Promise<string> {
    const fallbackUrl = `${this.appUrl}/dashboard/team`;
    const clientId = this.githubClientId();
    const clientSecret = this.githubClientSecret();
    const decoded = this.decodeState(state, clientSecret);
    const back = (query: string) => this.withQuery(this.safeReturn(decoded.returnUrl, fallbackUrl), query);

    // Cancel on GitHub's screen comes back as error=access_denied and no code: say so, no
    // token exchange with nothing to exchange (#309).
    if (error) {
      return back(`github_error=${error === 'access_denied' ? 'cancelled' : 'oauth_failed'}`);
    }
    const teamId = decoded.teamId;
    if (!teamId) {
      this.logger.error('GitHub callback: missing, expired or unsigned state');
      return `${fallbackUrl}?github_error=invalid_state`;
    }
    if (!code) return back('github_error=no_code');

    try {
      // Exchange code for access token
      const tokenRes = await firstValueFrom(
        this.http.post(
          'https://github.com/login/oauth/access_token',
          { client_id: clientId, client_secret: clientSecret, code },
          { headers: { Accept: 'application/json' }, timeout: 15000 },
        ),
      );

      const accessToken: string = tokenRes.data.access_token;
      if (!accessToken) {
        this.logger.error('GitHub callback: no access_token in response', tokenRes.data);
        return back('github_error=no_token');
      }

      // Fetch user info
      const userRes = await firstValueFrom(
        this.http.get('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/vnd.github+json',
          },
          timeout: 10000,
        }),
      );

      await this.prisma.team.update({
        where: { id: teamId },
        data: {
          githubOAuthToken: accessToken,
          githubOAuthLogin: userRes.data.login,
          githubOAuthAvatar: userRes.data.avatar_url,
        },
      });

      this.logger.log(`GitHub connected for team ${teamId} as ${userRes.data.login}`);
      return back('github_connected=1');
    } catch (err: any) {
      const detail = err?.response?.data
        ? JSON.stringify(err.response.data)
        : err?.message;
      this.logger.error(`GitHub OAuth callback error: ${detail}`);
      return back('github_error=oauth_failed');
    }
  }

  async getGitHubStatus(teamId: string): Promise<TeamGitHubStatus> {
    const team = await this.getTeamOrThrow(teamId);
    // A stored token GitHub now rejects is "connected" in the database only:
    // flag it so the UI asks for a reconnect. Network trouble is not proof.
    let expired = false;
    if (team.githubOAuthToken) {
      try {
        await firstValueFrom(
          this.http.get('https://api.github.com/user', {
            headers: {
              Authorization: `Bearer ${team.githubOAuthToken}`,
              Accept: 'application/vnd.github+json',
            },
            timeout: 5000,
          }),
        );
      } catch (err: any) {
        const s = err?.response?.status;
        expired = s === 401 || s === 403;
      }
    }
    return {
      connected: !!team.githubOAuthToken,
      expired,
      login: team.githubOAuthLogin ?? undefined,
      avatarUrl: team.githubOAuthAvatar ?? undefined,
      oauthConfigured: this.getGitHubOAuthConfigured(),
    };
  }

  async connectGitHubWithPat(teamId: string, token: string): Promise<void> {
    await this.getTeamOrThrow(teamId);

    if (!token || !token.trim()) {
      throw new BadRequestException('GitHub Personal Access Token is required');
    }

    const pat = token.trim();

    // Validate the PAT against GitHub API and fetch user info
    let login: string;
    let avatarUrl: string;
    try {
      const { data } = await firstValueFrom(
        this.http.get('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${pat}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          timeout: 10000,
        }),
      );
      login = data.login;
      avatarUrl = data.avatar_url;
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 401) {
        throw new BadRequestException('Invalid GitHub token — please check and try again');
      }
      throw new BadRequestException(
        `Could not validate GitHub token: ${err?.message || 'Unknown error'}`,
      );
    }

    await this.prisma.team.update({
      where: { id: teamId },
      data: {
        githubOAuthToken: pat,
        githubOAuthLogin: login,
        githubOAuthAvatar: avatarUrl,
      },
    });

    this.logger.log(`GitHub PAT connected for team ${teamId} as ${login}`);
  }

  async disconnectGitHub(teamId: string): Promise<void> {
    await this.getTeamOrThrow(teamId);
    await this.prisma.team.update({
      where: { id: teamId },
      data: {
        githubOAuthToken: null,
        githubOAuthLogin: null,
        githubOAuthAvatar: null,
      },
    });
  }

  async listGitHubRepos(teamId: string): Promise<any[]> {
    const team = await this.getTeamOrThrow(teamId);
    if (!team.githubOAuthToken) {
      throw new BadRequestException('GitHub not connected for this team');
    }

    try {
      const allRepos: any[] = [];
      let page = 1;
      while (page <= 10) {
        const { data } = await firstValueFrom(
          this.http.get('https://api.github.com/user/repos', {
            headers: {
              Authorization: `Bearer ${team.githubOAuthToken}`,
              Accept: 'application/vnd.github+json',
            },
            params: { per_page: 100, page, sort: 'updated', type: 'all' },
            timeout: 15000,
          }),
        );
        if (!data || data.length === 0) break;
        allRepos.push(
          ...data.map((r: any) => ({
            id: r.id,
            full_name: r.full_name,
            name: r.name,
            owner: r.owner.login,
            private: r.private,
            html_url: r.html_url,
            default_branch: r.default_branch,
            description: r.description,
            updated_at: r.updated_at,
          })),
        );
        if (data.length < 100) break;
        page++;
      }
      return allRepos;
    } catch (err: any) {
      this.providerError('GitHub', err);
    }
  }

  async listGitHubBranches(teamId: string, owner: string, repo: string): Promise<any[]> {
    const team = await this.getTeamOrThrow(teamId);
    if (!team.githubOAuthToken) {
      throw new BadRequestException('GitHub not connected for this team');
    }
    try {
      const { data } = await firstValueFrom(
        this.http.get(`https://api.github.com/repos/${owner}/${repo}/branches`, {
          headers: {
            Authorization: `Bearer ${team.githubOAuthToken}`,
            Accept: 'application/vnd.github+json',
          },
          params: { per_page: 100 },
          timeout: 15000,
        }),
      );
      return (data || []).map((b: any) => ({ name: b.name, protected: b.protected }));
    } catch (err: any) {
      this.providerError('GitHub', err);
    }
  }

  // ── Vercel ────────────────────────────────────────────────────

  getVercelOAuthConfigured(): boolean {
    const clientId = this.config.get<string>('oauth.vercelClientId');
    return !!clientId;
  }

  async getVercelConnectUrl(teamId: string): Promise<string> {
    if (!this.config.get<string>('oauth.vercelClientId')) {
      throw new BadRequestException(
        'Vercel OAuth is not configured. Set VERCEL_CLIENT_ID and VERCEL_CLIENT_SECRET.',
      );
    }
    await this.getTeamOrThrow(teamId);

    const state = this.encodeState(
      { teamId, returnUrl: `${this.appUrl}/dashboard/team#integrations` },
      this.config.get<string>('oauth.vercelClientSecret') || this.config.get<string>('oauth.vercelClientId') || '',
    );
    return `https://vercel.com/integrations/basefyio/new?state=${encodeURIComponent(state)}`;
  }

  async handleVercelCallback(code: string, state: string): Promise<string> {
    const decoded = this.decodeState(
      state,
      this.config.get<string>('oauth.vercelClientSecret') || this.config.get<string>('oauth.vercelClientId') || '',
    );
    const teamId = decoded.teamId;
    const fallbackUrl = `${this.appUrl}/dashboard/team`;
    const returnUrl = this.safeReturn(decoded.returnUrl, fallbackUrl);

    if (!teamId) {
      this.logger.error('Vercel callback: missing teamId in state');
      return `${fallbackUrl}?vercel_error=invalid_state`;
    }

    const clientId = this.config.get<string>('oauth.vercelClientId');
    const clientSecret = this.config.get<string>('oauth.vercelClientSecret');
    const callbackUrl = `${this.publicApiUrl}/api/team-integrations/vercel/callback`;

    try {
      const tokenRes = await firstValueFrom(
        this.http.post(
          'https://api.vercel.com/v2/oauth/access_token',
          new URLSearchParams({
            client_id: clientId!,
            client_secret: clientSecret!,
            code,
            redirect_uri: callbackUrl,
          }).toString(),
          {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: 15000,
          },
        ),
      );

      const accessToken: string = tokenRes.data.access_token;
      const vercelTeamId: string | null = tokenRes.data.team_id || null;

      if (!accessToken) {
        this.logger.error('Vercel callback: no access_token in response', tokenRes.data);
        return this.withQuery(returnUrl, `vercel_error=no_token`);
      }

      let username = 'unknown';
      try {
        const userRes = await firstValueFrom(
          this.http.get('https://api.vercel.com/v2/user', {
            headers: { Authorization: `Bearer ${accessToken}` },
            timeout: 10000,
          }),
        );
        username =
          userRes.data?.user?.username ||
          userRes.data?.user?.name ||
          userRes.data?.user?.email ||
          'unknown';
      } catch {
        this.logger.warn('Vercel callback: could not fetch user info');
      }

      await this.prisma.team.update({
        where: { id: teamId },
        data: {
          vercelOAuthToken: accessToken,
          vercelOAuthTeamId: vercelTeamId,
          vercelOAuthUser: username,
        },
      });

      this.logger.log(`Vercel connected for team ${teamId} as ${username}`);
      return this.withQuery(returnUrl, `vercel_connected=1`);
    } catch (err: any) {
      const detail = err?.response?.data
        ? JSON.stringify(err.response.data)
        : err?.message;
      this.logger.error(`Vercel OAuth callback error: ${detail}`);
      return this.withQuery(returnUrl, `vercel_error=oauth_failed`);
    }
  }

  async connectVercelWithToken(teamId: string, token: string): Promise<{ connected: boolean; user: string }> {
    await this.getTeamOrThrow(teamId);

    // Validate token by fetching user info
    let username = 'unknown';
    let vercelTeamId: string | null = null;
    try {
      const userRes = await firstValueFrom(
        this.http.get('https://api.vercel.com/v2/user', {
          headers: { Authorization: `Bearer ${token}` },
          timeout: 10000,
        }),
      );
      username =
        userRes.data?.user?.username ||
        userRes.data?.user?.name ||
        userRes.data?.user?.email ||
        'unknown';
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 401 || status === 403) {
        throw new BadRequestException('Invalid Vercel token. Please check your token and try again.');
      }
      throw new BadRequestException(`Failed to validate Vercel token: ${err.message}`);
    }

    // Try to detect team ID from token scope
    try {
      const teamsRes = await firstValueFrom(
        this.http.get('https://api.vercel.com/v2/teams', {
          headers: { Authorization: `Bearer ${token}` },
          timeout: 10000,
        }),
      );
      const teams = teamsRes.data?.teams || teamsRes.data?.pagination ? teamsRes.data?.teams : [];
      if (Array.isArray(teams) && teams.length === 1) {
        vercelTeamId = teams[0].id;
      }
    } catch {
      // ignore — personal token or no teams
    }

    await this.prisma.team.update({
      where: { id: teamId },
      data: {
        vercelOAuthToken: token,
        vercelOAuthTeamId: vercelTeamId,
        vercelOAuthUser: username,
      },
    });

    this.logger.log(`Vercel connected for team ${teamId} as ${username} (token-based)`);
    return { connected: true, user: username };
  }

  async getVercelStatus(teamId: string): Promise<TeamVercelStatus> {
    const team = await this.getTeamOrThrow(teamId);
    return {
      connected: !!team.vercelOAuthToken,
      user: team.vercelOAuthUser ?? undefined,
      teamId: team.vercelOAuthTeamId ?? undefined,
      oauthConfigured: this.getVercelOAuthConfigured(),
    };
  }

  async disconnectVercel(teamId: string): Promise<void> {
    await this.getTeamOrThrow(teamId);
    await this.prisma.team.update({
      where: { id: teamId },
      data: {
        vercelOAuthToken: null,
        vercelOAuthTeamId: null,
        vercelOAuthUser: null,
      },
    });
  }

  async listVercelProjects(teamId: string): Promise<any[]> {
    const team = await this.getTeamOrThrow(teamId);
    if (!team.vercelOAuthToken) {
      throw new BadRequestException('Vercel not connected for this team');
    }

    const params: Record<string, string> = { limit: '100' };
    if (team.vercelOAuthTeamId) params.teamId = team.vercelOAuthTeamId;

    try {
      const { data } = await firstValueFrom(
        this.http.get('https://api.vercel.com/v9/projects', {
          headers: { Authorization: `Bearer ${team.vercelOAuthToken}` },
          params,
          timeout: 15000,
        }),
      );

      return (data?.projects || []).map((p: any) => ({
        id: p.id,
        name: p.name,
        framework: p.framework || null,
        url: p.link?.deployHooks?.[0]?.url || null,
        updatedAt: p.updatedAt,
      }));
    } catch (err: any) {
      this.providerError('Vercel', err);
    }
  }

  // ── Buildfyio ─────────────────────────────────────────────────
  // Token-based only (no OAuth). The token is checked against Buildfyio, stored encrypted
  // (field-crypto, `enc:v1:`) and never returned. Projects of the team that have no token
  // of their own use it (IntegrationsService.resolveBuildfyioToken).

  private teamBuildfyioToken(team: { buildfyioToken: string | null }): string | null {
    return openBuildfyioToken(team.buildfyioToken, this.logger);
  }

  async connectBuildfyioWithToken(
    teamId: string,
    token: string,
  ): Promise<{ connected: boolean; user: string | null }> {
    await this.getTeamOrThrow(teamId);
    const value = typeof token === 'string' ? token.trim() : '';
    if (!value) {
      throw new BadRequestException('A Buildfyio API token is required');
    }
    if (value.length > 512) {
      throw new BadRequestException('Invalid Buildfyio token');
    }

    // Same check as the project flow: GET /auth/me (401/403 -> "Invalid Buildfyio token").
    const me = await this.buildfyio.validateToken(value);
    const user = me.email || me.orgs[0]?.name || null;

    await this.prisma.team.update({
      where: { id: teamId },
      data: {
        buildfyioToken: sealBuildfyioToken(value),
        buildfyioUser: user,
      },
    });

    this.logger.log(`Buildfyio connected for team ${teamId}${user ? ` as ${user}` : ''}`);
    return { connected: true, user };
  }

  async getBuildfyioStatus(teamId: string): Promise<TeamBuildfyioStatus> {
    const team = await this.getTeamOrThrow(teamId);
    const connected = !!this.teamBuildfyioToken(team);
    return {
      connected,
      user: connected ? team.buildfyioUser ?? undefined : undefined,
    };
  }

  async disconnectBuildfyio(teamId: string): Promise<void> {
    await this.getTeamOrThrow(teamId);
    await this.prisma.team.update({
      where: { id: teamId },
      data: { buildfyioToken: null, buildfyioUser: null },
    });
  }

  /** The workspaces the team token reaches and the projects of one of them. */
  async listBuildfyioProjects(teamId: string, orgId?: string) {
    const team = await this.getTeamOrThrow(teamId);
    const token = this.teamBuildfyioToken(team);
    if (!token) {
      throw new BadRequestException('Buildfyio not connected for this team');
    }
    const me = await this.buildfyio.validateToken(token);
    if (orgId && !me.orgs.some((o) => o.id === orgId)) {
      throw new BadRequestException('This Buildfyio token has no access to that workspace');
    }
    const chosen = orgId || me.orgs[0]?.id || null;
    const projects = chosen ? await this.buildfyio.fetchProjects(token, chosen) : [];
    return { orgs: me.orgs, orgId: chosen, projects };
  }
}
