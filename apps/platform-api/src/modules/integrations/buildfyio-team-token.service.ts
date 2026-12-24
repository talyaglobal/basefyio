import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { openBuildfyioToken, sealBuildfyioToken } from './buildfyio-token';
import { BuildfyioUnauthorizedException } from './buildfyio.service';
import { coded } from '../../common/errors/coded';

/**
 * Scopes asked for by "Connect with Buildfyio": what the integration calls and nothing more.
 * `read`: GET /auth/me, the workspace's projects and deployments. `env:read` / `env:write`:
 * list, create and update the project's variables (the env sync). No `deploy`: nothing here
 * starts a deployment.
 */
export const BUILDFYIO_OAUTH_SCOPES = 'read env:read env:write';

/** Refresh when the access token expires within this window, not after it has failed. */
const REFRESH_SKEW_MS = 60_000;

export interface BuildfyioTokenSet {
  accessToken: string;
  /** Null when Buildfyio issued no refresh token (its refresh tokens are switched off). */
  refreshToken: string | null;
  /** Null when the access token has no expiry. */
  expiresAt: Date | null;
}

/** A failed call to the Buildfyio token endpoint. `transient`: network or 5xx, retry later. */
export class BuildfyioOAuthError extends Error {
  constructor(
    readonly code: string,
    readonly transient: boolean,
    readonly description?: string,
  ) {
    super(description ? `${code}: ${description}` : code);
  }
}

type TeamTokenRow = {
  buildfyioToken: string | null;
  buildfyioRefreshToken: string | null;
  buildfyioTokenExpiresAt: Date | null;
  buildfyioAuthMethod: string | null;
};

const TOKEN_COLUMNS = {
  buildfyioToken: true,
  buildfyioRefreshToken: true,
  buildfyioTokenExpiresAt: true,
  buildfyioAuthMethod: true,
} as const;

/**
 * The team's Buildfyio connection: its OAuth client (authorize URL, code exchange, refresh,
 * revoke) and the ONE way to get the team's access token (getTeamToken / retryOnUnauthorized).
 *
 * Buildfyio rotates refresh tokens and treats a spent one presented again as theft: it revokes
 * the whole grant. Two API replicas refreshing at once would do exactly that, so every write of
 * the team's token columns runs under a Postgres advisory lock on the team (withTeamLock), and a
 * refresh re-reads the stored pair after taking the lock: if another replica already refreshed,
 * its new token is used and no second refresh is sent.
 */
@Injectable()
export class BuildfyioTeamTokenService {
  private readonly logger = new Logger(BuildfyioTeamTokenService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly http: HttpService,
  ) {}

  // ── OAuth client ──────────────────────────────────────────────

  get apiUrl(): string {
    return (this.config.get<string>('buildfyio.apiUrl') || 'https://api.buildfyio.com/v1').replace(/\/+$/, '');
  }

