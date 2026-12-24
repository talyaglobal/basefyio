import {
  Injectable,
  Logger,
  BadRequestException,
  BadGatewayException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { coded } from '../../common/errors/coded';
import { saveFailure, type UnsavedVariable } from './save-failure';

export interface BuildfyioOrg {
  id: string;
  slug: string;
  name: string;
  role: string | null;
}

export interface BuildfyioProject {
  id: string;
  slug: string;
  name: string;
  framework: string | null;
  gitRepoFullName: string | null;
  productionBranch: string | null;
  updatedAt: string | null;
}

export type BuildfyioDeploymentStatus =
  | 'queued'
  | 'building'
  | 'deploying'
  | 'ready'
  | 'failed'
  | 'cancelled'
  | (string & {});

export interface BuildfyioDeployment {
  id: string;
  status: BuildfyioDeploymentStatus;
  env: string | null;
  url: string | null;
  commitMessage: string | null;
  commitSha: string | null;
  branch: string | null;
  createdAt: string;
}

export interface BuildfyioEnvVar {
  key: string;
  value: string;
  /** Stored as a secret on Buildfyio: its value is never listed back. */
  secret: boolean;
}

export const BUILDFYIO_ENV_TARGETS = ['production', 'preview', 'development'] as const;

/**
 * Buildfyio answered 401: the token is unknown, revoked or expired. Same message and status as
 * before (400 "Invalid Buildfyio token"); the type lets a team OAuth connection refresh its
 * access token once and retry (BuildfyioTeamTokenService.retryOnUnauthorized).
 */
export class BuildfyioUnauthorizedException extends BadRequestException {
  constructor() {
    super(coded('BUILDFYIO_TOKEN_INVALID', 'Invalid Buildfyio token'));
  }
}

/** Ids are path segments of the Buildfyio API; anything else is refused before a request is made. */
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Client for the Buildfyio REST API (`Authorization: Bearer bfy_...`).
 *
 * The base URL is server configuration (`BUILDFYIO_API_URL`, default
 * https://api.buildfyio.com/v1) and is never taken from a request, so a caller
 * cannot point the API at an internal host. Org and project ids are checked
 * against a strict pattern before they are put into a path.
 */
@Injectable()
export class BuildfyioService {
  private readonly logger = new Logger(BuildfyioService.name);

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}

  get baseUrl(): string {
    return this.config.get<string>('buildfyio.apiUrl') || 'https://api.buildfyio.com/v1';
  }

  get appUrl(): string {
    return this.config.get<string>('buildfyio.appUrl') || 'https://buildfyio.com';
  }

  private headers(token: string) {
    return {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
  }

  static assertId(value: string | null | undefined, what: string): string {
    if (!value || !ID_RE.test(value)) {
      throw new BadRequestException(`Invalid Buildfyio ${what}`);
    }
    return value;
  }

  private projectPath(orgId: string, projectId: string) {
    const o = encodeURIComponent(BuildfyioService.assertId(orgId, 'workspace id'));
    const p = encodeURIComponent(BuildfyioService.assertId(projectId, 'project id'));
    return `${this.baseUrl}/orgs/${o}/projects/${p}`;
  }

  /** A readable reason from an Axios/Buildfyio error (Nest error body or a plain message). */
  private errorReason(err: any): string {
    const data = err?.response?.data;
    const msg = data?.message;
    return (
      (Array.isArray(msg) ? msg.join(', ') : typeof msg === 'string' ? msg : msg?.message) ||
      data?.code ||
      data?.error ||
      err?.message ||
      'unknown error'
    );
  }

  /** Checks the token with GET /auth/me and returns the user and the workspaces it reaches. */
  async validateToken(token: string): Promise<{ email: string | null; orgs: BuildfyioOrg[] }> {
    if (!token || typeof token !== 'string') {
      throw new BadRequestException(coded('BUILDFYIO_TOKEN_REQUIRED', 'A Buildfyio API token is required'));
    }
    try {
      const { data } = await firstValueFrom(
        this.http.get(`${this.baseUrl}/auth/me`, {
          headers: this.headers(token),
          timeout: 10000,
        }),
      );
      const orgs: BuildfyioOrg[] = (data?.orgs || [])
        .filter((o: any) => o && typeof o.id === 'string')
        .map((o: any) => ({
          id: o.id,
          slug: o.slug || o.id,
          name: o.name || o.slug || o.id,
          role: o.role ?? null,
        }));
      return { email: data?.email ?? null, orgs };
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 401) throw new BuildfyioUnauthorizedException();
      if (status === 403) {
        throw new BadRequestException(coded('BUILDFYIO_TOKEN_INVALID', 'Invalid Buildfyio token'));
      }
      this.logger.warn(`Buildfyio token check failed: ${this.errorReason(err)}`);
      throw new BadGatewayException(coded('BUILDFYIO_UNREACHABLE', `Buildfyio could not be reached: ${this.errorReason(err)}`, { reason: this.errorReason(err) }));
    }
  }

  /** The workspace's projects; throws a clear error when Buildfyio refuses or cannot be reached. */
  async fetchProjects(token: string, orgId: string): Promise<BuildfyioProject[]> {
    const o = encodeURIComponent(BuildfyioService.assertId(orgId, 'workspace id'));
    try {
      const { data } = await firstValueFrom(
        this.http.get(`${this.baseUrl}/orgs/${o}/projects`, {
          headers: this.headers(token),
          timeout: 15000,
        }),
      );
      const rows: any[] = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      return rows
        .filter((p) => p && typeof p.id === 'string')
        .map((p) => ({
          id: p.id,
          slug: p.slug || p.id,
          name: p.name || p.slug || p.id,
          framework: p.framework || null,
          gitRepoFullName: p.gitRepoFullName || null,
          productionBranch: p.productionBranch || null,
          updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
        }));
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 401) throw new BuildfyioUnauthorizedException();
      if (status === 403) {
        throw new BadRequestException(
          coded('BUILDFYIO_TOKEN_CANNOT_READ', `This Buildfyio token cannot read the workspace's projects: ${this.errorReason(err)}`, { reason: this.errorReason(err) }),
        );
      }
      throw new BadGatewayException(coded('BUILDFYIO_REJECTED', `Buildfyio rejected the request: ${this.errorReason(err)}`, { reason: this.errorReason(err) }));
    }
  }

  /** Like fetchProjects, but an unreachable Buildfyio gives an empty list (status views). */
  async listProjects(token: string, orgId: string): Promise<BuildfyioProject[]> {
    try {
      return await this.fetchProjects(token, orgId);
    } catch (err: any) {
      this.logger.warn(`Failed to fetch Buildfyio projects: ${err?.message}`);
      return [];
    }
  }

  async getDeployments(
    token: string,
    orgId: string,
    projectId: string,
    count = 20,
  ): Promise<BuildfyioDeployment[]> {
    try {
      const { data } = await firstValueFrom(
        this.http.get(`${this.projectPath(orgId, projectId)}/deployments`, {
          headers: this.headers(token),
          params: { limit: count },
          timeout: 10000,
        }),
      );
      const rows: any[] = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      return rows.map((d) => ({
        id: d.id,
        status: d.status || 'queued',
        env: d.env || null,
        url: d.previewUrl || null,
        commitMessage: d.gitMessage || null,
        commitSha: d.gitSha || null,
        branch: d.gitBranch || null,
        createdAt: new Date(d.createdAt || Date.now()).toISOString(),
      }));
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      if (err?.response?.status === 401) throw new BuildfyioUnauthorizedException();
      this.logger.warn(`Failed to fetch Buildfyio deployments: ${this.errorReason(err)}`);
      return [];
    }
  }

  /** The project's page in the Buildfyio dashboard. */
  dashboardUrl(projectSlug: string | null | undefined): string | null {
    if (!projectSlug) return null;
    return `${this.appUrl}/dashboard/projects/${encodeURIComponent(projectSlug)}`;
  }

  /**
   * Create or update variables on a Buildfyio project for all three targets.
   *
   * Only the target's own value is touched (no branch override, no custom
   * environment): an existing row for (key, target) gets its value replaced in
   * place, a missing one is created. Per-variable failures are collected and
   * surfaced as one BadGateway naming each key, instead of an opaque 500.
   */
  async upsertEnvVars(
    token: string,
    orgId: string,
    projectId: string,
    vars: BuildfyioEnvVar[],
  ): Promise<{ created: number; updated: number }> {
    const base = `${this.projectPath(orgId, projectId)}/env`;
    const hdrs = this.headers(token);

    let existing: any[];
    try {
      const res = await firstValueFrom(
        this.http.get(base, { headers: hdrs, timeout: 15000 }),
      );
      existing = Array.isArray(res.data) ? res.data : [];
    } catch (err: any) {
      if (err?.response?.status === 401) throw new BuildfyioUnauthorizedException();
      const reason = this.errorReason(err);
      this.logger.warn(`Buildfyio env list failed for ${projectId}: ${reason}`);
      throw new BadGatewayException(coded('BUILDFYIO_REJECTED', `Buildfyio rejected the request: ${reason}`, { reason }));
    }

    // (key, target) → id of the target's own row.
    const idByKeyTarget = new Map<string, string>();
    for (const e of existing) {
      if (!e?.id || !e?.key || !e?.target) continue;
      if (e.branch || e.environmentId || e.componentId) continue;
      idByKeyTarget.set(`${e.key}\u0000${e.target}`, e.id);
    }

    let created = 0;
    let updated = 0;
    const failures: UnsavedVariable[] = [];

    for (const v of vars) {
      if (v.value === undefined || v.value === null || v.value === '') {
        failures.push({ key: v.key });
        continue;
      }
      let keyCreated = false;
      let keyUpdated = false;
      const errors: string[] = [];
      for (const target of BUILDFYIO_ENV_TARGETS) {
        const envId = idByKeyTarget.get(`${v.key}\u0000${target}`);
        try {
          if (envId) {
            await firstValueFrom(
              this.http.patch(
                `${base}/${encodeURIComponent(envId)}`,
                { value: v.value },
                { headers: hdrs, timeout: 10000 },
              ),
            );
            keyUpdated = true;
          } else {
            await firstValueFrom(
              this.http.post(
                base,
                { key: v.key, value: v.value, target, secret: v.secret },
                { headers: hdrs, timeout: 10000 },
              ),
            );
            keyCreated = true;
          }
        } catch (err: any) {
          errors.push(`${target}: ${this.errorReason(err)}`);
        }
      }
      if (errors.length) failures.push({ key: v.key, reason: errors.join('; ') });
      if (keyUpdated) updated++;
      else if (keyCreated) created++;
    }

    this.logger.log(
      `Upserted env vars on Buildfyio project ${projectId}: ${created} created, ${updated} updated, ${failures.length} failed`,
    );

    if (failures.length > 0) {
      const unsaved = saveFailure(failures);
      throw new BadGatewayException(coded('BUILDFYIO_SAVE_FAILED', `Buildfyio could not save: ${unsaved.reason}`, { ...unsaved }));
    }

    return { created, updated };
  }
}
