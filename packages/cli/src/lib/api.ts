import axios, { AxiosInstance, AxiosError } from 'axios';
import chalk from 'chalk';
import fs from 'fs';
import { basename } from 'path';
import { spawnSync } from 'child_process';
import type { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { BucketSummary, S3ConnectionInfo, S3KeyCreated, S3KeyView } from './storage.js';
import type { LogItem } from './functions.js';
import type { DbRole } from '../commands/db-roles.js';
import { envAccessToken, getApiUrl, getAccessToken, setAccessToken, getRefreshToken, setRefreshToken, clearAuthTokens } from './config.js';
import {
  buildImportForm,
  type ArchiveImportResult,
  type CloudBackupEntry,
  type ExportJobStatus,
  type RestoreFields,
} from './backups.js';

/**
 * Proactively refresh the access token if it expires within the next 60 seconds.
 * Call this before any command that requires auth so the session stays alive
 * indefinitely (until explicit `basefyio logout`).
 */
export async function ensureFreshToken(): Promise<void> {
  if (envAccessToken()) return; // an API token from the environment is never refreshed
  const token = getAccessToken();
  if (!token) return; // not logged in

  // Decode JWT exp without verification (server verifies)
  try {
    const [, payloadB64] = token.split('.');
    const json = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const payload = JSON.parse(json) as { exp?: number };
    if (typeof payload.exp === 'number') {
      const expiresInMs = payload.exp * 1000 - Date.now();
      // If token is still valid for more than 60 seconds, skip refresh
      if (expiresInMs > 60_000) return;
    }
  } catch {
    // Can't decode — try refreshing anyway
  }

  const refreshToken = getRefreshToken();
  if (!refreshToken) return;

  try {
    const { data } = await axios.post(`${getApiUrl()}/api/auth/refresh`, { refreshToken });
    if (data?.accessToken) {
      setAccessToken(data.accessToken);
      if (data.refreshToken) setRefreshToken(data.refreshToken);
    }
  } catch {
    // Silent — the 401 interceptor will handle it on the actual request
  }
}


/**
 * Carried out of the response interceptor so the calling command can decide
 * how to surface authentication failures (instead of the interceptor calling
 * process.exit(1) and giving the user no actionable diagnostics).
 */
/** `POST /api/projects/:id/secrets/reveal`. */
export interface ProjectSecrets {
  password: string | null;
  uri: string;
  poolerUri: string;
  serviceKey: string | null;
  serviceKeyRevealable: boolean;
}

export interface FunctionSummary {
  id: string;
  slug: string;
  name?: string | null;
  authMode: string;
  enabled: boolean;
  activeVersion: number | null;
  path?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface FunctionVersion {
  id: string;
  number: number;
  status: string;
  active: boolean;
  fileCount?: number;
  unpackedSize?: number;
  entrypoint?: string;
  buildLog?: string | null;
  createdAt?: string;
  builtAt?: string | null;
}

export interface FunctionSchedule {
  id: string;
  cron: string;
  timezone?: string;
  payload: unknown;
  enabled: boolean;
  maxRetries?: number;
  attempt?: number;
  retryAt?: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError?: string | null;
  createdAt?: string;
}

export interface FunctionScheduleBody {
  cron?: string;
  timezone?: string;
  maxRetries?: number;
  payload?: unknown;
  enabled?: boolean;
}

export interface FunctionMetricsTotals {
  calls: number;
  errors: number;
  serverErrors: number;
  rejected: number;
  coldStarts: number;
  p50Ms: number | null;
  p95Ms: number | null;
  avgCpuMs: number | null;
}

export interface FunctionMetrics {
  range: string;
  bucketSeconds: number;
  from: string;
  to: string;
  totals: FunctionMetricsTotals;
  series: Array<Omit<FunctionMetricsTotals, 'serverErrors'> & { t: string }>;
}

export interface FunctionTrigger {
  id: string;
  source: 'database' | 'storage' | 'auth';
  events: string[];
  schema: string | null;
  table: string | null;
  bucket: string | null;
  keyColumns: string[];
  enabled: boolean;
  state: string;
  stateReason: string | null;
  maxAttempts: number;
  installedAt: string | null;
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
  circuit: { open: boolean; until: string | null };
}

export interface FunctionEvent {
  id: string;
  type: string;
  status: string;
  triggerId: string | null;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastInvocationId: string | null;
  data: unknown;
}

export interface FunctionSecretSummary {
  name: string;
  digest?: string;
  createdAt?: string;
  updatedAt?: string;
}

export class AuthError extends Error {
  readonly kind: 'NOT_LOGGED_IN' | 'SESSION_EXPIRED' | 'REFRESH_TRANSIENT';
  constructor(
    kind: 'NOT_LOGGED_IN' | 'SESSION_EXPIRED' | 'REFRESH_TRANSIENT',
    message: string,
  ) {
    super(message);
    this.kind = kind;
    this.name = 'AuthError';
  }
}

export class ApiClient {
  private client: AxiosInstance;
  /**
   * For multipart uploads. Kept apart from `client` because that instance
   * defaults `Content-Type` to JSON, and axios serialises a FormData body as
   * JSON when it sees that header. This one lets axios set the multipart
   * boundary itself and has no timeout: an archive upload runs for as long as
   * it takes. The token is fresh because every command refreshes it first.
   */
  private multipart: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: getApiUrl(),
      timeout: 30000,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    // Add auth token to requests
    this.client.interceptors.request.use((config) => {
      const token = getAccessToken();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      return config;
    });

    this.multipart = axios.create({
      baseURL: getApiUrl(),
      timeout: 0,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });
    this.multipart.interceptors.request.use((config) => {
      const token = getAccessToken();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      return config;
    });

    // Handle token refresh.
    //
    // Subtle pitfalls we are guarding against (see "basefyio status re-login loop"
    // incident report):
    //   * Don't call process.exit(1) from inside an interceptor — it kills
    //     the process before the calling command can present a coherent
    //     message and prevents tests from observing the failure. Throw an
    //     AuthError instead and let the command handler surface it.
    //   * Don't clear tokens on a transient refresh failure (e.g. network
    //     blip, 5xx). Only clear them when Keycloak/the platform-api has
    //     authoritatively rejected the refresh token (4xx).
    //   * Don't overwrite tokens with `undefined`. setAccessToken /
    //     setRefreshToken in config.ts now refuse non-string values so a
    //     malformed refresh response can't wipe the saved session.
    this.client.interceptors.response.use(
      (response) => response,
      async (error: AxiosError) => {
        const originalRequest = error.config;
        if (
          error.response?.status !== 401 ||
          !originalRequest ||
          (originalRequest as any)._retry
        ) {
          return Promise.reject(error);
        }
        (originalRequest as any)._retry = true;

        if (envAccessToken()) {
          // Never fall back to the saved session: the caller asked for this token.
          return Promise.reject(
            new AuthError('NOT_LOGGED_IN', 'BASEFYIO_ACCESS_TOKEN was refused (401): it is unknown, revoked or expired. Create a new API token.'),
          );
        }

        const refreshToken = getRefreshToken();
        if (!refreshToken) {
          // No refresh token saved → user really must log in.
          return Promise.reject(
            new AuthError('NOT_LOGGED_IN', 'Not logged in. Run: basefyio login'),
          );
        }

        let refreshed: { accessToken?: string; refreshToken?: string } | null = null;
        let refreshFailure: AxiosError | Error | null = null;
        try {
          const { data } = await axios.post(`${getApiUrl()}/api/auth/refresh`, {
            refreshToken,
          });
          refreshed = data;
        } catch (err) {
          refreshFailure = err as AxiosError | Error;
        }

        if (refreshed?.accessToken) {
          setAccessToken(refreshed.accessToken);
          // Keycloak rotates refresh tokens by default but some configs reuse
          // the same value or omit it. Only persist if the server gave us a
          // new one; setRefreshToken in config.ts ignores undefined anyway.
          if (refreshed.refreshToken) setRefreshToken(refreshed.refreshToken);

          originalRequest.headers!.Authorization = `Bearer ${refreshed.accessToken}`;
          return this.client(originalRequest);
        }

        // Refresh failed. Distinguish authoritative rejection (token revoked /
        // expired) from transient failures (network, 5xx). Only the former
        // should wipe credentials.
        const refreshAxiosErr =
          refreshFailure && axios.isAxiosError(refreshFailure)
            ? (refreshFailure as AxiosError)
            : null;
        const refreshStatus = refreshAxiosErr?.response?.status;
        const refreshBody = refreshAxiosErr?.response?.data as any;
        const refreshMessage =
          refreshBody?.message ||
          refreshBody?.error ||
          refreshAxiosErr?.message ||
          (refreshFailure as Error | null)?.message ||
          'Refresh failed';

        if (refreshStatus && refreshStatus >= 400 && refreshStatus < 500) {
          clearAuthTokens();
          return Promise.reject(
            new AuthError(
              'SESSION_EXPIRED',
              `Session expired (${refreshStatus}: ${refreshMessage}). Run: basefyio login`,
            ),
          );
        }

        // Transient — don't wipe tokens, let the user retry.
        return Promise.reject(
          new AuthError(
            'REFRESH_TRANSIENT',
            `Could not refresh session (${refreshMessage}). Check your network and try again; if the problem persists, run: basefyio login`,
          ),
        );
      },
    );
  }

  // Auth endpoints
  async login(email: string, password: string) {
    const { data } = await this.client.post('/api/auth/login', { email, password });
    return data;
  }

  /** Create CLI login state on the server and return the state ID. */
  async cliLoginState(port: number, nonce: string) {
    const { data } = await this.client.post('/api/auth/cli-login-state', { port, nonce });
    return data as { cliState: string; authorizeUrl: string };
  }

  /** Exchange the one-time CLI login code for real tokens. */
  async cliExchange(code: string, nonce: string) {
    const { data } = await this.client.post('/api/auth/cli/exchange', { code, nonce });
    return data as { accessToken: string; refreshToken: string; idToken?: string; expiresIn: number; tokenType: string };
  }

  /** Fetch the current user's JWT payload to extract email after CLI login. */
  async getMe() {
    const { data } = await this.client.get('/api/auth/me');
    return data as { email: string; sub: string; given_name?: string; family_name?: string };
  }

  async getProfile() {
    const { data } = await this.client.get('/api/auth/profile');
    return data as { email?: string };
  }

  async signup(userData: {
    email: string;
    password: string;
    firstName?: string;
    lastName?: string;
    acceptedTerms: true;
  }) {
    const { data } = await this.client.post('/api/auth/signup', userData);
    return data;
  }

  // Projects endpoints
  async getProjects(teamId: string) {
    const { data } = await this.client.get('/api/projects', {
      params: { teamId },
    });
    return data;
  }

  async getProject(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}`);
    return data;
  }

  /**
   * Pooler + direct Postgres endpoints (same shape as the Admin UI Raw Editor). The password is
   * masked: `password` and `serviceKey` are null and the URIs carry `[YOUR-PASSWORD]`. Use
   * `revealProjectSecrets` for the values.
   */
  async getProjectConnect(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/connect`);
    return data as {
      uri: string;
      poolerUri: string;
      host: string;
      port: number;
      database: string;
      user: string;
      password: string | null;
      poolerHost: string;
      poolerPort: number;
      restUrl: string;
      publicBaseUrl: string;
      keycloakRealm: string;
      keycloakUrl: string;
      anonKey: string;
      serviceKey: string | null;
      canRevealSecrets?: boolean;
    };
  }

  /**
   * The project's credentials in clear: the database password, the URIs that carry it and the
   * service key while no application has used it. Needs a team owner, admin or the credentials
   * permission; every call is recorded in the project's activity log.
   */
  async revealProjectSecrets(projectId: string) {
    const { data } = await this.client.post(`/api/projects/${projectId}/secrets/reveal`);
    return data as ProjectSecrets;
  }

  async createProject(projectData: {
    name: string;
    description?: string;
    teamId: string;
  }) {
    // Creating a project provisions a database and an auth realm; on a busy
    // server that has taken well over the 30 s default (83 s on 2026-12-07,
    // when the CLI gave up and printed "Could not connect" for a project that
    // was in fact created). Give it three minutes.
    const { data } = await this.client.post('/api/projects', projectData, {
      timeout: 180_000,
    });
    return data;
  }

  async deleteProject(projectId: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}`);
    return data;
  }

  // SQL endpoints
  async executeSQL(
    projectId: string,
    query: string,
    opts?: { page?: number; limit?: number; countTotal?: boolean; params?: unknown[] },
  ): Promise<{
    rows: Record<string, unknown>[];
    rowCount: number;
    page?: number;
    limit?: number;
    total?: number | null;
    totalIsApprox?: boolean;
  }> {
    const { data } = await this.client.post('/api/sql/execute', {
      projectId,
      query,
      ...(opts?.page != null ? { page: opts.page } : {}),
      ...(opts?.limit != null ? { limit: opts.limit } : {}),
      ...(opts?.countTotal != null ? { countTotal: opts.countTotal } : {}),
      ...(opts?.params != null ? { params: opts.params } : {}),
    });
    return data;
  }

  // Teams endpoints
  async getTeams() {
    const { data } = await this.client.get('/api/teams');
    return data;
  }

  async getActiveTeam() {
    const { data } = await this.client.get('/api/teams/active');
    return data;
  }

  // Project data endpoints
  async getTables(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/data/tables`);
    return data;
  }

  async getTableSchema(projectId: string, tableName: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/data/tables/${tableName}/schema`);
    return data;
  }

  async getTableData(projectId: string, tableName: string, options?: {
    limit?: number;
    offset?: number;
    orderBy?: string;
    order?: 'asc' | 'desc';
  }) {
    const { data } = await this.client.get(`/api/projects/${projectId}/data/tables/${tableName}/rows`, {
      params: options,
    });
    return data;
  }

  // Backups: export jobs, cloud backups, archive import

  /** Queue an export job; the archive is built in the background. */
  async startExport(
    projectId: string,
    body: {
      includeDatabase?: boolean;
      includeAuth?: boolean;
      includeStorage?: boolean;
      includeConfig?: boolean;
    },
  ) {
    const { data } = await this.client.post(`/api/projects/${projectId}/export`, body);
    return data as { jobId: string };
  }

  async getExportJobStatus(projectId: string, jobId: string) {
    const { data } = await this.client.get(
      `/api/projects/${projectId}/export/jobs/${encodeURIComponent(jobId)}/status`,
    );
    return data as ExportJobStatus;
  }

  /**
   * Stream a finished export to disk.
   *
   * The bytes go to `<dest>.part` and the file is renamed only once the stream
   * has ended, so an interrupted download never leaves a plausible-looking zip
   * behind. No timeout: the archive can be large.
   */
  async downloadExportToFile(
    projectId: string,
    jobId: string,
    destPath: string,
    onProgress?: (received: number, total?: number) => void,
  ): Promise<{ bytes: number; contentLength?: number }> {
    const response = await this.client.get(
      `/api/projects/${projectId}/export/jobs/${encodeURIComponent(jobId)}/download`,
      { responseType: 'stream', timeout: 0 },
    );
    const total = Number(response.headers['content-length']) || undefined;
    const source = response.data as Readable;
    const partPath = `${destPath}.part`;
    let received = 0;
    source.on('data', (chunk: Buffer) => {
      received += chunk.length;
      onProgress?.(received, total);
    });
    try {
      await pipeline(source, fs.createWriteStream(partPath));
      await fs.promises.rename(partPath, destPath);
    } catch (err) {
      await fs.promises.rm(partPath, { force: true }).catch(() => {});
      throw err;
    }
    return { bytes: received, contentLength: total };
  }

  // ── Functions ───────────────────────────────────────────

  async listFunctions(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/functions`);
    return data as FunctionSummary[];
  }

  async deployFunction(
    projectId: string,
    slug: string,
    archive: Buffer,
    query: { activate?: boolean; authMode?: string },
  ) {
    const params: Record<string, string> = {};
    if (query.activate === false) params.activate = 'false';
    if (query.authMode) params.authMode = query.authMode;
    const { data } = await this.client.post(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/deploy`, archive, {
      params,
      headers: { 'Content-Type': 'application/gzip' },
      timeout: 180000,
      maxBodyLength: Infinity,
      transformRequest: [(body) => body],
    });
    return data as { function: FunctionSummary; version: FunctionVersion };
  }

  async deleteFunction(projectId: string, slug: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}`);
    return data as { deleted: boolean; versionsRemoved?: number };
  }

  async listFunctionVersions(projectId: string, slug: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/versions`);
    return data as FunctionVersion[];
  }

  async activateFunctionVersion(projectId: string, slug: string, version: number) {
    const { data } = await this.client.post(
      `/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/versions/${version}/activate`,
    );
    return data as FunctionSummary;
  }

  async getFunctionLogs(
    projectId: string,
    slug: string,
    query: { limit?: number; since?: string; after?: string; invocationId?: string; level?: string; q?: string },
  ) {
    const params = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== ''));
    const { data } = await this.client.get(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/logs`, { params });
    return data as { items: LogItem[]; dropped?: number; nextAfter?: string | null };
  }

  async getFunctionMetrics(projectId: string, slug: string, range: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/metrics`, { params: { range } });
    return data as FunctionMetrics;
  }

  async runFunctionSchedule(projectId: string, slug: string, id: string) {
    const { data } = await this.client.post(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules/${encodeURIComponent(id)}/run`);
    return data as { started: boolean; scheduleId: string };
  }

  async listFunctionSecrets(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/function-secrets`);
    return data as FunctionSecretSummary[];
  }

  async setFunctionSecrets(projectId: string, secrets: Record<string, string>) {
    const { data } = await this.client.put(`/api/projects/${projectId}/function-secrets`, { secrets });
    return data as FunctionSecretSummary[];
  }

  async getFunction(projectId: string, slug: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}`);
    return data as FunctionSummary;
  }

  /** The stored source archive (.tar.gz) of one version. */
  async downloadFunctionSource(projectId: string, slug: string, version: number) {
    const { data } = await this.client.get(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/versions/${version}/source`, {
      responseType: 'arraybuffer',
      timeout: 120000,
    });
    return Buffer.from(data as ArrayBuffer);
  }

  async listFunctionSchedules(projectId: string, slug: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules`);
    return data as FunctionSchedule[];
  }

  async createFunctionSchedule(projectId: string, slug: string, body: FunctionScheduleBody & { cron: string }) {
    const { data } = await this.client.post(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules`, body);
    return data as FunctionSchedule;
  }

  async updateFunctionSchedule(projectId: string, slug: string, id: string, body: FunctionScheduleBody) {
    const { data } = await this.client.patch(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules/${encodeURIComponent(id)}`, body);
    return data as FunctionSchedule;
  }

  async deleteFunctionSchedule(projectId: string, slug: string, id: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules/${encodeURIComponent(id)}`);
    return data as unknown;
  }

  // ── Function event triggers (Stage 16) ──────────────────

  private triggersPath(projectId: string, slug: string, rest = '') {
    return `/api/projects/${projectId}/functions/${encodeURIComponent(slug)}/${rest}`;
  }

  async listFunctionTriggers(projectId: string, slug: string) {
    const { data } = await this.client.get(this.triggersPath(projectId, slug, 'triggers'));
    return data as FunctionTrigger[];
  }

  async createFunctionTrigger(projectId: string, slug: string, body: Record<string, unknown>) {
    const { data } = await this.client.post(this.triggersPath(projectId, slug, 'triggers'), body);
    return data as FunctionTrigger;
  }

  async updateFunctionTrigger(projectId: string, slug: string, id: string, body: { events?: string[]; enabled?: boolean; maxAttempts?: number }) {
    const { data } = await this.client.patch(this.triggersPath(projectId, slug, `triggers/${encodeURIComponent(id)}`), body);
    return data as FunctionTrigger;
  }

  async deleteFunctionTrigger(projectId: string, slug: string, id: string) {
    const { data } = await this.client.delete(this.triggersPath(projectId, slug, `triggers/${encodeURIComponent(id)}`));
    return data as unknown;
  }

  async listFunctionEvents(projectId: string, slug: string, q: { status?: string; trigger?: string; limit?: number; before?: string }) {
    const { data } = await this.client.get(this.triggersPath(projectId, slug, 'events'), { params: q });
    return data as FunctionEvent[];
  }

  async getFunctionEvent(projectId: string, slug: string, id: string) {
    const { data } = await this.client.get(this.triggersPath(projectId, slug, `events/${encodeURIComponent(id)}`));
    return data as FunctionEvent;
  }

  async retryFunctionEvent(projectId: string, slug: string, id: string) {
    const { data } = await this.client.post(this.triggersPath(projectId, slug, `events/${encodeURIComponent(id)}/retry`));
    return data as { retried: number };
  }

  async retryDeadFunctionEvents(projectId: string, slug: string) {
    const { data } = await this.client.post(this.triggersPath(projectId, slug, 'events/retry-dead'));
    return data as { retried: number };
  }

  async unsetFunctionSecret(projectId: string, name: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}/function-secrets/${encodeURIComponent(name)}`);
    return data as unknown;
  }

  // ── Storage and S3 access keys ──────────────────────────

  async listBuckets(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/storage/buckets`);
    return data as BucketSummary[];
  }

  async createBucket(projectId: string, name: string, isPublic = false) {
    const { data } = await this.client.post(`/api/projects/${projectId}/storage/buckets`, { name, public: isPublic });
    return data as BucketSummary;
  }

  async deleteBucket(projectId: string, name: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}/storage/buckets/${encodeURIComponent(name)}?force=true`);
    return data as { message: string };
  }

  /** pgvector / embeddings status for a project. */
  async getEmbeddingStatus(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/embeddings/status`);
    return data as { pgvectorEnabled: boolean; embeddingCount?: number | null; [key: string]: unknown };
  }

  /** Install the pgvector extension and the embedding tables in the project database. */
  async enableEmbeddings(projectId: string) {
    const { data } = await this.client.post(`/api/projects/${projectId}/embeddings/enable`);
    return data as { message: string; projectId: string };
  }

  /** Turn pgvector off for the project; the embedding tables are kept. */
  async disableEmbeddings(projectId: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}/embeddings/enable`);
    return data as { message: string; projectId: string };
  }

  /** Rotate the owner database password. Without `password` the server generates one. */
  async rotateDbPassword(projectId: string, password?: string) {
    const { data } = await this.client.patch(`/api/projects/${projectId}/db-password`, password ? { password } : {});
    return data as { password: string };
  }

  /** Extra database roles; the list never carries passwords. */
  async listDbRoles(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/db-extra-roles`);
    return data as DbRole[];
  }

  /** Create an extra role; `name` gives `<prefix>_<name>`. The answer holds the password, once. */
  async createDbRole(projectId: string, body: { label: string; name?: string; kind?: 'login' | 'group'; memberOf?: string[] }) {
    const { data } = await this.client.post(`/api/projects/${projectId}/db-extra-roles`, body);
    return data as DbRole;
  }

  async resetDbRolePassword(projectId: string, roleId: string) {
    const { data } = await this.client.patch(`/api/projects/${projectId}/db-extra-roles/${encodeURIComponent(roleId)}/password`, {});
    return data as { password: string };
  }

  async dropDbRole(projectId: string, roleId: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}/db-extra-roles/${encodeURIComponent(roleId)}`);
    return data as { message: string; warnings: string[] };
  }

  async getS3Info(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/storage/s3-keys/info`);
    return data as S3ConnectionInfo;
  }

  async listS3Keys(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/storage/s3-keys`);
    return data as S3KeyView[];
  }

  async createS3Key(projectId: string, name: string) {
    const { data } = await this.client.post(`/api/projects/${projectId}/storage/s3-keys`, { name });
    return data as S3KeyCreated;
  }

  async revokeS3Key(projectId: string, keyId: string) {
    const { data } = await this.client.delete(`/api/projects/${projectId}/storage/s3-keys/${encodeURIComponent(keyId)}`);
    return data as { revoked: true };
  }

  /** Manual exports (kept 24 h) and daily automatic backups (kept 14 days), newest first. */
  async listBackups(projectId: string) {
    const { data } = await this.client.get(`/api/projects/${projectId}/backups`);
    return data as CloudBackupEntry[];
  }

  /** Restore a cloud backup server-side: nothing is downloaded to this machine. */
  async restoreCloudBackup(projectId: string, body: RestoreFields) {
    const { data } = await this.client.post(`/api/projects/${projectId}/backups/restore`, body, {
      timeout: 0,
    });
    return data as ArchiveImportResult;
  }

  /** Upload a local archive to the import route and restore it. */
  async importArchive(
    filePath: string,
    fields: RestoreFields,
    onProgress?: (sent: number, total?: number) => void,
  ) {
    const archive = await openArchive(filePath);
    const form = buildImportForm(
      {
        teamId: fields.teamId,
        nameMode: fields.nameMode,
        existingProjectId: fields.existingProjectId,
        newProjectName: fields.newProjectName,
      },
      archive,
      basename(filePath),
    );
    const { data } = await this.multipart.post('/api/projects/import-export-zip', form, {
      onUploadProgress: (event) => onProgress?.(event.loaded, event.total ?? undefined),
    });
    return data as ArchiveImportResult;
  }
}