  /** The registered public client id, cleaned of the quotes an env file can leave; '' = OAuth off. */
  get oauthClientId(): string {
    return String(this.config.get<string>('buildfyio.oauthClientId') ?? '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
  }

  get oauthConfigured(): boolean {
    return !!this.oauthClientId;
  }

  /** Must match the redirect URI registered for the client on Buildfyio, byte for byte. */
  get redirectUri(): string {
    const api = (this.config.get<string>('publicApiUrl') || 'http://localhost:4000').replace(/\/+$/, '');
    return `${api}/api/team-integrations/buildfyio/callback`;
  }

  private endpoint(name: 'authorize' | 'token' | 'revoke'): string {
    return `${this.apiUrl}/mcp/${name}`;
  }

  authorizeUrl(state: string, codeChallenge: string): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.oauthClientId,
      redirect_uri: this.redirectUri,
      scope: BUILDFYIO_OAUTH_SCOPES,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `${this.endpoint('authorize')}?${params}`;
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<BuildfyioTokenSet> {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: this.redirectUri,
      client_id: this.oauthClientId,
    });
  }

  /** Spends `refreshToken`: the caller must store the returned pair before anything else. */
  async refreshGrant(refreshToken: string): Promise<BuildfyioTokenSet> {
    return this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.oauthClientId,
    });
  }

  /** RFC 7009 revoke. Best effort: never throws (disconnecting must not depend on Buildfyio). */
  async revoke(token: string | null | undefined): Promise<void> {
    if (!token) return;
    try {
      const form = new URLSearchParams({ token });
      if (this.oauthClientId) form.set('client_id', this.oauthClientId);
      await firstValueFrom(
        this.http.post(this.endpoint('revoke'), form.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          timeout: 10000,
        }),
      );
    } catch (err: any) {
      this.logger.warn(`Buildfyio token revoke failed (ignored): ${err?.response?.status ?? ''} ${err?.message ?? ''}`);
    }
  }

  private async tokenRequest(form: Record<string, string>): Promise<BuildfyioTokenSet> {
    let data: any;
    try {
      const res = await firstValueFrom(
        this.http.post(this.endpoint('token'), new URLSearchParams(form).toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          timeout: 15000,
        }),
      );
      data = res.data;
    } catch (err: any) {
      const status: number | undefined = err?.response?.status;
      const body = err?.response?.data;
      const code = typeof body?.error === 'string' ? body.error : status ? `http_${status}` : 'network_error';
      const description =
        typeof body?.error_description === 'string' ? body.error_description : err?.message;
      throw new BuildfyioOAuthError(code, !status || status >= 500 || status === 429, description);
    }
    const accessToken = typeof data?.access_token === 'string' ? data.access_token : '';
    if (!accessToken) throw new BuildfyioOAuthError('no_access_token', false);
    const expiresIn = Number(data?.expires_in);
    return {
      accessToken,
      refreshToken: typeof data?.refresh_token === 'string' && data.refresh_token ? data.refresh_token : null,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000) : null,
    };
  }

  /** The team columns for a fresh OAuth pair: both tokens encrypted (field-crypto). */
  sealTokenSet(set: BuildfyioTokenSet) {
    return {
      buildfyioToken: sealBuildfyioToken(set.accessToken),
      buildfyioRefreshToken: set.refreshToken ? sealBuildfyioToken(set.refreshToken) : null,
      buildfyioTokenExpiresAt: set.expiresAt,
      buildfyioAuthMethod: 'oauth',
    };
  }

  // ── The team's token ──────────────────────────────────────────

  /**
   * Runs `fn` while holding the team's Buildfyio advisory lock (transaction scoped, so a crashed
   * pod releases it). Every write of the team's token columns goes through here.
   */
  async withTeamLock<T>(teamId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`buildfyio-team-token:${teamId}`}))`;
        return fn(tx);
      },
      // The token request inside may take up to 15 s; waiting for another pod's refresh too.
      { maxWait: 20_000, timeout: 30_000 },
    );
  }

  private expiresSoon(expiresAt: Date | null | undefined): boolean {
    return !!expiresAt && new Date(expiresAt).getTime() - Date.now() <= REFRESH_SKEW_MS;
  }

  private expired(expiresAt: Date | null | undefined): boolean {
    return !!expiresAt && new Date(expiresAt).getTime() <= Date.now();
  }

  /**
   * The team's Buildfyio access token, refreshed first when it expires within a minute;
   * null when the team has no usable connection (none, or one that needs a reconnect).
   */
  async getTeamToken(teamId: string): Promise<string | null> {
    const team = (await this.prisma.team.findUnique({
      where: { id: teamId },
      select: TOKEN_COLUMNS,
    })) as TeamTokenRow | null;
    const token = openBuildfyioToken(team?.buildfyioToken, this.logger);
    if (!team || !token) return null;
    if (team.buildfyioAuthMethod === 'oauth' && this.expiresSoon(team.buildfyioTokenExpiresAt)) {
      return this.refreshTeamToken(teamId, token, 'expiry');
    }
    return token;
  }

  /**
   * Calls `fn` with the team token; when Buildfyio answers 401 the token is refreshed once and
   * `fn` runs again with the new one. A pasted token (no refresh) just rethrows the 401.
   */
  async retryOnUnauthorized<T>(teamId: string, token: string, fn: (token: string) => Promise<T>): Promise<T> {
    try {
      return await fn(token);
    } catch (err) {
      if (!(err instanceof BuildfyioUnauthorizedException)) throw err;
      const fresh = await this.refreshTeamToken(teamId, token, 'unauthorized');
      if (!fresh || fresh === token) throw err;
      return fn(fresh);
    }
  }

  /** getTeamToken + retryOnUnauthorized; null (fn not called) when the team has no token. */
  async withTeamToken<T>(teamId: string, fn: (token: string) => Promise<T>): Promise<{ value: T } | null> {
    const token = await this.getTeamToken(teamId);
    if (!token) return null;
    return { value: await this.retryOnUnauthorized(teamId, token, fn) };
  }

  /**
   * Refreshes the team's OAuth pair under the team lock. `staleToken` is the access token the
   * caller holds: if the stored one differs after the lock is taken, another caller (or pod)
   * already refreshed and that token is returned without a second refresh. On `invalid_grant`
   * the connection is marked as needing a reconnect (tokens cleared, method and user kept) and
   * null is returned, so nothing retries the dead grant in a loop.
   */
  async refreshTeamToken(
    teamId: string,
    staleToken: string,
    reason: 'expiry' | 'unauthorized',
  ): Promise<string | null> {
    return this.withTeamLock(teamId, async (tx) => {
      const team = (await tx.team.findUnique({ where: { id: teamId }, select: TOKEN_COLUMNS })) as TeamTokenRow | null;
      if (!team) return null;
      const current = openBuildfyioToken(team.buildfyioToken, this.logger);
      if (team.buildfyioAuthMethod !== 'oauth') return current; // a pasted token never refreshes
      if (current && current !== staleToken && !this.expiresSoon(team.buildfyioTokenExpiresAt)) {
        return current; // refreshed by someone else while we waited for the lock
      }

      const refreshToken = openBuildfyioToken(team.buildfyioRefreshToken, this.logger);
      if (!refreshToken) {
        if (reason === 'expiry' && current && !this.expired(team.buildfyioTokenExpiresAt)) return current;
        await this.markReconnectRequired(tx, teamId);
        return null;
      }

      let set: BuildfyioTokenSet;
      try {
        set = await this.refreshGrant(refreshToken);
      } catch (err) {
        const e = err instanceof BuildfyioOAuthError ? err : new BuildfyioOAuthError('error', true, String(err));
        if (e.code === 'invalid_grant') {
          this.logger.warn(`Buildfyio refresh refused for team ${teamId} (${e.description ?? 'invalid_grant'}): reconnect required`);
          await this.markReconnectRequired(tx, teamId);
          return null;
        }
        this.logger.warn(`Buildfyio refresh failed for team ${teamId}: ${e.message}`);
        // The stored pair is untouched; a still-valid access token keeps working meanwhile.
        if (reason === 'expiry' && current && !this.expired(team.buildfyioTokenExpiresAt)) return current;
        throw new BadGatewayException(coded('BUILDFYIO_RENEW_FAILED', 'Buildfyio could not renew the team connection. Please try again in a moment.'));
      }

      // Persist the new pair before anyone uses it: the old refresh token is already spent.
      await tx.team.update({ where: { id: teamId }, data: this.sealTokenSet(set) });
      this.logger.log(`Buildfyio access token refreshed for team ${teamId} (${reason})`);
      return set.accessToken;
    });
  }

  private async markReconnectRequired(tx: Prisma.TransactionClient, teamId: string): Promise<void> {
    await tx.team.update({
      where: { id: teamId },
      data: { buildfyioToken: null, buildfyioRefreshToken: null, buildfyioTokenExpiresAt: null },
    });
  }
}