/**
 * The archive as a Blob. `fs.openAsBlob` (Node 19.8+) reads the file lazily
 * while it is sent; older runtimes fall back to loading it into memory.
 */
async function openArchive(filePath: string): Promise<Blob> {
  const open = (fs as { openAsBlob?: (path: string, options?: { type?: string }) => Promise<Blob> }).openAsBlob;
  if (typeof open === 'function') {
    return open(filePath, { type: 'application/zip' });
  }
  const buffer = await fs.promises.readFile(filePath);
  return new Blob([buffer], { type: 'application/zip' });
}

export const apiClient = new ApiClient();

/**
 * After an automatic re-login, run the command the user typed again once, in a
 * child process with the fresh tokens. The env guard stops a loop when the
 * second run also fails to authenticate. Returns the exit code to use.
 */
function rerunAfterLogin(): number {
  if (process.env.BASEFYIO_RERUN_AFTER_LOGIN === '1' || !process.argv[1]) {
    console.log(chalk.green('Re-authenticated! Please re-run your command.'));
    return 1;
  }
  console.log(chalk.green('Re-authenticated. Running your command again…'));
  console.log();
  const result = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: 'inherit',
    env: { ...process.env, BASEFYIO_RERUN_AFTER_LOGIN: '1' },
  });
  return result.status ?? 1;
}

export async function handleApiError(error: any): Promise<never> {
  if (error instanceof AuthError) {
    if (envAccessToken()) {
      // A token from the environment (CI): never open a browser login and never touch the saved session.
      console.error(chalk.red(error.message));
      process.exit(1);
    }
    if (error.kind === 'SESSION_EXPIRED' || error.kind === 'NOT_LOGGED_IN') {
      // Auto re-login: clear stale tokens, run the login flow, then tell the
      // user to re-run the command instead of showing a dead-end error.
      console.error(chalk.yellow('Session expired — launching login…'));
      clearAuthTokens();
      try {
        const { loginCommand } = await import('../commands/login.js');
        await loginCommand({});
        console.log();
        process.exit(rerunAfterLogin());
      } catch {
        console.error(chalk.red('Automatic re-login failed. Run: basefyio login'));
      }
      process.exit(1);
    }
    console.error(chalk.red(error.message));
    process.exit(1);
  }

  if (axios.isAxiosError(error)) {
    if (error.response) {
      const message =
        error.response.data?.message || error.response.data?.error || error.message;
      console.error(chalk.red(`API Error: ${message}`));

      if (error.response.status === 401) {
        console.error(chalk.yellow('Session expired — launching login…'));
        clearAuthTokens();
        try {
          const { loginCommand } = await import('../commands/login.js');
          await loginCommand({});
          console.log();
          process.exit(rerunAfterLogin());
        } catch {
          console.error(chalk.red('Automatic re-login failed. Run: basefyio login'));
        }
        process.exit(1);
      }
    } else if (error.request && (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT')) {
      // The server was reached but did not answer in time; the request may
      // still complete, so a blind retry can hit "name already exists".
      console.error(chalk.red('The basefyio API took too long to answer.'));
      console.error(
        chalk.yellow(
          'The operation may still have finished on the server. Check the dashboard or run `bf projects` before retrying.',
        ),
      );
    } else if (error.request) {
      console.error(chalk.red('Network error: Could not connect to basefyio API'));
      console.error(chalk.yellow(`Make sure the API is running at: ${getApiUrl()}`));
    } else {
      console.error(chalk.red(`Error: ${error.message}`));
    }
  } else {
    console.error(chalk.red(`Error: ${error.message || error}`));
  }

  process.exit(1);
}
