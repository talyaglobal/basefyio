import { UPLOAD_CHUNK_BYTES } from './upload-limits';
import { providerTokenHeader } from './provider-token';
import type { TestLabOverview, TestRunDetail } from './test-lab';
import type { TechDocPage, TechDocSummary } from '@/lib/techdocs-types';
import { toast } from 'sonner';
import { isNetworkError, NETWORK_ERROR_MESSAGE, nonJsonErrorMessage } from './network-error';
import { refusalTextsReady } from './refusal-texts';
import { retryTransientRead } from './transient-read';
import { createSseParser } from './sse-parser';
import { aiChatBody } from './ai-chat-request';
import { readAiChatStream, type AiChatStreamResult } from './ai-chat-stream';
import { isUnknownRunIdError } from './sql-workbench';
import type { AttentionList, PlanUsage, UsageHistory, UsageRange } from './usage-history';
import type { SqlHistoryEntry, SqlSavedQuery, DbSchemaInfo, DbEnumInfo, DbColumnInfo, DbRoleInfo } from './sql-workbench';
import type { RealtimeProjectStatus, RealtimeDatabaseStatus, ChannelAccessSettings, ChannelAccessInput } from './realtime-types';
import { getAccessToken, clearTokens, hasSession, refreshSession } from './auth';
import type { ConsoleOverview, ConsoleProjectDetail, ConsoleProjectList, ConsoleStorage, ConsoleDisk } from './console-types';
import type { ConsoleAlertFeed } from './console-alert-types';
import type {
  CareersSummary,
  JobApplication,
  JobApplicationPage,
  JobApplicationQuery,
  JobApplicationStatus,
  JobPosting,
  JobPostingInput,
  JobPostingListItem,
} from './careers-types';
import { buildApplicationsQuery } from './careers-utils';
import type { PasswordChangeSessions } from './session-end';
import type { ConsoleStatus, PublicStatus, IncidentView, IncidentInput } from './platform-status-types';
import type { CapacityOverview, CapacityHistoryPoint, CapacityBenchmarkRun, SimulationInput, SimulationResult } from './capacity-types';
import type { AdvisorCategory, AdvisorReport, SlowQueryReport } from './advisors';
import type { RlsMutationOptions, RlsMutationResult, RlsPoliciesOverview, RlsPolicyInput } from './rls-policies';
import type {
  EmbeddingDisclosure,
  EmbeddingProviderCatalogue,
  EmbeddingStatus,
  SetEmbeddingProviderBody,
  SetEmbeddingProviderResult,
} from './embeddings';
import type {
  TextCode,
  TextCodes,
  AuthTokens,
  MfaStatus,
  TeamSecurity,
  AuditSinkStatus,
  AuditSinkTestResult,
  ColumnInfo,
  ConnectionStrings,
  ConnectionSecrets,
  GitHubBranch,
  GitHubCommit,
  GitHubIntegration,
  GitHubRepo,
  ForeignKeyInfo,
  ExportJobProgressEvent,
  ExportJobResult,
  ImportJobProgressEvent,
  PendingInvite,
  FeatureFlags,
  FeatureFlagManagement,
  LaunchPricing,
  LaunchPricingSettings,
  Organization,
  OrganizationKind,
  OrganizationOverview,
  OrganizationProject,
  Project,
  ProjectProvisioning,
  ProjectActivityItem,
  OverviewActivityItem,
  ProjectArchiveImportResponse,
  CloudBackupItem,
  BackupHealth,
  BackupVerification,
  PreviewBranchCreateResponse,
  PreviewBranchListItem,
  PitrRecoveryWindow,
  PitrRestoreJob,
  AuthUsersTableStatus,
  ProjectAuthConfig,
  ProjectExportJobResponse,
  ProjectExportRequest,
  ProjectListItem,
  RealmInfo,
  RealmUser,
  ProjectApiKeys,
  AiProjectConfig,
  AiUsageSummary,
  NetworkRestriction,
  DatabaseTlsStatus,
  CustomDomain,
  CustomDomainsOverview,
  RealmUserDetail,
  RealmSession,
  RealmSessionFull,
  MfaUser,
  RealmPolicies,
  SqlResult,
  StorageBucket,
  StorageBucketLimits,
  StorageObject,
  SupabaseImportRequest,
  SupabaseImportJobResponse,
  MigrationSourcesAvailability,
  FirestoreValidateResult,
  FirestoreImportRequest,
  PostgresConnectionInput,
  PostgresValidateRequest,
  PostgresValidateResult,
  DatabaseListResult,
  PostgresImportRequest,
  MysqlConnectionInput,
  MysqlValidateResult,
  MysqlImportRequest,
  MssqlConnectionInput,
  MssqlValidateResult,
  MssqlImportRequest,
  PocketbaseConnectionInput,
  PocketbaseValidateResult,
  PocketbaseImportRequest,
  AppwriteConnectionInput,
  AppwriteValidateResult,
  AppwriteImportRequest,
  MongoConnectionInput,
  MongoValidateResult,
  MongoImportRequest,
  CouchbaseConnectionInput,
  CouchbaseValidateResult,
  CouchbaseImportRequest,
  SupabaseValidateResult,
  RepairImportKeysRequest,
  PrimaryKeyRepairSummary,
  TableInfo,
  TableRows,
  DataImportInspectResult,
  DataImportPlan,
  DataImportProgress,
  DataImportResult,
  DataImportJobStatus,
  DataImportEncoding,
  DataQueryCapabilities,
  DataQueryResult,
  SavedDataQueryItem,
  Team,
  TeamGitHubStatus,
  ComputeOptions,
  ProjectResources,
  ComputeTierId,
  ProjectDataAccess,
  TeamInvite,
  TeamMember,
  TeamVercelStatus,
  TeamBuildfyioStatus,
  BuildfyioDeployment,
  BuildfyioIntegration,
  BuildfyioProjectList,
  UserInfo,
  ManagementTeam,
  ManagementUser,
  ManagementUsersPageResponse,
  ManagementPlan,
  ManagementUserPackage,
  ManagementSearchConsoleSummary,
  ManagementAnalyticsTrafficSummary,
  ManagementDistributionStats,
  MarketingAgencyStatus,
  MarketingCampaign,
  MarketingChannel,
  MarketingVoice,
  MarketingPublishMode,
  CreateMarketingCampaignInput,
  RolePermissionMatrix,
  UserProfile,
  TourPreferences,
  RootAlert,
  RootAlertList,
  RootAlertStatus,
  AuditLogEntry,
  ProjectDeletionReasonEntry,
  VercelDeployment,
  VercelIntegration,
  VercelProject,
  Flow,
  FlowInput,
  FlowRun,
  AnalyzeBlueprintInput,
  ApplicationModel,
  DataModel,
  BlueprintSummary,
  BlueprintDetail,
  BlueprintGenerateResult,
  BlueprintSheet,
  MigrationRun,
  ApiToken,
  ApiTokenScopeGroup,
  CreateApiTokenInput,
  CreatedApiToken,
  TeamCostReport,
  PlatformCostReport,
  InfraCostConfig,
  QuickbooksSuspectSyncs,
  QuickbooksRetryResult,
  LoginChallenge,
} from './types';
import type {
  DeployResult,
  EdgeFunction,
  EdgeFunctionVersion,
  FunctionAuthMode,
  FunctionInvocationDetail,
  FunctionSchedule,
  FunctionSecret,
  FunctionsCapability,
  FunctionsConsoleOverview,
  FunctionsDbPath,
  FunctionsEgressEntry,
  EgressTcp,
  FunctionsSettings,
  FunctionsUsage,
  InvocationPage,
  TeamFunctionsUsage,
  LogsPage,
  AlertSettings,
  AlertSettingsUpdate,
  AlertTestResult,
  FunctionMetrics,
  LogsQueryOptions,
  MetricsRange,
  ScheduleInput,
} from './functions';
import { logsQuery } from './functions';
import type { LocaleCode } from '@basefyio/i18n';
import { announceSessionEnded, sessionEndedError } from './session-ended';

/** Parse JSON body regardless of Content-Type casing (some proxies send Application/JSON). */
async function parseOkJsonBody<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed) return undefined as T;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return undefined as T;
  }
}

/** Hung requests (e.g. the gateway holding a dead upstream mid-deploy)
 *  must resolve into the caller's error path instead of spinning forever. */
const REQUEST_TIMEOUT_MS = 65_000;

// Identical GETs issued while one is already in flight share that request (several components
// ask for /auth/profile, /teams, /changelog/latest at once on load). Any write clears the map so
// a read started after e.g. PUT /teams/active never joins a pre-switch request.
const inflightGets = new Map<string, Promise<unknown>>();

/** `timeoutMs` replaces {@link REQUEST_TIMEOUT_MS} for one call that is known to run long. */
type RequestOptions = RequestInit & { timeoutMs?: number };

/** The message a request that ran out of time ends with; callers of long jobs test for it. */
export const REQUEST_TIMED_OUT_MESSAGE = 'Request timed out — the server may be restarting. Try again shortly.';

function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if ((options.method ?? 'GET') !== 'GET' || options.signal || options.body) {
    inflightGets.clear();
    return requestOnce<T>(path, options);
  }
  const key = `${getAccessToken() ?? ''}|${JSON.stringify(options.headers ?? {})}|${path}`;
  let pending = inflightGets.get(key) as Promise<T> | undefined;
  if (!pending) {
    pending = retryTransientRead(() => requestOnce<T>(path, options)).finally(() => inflightGets.delete(key));
    inflightGets.set(key, pending);
  }
  // Each caller gets its own copy, so one caller mutating the result cannot affect another.
  return pending.then((v) => (v === undefined ? v : structuredClone(v)));
}

async function requestOnce<T>(
  path: string,
  requestOptions: RequestOptions = {},
): Promise<T> {
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...options } = requestOptions;
  const token = getAccessToken();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(`/api/proxy${path}`, {
      signal: controller.signal,
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(REQUEST_TIMED_OUT_MESSAGE);
    }
    if (isNetworkError(err)) {
      const friendly = new Error(NETWORK_ERROR_MESSAGE) as Error & { isNetworkError?: boolean };
      friendly.isNetworkError = true;
      throw friendly;
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (res.status === 401) {
    const authBody = await res
      .clone()
      .json()
      .catch(() => ({} as { message?: string; code?: string; details?: unknown }));

    if (path === '/auth/login') {
      const err = new Error(authBody.message || authBody.code || 'Unauthorized') as Error & {
        code?: string;
        status?: number;
        details?: unknown;
      };
      err.details = authBody.details;
      err.code = authBody.code || authBody.message || 'Unauthorized';
      err.status = 401;
      throw err;
    }

    // Some auth-protected endpoints can return business 401 errors (e.g. wrong current password).
    // In those cases, do not try refresh flow; surface the actual backend message.
    if (path === '/auth/change-password') {
      const err = new Error(authBody.message || 'Unauthorized') as Error & {
        code?: string;
        status?: number;
        details?: unknown;
      };
      err.details = authBody.details;
      err.code = authBody.code || authBody.message || 'Unauthorized';
      err.status = 401;
      throw err;
    }

    // The refresh token sits in an HttpOnly cookie the proxy reads (#15), so
    // "is there a session to refresh" is answered by hasSession().
    if (hasSession()) {
      const result = await refreshSession();
      if (result.ok) {
        // The one retry after a silent refresh is bounded like the first try (#338):
        // a hung retry left pages spinning with no error to show.
        const retryController = new AbortController();
        const retryTimeout = setTimeout(() => retryController.abort(), timeoutMs);
        let retry: Response;
        try {
          retry = await fetch(`/api/proxy${path}`, {
            signal: retryController.signal,
            ...options,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${result.tokens.accessToken}`,
              ...options.headers,
            },
          });
        } catch (err: any) {
          if (err?.name === 'AbortError') {
            throw new Error(REQUEST_TIMED_OUT_MESSAGE);
          }
          if (isNetworkError(err)) {
            const friendly = new Error(NETWORK_ERROR_MESSAGE) as Error & { isNetworkError?: boolean };
            friendly.isNetworkError = true;
            throw friendly;
          }
          throw err;
        } finally {
          clearTimeout(retryTimeout);
        }
        if (retry.ok) return parseOkJsonBody<T>(retry);
        if (retry.status !== 401) throw await refusedError(path, retry);
        // A fresh token still answered 401: not a session problem we can fix
        // here, and no reason to log anyone out.
        throw new Error('Unauthorized');
      }
      // Refresh endpoint reached but rejected the credentials (400/401) — the
      // refresh token is genuinely invalid (e.g. the Keycloak SSO session was
      // dropped). Per product rule, force a clean re-login: clear tokens and
      // redirect to /login instead of leaving the user stuck on an error
      // screen. Transient 5xx/network failures do NOT log out.
      if (result.rejected) {
        clearTokens();
        if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
          window.location.assign('/login');
        }
        throw new Error('Session expired');
      }
      // Network/proxy intermittent issues should not log the user out.
      throw new Error('Connection issue while refreshing session. Please retry.');
    }
    // No session at all (e.g. another tab signed out). Don't auto-redirect, so
    // an open form keeps what was typed; say so plainly and let the dashboard
    // offer a sign-in action (#620).
    announceSessionEnded();
    throw sessionEndedError();
  }

  if (!res.ok) throw await refusedError(path, res);

  return parseOkJsonBody<T>(res);
}

/** The error of a refused request, the same for the first try and the one after a silent refresh. */
async function refusedError(path: string, res: Response): Promise<Error & { code?: string; status?: number; details?: unknown }> {
  const errText = await res.text();
  let body: { message?: string; code?: string; details?: unknown } = {};
  if (errText.trim()) {
    try {
      body = JSON.parse(errText) as { message?: string; code?: string; details?: unknown };
    } catch {
      body = { message: nonJsonErrorMessage(res.status, errText, res.headers.get('content-type')) };
    }
  }
  const err = new Error(body.message || `Request failed: ${res.status}`) as Error & {
    code?: string;
    status?: number;
    details?: unknown;
  };
  err.details = body.details;
  err.code = body.code || body.message;
  err.status = res.status;
  await refusalTextsReady();
  if (res.status === 402) notifyPlanLimit(path, err);
  return err;
}

// This module has no translator: components/server-error-texts.tsx hands the texts over.
let planLimitText = { upgrade: 'Upgrade', say: (err: Error) => err.message || 'Your plan limit is reached.' };
export function setPlanLimitText(text: typeof planLimitText): void {
  planLimitText = text;
}

/** Plan limit reached (HTTP 402): one toast with a way to the plans, whichever screen made the call. */
function notifyPlanLimit(path: string, err: Error): void {
  if (typeof window === 'undefined') return;
  // Billing calls answer 402 for a payment problem on a page that already shows it.
  if (path.startsWith('/billing')) return;
  toast.error(planLimitText.say(err), {
    // The same message shows once, however many requests are refused at the same time.
    id: `plan-limit:${err.message}`,
    action: { label: planLimitText.upgrade, onClick: () => window.location.assign('/dashboard/billing#plans') },
  });
}

/**
 * The answer of a Vercel or Buildfyio variable sync. `skipped` lists the credential variables left
 * out because the caller's role cannot reveal the project's credentials; `notice` says so.
 */
export interface EnvSyncResult {
  synced: boolean;
  created: number;
  updated: number;
  keys: string[];
  skipped?: string[];
  notice?: string;
  noticeCode?: TextCode;
}

/** What the assistant is told about where the person is (POST /ai/chat and /ai/chat/stream). */
export interface AiChatContext {
  projectId?: string;
  projectName?: string;
  tables?: string[];
  page?: string;
  allProjects?: { id: string; name: string }[];
  mode?: 'ask' | 'plan' | 'agent';
}

/** A streamed reply as it ended: finished, stopped by the person, cut off, or a model error shown as text. */
export type { AiChatStreamResult } from './ai-chat-stream';

/** Result of checking assistant SQL without running it (POST /ai/validate-sql). */
export interface AiSqlValidation {
  status: 'valid' | 'invalid' | 'unchecked';
  message: string;
  messageCode?: TextCode;
  statements: {
    index: number;
    command: string;
    status: 'valid' | 'invalid' | 'unchecked';
    method: 'explain' | 'syntax' | 'none';
    message?: string;
    code?: string;
    hint?: string;
    line?: number;
    column?: number;
  }[];
}

export interface SavedCard {
  id: string;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
}

export interface SavedCards {
  methods: SavedCard[];
  /** The plan needs a card on file. */
  cardRequired: boolean;
  /** Whether the last card may be removed; the reason when not. */
  lastCardRemovable: boolean;
  lastCardReason: string | null;
  /** The card list could not be read right now. */
  unavailable?: boolean;
}

export interface PlanLimitFinding {
  resource: string;
  label: string;
  unit: 'count' | 'bytes';
  current: string;
  limit: string;
  hint: string;
}

export interface DowngradePreview {
  currentPlan: { name: string; displayName: string };
  targetPlan: { name: string; displayName: string };
  currency: string;
  alreadyScheduled: boolean;
  outstanding: {
    invoices: Array<{ id: string; amount: number; currency: string }>;
    renewal: number;
    total: number;
    droppedUpgrade: number;
    card: { brand: string | null; last4: string | null } | null;
  };
  limits: { blockers: PlanLimitFinding[]; warnings: PlanLimitFinding[] };
  effectiveAt: string | null;
  canProceed: boolean;
  steps: Array<{ key: 'pay' | 'limits' | 'switch'; title: string; status: 'done' | 'pending' | 'blocked'; detail: string; detailCode?: string; params?: Record<string, string | number> }>;
}

/**
 * Trade the refresh token for a new access token after a 401. Same rules as
 * request(): a rejected refresh (400/401) clears the session and goes to
 * /login; a transient failure returns null and logs nobody out.
 */
async function refreshAccessToken(): Promise<string | null> {
  if (!hasSession()) return null;
  const result = await refreshSession();
  if (result.ok) return result.tokens.accessToken;
  if (result.rejected) {
    clearTokens();
    if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
      window.location.assign('/login');
    }
    throw new Error('Session expired');
  }
  return null;
}

/** Waits of 0.5, 1, 2, 4 and 8 s: long enough to change networks in the middle of an upload. */
const MAX_CHUNK_RETRIES = 5;

/**
 * fetch() with the access token in the Authorization header, refreshing once
 * on 401. For streams, downloads and uploads that cannot go through
 * request() — and so that tokens never have to travel in a URL.
 */
export async function authorizedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const send = (token: string | null | undefined) =>
    fetch(url, {
      ...init,
      headers: {
        ...((init.headers as Record<string, string> | undefined) ?? {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  const res = await send(getAccessToken());
  if (res.status !== 401) return res;
  const fresh = await refreshAccessToken();
  return fresh ? send(fresh) : res;
}

/** A server-sent event stream opened with openEventStream(). */
export interface EventStreamHandle {
  close(): void;
}

/**
 * Server-sent events over fetch(), so the access token travels in the
 * Authorization header (refreshed once on 401) and never in a URL, where it
 * would land in proxy logs and browser history (#15). EventSource cannot set
 * headers, which is why the streams used to carry `?access_token=`.
 *
 * Named events reach onEvent, including a server-sent `error` event. A
 * transport failure, a non-2xx answer or the stream ending reaches onError.
 * With `reconnect`, a dropped stream (network, 5xx, end of body) is opened
 * again with backoff until close(); a 4xx answer stops it for good.
 */
export function openEventStream(
  url: string,
  handlers: {
    onOpen?: () => void;
    onEvent: (type: string, data: string) => void;
    onError?: (error: Error & { status?: number }) => void;
    reconnect?: boolean;
    /** For a stream with server pings: silence longer than this counts as a lost connection. */
    silenceMs?: number;
  },
): EventStreamHandle {
  let closed = false;
  let controller: AbortController | null = null;
  let retryMs = 1000;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const fail = (message: string, status?: number) => {
    const err = new Error(message) as Error & { status?: number };
    if (status) err.status = status;
    handlers.onError?.(err);
  };

  const scheduleRetry = () => {
    if (closed || !handlers.reconnect) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 15_000);
  };

  async function connect() {
    if (closed) return;
    controller = new AbortController();
    let res: Response;
    try {
      res = await authorizedFetch(url, {
        headers: { Accept: 'text/event-stream' },
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (err: any) {
      if (closed || err?.name === 'AbortError') return;
      // A rejected refresh has already sent the user to /login.
      if (String(err?.message || '').includes('Session expired')) return;
      fail('Event stream connection failed');
      scheduleRetry();
      return;
    }
    if (closed) return;
    if (!res.ok || !res.body) {
      fail(`Event stream failed: ${res.status}`, res.status);
      // A 4xx will not get better by retrying (forbidden, gone, no session).
      if (res.status >= 500) scheduleRetry();
      return;
    }
    retryMs = 1000;
    handlers.onOpen?.();

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = createSseParser((type, data) => {
      if (!closed) handlers.onEvent(type, data);
    });
    let silent = false;
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      if (!handlers.silenceMs) return;
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        silent = true;
        void reader.cancel().catch(() => undefined);
      }, handlers.silenceMs);
    };
    try {
      heard();
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        heard();
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch (err: any) {
      if (closed || err?.name === 'AbortError') return;
    } finally {
      clearTimeout(silenceTimer);
    }
    if (closed) return;
    fail(silent ? 'Event stream went silent' : 'Event stream ended');
    scheduleRetry();
  }

  void connect();

  return {
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      controller?.abort();
    },
  };
}

/**
 * A background job's progress stream (export, Supabase import): `state`,
 * `progress`, then `completed` or `failed` (or a named `error` event with a
 * message), after which the stream closes. Drops reconnect, as EventSource did.
 */
function openJobEventStream(
  url: string,
  opts: {
    onProgress: (data: any) => void;
    onCompleted: (data: any) => void;
    onFailed: (error: string, code?: TextCode) => void;
    onError?: (error: Error) => void;
    onState?: (state: string) => void;
    failedFallback: string;
    completedParseError?: string;
  },
): EventStreamHandle {
  const handle: EventStreamHandle = openEventStream(url, {
    reconnect: true,
    onError: (err) => opts.onError?.(err),
    onEvent: (type, raw) => {
      let data: any;
      try {
        data = JSON.parse(raw);
      } catch {
        data = undefined;
      }
      if (type === 'state') {
        if (data) opts.onState?.(data.state);
      } else if (type === 'progress') {
        if (data) opts.onProgress(data);
      } else if (type === 'completed') {
        handle.close();
        if (data !== undefined) opts.onCompleted(data);
        else if (opts.completedParseError) opts.onFailed(opts.completedParseError);
      } else if (type === 'failed') {
        handle.close();
        void jobFailed(opts, data);
      } else if (type === 'error' && data?.message) {
        handle.close();
        opts.onFailed(data.message);
      }
    },
  });
  return handle;
}

/** Reports a failed job once the texts of the API's error codes are here: a reason can be one of them. */
async function jobFailed(
  to: { onFailed: (error: string, code?: TextCode) => void; failedFallback: string },
  event: { error?: string; errorCode?: TextCode } | undefined,
): Promise<void> {
  if (event?.errorCode) await refusalTextsReady();
  to.onFailed(event?.error || to.failedFallback, event?.errorCode);
}

type RefusedBody = { message?: string | string[]; code?: unknown; details?: unknown };
type RefusedError = Error & { status?: number; code?: string; details?: unknown };

/** Error from a failed proxy response, using the server's message when there is one. */
export async function responseError(res: Response, fallback: string): Promise<RefusedError> {
  return bodyError((await res.json().catch(() => ({}))) as RefusedBody, res.status, fallback);
}

/** The same for a body that was read already. */
async function bodyError(body: RefusedBody, status: number, fallback: string): Promise<RefusedError> {
  const message = Array.isArray(body.message) ? body.message.join(' ') : body.message;
  const err = new Error(message || `${fallback}: ${status}`) as RefusedError;
  err.status = status;
  // The machine-readable code a handler attached (e.g. AI_PLAN_REQUIRED) and its values, as request() keeps them.
  if (typeof body.code === 'string') err.code = body.code;
  if (body.details) err.details = body.details;
  await refusalTextsReady();
  return err;
}

/** Filename from a Content-Disposition header. */
function dispositionFilename(res: Response, fallback: string): string {
  const cd = res.headers.get('content-disposition') || '';
  const match = cd.match(/filename="?([^";]+)"?/i);
  return match?.[1] || fallback;
}

/** One "Download my data" export of the signed-in user (GET /auth/me/export/:id). */
export type AccountExportStatus = {
  id: string;
  state: 'queued' | 'running' | 'ready' | 'failed' | 'expired';
  requestedAt: string;
  readyAt?: string;
  expiresAt?: string;
  size?: number;
  error?: string;
  errorCode?: TextCode;
};

export type AccountExportOverview = {
  /** Accounts with a basefyio password confirm it; Google/GitHub accounts get a mailed code. */
  reauth: 'password' | 'email_code';
  twoFactor: boolean;
  nextAllowedAt: string | null;
  latest: AccountExportStatus | null;
};

export type ApiNotification = {
  id: string;
  type: string;
  title: string;
  message: string;
  /** What it says as data, for lib/i18n/notification-text.ts; null on older rows, missing from an older API. */
  kind?: string | null;
  params?: Record<string, unknown> | null;
  href: string | null;
  readAt: string | null;
  createdAt: string;
};

export type RepoMigrationListing = {
  repo: string;
  ref: string;
  path: string;
  pending: number;
  files: {
    name: string;
    path: string;
    size: number;
    sha: string;
    applied: { appliedAt: string; appliedBy: string; changedSince: boolean } | null;
  }[];
};

export type RepoMigrationRunResult = {
  name: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
  duration?: number;
};

export type BranchSchemaDiffCategory =
  | 'tables'
  | 'columns'
  | 'constraints'
  | 'indexes'
  | 'views'
  | 'functions'
  | 'triggers'
  | 'policies'
  | 'enums'
  | 'extensions';

export type BranchSchemaDiff = {
  identical: boolean;
  summary: { added: number; removed: number; changed: number };
  categories: Record<
    BranchSchemaDiffCategory,
    {
      added: { key: string; definition: string }[];
      removed: { key: string; definition: string }[];
      changed: { key: string; parent: string; branch: string }[];
      truncated: boolean;
    }
  >;
  comparedAt: string;
};

export type FeedbackListItem = {
  id: string;
  userId: string;
  email: string;
  url: string;
  title: string;
  description: string | null;
  attachments?: unknown;
  comments?: {
    id: string;
    feedbackId: string;
    userId: string;
    user?: { email: string } | null;
    comment: string;
    attachments?: unknown;
    parentCommentId?: string | null;
    createdAt: string;
    editedAt?: string | null;
  }[];
  /** Present on paged answers (#378). */
  commentCount?: number;
  /** Id of the account that wrote the newest comment, null without comments (paged answers). */
  lastCommentByUserId?: string | null;
  user?: { email: string; firstName?: string | null; lastName?: string | null } | null;
  type: string;
  status: string;
  appVersion?: string | null;
  deletedAt?: string | null;
  createdAt: string;
};

/**
 * Asks for table values without rounding (microseconds, NaN, large numbers in json), so an edit never
 * writes back something other than what was stored. An older server ignores the header.
 */
const EXACT_VALUES = { 'x-basefyio-values': 'exact' };

export const api = {
  auth: {
    publicConfig() {
      return request<{ turnstileSiteKey: string | null }>('/auth/config');
    },
    /** `locale`: the page's language, only when the page has more than one; an API from before the field refuses it. */
    signup(data: { email: string; password: string; firstName?: string; lastName?: string; planName?: string; acceptedTerms: true; marketingConsent?: boolean; turnstileToken?: string; locale?: LocaleCode }) {
      return request<{ message: string }>('/auth/signup', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** `password` is the one typed on the sign-up form: the code completes only the request it belongs to. */
    verifySignupOtp(email: string, otp: string, password: string) {
      return request<AuthTokens>('/auth/signup/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ email, otp, password }),
      });
    },
    resendSignupOtp(email: string) {
      return request<{ message: string }>('/auth/signup/resend-otp', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    },
    login(email: string, password: string, captchaAnswer?: string, totp?: string, turnstileToken?: string) {
      return request<AuthTokens>('/auth/login', {
        method: 'POST',
        // `totp` and `turnstileToken` only when asked for, so the common request body stays as it was.
        body: JSON.stringify({
          email,
          password,
          captchaAnswer,
          ...(totp ? { totp } : {}),
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      });
    },
    mfaStatus() {
      return request<MfaStatus>('/auth/mfa');
    },
    mfaEnrollUrl(next?: string) {
      return request<{ url: string }>('/auth/mfa/enroll-url', {
        method: 'POST',
        body: JSON.stringify(next ? { next } : {}),
      });
    },
    disableMfa(password: string, code: string) {
      return request<{ message: string; removed: number }>('/auth/mfa', {
        method: 'DELETE',
        body: JSON.stringify({ password, code }),
      });
    },
    resetManagementUserMfa(userId: string) {
      return request<{ message: string; removed: number }>(
        `/auth/management/users/${userId}/reset-mfa`,
        { method: 'POST' },
      );
    },
    getCaptcha(email: string) {
      return request<{
        required: boolean;
        provider?: 'turnstile' | 'question';
        siteKey?: string;
        question?: string;
        expiresInSeconds?: number;
      }>(
        `/auth/captcha?email=${encodeURIComponent(email)}`,
      );
    },
    me() {
      return request<UserInfo>('/auth/me');
    },
    forgotPassword(email: string) {
      return request<{ message: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    },
    resetPassword(token: string, password: string) {
      return request<{
        message: string;
        autoSignedIn?: boolean;
        /** false when the other sessions could not be ended (platform accounts). */
        sessionsRevoked?: boolean;
        accessToken?: string;
        refreshToken?: string;
      }>('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      });
    },
    verifyResetToken(token: string) {
      return request<{ valid: boolean }>('/auth/reset-password/verify', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
    },
    getProfile() {
      return request<UserProfile>('/auth/profile');
    },
    updateProfile(data: {
      firstName?: string;
      lastName?: string;
      email?: string;
      githubUsername?: string;
      avatarUrl?: string;
      notifySignIn?: boolean;
      notifySignInNewDevice?: boolean;
      notifyTeamInvite?: boolean;
      notifyBrowserPush?: boolean;
      allowIdentityEdit?: boolean;
      /** A language code of @basefyio/i18n; null clears the choice. */
      locale?: string | null;
    }) {
      return request<UserProfile>('/auth/profile', {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    /** The signed link in a product news mail; works signed out. */
    unsubscribeProductNews(token: string) {
      return request<{ unsubscribed: boolean }>(`/mail/unsubscribe?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
    },
    resubscribeProductNews(token: string) {
      return request<{ subscribed: boolean }>(`/mail/resubscribe?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
    },
    /** Product news / feature announcement mail (opt-out per user). */
    getProductNews() {
      return request<{ productNews: boolean }>('/auth/profile/product-news');
    },
    setProductNews(productNews: boolean) {
      return request<{ productNews: boolean }>('/auth/profile/product-news', {
        method: 'PATCH',
        body: JSON.stringify({ productNews }),
      });
    },
    /** Guided-tour preferences: a small write that never touches the identity provider. */
    updateTourPrefs(data: { autoEnabled?: boolean; markSeen?: string[]; resetSeen?: boolean }) {
      return request<TourPreferences>('/auth/profile/tours', {
        method: 'PATCH',
        body: JSON.stringify(data),
        keepalive: true,
      });
    },
    /**
     * `currentPassword` (and `totp` when two-factor authentication is on) prove the account; a wrong
     * one answers 400 CURRENT_PASSWORD_INVALID. Accounts without a password set their first one without it.
     */
    changePassword(
      newPassword: string,
      allowIdentityEdit = false,
      proof: { currentPassword?: string; totp?: string } = {},
    ) {
      return request<{ message: string } & PasswordChangeSessions>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          newPassword,
          allowIdentityEdit,
          ...(proof.currentPassword ? { currentPassword: proof.currentPassword } : {}),
          ...(proof.totp ? { totp: proof.totp } : {}),
        }),
      });
    },
    completeForcedPasswordChange(newPassword: string) {
      return request<{ message: string } & PasswordChangeSessions>('/auth/complete-forced-password-change', {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
    },
    /** End every session of the account: other browsers, the CLI, and this one. */
    logoutAll() {
      return request<{ message: string } & PasswordChangeSessions>('/auth/logout-all', { method: 'POST' });
    },
    /** "Download my data": how to confirm, when the next export is allowed, the latest export. */
    accountExportOverview() {
      return request<AccountExportOverview>('/auth/me/export');
    },
    /** Starts an export after re-authentication: password (+ authenticator code) or a mailed code. */
    requestAccountExport(creds: { password?: string; code?: string; emailCode?: string }) {
      return request<AccountExportStatus>('/auth/me/export', { method: 'POST', body: JSON.stringify(creds) });
    },
    sendAccountExportEmailCode() {
      return request<{ sent: true; expiresInSeconds: number }>('/auth/me/export/email-code', { method: 'POST' });
    },
    accountExportStatus(id: string) {
      return request<AccountExportStatus>(`/auth/me/export/${encodeURIComponent(id)}`);
    },
    async downloadAccountExport(id: string): Promise<{ blob: Blob; filename: string }> {
      const res = await authorizedFetch(`/api/proxy/auth/me/export/${encodeURIComponent(id)}/download`);
      if (!res.ok) {
        throw await responseError(res, 'Download failed');
      }
      return { blob: await res.blob(), filename: dispositionFilename(res, 'basefyio-account-data.zip') };
    },
    async uploadAvatar(file: File): Promise<{ avatarUrl: string }> {
      const formData = new FormData();
      formData.append('file', file);
      const res = await authorizedFetch('/api/proxy/auth/avatar', {
        method: 'POST',
        body: formData,
      });
      if (!res.ok) {
        throw await responseError(res, 'Upload failed');
      }
      return res.json();
    },
    /**
     * Revoke the session. The proxy adds the refresh token from its HttpOnly
     * cookie and clears that cookie; `refreshToken` is only passed for a token
     * still held in script-readable storage. keepalive lets it finish while the
     * page navigates to /login.
     *
     * `accessToken` is the one held before local state was cleared: the API
     * records its session as ended, so that token stops working at once.
     */
    logout(
      refreshToken?: string,
      postLogoutRedirectUri?: string,
      idToken?: string,
      accessToken?: string,
    ) {
      return request<{ message: string; logoutUrl?: string }>('/auth/logout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ refreshToken, postLogoutRedirectUri, idToken }),
        keepalive: true,
      });
    },
    getOAuthProviders() {
      return request<{ providers: string[] }>('/auth/oauth/providers');
    },
    getOAuthRedirect(provider: string, redirectTo?: string) {
      const qs = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
      return request<{ url: string; provider: string }>(`/auth/oauth/${provider}${qs}`);
    },
    getCliStatePort(state: string) {
      return request<{ port: number }>(`/auth/cli-state?state=${encodeURIComponent(state)}`);
    },
    /** The proxy adds the refresh token from its HttpOnly cookie when none is passed. */
    cliAuthorize(state: string, refreshToken?: string) {
      // offlineUrl: the Keycloak round trip that gives the CLI its own session.
      return request<{ exchangeCode: string; port: number; offlineUrl?: string }>('/auth/cli-authorize', {
        method: 'POST',
        body: JSON.stringify({ state, refreshToken }),
      });
    },
    /** Optional password confirmation for a separate CLI session (no Keycloak browser session). */
    getCliPasswordSession(id: string) {
      return request<{ eligible: boolean }>(`/auth/cli/password-session?id=${encodeURIComponent(id)}`);
    },
    confirmCliPasswordSession(id: string, password: string) {
      return request<{ redirectUrl: string; session: 'offline' | 'shared' }>('/auth/cli/password-session', {
        method: 'POST',
        body: JSON.stringify({ id, password }),
      });
    },
    skipCliPasswordSession(id: string) {
      return request<{ redirectUrl: string; session: 'shared' }>('/auth/cli/password-session/skip', {
        method: 'POST',
        body: JSON.stringify({ id }),
      });
    },
    /** The device behind a mobile sign-in request (/mobile-authorize). */
    getMobileLoginRequest(state: string) {
      return request<{ platform: 'ios' | 'android'; deviceName: string; appVersion: string; startedAt: string }>(
        `/auth/mobile/request?state=${encodeURIComponent(state)}`,
      );
    },
    authorizeMobileLogin(state: string) {
      return request<
        | { next: 'password'; confirmId: string; totp: boolean; challenge: LoginChallenge | null }
        | { next: 'redirect'; url: string }
      >('/auth/mobile/authorize', { method: 'POST', body: JSON.stringify({ state }) });
    },
    /** A refusal (400) carries the human check that is due for the next try in `details.challenge`. */
    confirmMobileLogin(id: string, password: string, proof: { totp?: string; turnstileToken?: string; captchaAnswer?: string }) {
      return request<{ redirectUrl: string }>('/auth/mobile/confirm', {
        method: 'POST',
        body: JSON.stringify({ id, password, ...proof }),
      });
    },
    denyMobileLogin(state: string) {
      return request<{ redirectUrl: string }>('/auth/mobile/deny', { method: 'POST', body: JSON.stringify({ state }) });
    },
    managementUsers(params?: { page?: number; pageSize?: number; q?: string }) {
      const sp = new URLSearchParams();
      if (params?.page != null && params.page > 0) {
        sp.set('page', String(Math.floor(params.page)));
      }
      if (params?.pageSize != null && params.pageSize > 0) {
        sp.set('pageSize', String(Math.floor(params.pageSize)));
      }
      if (params?.q?.trim()) {
        sp.set('q', params.q.trim());
      }
      const qs = sp.toString();
      return request<ManagementUsersPageResponse>(
        `/auth/management/users${qs ? `?${qs}` : ''}`,
      );
    },
    updateManagementUserRole(userId: string, role: 'USER' | 'ADMIN' | 'ROOT') {
      return request<{ id: string; email: string; role: 'USER' | 'ADMIN' | 'ROOT' }>(
        `/auth/management/users/${userId}/role`,
        {
          method: 'PATCH',
          body: JSON.stringify({ role }),
        },
      );
    },
    updateManagementUserActive(userId: string, isActive: boolean) {
      return request<{ id: string; email: string; isActive: boolean }>(
        `/auth/management/users/${userId}/active`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive }),
        },
      );
    },
    updateManagementUserSignInMethod(
      userId: string,
      method: 'local' | 'google' | 'github',
    ) {
      return request<{ id: string; email: string; authProvider: 'local' | 'google' | 'github' }>(
        `/auth/management/users/${userId}/sign-in-method`,
        {
          method: 'PATCH',
          body: JSON.stringify({ method }),
        },
      );
    },
    resetManagementUserPassword(
      userId: string,
      data: { newPassword: string; forceChangeOnFirstLogin: boolean },
    ) {
      return request<{ id: string; email: string; forceChangeOnFirstLogin: boolean; sessionsRevoked?: boolean }>(
        `/auth/management/users/${userId}/reset-password`,
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
      );
    },
    unlockManagementUser(userId: string) {
      return request<{ unlocked: boolean }>(
        `/auth/management/users/${userId}/unlock`,
        { method: 'POST' },
      );
    },
    managementTeams() {
      return request<ManagementTeam[]>('/auth/management/teams');
    },
    deleteManagementTeam(teamId: string) {
      return request<{ id: string; name: string; deleted: true }>(
        `/auth/management/teams/${teamId}`,
        {
          method: 'DELETE',
        },
      );
    },
    managementRolePermissions() {
      return request<RolePermissionMatrix[]>('/auth/management/role-permissions');
    },
    managementMyPermissions() {
      return request<RolePermissionMatrix>('/auth/management/my-permissions');
    },
    updateManagementRolePermissions(
      role: 'USER' | 'ADMIN' | 'ROOT',
      patch: Partial<Omit<RolePermissionMatrix, 'role'>>,
    ) {
      return request<RolePermissionMatrix>(
        `/auth/management/role-permissions/${role}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        },
      );
    },
    managementSearchConsole() {
      return request<ManagementSearchConsoleSummary>('/auth/management/marketing/search-console');
    },
    managementAnalyticsTraffic() {
      return request<ManagementAnalyticsTrafficSummary>('/auth/management/marketing/analytics/traffic');
    },
    managementDistribution() {
      return request<ManagementDistributionStats>('/auth/management/marketing/distribution');
    },
  },

  // The in-house marketing agency: Claude writes it, fal.ai and ElevenLabs
  // render it, Pubbler publishes it.
  marketingAgency: {
    status() {
      return request<MarketingAgencyStatus>('/auth/management/marketing-agency/status');
    },
    channels() {
      return request<MarketingChannel[]>('/auth/management/marketing-agency/channels');
    },
    voices() {
      return request<MarketingVoice[]>('/auth/management/marketing-agency/voices');
    },
    listCampaigns() {
      return request<MarketingCampaign[]>('/auth/management/marketing-agency/campaigns');
    },
    getCampaign(id: string) {
      return request<MarketingCampaign>(`/auth/management/marketing-agency/campaigns/${id}`);
    },
    createCampaign(input: CreateMarketingCampaignInput) {
      return request<MarketingCampaign>('/auth/management/marketing-agency/campaigns', {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    rewriteCopy(id: string) {
      return request<MarketingCampaign>(
        `/auth/management/marketing-agency/campaigns/${id}/copy`,
        { method: 'POST' },
      );
    },
    editCopy(
      id: string,
      patch: {
        caption?: string;
        hashtags?: string[];
        imagePrompt?: string;
        videoPrompt?: string;
        voiceScript?: string;
      },
    ) {
      return request<MarketingCampaign>(
        `/auth/management/marketing-agency/campaigns/${id}/copy`,
        { method: 'PATCH', body: JSON.stringify(patch) },
      );
    },
    renderImage(id: string) {
      return request<MarketingCampaign>(
        `/auth/management/marketing-agency/campaigns/${id}/image`,
        { method: 'POST' },
      );
    },
    renderVideo(id: string) {
      return request<MarketingCampaign>(
        `/auth/management/marketing-agency/campaigns/${id}/video`,
        { method: 'POST' },
      );
    },
    renderVoiceover(id: string, voiceId?: string) {
      return request<MarketingCampaign>(
        `/auth/management/marketing-agency/campaigns/${id}/voiceover`,
        { method: 'POST', body: JSON.stringify({ voiceId }) },
      );
    },
    selectAsset(id: string, assetId: string) {
      return request<MarketingCampaign>(
        `/auth/management/marketing-agency/campaigns/${id}/assets/${assetId}/select`,
        { method: 'POST' },
      );
    },
    publish(
      id: string,
      body: { mode: MarketingPublishMode; date?: string; postType?: 'post' | 'story' },
    ) {
      return request<MarketingCampaign>(
        `/auth/management/marketing-agency/campaigns/${id}/publish`,
        { method: 'POST', body: JSON.stringify(body) },
      );
    },
    deleteCampaign(id: string) {
      return request<{ deleted: boolean }>(
        `/auth/management/marketing-agency/campaigns/${id}`,
        { method: 'DELETE' },
      );
    },
  },

  /** Runtime feature flags; public read, root-console write. */
  features: {
    all() {
      return request<FeatureFlags>('/features');
    },
    /** The flags as the signed-in user sees them (a flag can be on for a few people before everyone). */
    me() {
      return request<FeatureFlags>('/features/me');
    },
    management() {
      return request<FeatureFlagManagement>('/features/management');
    },
    set(name: keyof FeatureFlags, enabled: boolean) {
      return request<FeatureFlags>('/features/management', {
        method: 'PATCH',
        body: JSON.stringify({ name, enabled }),
      });
    },
    setUsers(name: keyof FeatureFlags, userIds: string[]) {
      return request<FeatureFlagManagement['users']>('/features/management/users', {
        method: 'PATCH',
        body: JSON.stringify({ name, userIds }),
      });
    },
  },

  /** Organizations by public id (an organization is a team row; `/teams` keeps working). */
  organizations: {
    list() {
      return request<Organization[]>('/organizations');
    },
    kinds() {
      return request<OrganizationKind[]>('/organizations/kinds');
    },
    create(body: { name: string; kind?: OrganizationKind; planName?: string; successUrl?: string; cancelUrl?: string }) {
      return request<{
        organization: OrganizationOverview;
        checkoutRequired: { planName: string } | null;
        checkoutUrl: string | null;
      }>('/organizations', { method: 'POST', body: JSON.stringify(body) });
    },
    get(id: string) {
      return request<OrganizationOverview>(`/organizations/${encodeURIComponent(id)}`);
    },
    update(
      id: string,
      body: { name?: string; kind?: OrganizationKind; description?: string | null; websiteUrl?: string | null; logoUrl?: string | null },
    ) {
      return request<OrganizationOverview>(`/organizations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },
    switchTo(id: string) {
      return request<{ teamId: string }>(`/organizations/${encodeURIComponent(id)}/switch`, { method: 'POST' });
    },
    projects(id: string) {
      return request<OrganizationProject[]>(`/organizations/${encodeURIComponent(id)}/projects`);
    },
    members(id: string) {
      return request<TeamMember[]>(`/organizations/${encodeURIComponent(id)}/members`);
    },
    invites(id: string) {
      return request<PendingInvite[]>(`/organizations/${encodeURIComponent(id)}/invites`);
    },
    billing(id: string) {
      return request<any>(`/organizations/${encodeURIComponent(id)}/billing`);
    },
  },

  teams: {
    list() {
      return request<Team[]>('/teams');
    },
    create(name: string) {
      return request<Team>('/teams', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    },
    getActive() {
      return request<{ teamId: string }>('/teams/active');
    },
    setActive(teamId: string) {
      return request<{ teamId: string }>('/teams/active', {
        method: 'PUT',
        body: JSON.stringify({ teamId }),
      });
    },
    deleteTeam(teamId: string) {
      return request<{ id: string; name: string; deleted: true }>(`/teams/${teamId}`, {
        method: 'DELETE',
      });
    },
    updateTeam(teamId: string, name: string) {
      return request<{ id: string; name: string }>(`/teams/${teamId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
    },
    getSecurity(teamId: string) {
      return request<TeamSecurity>(`/teams/${teamId}/security`);
    },
    setRequireMfa(teamId: string, requireMfa: boolean) {
      return request<{ id: string; requireMfa: boolean; requireMfaUpdatedAt: string | null }>(
        `/teams/${teamId}/security`,
        { method: 'PATCH', body: JSON.stringify({ requireMfa }) },
      );
    },
    listMembers(teamId: string) {
      return request<TeamMember[]>(`/teams/${teamId}/members`);
    },
    removeMember(teamId: string, userId: string) {
      return request<{ message: string }>(`/teams/${teamId}/members/${userId}`, {
        method: 'DELETE',
      });
    },
    leave(teamId: string) {
      return request<{ message: string }>(`/teams/${teamId}/leave`, { method: 'POST' });
    },
    updateMemberRole(teamId: string, userId: string, role: 'ADMIN' | 'MEMBER') {
      return request<{ message: string }>(`/teams/${teamId}/members/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
    },
    getRolePermissions(teamId: string) {
      return request<Record<string, { canRenameTeam: boolean; canInviteMembers: boolean; canRemoveMembers: boolean; canManageIntegrations: boolean }>>(`/teams/${teamId}/role-permissions`);
    },
    updateRolePermissions(teamId: string, role: 'ADMIN' | 'MEMBER', permissions: Record<string, boolean>) {
      return request<Record<string, boolean>>(`/teams/${teamId}/role-permissions/${role}`, {
        method: 'PUT',
        body: JSON.stringify(permissions),
      });
    },
    transferOwnership(teamId: string, newOwnerUserId: string) {
      return request<{ message: string }>(`/teams/${teamId}/transfer-ownership`, {
        method: 'POST',
        body: JSON.stringify({ userId: newOwnerUserId }),
      });
    },
    sendInvite(teamId: string, usernameOrEmail: string) {
      return request<{ message: string }>(`/teams/${teamId}/invites`, {
        method: 'POST',
        body: JSON.stringify({ usernameOrEmail }),
      });
    },
    listTeamInvites(teamId: string) {
      return request<PendingInvite[]>(`/teams/${teamId}/invites`);
    },
    cancelInvite(teamId: string, inviteId: string) {
      return request<{ message: string }>(`/teams/${teamId}/invites/${inviteId}`, {
        method: 'DELETE',
      });
    },
    reInvite(teamId: string, inviteId: string) {
      return request<{ message: string }>(`/teams/${teamId}/invites/${inviteId}/reinvite`, {
        method: 'POST',
      });
    },
    myInvites() {
      return request<TeamInvite[]>('/teams/invites');
    },
    acceptInvite(inviteId: string) {
      return request<{ message: string }>(`/teams/invites/${inviteId}/accept`, {
        method: 'POST',
      });
    },
    declineInvite(inviteId: string) {
      return request<{ message: string }>(`/teams/invites/${inviteId}/decline`, {
        method: 'POST',
      });
    },
  },

  projects: {
    /**
     * Sizes are measured per database on every call (seconds on a large account): pass
     * `sizes: false` unless the caller shows `projectSizeBytes`.
     */
    list(teamId: string, opts: { sizes?: boolean } = {}) {
      return request<ProjectListItem[]>(`/projects?teamId=${teamId}${opts.sizes === false ? '&sizes=0' : ''}`);
    },
    /** Projects of every team the user belongs to, one request (each row has teamId and teamName). */
    listAll(opts: { sizes?: boolean } = {}) {
      return request<ProjectListItem[]>(`/projects/all${opts.sizes === false ? '?sizes=0' : ''}`);
    },
    get(id: string) {
      return request<Project>(`/projects/${id}`);
    },
    listActivity(
      id: string,
      opts: { page?: number; limit?: number; q?: string; kind?: string; from?: string; to?: string } = {},
    ) {
      const qs = new URLSearchParams({ limit: String(opts.limit ?? 50), page: String(opts.page ?? 1) });
      // Search and filters run on the server over the whole history (#27).
      if (opts.q?.trim()) qs.set('q', opts.q.trim());
      if (opts.kind) qs.set('kind', opts.kind);
      if (opts.from) qs.set('from', opts.from);
      if (opts.to) qs.set('to', opts.to);
      return request<{
        items: ProjectActivityItem[];
        total: number;
        page: number;
        limit: number;
        totalPages: number;
      }>(`/projects/${id}/activity?${qs.toString()}`);
    },
    create(data: {
      name: string;
      description?: string;
      teamId: string;
      databaseType?: 'RELATIONAL' | 'NOSQL';
      /** Omitted: the server generates one. */
      dbPassword?: string;
      computeTier?: ComputeTierId;
      region?: 'eu-central';
      dataAccess?: ProjectDataAccess;
      starter?: string;
    }, opts: { async?: boolean } = {}) {
      // Async (#331): the API answers 202 with the project in PROVISIONING and finishes the
      // setup in the background; an API with the switch off answers 201 with the ready project.
      return request<Project>(opts.async ? '/projects?async=1' : '/projects', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Setup status and steps of an async create (#331). */
    provisioning(id: string) {
      return request<ProjectProvisioning & { id: string }>(`/projects/${id}/provisioning`);
    },
    /** Set a FAILED project up again (#331). */
    retryProvisioning(id: string) {
      return request<ProjectProvisioning & { id: string }>(`/projects/${id}/provisioning/retry`, { method: 'POST' });
    },
    update(
      id: string,
      data: {
        folderId?: string | null;
        tags?: string[];
        name?: string;
        description?: string | null;
        /** The values the form loaded for the fields it sends; the server answers 409 when one changed since. */
        base?: { folderId?: string | null; tags?: string[]; name?: string; description?: string | null };
      },
    ) {
      return request<ProjectListItem>(`/projects/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    delete(
      id: string,
      data?: {
        reasonCode?: string;
        reasonLabel?: string;
        details?: string;
      },
    ) {
      return request<{ message: string }>(`/projects/${id}`, {
        method: 'DELETE',
        body: JSON.stringify(data ?? {}),
      });
    },
    // Pass an empty teamId for the "All Teams" view — the API then returns
    // deleted projects across every team the user belongs to.
    listDeleted(teamId: string) {
      return request<ProjectListItem[]>(
        `/projects/deleted?teamId=${encodeURIComponent(teamId || '')}`,
      );
    },
    listDeletionReasons(limit = 200) {
      return request<ProjectDeletionReasonEntry[]>(
        `/projects/deletion-reasons?limit=${limit}`,
      );
    },
    restore(id: string) {
      return request<{ message: string }>(`/projects/${id}/restore`, {
        method: 'POST',
      });
    },
    listDeactivated(teamId: string) {
      return request<ProjectListItem[]>(
        `/projects/deactivated?teamId=${encodeURIComponent(teamId || '')}`,
      );
    },
    deactivate(id: string) {
      return request<{ message: string }>(`/projects/${id}/deactivate`, {
        method: 'POST',
      });
    },
    reactivate(id: string) {
      return request<{ message: string; authRecreated?: boolean }>(`/projects/${id}/reactivate`, {
        method: 'POST',
      });
    },
    sleep(id: string) {
      return request<{ message: string }>(`/projects/${id}/sleep`, {
        method: 'POST',
      });
    },
    permanentDelete(id: string) {
      return request<{ message: string }>(`/projects/${id}/permanent`, {
        method: 'DELETE',
      });
    },
    moveToTeam(projectId: string, targetTeamId: string) {
      return request<{ message: string }>(`/projects/${projectId}/move-to-team`, {
        method: 'POST',
        body: JSON.stringify({ teamId: targetTeamId }),
      });
    },
    computeOptions(teamId: string) {
      return request<ComputeOptions>(`/projects/compute-options?teamId=${encodeURIComponent(teamId)}`);
    },
    resources(projectId: string) {
      return request<ProjectResources>(`/projects/${projectId}/resources`);
    },
    /** What a new project starts with on this deployment (#315). */
    dataAccessDefaults() {
      return request<ProjectDataAccess & { safeDefaults: boolean }>(`/projects/data-access-defaults`);
    },
    /** Explicit opt-in: remove the table privileges row-level security does not govern (#315). */
    tightenDataAccess(projectId: string) {
      return request<{ tightened: boolean }>(`/projects/${projectId}/data-access/tighten`, { method: 'POST' });
    },
    /** REST answers numeric and date values as PostgREST writes them when on (#442). Off by default. */
    restValueFormats(projectId: string) {
      return request<{ postgrestTypes: boolean }>(`/projects/${projectId}/rest-value-formats`);
    },
    updateRestValueFormats(projectId: string, postgrestTypes: boolean) {
      return request<{ postgrestTypes: boolean }>(`/projects/${projectId}/rest-value-formats`, {
        method: 'PATCH',
        body: JSON.stringify({ postgrestTypes }),
      });
    },
    /** REST CSV answers put a ' in front of formula cells when on (#622). Off by default. */
    restCsv(projectId: string) {
      return request<{ formulaGuard: boolean }>(`/projects/${projectId}/rest-csv`);
    },
    updateRestCsv(projectId: string, formulaGuard: boolean) {
      return request<{ formulaGuard: boolean }>(`/projects/${projectId}/rest-csv`, {
        method: 'PATCH',
        body: JSON.stringify({ formulaGuard }),
      });
    },
    updateDataAccess(projectId: string, data: Partial<ProjectDataAccess>) {
      return request<ProjectDataAccess>(`/projects/${projectId}/data-access`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    setAutoSleep(projectId: string, autoSleep: boolean) {
      return request<{ autoSleep: boolean }>(`/projects/${projectId}/auto-sleep`, {
        method: 'PATCH',
        body: JSON.stringify({ autoSleep }),
      });
    },
    setMaxRowsPerTable(projectId: string, maxRowsPerTable: number) {
      return request<{ maxRowsPerTable: number; planCeiling: number }>(
        `/projects/${projectId}/max-rows`,
        { method: 'PATCH', body: JSON.stringify({ maxRowsPerTable }) },
      );
    },
    dbIndexes(projectId: string) {
      return request<any[]>(`/projects/${projectId}/database/indexes`);
    },
    dbCreateIndex(projectId: string, data: { table: string; columns: string[]; unique?: boolean; method?: string; name?: string }) {
      return request<{ message: string }>(`/projects/${projectId}/database/indexes`, { method: 'POST', body: JSON.stringify(data) });
    },
    dbDropIndex(projectId: string, name: string) {
      return request<{ message: string }>(`/projects/${projectId}/database/indexes/${encodeURIComponent(name)}`, { method: 'DELETE' });
    },
    dbTriggers(projectId: string) {
      return request<any[]>(`/projects/${projectId}/database/triggers`);
    },
    dbCreateTrigger(projectId: string, data: { name: string; table: string; timing: string; events: string[]; functionName: string; forEach?: 'ROW' | 'STATEMENT' }) {
      return request<{ message: string }>(`/projects/${projectId}/database/triggers`, { method: 'POST', body: JSON.stringify(data) });
    },
    dbToggleTrigger(projectId: string, data: { name: string; table: string; enabled: boolean }) {
      return request<{ message: string }>(`/projects/${projectId}/database/triggers/toggle`, { method: 'PUT', body: JSON.stringify(data) });
    },
    dbDropTrigger(projectId: string, table: string, name: string) {
      return request<{ message: string }>(`/projects/${projectId}/database/triggers/${encodeURIComponent(table)}/${encodeURIComponent(name)}`, { method: 'DELETE' });
    },
    dbFunctions(projectId: string) {
      return request<any[]>(`/projects/${projectId}/database/functions`);
    },
    dbCreateFunction(projectId: string, sql: string) {
      return request<{ message: string }>(`/projects/${projectId}/database/functions`, { method: 'POST', body: JSON.stringify({ sql }) });
    },
    dbDropFunction(projectId: string, name: string, args?: string) {
      const qs = args ? `?args=${encodeURIComponent(args)}` : '';
      return request<{ message: string }>(`/projects/${projectId}/database/functions/${encodeURIComponent(name)}${qs}`, { method: 'DELETE' });
    },
    // Read-only listings for the Schemas, Enums, Columns and Roles tabs (#41).
    dbSchemas(projectId: string) {
      return request<DbSchemaInfo[]>(`/projects/${projectId}/database/schemas`);
    },
    dbEnums(projectId: string) {
      return request<DbEnumInfo[]>(`/projects/${projectId}/database/enums`);
    },
    dbColumns(projectId: string) {
      return request<{ columns: DbColumnInfo[]; partial: boolean }>(`/projects/${projectId}/database/columns`);
    },
    dbRoles(projectId: string) {
      return request<DbRoleInfo[]>(`/projects/${projectId}/database/roles`);
    },
    dbExtensions(projectId: string) {
      return request<any[]>(`/projects/${projectId}/database/extensions`);
    },
    dbSetExtension(projectId: string, data: { name: string; enabled: boolean }) {
      return request<{ message: string }>(`/projects/${projectId}/database/extensions`, { method: 'PUT', body: JSON.stringify(data) });
    },
    dbInstallDefaultExtensions(projectId: string) {
      return request<{ installed: string[]; skipped: { statement: string; error: string }[]; error?: string }>(
        `/projects/${projectId}/database/extensions/defaults`,
        { method: 'POST' },
      );
    },
    // Row-level security policies. `dryRun` returns the SQL without running it;
    // `dryRun` + `check` runs it inside a transaction that is rolled back.
    dbPolicies(projectId: string) {
      return request<RlsPoliciesOverview>(`/projects/${projectId}/database/policies`);
    },
    dbCreatePolicy(projectId: string, data: RlsPolicyInput & RlsMutationOptions) {
      return request<RlsMutationResult>(`/projects/${projectId}/database/policies`, { method: 'POST', body: JSON.stringify(data) });
    },
    dbReplacePolicy(projectId: string, table: string, name: string, data: Omit<RlsPolicyInput, 'table'> & RlsMutationOptions) {
      return request<RlsMutationResult>(
        `/projects/${projectId}/database/policies/${encodeURIComponent(table)}/${encodeURIComponent(name)}`,
        { method: 'PUT', body: JSON.stringify(data) },
      );
    },
    dbDropPolicy(projectId: string, table: string, name: string, opts: RlsMutationOptions = {}) {
      const qs = new URLSearchParams();
      if (opts.dryRun) qs.set('dryRun', 'true');
      if (opts.check) qs.set('check', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<RlsMutationResult>(
        `/projects/${projectId}/database/policies/${encodeURIComponent(table)}/${encodeURIComponent(name)}${suffix}`,
        { method: 'DELETE' },
      );
    },
    /** Opt-in: make auth.uid() return uuid. `dryRun` only reports what would happen (#249). */
    dbUidToUuid(projectId: string, dryRun = false) {
      return request<{ changed: boolean; uid: 'uuid' | 'text' | null; blockers: string[]; message: string }>(
        `/projects/${projectId}/database/policies/uid-uuid`,
        { method: 'POST', body: JSON.stringify({ dryRun }) },
      );
    },
    dbSetRls(projectId: string, data: { table: string; enabled: boolean; force?: boolean } & RlsMutationOptions) {
      return request<RlsMutationResult>(`/projects/${projectId}/database/policies/rls`, { method: 'POST', body: JSON.stringify(data) });
    },
    listRealtimeBindings(projectId: string) {
      return request<{ kind: 'table' | 'collection'; entity: string; createdAt: string }[]>(
        `/projects/${projectId}/realtime-bindings`,
      );
    },
    realtimeStatus(projectId: string) {
      return request<RealtimeProjectStatus>(`/projects/${projectId}/realtime-bindings/status`);
    },
    setRealtimeSource(projectId: string, source: 'api' | 'database_log') {
      return request<RealtimeDatabaseStatus>(`/projects/${projectId}/realtime-bindings/source`, {
        method: 'PUT',
        body: JSON.stringify({ source }),
      });
    },
    /** Channel access rules for broadcast and presence (#437). */
    realtimeChannelAccess(projectId: string) {
      return request<ChannelAccessSettings>(`/projects/${projectId}/realtime-bindings/channel-access`);
    },
    setRealtimeChannelAccess(projectId: string, data: ChannelAccessInput) {
      return request<ChannelAccessSettings>(`/projects/${projectId}/realtime-bindings/channel-access`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    realtimePreviousValues(projectId: string) {
      return request<{ tables: string[] }>(`/projects/${projectId}/realtime-bindings/previous-values`);
    },
    setRealtimePreviousValues(projectId: string, data: { entity: string; kind?: 'table' | 'collection'; enabled: boolean }) {
      return request<{ entity: string; enabled: boolean }>(`/projects/${projectId}/realtime-bindings/previous-values`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    setRealtimeBinding(
      projectId: string,
      data: { kind: 'table' | 'collection'; entity: string; enabled: boolean },
    ) {
      return request<{ kind: string; entity: string; enabled: boolean }>(
        `/projects/${projectId}/realtime-bindings`,
        { method: 'PUT', body: JSON.stringify(data) },
      );
    },
    importFromSupabase(data: SupabaseImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/import-supabase', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    async importFromExportZip(data: {
      file: File;
      teamId: string;
      nameMode: 'existing' | 'new';
      newProjectName?: string;
      existingProjectId?: string;
      confirmProjectName?: string;
    }) {
      const form = new FormData();
      form.append('file', data.file);
      form.append('teamId', data.teamId);
      form.append('nameMode', data.nameMode);
      if (data.nameMode === 'new' && data.newProjectName?.trim()) {
        form.append('newProjectName', data.newProjectName.trim());
      }
      if (data.existingProjectId?.trim()) {
        form.append('existingProjectId', data.existingProjectId.trim());
        form.append('confirmProjectName', data.confirmProjectName ?? '');
      }

      const res = await authorizedFetch('/api/proxy/projects/import-export-zip', {
        method: 'POST',
        body: form,
      });

      if (!res.ok) throw await refusedError('/projects/import-export-zip', res);
      return (await res.json()) as ProjectArchiveImportResponse;
    },
    /** The database password is optional: with it the source catalogue is read once (rows, indexes, keys). */
    validateSupabase(supabaseUrl: string, serviceRoleKey: string, databasePassword?: string) {
      return request<SupabaseValidateResult>('/projects/import-supabase/validate', {
        method: 'POST',
        body: JSON.stringify({
          supabaseUrl,
          serviceRoleKey,
          ...(databasePassword?.trim() ? { databasePassword: databasePassword.trim() } : {}),
        }),
      });
    },
    /** Optional migration sources the server offers for this team (Firestore while its switch is off: false). */
    migrationSources(teamId: string) {
      return request<MigrationSourcesAvailability>(`/projects/migrate/sources?teamId=${encodeURIComponent(teamId)}`);
    },
    /** Check a service-account key file (its text, held in memory only) and get the collections and the proposal. */
    validateFirestore(serviceAccount: string, teamId: string) {
      return request<FirestoreValidateResult>('/projects/migrate/firestore/validate', {
        method: 'POST',
        body: JSON.stringify({ serviceAccount, teamId }),
      });
    },
    /** Start the copy of an approved proposal; status, events and cancel are the import-job routes. */
    importFromFirestore(data: FirestoreImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/firestore', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Test a PostgreSQL connection (held in memory only) and list its tables. */
    validatePostgres(input: PostgresConnectionInput, teamId: string) {
      const body: PostgresValidateRequest = { ...input, teamId };
      return request<PostgresValidateResult | DatabaseListResult>('/projects/migrate/postgres/validate', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    /** Start a PostgreSQL copy; status, events and cancel are the import-job routes. */
    importFromPostgres(data: PostgresImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/postgres', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Test a MySQL connection (held in memory only) and get the tables. */
    validateMysql(input: MysqlConnectionInput, teamId: string) {
      return request<MysqlValidateResult | DatabaseListResult>('/projects/migrate/mysql/validate', {
        method: 'POST',
        body: JSON.stringify({ ...input, teamId }),
      });
    },
    /** Start a MySQL copy; status, events and cancel are the import-job routes. */
    importFromMysql(data: MysqlImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/mysql', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Test a SQL Server connection (held in memory only) and get the tables. */
    validateMssql(input: MssqlConnectionInput, teamId: string) {
      return request<MssqlValidateResult | DatabaseListResult>('/projects/migrate/mssql/validate', {
        method: 'POST',
        body: JSON.stringify({ ...input, teamId }),
      });
    },
    /** Start a SQL Server copy; status, events and cancel are the import-job routes. */
    importFromMssql(data: MssqlImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/mssql', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Test a PocketBase server (the login is held in memory only) and get the collections. */
    validatePocketbase(input: PocketbaseConnectionInput, teamId: string) {
      return request<PocketbaseValidateResult>('/projects/migrate/pocketbase/validate', {
        method: 'POST',
        body: JSON.stringify({ ...input, teamId }),
      });
    },
    /** Start a PocketBase copy; status, events and cancel are the import-job routes. */
    importFromPocketbase(data: PocketbaseImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/pocketbase', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Test an Appwrite project (the API key is held in memory only) and get the collections. */
    validateAppwrite(input: AppwriteConnectionInput, teamId: string) {
      return request<AppwriteValidateResult>('/projects/migrate/appwrite/validate', {
        method: 'POST',
        body: JSON.stringify({ ...input, teamId }),
      });
    },
    /** Start an Appwrite copy; status, events and cancel are the import-job routes. */
    importFromAppwrite(data: AppwriteImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/appwrite', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Test a MongoDB connection (held in memory only) and get the collections and the proposal. */
    validateMongo(input: MongoConnectionInput, teamId: string) {
      return request<MongoValidateResult | DatabaseListResult>('/projects/migrate/mongodb/validate', {
        method: 'POST',
        body: JSON.stringify({ ...input, teamId }),
      });
    },
    /** Start the copy of an approved MongoDB proposal; status, events and cancel are the import-job routes. */
    importFromMongo(data: MongoImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/mongodb', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Test a Couchbase connection (held in memory only) and get the collections and the proposal. */
    validateCouchbase(input: CouchbaseConnectionInput, teamId: string) {
      return request<CouchbaseValidateResult | DatabaseListResult>('/projects/migrate/couchbase/validate', {
        method: 'POST',
        body: JSON.stringify({ ...input, teamId }),
      });
    },
    /** Start the copy of an approved Couchbase proposal; status, events and cancel are the import-job routes. */
    importFromCouchbase(data: CouchbaseImportRequest) {
      return request<SupabaseImportJobResponse>('/projects/migrate/couchbase', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    getImportJobStatus(jobId: string) {
      return request<{
        id: string;
        state: string;
        progress: any;
        result?: any;
        failedReason?: string;
        failedCode?: TextCode;
      }>(`/projects/import-supabase/jobs/${jobId}/status`);
    },
    cancelImport(jobId: string) {
      return request<{ message: string }>(`/projects/import-supabase/jobs/${jobId}/cancel`, {
        method: 'POST',
      });
    },
    /** Add the source's primary keys to imported tables that arrived without one (dry run by request). */
    repairSupabaseImportKeys(projectId: string, data: RepairImportKeysRequest) {
      return request<PrimaryKeyRepairSummary>(
        `/projects/${projectId}/import-supabase/repair-keys`,
        { method: 'POST', body: JSON.stringify(data) },
      );
    },
    startExport(projectId: string, options?: ProjectExportRequest) {
      return request<ProjectExportJobResponse>(`/projects/${projectId}/export`, {
        method: 'POST',
        body: JSON.stringify(options ?? {}),
      });
    },
    getExportStatus(projectId: string, jobId: string) {
      return request<{
        id: string;
        state: string;
        progress?: ExportJobProgressEvent;
        result?: ExportJobResult;
        fileAvailable?: boolean;
        failedReason?: string;
        failedCode?: TextCode;
      }>(`/projects/${projectId}/export/jobs/${jobId}/status`);
    },
    streamExportProgress(
      projectId: string,
      jobId: string,
      callbacks: {
        onProgress: (data: ExportJobProgressEvent) => void;
        onCompleted: (data: ExportJobResult) => void;
        onFailed: (error: string, code?: TextCode) => void;
        onError?: (error: Error) => void;
        onState?: (state: string) => void;
      },
    ): EventStreamHandle {
      return openJobEventStream(`/api/proxy/projects/${projectId}/export/jobs/${jobId}/events`, {
        ...callbacks,
        failedFallback: 'Export failed',
        completedParseError: 'Export completed, but response parsing failed',
      });
    },
    async downloadExport(projectId: string, jobId: string): Promise<{
      blob: Blob;
      filename: string;
    }> {
      const res = await authorizedFetch(`/api/proxy/projects/${projectId}/export/jobs/${jobId}/download`);

      if (!res.ok) {
        throw await responseError(res, 'Download failed');
      }

      const contentDisposition = res.headers.get('content-disposition') || '';
      const filenameMatch = contentDisposition.match(/filename=\"?([^\";]+)\"?/i);
      const filename = filenameMatch?.[1] || `project-export-${projectId}.zip`;
      const blob = await res.blob();
      return { blob, filename };
    },
    listCloudBackups(projectId: string) {
      return request<CloudBackupItem[]>(`/projects/${projectId}/backups`);
    },
    /** One cloud backup as a file, decrypted when stored encrypted (#34). */
    async downloadCloudBackup(projectId: string, objectKey: string, kind: 'manual' | 'auto'): Promise<{ blob: Blob; filename: string }> {
      const qs = new URLSearchParams({ objectKey, kind });
      const res = await authorizedFetch(`/api/proxy/projects/${projectId}/backups/download?${qs.toString()}`);
      if (!res.ok) {
        throw await responseError(res, 'Download failed');
      }
      const cd = res.headers.get('content-disposition') || '';
      const filename = cd.match(/filename="?([^";]+)"?/i)?.[1] || objectKey.split('/').pop() || 'backup.zip';
      return { blob: await res.blob(), filename };
    },
    /** Delete a manual export from cloud backups (#34); nightly backups cannot be deleted. */
    deleteCloudBackup(projectId: string, objectKey: string) {
      return request<{ deleted: boolean }>(`/projects/${projectId}/backups?objectKey=${encodeURIComponent(objectKey)}`, { method: 'DELETE' });
    },
    /** Range of timestamps this project can currently be recovered to. */
    getRecoveryWindow(projectId: string) {
      return request<PitrRecoveryWindow>(`/projects/${projectId}/pitr/window`);
    },
    /**
     * Start recovering the project database to an instant inside the window.
     * Answers at once (202) with a job; poll {@link getPitrRestoreJob} for progress.
     */
    restoreToTimestamp(projectId: string, targetTime: string) {
      return request<PitrRestoreJob>(`/projects/${projectId}/pitr/restore`, {
        method: 'POST',
        body: JSON.stringify({ targetTime }),
      });
    },
    /** One point-in-time restore job. */
    getPitrRestoreJob(projectId: string, jobId: string) {
      return request<PitrRestoreJob>(`/projects/${projectId}/pitr/restore/${jobId}`);
    },
    /** The project's newest point-in-time restore job, so an active one survives a reload. */
    getPitrStatus(projectId: string) {
      return request<{ job: PitrRestoreJob | null }>(`/projects/${projectId}/pitr/status`);
    },
    restoreCloudBackup(
      projectId: string,
      data: {
        objectKey: string;
        teamId: string;
        nameMode: 'existing' | 'new';
        newProjectName?: string;
        existingProjectId?: string;
        kind?: 'manual' | 'auto';
      },
    ) {
      return request<ProjectArchiveImportResponse>(`/projects/${projectId}/backups/restore`, {
        method: 'POST',
        body: JSON.stringify(data),
        // A large backup takes minutes to restore (#412); the usual 65 s ended the wait early.
        timeoutMs: 20 * 60_000,
      });
    },
    /** Off-site copy state, local encryption and restore-verification verdicts for the Backup page. */
    backupHealth(projectId: string) {
      return request<BackupHealth>(`/projects/${projectId}/backups/health`);
    },
    listBackupVerifications(projectId: string, limit = 10) {
      return request<BackupVerification[]>(`/projects/${projectId}/backups/verifications?limit=${limit}`);
    },
    /** Rebuild the newest nightly archive into a throwaway database now; the verdict lands in backupHealth(). */
    verifyBackup(projectId: string) {
      return request<{ verificationId: string }>(`/projects/${projectId}/backups/verify`, { method: 'POST' });
    },
    listBranches(projectId: string) {
      return request<PreviewBranchListItem[]>(`/projects/${projectId}/branches`);
    },
    /** Security and performance advisors: a read-only scan of the project database (#218). */
    advisors(projectId: string, opts: { category?: AdvisorCategory; refresh?: boolean } = {}) {
      const q = new URLSearchParams();
      if (opts.category) q.set('category', opts.category);
      if (opts.refresh) q.set('refresh', 'true');
      const qs = q.toString();
      return request<AdvisorReport>(`/projects/${projectId}/advisors${qs ? `?${qs}` : ''}`);
    },
    /** The slowest statements of the project database, from pg_stat_statements. */
    slowQueries(projectId: string, opts?: { includePlatform?: boolean }) {
      return request<SlowQueryReport>(
        `/projects/${projectId}/advisors/slow-queries${opts?.includePlatform ? '?includePlatform=true' : ''}`,
      );
    },
    createBranch(projectId: string, data: { name: string; dataMode?: 'schema' | 'full' }) {
      return request<PreviewBranchCreateResponse>(`/projects/${projectId}/branches`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    deleteBranch(projectId: string, branchId: string) {
      return request<{ message: string }>(`/projects/${projectId}/branches/${branchId}`, { method: 'DELETE' });
    },
    /** Read-only schema comparison of a branch with its parent (#178). */
    branchSchemaDiff(projectId: string, branchId: string) {
      return request<BranchSchemaDiff>(`/projects/${projectId}/branches/${branchId}/schema-diff`);
    },
    /** Set a branch whose setup failed up again under the same name and data mode (#297). */
    retryBranch(projectId: string, branchId: string) {
      return request<PreviewBranchCreateResponse & { previousBranchId: string }>(
        `/projects/${projectId}/branches/${branchId}/retry`,
        { method: 'POST' },
      );
    },
    /** Recreate a branch from its parent; the old branch goes to the trash. `confirm` repeats the branch name. */
    resetBranch(projectId: string, branchId: string, confirm: string) {
      return request<PreviewBranchCreateResponse & { previousBranchId: string }>(
        `/projects/${projectId}/branches/${branchId}/reset`,
        { method: 'POST', body: JSON.stringify({ confirm }) },
      );
    },

    streamImportProgress(
      jobId: string,
      callbacks: {
        onProgress: (data: ImportJobProgressEvent) => void;
        onCompleted: (data: any) => void;
        onFailed: (error: string, code?: TextCode) => void;
        onError?: (error: Error) => void;
        onState?: (state: string) => void;
      },
    ): EventStreamHandle {
      return openJobEventStream(`/api/proxy/projects/import-supabase/jobs/${jobId}/events`, {
        ...callbacks,
        failedFallback: 'Import failed',
      });
    },

    tables(projectId: string) {
      return request<TableInfo[]>(`/projects/${projectId}/tables`);
    },
    columns(projectId: string, tableName: string, schema?: string) {
      const qs = schema ? `?schema=${encodeURIComponent(schema)}` : '';
      return request<ColumnInfo[]>(`/projects/${projectId}/tables/${tableName}/columns${qs}`);
    },
    rows(
      projectId: string,
      tableName: string,
      page = 1,
      limit = 50,
      schema?: string,
      search?: string,
      orderBy?: string,
      orderDir?: 'asc' | 'desc',
    ) {
      const schemaQs = schema ? `&schema=${encodeURIComponent(schema)}` : '';
      const searchQs = search?.trim() ? `&search=${encodeURIComponent(search.trim())}` : '';
      const sortQs = orderBy
        ? `&orderBy=${encodeURIComponent(orderBy)}&orderDir=${orderDir === 'desc' ? 'desc' : 'asc'}`
        : '';
      return request<TableRows>(
        `/projects/${projectId}/tables/${tableName}/rows?page=${page}&limit=${limit}${schemaQs}${searchQs}${sortQs}`,
        { headers: EXACT_VALUES },
      ).then((res) => ({
        ...res,
        // `_bf_ctid` is the internal row address: each row carries it so edit and delete can find
        // the row, but it is not a column, so it is never listed (or editable) in the grid.
        fields: res.fields?.filter((f) => f.name !== '_bf_ctid'),
      }));
    },
    createTable(projectId: string, data: {
      name: string;
      columns: { name: string; type: string; nullable: boolean; isPrimary: boolean; isUnique?: boolean; defaultValue?: string }[];
    }) {
      return request<{ message: string; sql: string }>(`/projects/${projectId}/tables`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    renameTable(projectId: string, tableName: string, name: string) {
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
    },
    dropTable(projectId: string, tableName: string) {
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}`, {
        method: 'DELETE',
      });
    },
    /**
     * Remove duplicate rows. `keyColumns` defines what "duplicate" means —
     * two rows are duplicates when ALL key columns match (NULL = NULL).
     * `preview: true` runs a bounded COUNT (capped at 100k) without
     * deleting anything; `preview: false` actually deletes, batched
     * server-side. See backend service for ordering / FK handling notes.
     */
    deduplicateTableRows(
      projectId: string,
      tableName: string,
      body: { keyColumns: string[]; preview?: boolean },
      schema?: string,
    ) {
      const qs = schema ? `?schema=${encodeURIComponent(schema)}` : '';
      return request<{
        preview: boolean;
        rowsToDelete?: number;
        previewCapped?: boolean;
        deleted?: number;
        partial?: boolean;
        batchesRun?: number;
      }>(`/projects/${projectId}/tables/${tableName}/deduplicate-rows${qs}`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    insertRow(projectId: string, tableName: string, data: Record<string, unknown>, schema?: string) {
      const qs = schema ? `?schema=${encodeURIComponent(schema)}` : '';
      return request<Record<string, unknown>>(`/projects/${projectId}/tables/${tableName}/rows${qs}`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** `expected` holds the values the editor last saw for the changed columns; a mismatch answers 409. */
    updateRow(projectId: string, tableName: string, pkWhere: Record<string, unknown>, data: Record<string, unknown>, schema?: string, expected?: Record<string, unknown>) {
      const qs = schema ? `?schema=${encodeURIComponent(schema)}` : '';
      return request<Record<string, unknown>>(`/projects/${projectId}/tables/${tableName}/rows${qs}`, {
        method: 'PUT',
        body: JSON.stringify(expected ? { pkWhere, data, expected } : { pkWhere, data }),
      });
    },
    deleteRow(projectId: string, tableName: string, pkWhere: Record<string, unknown>, schema?: string) {
      const qs = schema ? `?schema=${encodeURIComponent(schema)}` : '';
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}/rows${qs}`, {
        method: 'DELETE',
        body: JSON.stringify({ pkWhere }),
      });
    },
    addColumn(projectId: string, tableName: string, column: { name: string; type: string; nullable: boolean; defaultValue?: string; isUnique?: boolean }) {
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}/columns`, {
        method: 'POST',
        body: JSON.stringify(column),
      });
    },
    editColumn(projectId: string, tableName: string, columnName: string, changes: { name?: string; type?: string; nullable?: boolean; defaultValue?: string | null; isUnique?: boolean }) {
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}/columns/${columnName}`, {
        method: 'PUT',
        body: JSON.stringify(changes),
      });
    },
    deleteColumn(projectId: string, tableName: string, columnName: string) {
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}/columns/${columnName}`, {
        method: 'DELETE',
      });
    },
    getForeignKeys(projectId: string, tableName: string) {
      return request<ForeignKeyInfo[]>(`/projects/${projectId}/tables/${tableName}/foreign-keys`);
    },
    addForeignKey(projectId: string, tableName: string, body: { columnName: string; foreignTableName: string; foreignColumnName: string }) {
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}/foreign-keys`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    deleteForeignKey(projectId: string, tableName: string, constraintName: string) {
      return request<{ message: string }>(`/projects/${projectId}/tables/${tableName}/foreign-keys/${encodeURIComponent(constraintName)}`, {
        method: 'DELETE',
      });
    },
    // ── Collections (NoSQL) ────────────────────────────────
    listCollections(projectId: string) {
      return request<import('./types').CollectionInfo[]>(`/projects/${projectId}/collections`);
    },
    createCollection(projectId: string, name: string) {
      return request<{ message: string }>(`/projects/${projectId}/collections`, {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    },
    dropCollection(projectId: string, collectionName: string) {
      return request<{ message: string }>(`/projects/${projectId}/collections/${encodeURIComponent(collectionName)}`, {
        method: 'DELETE',
      });
    },
    collectionDocuments(
      projectId: string,
      collectionName: string,
      opts: { filter?: Record<string, unknown>; sort?: Record<string, number>; limit?: number; offset?: number } = {},
    ) {
      const params = new URLSearchParams();
      if (opts.filter && Object.keys(opts.filter).length > 0) params.set('filter', JSON.stringify(opts.filter));
      if (opts.sort && Object.keys(opts.sort).length > 0) params.set('sort', JSON.stringify(opts.sort));
      if (opts.limit !== undefined) params.set('limit', String(opts.limit));
      if (opts.offset !== undefined) params.set('offset', String(opts.offset));
      const qs = params.toString();
      return request<import('./types').DocumentListResult>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/documents${qs ? `?${qs}` : ''}`,
      );
    },
    insertDocument(projectId: string, collectionName: string, doc: Record<string, unknown> | Record<string, unknown>[]) {
      return request<import('./types').DocumentRecord[]>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/documents`,
        { method: 'POST', body: JSON.stringify(doc) },
      );
    },
    getDocument(projectId: string, collectionName: string, docId: string) {
      return request<import('./types').DocumentRecord>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/documents/${docId}`,
      );
    },
    updateDocument(projectId: string, collectionName: string, docId: string, update: Record<string, unknown>) {
      return request<import('./types').DocumentRecord>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/documents/${docId}`,
        { method: 'PATCH', body: JSON.stringify(update) },
      );
    },
    replaceDocument(projectId: string, collectionName: string, docId: string, doc: Record<string, unknown>) {
      return request<import('./types').DocumentRecord>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/documents/${docId}`,
        { method: 'PUT', body: JSON.stringify(doc) },
      );
    },
    deleteDocument(projectId: string, collectionName: string, docId: string) {
      return request<{ message: string }>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/documents/${docId}`,
        { method: 'DELETE' },
      );
    },
    bulkDeleteDocuments(projectId: string, collectionName: string, filter: Record<string, unknown>) {
      return request<{ deleted: number }>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/documents`,
        { method: 'DELETE', body: JSON.stringify({ filter }) },
      );
    },
    collectionCount(projectId: string, collectionName: string, filter?: Record<string, unknown>) {
      const qs = filter && Object.keys(filter).length > 0 ? `?filter=${encodeURIComponent(JSON.stringify(filter))}` : '';
      return request<{ count: number }>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/count${qs}`,
      );
    },
    createCollectionIndex(projectId: string, collectionName: string, fieldPath: string) {
      return request<{ message: string }>(
        `/projects/${projectId}/collections/${encodeURIComponent(collectionName)}/indexes`,
        { method: 'POST', body: JSON.stringify({ fieldPath }) },
      );
    },

    // ── Data Engine ──────────────────────────────────────
    dataEngineHealth(projectId: string) {
      return request<import('./types').DataEngineHealth>(`/v1/projects/${projectId}/data-engine/health`);
    },
    listEntityDefinitions(projectId: string, opts?: { withCounts?: boolean }) {
      return request<import('./types').EntityDefinitionInfo[]>(
        `/v1/projects/${projectId}/entities${opts?.withCounts ? '?withCounts=true' : ''}`,
      );
    },
    createEntityDefinition(projectId: string, data: { logicalName: string; displayName: string; fields: unknown[]; description?: string }) {
      return request<import('./types').EntityDefinitionInfo>(`/v1/projects/${projectId}/entities`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    /** Rename an entity: its documents move with it. 409 when the name is taken or a re-embed runs. */
    renameEntityDefinition(projectId: string, entityName: string, name: string) {
      return request<import('./types').EntityDefinitionInfo>(
        `/v1/projects/${projectId}/entities/${encodeURIComponent(entityName)}/rename`,
        { method: 'POST', body: JSON.stringify({ name }) },
      );
    },
    /** Delete an empty entity definition; 409 while it still holds documents (#355). */
    deleteEntityDefinition(projectId: string, entityName: string) {
      return request<void>(`/v1/projects/${projectId}/entities/${encodeURIComponent(entityName)}`, {
        method: 'DELETE',
      });
    },
    getEntityDefinition(projectId: string, entityName: string) {
      return request<import('./types').EntityDefinitionInfo>(`/v1/projects/${projectId}/entities/${encodeURIComponent(entityName)}`);
    },
    dataEngineDocuments(
      projectId: string,
      entityName: string,
      opts: { filter?: Record<string, unknown>; sort?: unknown[]; limit?: number; offset?: number; includeSoftDeleted?: boolean } = {},
    ) {
      const params = new URLSearchParams();
      if (opts.filter && Object.keys(opts.filter).length > 0) params.set('filter', JSON.stringify(opts.filter));
      if (opts.sort && opts.sort.length > 0) params.set('sort', JSON.stringify(opts.sort));
      if (opts.limit !== undefined) params.set('limit', String(opts.limit));
      if (opts.offset !== undefined) params.set('offset', String(opts.offset));
      if (opts.includeSoftDeleted) params.set('includeSoftDeleted', 'true');
      const qs = params.toString();
      return request<import('./types').DataEnginePage>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}${qs ? `?${qs}` : ''}`,
      );
    },
    insertDataEngineDocument(projectId: string, entityName: string, doc: Record<string, unknown>) {
      return request<import('./types').DataEngineDoc>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}`,
        { method: 'POST', body: JSON.stringify(doc) },
      );
    },
    /** Up to 500 records; a write that fails midway answers 207 with how many are in. */
    bulkInsertDataEngineDocuments(projectId: string, entityName: string, documents: Record<string, unknown>[]) {
      return request<{ inserted: number; failedIndex?: number; error?: string }>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}/bulk`,
        { method: 'POST', body: JSON.stringify({ documents }) },
      );
    },
    getDataEngineDocument(projectId: string, entityName: string, docId: string) {
      return request<import('./types').DataEngineDoc>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}/${docId}`,
      );
    },
    updateDataEngineDocument(projectId: string, entityName: string, docId: string, patch: Record<string, unknown>) {
      return request<import('./types').DataEngineDoc>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}/${docId}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
      );
    },
    /** Full replace (PUT): fields missing from `doc` are removed, unlike the PATCH merge above. */
    replaceDataEngineDocument(projectId: string, entityName: string, docId: string, doc: Record<string, unknown>) {
      return request<import('./types').DataEngineDoc>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}/${docId}`,
        { method: 'PUT', body: JSON.stringify(doc) },
      );
    },
    /** Removes up to 500 documents for good; a failure midway answers 207 with `error` (#175). */
    purgeDataEngineDocuments(projectId: string, entityName: string, ids: string[]) {
      return request<{ deleted: number; error?: string }>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}/bulk-delete`,
        { method: 'POST', body: JSON.stringify({ ids, purge: true }) },
      );
    },
    deleteDataEngineDocument(projectId: string, entityName: string, docId: string) {
      return request<void>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}/${docId}`,
        { method: 'DELETE' },
      );
    },
    // ── Data Engine vectors ──
    entityVectorStatus(projectId: string, entityName: string) {
      return request<import('./types').EntityVectorStatus>(
        `/v1/projects/${projectId}/entities/${encodeURIComponent(entityName)}/vector-status`,
      );
    },
    setEntityVectorConfig(
      projectId: string,
      entityName: string,
      config: { mode: 'platform'; sourcePaths: string[] } | { mode: 'client'; dimensions: number },
      opts?: { purge?: boolean },
    ) {
      return request<import('./types').EntityVectorConfig>(
        `/v1/projects/${projectId}/entities/${encodeURIComponent(entityName)}/vector-config${opts?.purge ? '?purge=true' : ''}`,
        { method: 'PUT', body: JSON.stringify(config) },
      );
    },
    deleteEntityVectorConfig(projectId: string, entityName: string, opts?: { purge?: boolean }) {
      return request<{ deleted: true; cleared: number }>(
        `/v1/projects/${projectId}/entities/${encodeURIComponent(entityName)}/vector-config${opts?.purge ? '?purge=true' : ''}`,
        { method: 'DELETE' },
      );
    },
    reembedEntity(projectId: string, entityName: string) {
      return request<{ queued: boolean; total: number; reembed: import('./types').EntityVectorReembed }>(
        `/v1/projects/${projectId}/entities/${encodeURIComponent(entityName)}/reembed`,
        { method: 'POST' },
      );
    },
    searchEntityVectors(
      projectId: string,
      entityName: string,
      body: { query?: string; vector?: number[]; filter?: Record<string, unknown>; limit?: number; threshold?: number },
    ) {
      return request<import('./types').EntityVectorSearchResult>(
        `/v1/projects/${projectId}/data/${encodeURIComponent(entityName)}/search`,
        { method: 'POST', body: JSON.stringify(body) },
      );
    },

    /** Connection details with every password and the service key masked (#14). */
    connect(projectId: string) {
      return request<ConnectionStrings>(`/projects/${projectId}/connect`);
    },
    /**
     * The credentials in clear, on demand: owners, admins and roles with the credentials
     * permission. Each call is recorded in the project's activity log; keep the result in
     * component state only.
     */
    revealSecrets(projectId: string) {
      return request<ConnectionSecrets>(`/projects/${projectId}/secrets/reveal`, { method: 'POST' });
    },
    rotateDbPassword(projectId: string, password?: string) {
      return request<{ password: string }>(`/projects/${projectId}/db-password`, {
        method: 'PATCH',
        body: JSON.stringify(password ? { password } : {}),
      });
    },
    createReadonlyRole(projectId: string) {
      return request<{ user: string; password: string; warnings: string[] }>(
        `/projects/${projectId}/db-readonly-role`,
        { method: 'POST' },
      );
    },
    rotateReadonlyPassword(projectId: string, password?: string) {
      return request<{ password: string }>(`/projects/${projectId}/db-readonly-password`, {
        method: 'PATCH',
        body: JSON.stringify(password ? { password } : {}),
      });
    },
    dropReadonlyRole(projectId: string) {
      return request<{ message: string; warnings: string[] }>(
        `/projects/${projectId}/db-readonly-role`,
        { method: 'DELETE' },
      );
    },
    /** Never carries passwords; the credentials reveal does. */
    listExtraRoles(projectId: string) {
      return request<Array<{ id: string; label: string; roleName: string; password: null; memberOf: string; createdAt: string }>>(
        `/projects/${projectId}/db-extra-roles`,
      );
    },
    /** With `name`, the role is `<prefix>_<name>`; the answer holds the password once. */
    createExtraRole(projectId: string, label: string, memberOf: string, name?: string) {
      return request<{ id: string; label: string; roleName: string; password: string | null; memberOf: string; createdAt: string }>(
        `/projects/${projectId}/db-extra-roles`,
        { method: 'POST', body: JSON.stringify(name ? { label, memberOf, name } : { label, memberOf }) },
      );
    },
    getRolePrefix(projectId: string) {
      return request<{ prefix: string | null; locked: boolean }>(`/projects/${projectId}/db-role-prefix`);
    },
    setRolePrefix(projectId: string, prefix: string) {
      return request<{ prefix: string; locked: boolean }>(`/projects/${projectId}/db-role-prefix`, {
        method: 'PUT',
        body: JSON.stringify({ prefix }),
      });
    },
    rotateExtraRolePassword(projectId: string, roleId: string, password?: string) {
      return request<{ password: string }>(
        `/projects/${projectId}/db-extra-roles/${roleId}/password`,
        { method: 'PATCH', body: JSON.stringify(password ? { password } : {}) },
      );
    },
    dropExtraRole(projectId: string, roleId: string) {
      return request<{ message: string; warnings: string[] }>(
        `/projects/${projectId}/db-extra-roles/${roleId}`,
        { method: 'DELETE' },
      );
    },
    setDbConnectionLimit(projectId: string, maxDbConnections: number | null) {
      return request<{
        maxDbConnections: number | null;
        planCeiling: number;
        effective: number | null;
        source: 'project' | 'plan' | 'platform' | 'none';
      }>(`/projects/${projectId}/db-connection-limit`, {
        method: 'PATCH',
        body: JSON.stringify({ maxDbConnections }),
      });
    },
    realmInfo(projectId: string) {
      return request<RealmInfo>(`/projects/${projectId}/auth`);
    },
    /** `resetUsers` replaces a realm that exists but does not work; without it the answer is 409 `realm_reset_required`. */
    repairRealm(projectId: string, opts: { resetUsers?: boolean } = {}) {
      return request<{ message: string; realm: string; previousRealm?: string; problems?: string[]; textCodes?: TextCodes }>(
        `/projects/${projectId}/auth/repair`,
        { method: 'POST', body: JSON.stringify(opts) },
      );
    },
    /** API keys: the anon key, the service key masked (revealable until first used), secret keys. */
    apiKeys(projectId: string) {
      return request<ProjectApiKeys>(`/projects/${projectId}/api-keys`);
    },
    revealServiceKey(projectId: string) {
      return request<{ serviceKey: string }>(`/projects/${projectId}/api-keys/service/reveal`, { method: 'POST' });
    },
    rotateAnonKey(projectId: string) {
      return request<{ anonKey: string }>(`/projects/${projectId}/api-keys/anon/rotate`, { method: 'POST' });
    },
    rotateServiceKey(projectId: string) {
      return request<{ serviceKey: string }>(`/projects/${projectId}/api-keys/service/rotate`, { method: 'POST' });
    },
    createSecretKey(projectId: string, name: string) {
      return request<{ id: string; name: string; key: string; hint: string }>(`/projects/${projectId}/api-keys/secret`, {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    },
    revokeSecretKey(projectId: string, keyId: string) {
      return request<{ revoked: true }>(`/projects/${projectId}/api-keys/secret/${keyId}`, { method: 'DELETE' });
    },
    /** A page of the project's users; `search` matches e-mail, username, first and last name. */
    realmUsers(projectId: string, opts: { search?: string; first?: number; max?: number } = {}) {
      const q = new URLSearchParams();
      if (opts.search) q.set('search', opts.search);
      if (opts.first) q.set('first', String(opts.first));
      if (opts.max) q.set('max', String(opts.max));
      const qs = q.toString();
      return request<RealmUser[]>(`/projects/${projectId}/auth/users${qs ? `?${qs}` : ''}`);
    },
    createRealmUser(projectId: string, data: { email: string; password: string; firstName?: string; lastName?: string }) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    realmSessions(projectId: string) {
      return request<RealmSessionFull[]>(`/projects/${projectId}/auth/sessions`);
    },
    revokeRealmSession(projectId: string, sessionId: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/sessions/${sessionId}`, {
        method: 'DELETE',
      });
    },
    realmMfaUsers(projectId: string) {
      return request<MfaUser[]>(`/projects/${projectId}/auth/mfa`);
    },
    requireRealmUserMfa(projectId: string, userId: string, enabled = true) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}/require-mfa`, {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      });
    },
    removeRealmUserMfa(projectId: string, userId: string, credentialId: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}/credentials/${credentialId}`, {
        method: 'DELETE',
      });
    },
    /** Reset an authenticator app the user enrolled through the SDK. */
    removeRealmUserAppMfa(projectId: string, userId: string) {
      return request<{ enabled: false }>(`/projects/${projectId}/auth/users/${userId}/mfa`, {
        method: 'DELETE',
      });
    },
    /** Delete anonymous users older than N days; dryRun only counts them. */
    purgeAnonymousUsers(projectId: string, body: { olderThanDays?: number; dryRun?: boolean }) {
      return request<{ matched: number; deleted: number; olderThanDays: number; dryRun: boolean }>(
        `/projects/${projectId}/auth/anonymous/purge`,
        { method: 'POST', body: JSON.stringify(body) },
      );
    },
    getAuthPolicies(projectId: string) {
      return request<RealmPolicies>(`/projects/${projectId}/auth/policies`);
    },
    updateAuthPolicies(projectId: string, data: Record<string, unknown>) {
      return request<RealmPolicies>(`/projects/${projectId}/auth/policies`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    updateRealmUser(projectId: string, userId: string, data: { firstName?: string; lastName?: string; email?: string; enabled?: boolean; phoneNumber?: string; phoneVerified?: boolean }) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    resetRealmUserPassword(projectId: string, userId: string, newPassword: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
    },
    deleteRealmUser(projectId: string, userId: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}`, {
        method: 'DELETE',
      });
    },
    realmUserDetail(projectId: string, userId: string) {
      return request<RealmUserDetail>(`/projects/${projectId}/auth/users/${userId}`);
    },
    realmUserSessions(projectId: string, userId: string) {
      return request<RealmSession[]>(`/projects/${projectId}/auth/users/${userId}/sessions`);
    },
    revokeRealmUserSession(projectId: string, userId: string, sessionId: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}/sessions/${sessionId}`, {
        method: 'DELETE',
      });
    },
    logoutRealmUser(projectId: string, userId: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}/logout`, {
        method: 'POST',
      });
    },
    sendRealmUserRecovery(projectId: string, userId: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}/send-recovery`, {
        method: 'POST',
      });
    },
    sendRealmUserVerification(projectId: string, userId: string) {
      return request<{ message: string }>(`/projects/${projectId}/auth/users/${userId}/send-verification`, {
        method: 'POST',
      });
    },
    getAuthConfig(projectId: string) {
      return request<ProjectAuthConfig>(`/projects/${projectId}/auth/config`);
    },
    updateAuthConfig(projectId: string, data: Partial<ProjectAuthConfig>) {
      return request<ProjectAuthConfig>(`/projects/${projectId}/auth/config`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    getAuthUsersTable(projectId: string) {
      return request<AuthUsersTableStatus>(`/projects/${projectId}/auth/users-table`);
    },
    setAuthUsersTable(projectId: string, enabled: boolean) {
      return request<AuthUsersTableStatus>(`/projects/${projectId}/auth/users-table`, {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      });
    },
    getProviders(projectId: string) {
      return request<{ callbackUrls: Record<string, string>; providers: any[] }>(
        `/projects/${projectId}/auth/providers`,
      );
    },
    saveProvider(
      projectId: string,
      provider: string,
      data: { clientId: string; clientSecret?: string; enabled: boolean; trustEmail?: boolean },
    ) {
      return request<ProjectAuthConfig>(`/projects/${projectId}/auth/providers/${provider}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },

    /**
     * Generic CSV/XLSX/JSON → table import. Wizard flow:
     *   1. inspectDataImport(file)      — upload + preview + auto-detect schema
     *   2. startDataImport(plan)        — kicks off the background job
     *   3. streamDataImportEvents()     — SSE progress (preferred) OR
     *      getDataImportStatus()        — poll
     *   4. fetchDataImportErrors()      — bad-rows CSV after completion
     */
    /**
     * Request a presigned PUT URL for direct-to-MinIO upload. Use this for
     * large files (>~50MB) that would otherwise hit reverse-proxy body limits
     * when going through the platform-api multipart endpoint.
     */
    presignDataImportUpload(projectId: string, filename: string) {
      return request<{ sourceKey: string; uploadUrl: string; expiresInSeconds: number }>(
        `/projects/${projectId}/data-imports/presign`,
        { method: 'POST', body: JSON.stringify({ filename }) },
      );
    },
    /**
     * Run inspect against a file already staged in MinIO via presigned upload.
     * Returns the same shape as inspectDataImport.
     */
    inspectStagedDataImport(
      projectId: string,
      args: {
        sourceKey: string;
        filename: string;
        firstRowIsHeader?: boolean;
        encoding?: DataImportEncoding | 'auto';
      },
    ) {
      return request<DataImportInspectResult>(
        `/projects/${projectId}/data-imports/inspect-staged`,
        { method: 'POST', body: JSON.stringify(args) },
      );
    },
    async inspectDataImport(
      projectId: string,
      file: File,
      opts: { firstRowIsHeader?: boolean; encoding?: DataImportEncoding | 'auto' } = {},
    ): Promise<DataImportInspectResult> {
      const fd = new FormData();
      fd.append('file', file);
      const params = new URLSearchParams();
      if (opts.firstRowIsHeader === false) params.set('firstRowIsHeader', 'false');
      if (opts.encoding && opts.encoding !== 'auto') params.set('encoding', opts.encoding);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await authorizedFetch(`/api/proxy/projects/${projectId}/data-imports/inspect${qs}`, {
        method: 'POST',
        body: fd,
      });
      if (!res.ok) throw await responseError(res, 'Import inspect failed');
      return res.json();
    },
    startDataImport(projectId: string, plan: DataImportPlan) {
      return request<{ jobId: string }>(`/projects/${projectId}/data-imports/jobs`, {
        method: 'POST',
        body: JSON.stringify(plan),
      });
    },
    getDataImportStatus(projectId: string, jobId: string) {
      return request<DataImportJobStatus>(
        `/projects/${projectId}/data-imports/jobs/${jobId}/status`,
      );
    },
    /**
     * Live progress for an import job. Read with fetch() so the access token
     * goes in the Authorization header — an EventSource can only carry it in
     * the URL, where it ends up in proxy and server logs. If the stream drops
     * before the job finishes, it falls back to polling the status endpoint.
     */
    streamDataImportEvents(
      projectId: string,
      jobId: string,
      callbacks: {
        onProgress: (data: DataImportProgress) => void;
        onCompleted: (data: DataImportResult) => void;
        onFailed: (error: string, code?: TextCode) => void;
        onState?: (state: string) => void;
        onError?: (error: unknown) => void;
      },
    ): { close: () => void } {
      const controller = new AbortController();
      let closed = false;
      let finished = false;
      const handle = (event: string, raw: string) => {
        let data: any;
        try {
          data = JSON.parse(raw);
        } catch {
          return;
        }
        if (event === 'state') callbacks.onState?.(data?.state);
        else if (event === 'progress') callbacks.onProgress(data);
        else if (event === 'completed') {
          finished = true;
          controller.abort();
          callbacks.onCompleted(data);
        } else if (event === 'failed') {
          finished = true;
          controller.abort();
          void jobFailed({ ...callbacks, failedFallback: 'Import failed' }, data);
        }
      };

      const poll = async () => {
        while (!closed && !finished) {
          try {
            const status = await api.projects.getDataImportStatus(projectId, jobId);
            if (closed || finished) return;
            callbacks.onState?.(status.state);
            if (status.progress && typeof status.progress === 'object') {
              callbacks.onProgress(status.progress as DataImportProgress);
            }
            if (status.state === 'completed') {
              finished = true;
              callbacks.onCompleted((status.result ?? {}) as DataImportResult);
              return;
            }
            if (status.state === 'failed') {
              finished = true;
              void jobFailed({ ...callbacks, failedFallback: 'Import failed' }, { error: status.failedReason, errorCode: status.failedCode });
              return;
            }
          } catch (err) {
            callbacks.onError?.(err);
          }
          await new Promise((r) => setTimeout(r, 2000));
        }
      };

      void (async () => {
        try {
          const res = await authorizedFetch(
            `/api/proxy/projects/${projectId}/data-imports/jobs/${jobId}/events`,
            { headers: { Accept: 'text/event-stream' }, signal: controller.signal },
          );
          if (!res.ok || !res.body) throw await responseError(res, 'Progress stream failed');
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!closed && !finished) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let sep = buffer.indexOf('\n\n');
            while (sep >= 0) {
              const frame = buffer.slice(0, sep);
              buffer = buffer.slice(sep + 2);
              let event = 'message';
              const data: string[] = [];
              for (const line of frame.split('\n')) {
                if (line.startsWith('event:')) event = line.slice(6).trim();
                else if (line.startsWith('data:')) data.push(line.slice(5).trim());
              }
              if (data.length) handle(event, data.join('\n'));
              sep = buffer.indexOf('\n\n');
            }
          }
        } catch (err: any) {
          if (closed || finished || err?.name === 'AbortError') return;
          callbacks.onError?.(err);
        }
        // The stream ended without a final event (proxy timeout, network
        // blip): keep following the job by polling.
        if (!closed && !finished) await poll();
      })();

      return {
        close: () => {
          closed = true;
          controller.abort();
        },
      };
    },
    cancelDataImport(projectId: string, jobId: string) {
      return request<{ ok: boolean }>(
        `/projects/${projectId}/data-imports/jobs/${jobId}/cancel`,
        { method: 'POST' },
      );
    },
    /** Proxy URL of the bad-rows CSV. It needs the Authorization header — download it with fetchDataImportErrors. */
    downloadDataImportErrors(projectId: string, jobId: string): string {
      return `/api/proxy/projects/${projectId}/data-imports/jobs/${jobId}/errors`;
    },
    /** Download the bad-rows CSV of a finished import (row number, reason, raw row). */
    async fetchDataImportErrors(projectId: string, jobId: string): Promise<{ blob: Blob; filename: string }> {
      const res = await authorizedFetch(
        `/api/proxy/projects/${projectId}/data-imports/jobs/${jobId}/errors`,
      );
      if (!res.ok) throw await responseError(res, 'Error report download failed');
      return { blob: await res.blob(), filename: dispositionFilename(res, `import-${jobId}-errors.csv`) };
    },
  },

  functions: {
    /** Hidden-unless-available switch: any failure (404 closed server, 403, network) reads as "not available". */
    async capability(projectId: string): Promise<FunctionsCapability> {
      try {
        const cap = await request<FunctionsCapability>(`/projects/${projectId}/functions/capability`);
        return cap && typeof cap.available === 'boolean' ? cap : { available: false, blockedBy: null, runtime: null };
      } catch {
        return { available: false, blockedBy: null, runtime: null };
      }
    },
    list(projectId: string) {
      return request<EdgeFunction[]>(`/projects/${projectId}/functions`);
    },
    get(projectId: string, slug: string) {
      return request<EdgeFunction>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}`);
    },
    create(projectId: string, data: { slug: string; name?: string; authMode?: FunctionAuthMode }) {
      return request<EdgeFunction>(`/projects/${projectId}/functions`, { method: 'POST', body: JSON.stringify(data) });
    },
    update(projectId: string, slug: string, data: { name?: string; authMode?: FunctionAuthMode; enabled?: boolean }) {
      return request<EdgeFunction>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    remove(projectId: string, slug: string) {
      return request<{ deleted: boolean }>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}`, { method: 'DELETE' });
    },
    versions(projectId: string, slug: string) {
      return request<EdgeFunctionVersion[]>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}/versions`);
    },
    activate(projectId: string, slug: string, version: number) {
      return request<unknown>(
        `/projects/${projectId}/functions/${encodeURIComponent(slug)}/versions/${version}/activate`,
        { method: 'POST' },
      );
    },
    /** The stored tar.gz of a version, as bytes. */
    async source(projectId: string, slug: string, version: number): Promise<Uint8Array> {
      const res = await authorizedFetch(
        `/api/proxy/projects/${projectId}/functions/${encodeURIComponent(slug)}/versions/${version}/source`,
      );
      if (!res.ok) throw await responseError(res, 'Could not load the source');
      return new Uint8Array(await res.arrayBuffer());
    },
    /** POST a tar.gz built in the browser; the build log and status come back in the version. */
    async deploy(
      projectId: string,
      slug: string,
      archive: Uint8Array,
      opts: { activate?: boolean; authMode?: FunctionAuthMode; name?: string } = {},
    ): Promise<DeployResult> {
      const q = new URLSearchParams();
      if (opts.activate === false) q.set('activate', 'false');
      if (opts.authMode) q.set('authMode', opts.authMode);
      if (opts.name) q.set('name', opts.name);
      const qs = q.toString() ? `?${q.toString()}` : '';
      const res = await authorizedFetch(
        `/api/proxy/projects/${projectId}/functions/${encodeURIComponent(slug)}/deploy${qs}`,
        { method: 'POST', headers: { 'Content-Type': 'application/gzip' }, body: archive as unknown as BodyInit },
      );
      if (!res.ok) throw await responseError(res, 'Deploy failed');
      return (await res.json()) as DeployResult;
    },
    invocations(projectId: string, slug: string, query: string) {
      return request<InvocationPage>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}/invocations${query}`);
    },
    invocation(projectId: string, slug: string, invocationId: string) {
      return request<FunctionInvocationDetail>(
        `/projects/${projectId}/functions/${encodeURIComponent(slug)}/invocations/${encodeURIComponent(invocationId)}`,
      );
    },
    logs(projectId: string, slug: string, opts: LogsQueryOptions = {}) {
      return request<LogsPage>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}/logs?${logsQuery(opts)}`);
    },
    metrics(projectId: string, slug: string, range: MetricsRange = '24h') {
      return request<FunctionMetrics>(
        `/projects/${projectId}/functions/${encodeURIComponent(slug)}/metrics?range=${encodeURIComponent(range)}`,
      );
    },
    alerts: {
      get(projectId: string) {
        return request<AlertSettings>(`/projects/${projectId}/function-alerts`);
      },
      update(projectId: string, data: AlertSettingsUpdate) {
        return request<AlertSettings & { webhookSecret?: string }>(`/projects/${projectId}/function-alerts`, {
          method: 'PUT',
          body: JSON.stringify(data),
        });
      },
      rotateSecret(projectId: string) {
        return request<{ webhookSecret: string }>(`/projects/${projectId}/function-alerts/rotate-secret`, { method: 'POST' });
      },
      test(projectId: string) {
        return request<AlertTestResult>(`/projects/${projectId}/function-alerts/test`, { method: 'POST' });
      },
    },
    usage(projectId: string) {
      return request<FunctionsUsage>(`/projects/${projectId}/functions/usage`);
    },
    /** The project switch and plan facts; 404 while Functions is closed on the server (the card hides). */
    settings(projectId: string) {
      return request<FunctionsSettings>(`/projects/${projectId}/functions/settings`);
    },
    setEnabled(projectId: string, enabled: boolean) {
      return request<FunctionsSettings>(`/projects/${projectId}/functions/settings`, { method: 'PUT', body: JSON.stringify({ enabled }) });
    },
    /** The Functions line of the Usage page; 404 while Functions is closed on the server. */
    teamUsage(teamId: string) {
      return request<TeamFunctionsUsage>(`/teams/${teamId}/functions/usage`);
    },
    egress: {
      get(projectId: string) {
        return request<{ hosts: string[]; tcp?: EgressTcp }>(`/projects/${projectId}/functions/egress`);
      },
      database(projectId: string) {
        return request<FunctionsDbPath>(`/projects/${projectId}/functions/egress/database`);
      },
      setDatabase(projectId: string, body: { enabled: true; access: 'rls' | 'service' } | { enabled: false }) {
        return request<FunctionsDbPath>(`/projects/${projectId}/functions/egress/database`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
      },
      set(projectId: string, hosts: string[]) {
        return request<{ hosts: string[] }>(`/projects/${projectId}/functions/egress`, {
          method: 'PUT',
          body: JSON.stringify({ hosts }),
        });
      },
    },
    schedules: {
      list(projectId: string, slug: string) {
        return request<FunctionSchedule[]>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules`);
      },
      create(projectId: string, slug: string, data: ScheduleInput & { cron: string }) {
        return request<FunctionSchedule>(`/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules`, {
          method: 'POST',
          body: JSON.stringify(data),
        });
      },
      update(projectId: string, slug: string, id: string, data: ScheduleInput) {
        return request<FunctionSchedule>(
          `/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules/${encodeURIComponent(id)}`,
          { method: 'PATCH', body: JSON.stringify(data) },
        );
      },
      /** Start one run now in the background (202). 409 SCHEDULE_RUNNING while the previous run is going. */
      run(projectId: string, slug: string, id: string) {
        return request<{ started: boolean; scheduleId: string }>(
          `/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules/${encodeURIComponent(id)}/run`,
          { method: 'POST' },
        );
      },
      remove(projectId: string, slug: string, id: string) {
        return request<{ deleted: boolean }>(
          `/projects/${projectId}/functions/${encodeURIComponent(slug)}/schedules/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
        );
      },
    },
    secrets: {
      list(projectId: string) {
        return request<FunctionSecret[]>(`/projects/${projectId}/function-secrets`);
      },
      set(projectId: string, name: string, value: string) {
        return request<FunctionSecret[]>(`/projects/${projectId}/function-secrets`, {
          method: 'PUT',
          body: JSON.stringify({ secrets: [{ name, value }] }),
        });
      },
      remove(projectId: string, name: string) {
        return request<{ deleted: boolean }>(`/projects/${projectId}/function-secrets/${encodeURIComponent(name)}`, {
          method: 'DELETE',
        });
      },
    },
  },

  flows: {
    list(projectId: string) {
      return request<Flow[]>(`/projects/${projectId}/flows`);
    },
    get(projectId: string, id: string) {
      return request<Flow>(`/projects/${projectId}/flows/${id}`);
    },
    create(projectId: string, data: FlowInput) {
      return request<Flow>(`/projects/${projectId}/flows`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    update(projectId: string, id: string, data: FlowInput) {
      return request<Flow>(`/projects/${projectId}/flows/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    remove(projectId: string, id: string) {
      return request<{ deleted: boolean }>(`/projects/${projectId}/flows/${id}`, {
        method: 'DELETE',
      });
    },
    setEnabled(projectId: string, id: string, enabled: boolean) {
      return request<Flow>(`/projects/${projectId}/flows/${id}/${enabled ? 'enable' : 'disable'}`, {
        method: 'POST',
      });
    },
    trigger(projectId: string, id: string, input?: unknown) {
      return request<{ runId: string; status: string }>(`/projects/${projectId}/flows/${id}/trigger`, {
        method: 'POST',
        body: JSON.stringify({ input }),
      });
    },
    runs(projectId: string, id: string, before?: string) {
      const qs = before ? `?before=${encodeURIComponent(before)}` : '';
      return request<FlowRun[]>(`/projects/${projectId}/flows/${id}/runs${qs}`);
    },
    /** New secret for a webhook flow; shown once. */
    rotateWebhookSecret(projectId: string, id: string) {
      return request<{ webhookSecret: string }>(`/projects/${projectId}/flows/${id}/rotate-webhook-secret`, { method: 'POST' });
    },
  },

  blueprints: {
    analyze(input: AnalyzeBlueprintInput) {
      return request<BlueprintDetail>(`/blueprints/analyze`, {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    list(teamId: string) {
      return request<BlueprintSummary[]>(`/blueprints?teamId=${encodeURIComponent(teamId)}`);
    },
    get(id: string) {
      return request<BlueprintDetail>(`/blueprints/${id}`);
    },
    update(id: string, body: { name?: string; dataModel?: DataModel }) {
      return request<BlueprintDetail>(`/blueprints/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },
    approve(id: string, applicationModel: ApplicationModel) {
      return request<BlueprintDetail>(`/blueprints/${id}/approve`, {
        method: 'PATCH',
        body: JSON.stringify({ applicationModel }),
      });
    },
    generate(id: string, projectId?: string, sheets?: BlueprintSheet[]) {
      return request<BlueprintGenerateResult>(`/blueprints/${id}/generate`, {
        method: 'POST',
        body: JSON.stringify({ projectId, sheets }),
      });
    },
    resync(id: string, sheets: BlueprintSheet[], name?: string) {
      return request<BlueprintDetail>(`/blueprints/${id}/resync`, {
        method: 'POST',
        body: JSON.stringify({ sheets, name }),
      });
    },
    remove(id: string) {
      return request<{ deleted: boolean }>(`/blueprints/${id}`, { method: 'DELETE' });
    },
  },

  migrations: {
    plan(blueprintId: string) {
      return request<MigrationRun>(`/blueprints/${blueprintId}/migrations/plan`, {
        method: 'POST',
      });
    },
    list(blueprintId: string) {
      return request<MigrationRun[]>(`/blueprints/${blueprintId}/migrations`);
    },
    get(runId: string) {
      return request<MigrationRun>(`/migrations/${runId}`);
    },
    apply(runId: string, force = false) {
      return request<MigrationRun>(`/migrations/${runId}/apply`, {
        method: 'POST',
        body: JSON.stringify({ force }),
      });
    },
  },

  apiTokens: {
    scopes() {
      return request<ApiTokenScopeGroup[]>(`/account/api-tokens/scopes`);
    },
    list() {
      return request<ApiToken[]>(`/account/api-tokens`);
    },
    create(data: CreateApiTokenInput) {
      return request<CreatedApiToken>(`/account/api-tokens`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    update(id: string, data: { name?: string; scopes?: string[]; expiresAt?: string | null }) {
      return request<ApiToken>(`/account/api-tokens/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    roll(id: string) {
      return request<CreatedApiToken>(`/account/api-tokens/${id}/roll`, { method: 'POST' });
    },
    revoke(id: string) {
      return request<{ revoked: boolean }>(`/account/api-tokens/${id}`, { method: 'DELETE' });
    },
  },

  integrations: {
    getGitHub(projectId: string) {
      return request<GitHubIntegration>(`/projects/${projectId}/integrations/github`);
    },
    connectGitHub(projectId: string, data: { token?: string; owner: string; repo: string; branch?: string; useTeamToken?: boolean; teamId?: string }) {
      return request<GitHubIntegration>(`/projects/${projectId}/integrations/github`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    disconnectGitHub(projectId: string) {
      return request<{ connected: false }>(`/projects/${projectId}/integrations/github`, {
        method: 'DELETE',
      });
    },
    async listGitHubRepos(projectId: string, token: string) {
      return request<GitHubRepo[]>(`/projects/${projectId}/integrations/github/repos`, { headers: providerTokenHeader(token) });
    },
    getGitHubCommits(projectId: string) {
      return request<GitHubCommit[]>(`/projects/${projectId}/integrations/github/commits`);
    },
    getGitHubBranches(projectId: string) {
      return request<GitHubBranch[]>(`/projects/${projectId}/integrations/github/branches`);
    },
    /** `.sql` files of one folder of the connected repository, in name order (#330). */
    listRepoMigrations(projectId: string, path?: string) {
      const qs = path ? `?path=${encodeURIComponent(path)}` : '';
      return request<RepoMigrationListing>(`/projects/${projectId}/integrations/github/migrations${qs}`);
    },
    /** Runs the selected files in one transaction that is rolled back; nothing is kept. */
    dryRunRepoMigrations(projectId: string, data: { path?: string; files: string[] }) {
      return request<{ repo: string; ref: string; path: string; ok: boolean; results: RepoMigrationRunResult[] }>(
        `/projects/${projectId}/integrations/github/migrations/dry-run`,
        { method: 'POST', body: JSON.stringify(data) },
      );
    },
    /** Dry-runs the selection again, then applies it file by file and records each one. */
    applyRepoMigrations(projectId: string, data: { path?: string; files: string[] }) {
      return request<{
        repo: string;
        ref: string;
        path: string;
        ok: boolean;
        applied: RepoMigrationRunResult[];
        dryRun: { ok: boolean; results: RepoMigrationRunResult[] };
      }>(`/projects/${projectId}/integrations/github/migrations/apply`, { method: 'POST', body: JSON.stringify(data) });
    },
    async previewGitHubBranches(projectId: string, token: string, owner: string, repo: string) {
      return request<GitHubBranch[]>(
        `/projects/${projectId}/integrations/github/branches/preview?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`,
        { headers: providerTokenHeader(token) },
      );
    },
    getVercel(projectId: string) {
      return request<VercelIntegration>(`/projects/${projectId}/integrations/vercel`);
    },
    connectVercel(projectId: string, data: { token?: string; projectId: string; teamId?: string; useTeamToken?: boolean; sourceTeamId?: string }) {
      return request<VercelIntegration>(`/projects/${projectId}/integrations/vercel`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    disconnectVercel(projectId: string) {
      return request<{ connected: false }>(`/projects/${projectId}/integrations/vercel`, {
        method: 'DELETE',
      });
    },
    async listVercelProjects(projectId: string, token: string, teamId?: string) {
      const qs = teamId ? `?teamId=${encodeURIComponent(teamId)}` : '';
      return request<VercelProject[]>(`/projects/${projectId}/integrations/vercel/projects${qs}`, { headers: providerTokenHeader(token) });
    },
    getVercelDeployments(projectId: string) {
      return request<VercelDeployment[]>(`/projects/${projectId}/integrations/vercel/deployments`);
    },
    syncVercelEnv(projectId: string) {
      return request<EnvSyncResult>(
        `/projects/${projectId}/integrations/vercel/sync-env`,
        { method: 'POST' },
      );
    },
    getBuildfyio(projectId: string) {
      return request<BuildfyioIntegration>(`/projects/${projectId}/integrations/buildfyio`);
    },
    /** `token` omitted: the project's stored token is used (switching project). */
    connectBuildfyio(projectId: string, data: { token?: string; orgId: string; projectId: string }) {
      return request<BuildfyioIntegration>(`/projects/${projectId}/integrations/buildfyio`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    disconnectBuildfyio(projectId: string) {
      return request<{ connected: false }>(`/projects/${projectId}/integrations/buildfyio`, {
        method: 'DELETE',
      });
    },
    /** The token goes in a header, never in the URL; omitted, the stored token is used. */
    listBuildfyioProjects(projectId: string, opts: { token?: string; orgId?: string } = {}) {
      const params = new URLSearchParams();
      if (opts.orgId) params.set('orgId', opts.orgId);
      const qs = params.toString();
      return request<BuildfyioProjectList>(
        `/projects/${projectId}/integrations/buildfyio/projects${qs ? `?${qs}` : ''}`,
        opts.token ? { headers: { 'X-Buildfyio-Token': opts.token } } : {},
      );
    },
    getBuildfyioDeployments(projectId: string) {
      return request<BuildfyioDeployment[]>(`/projects/${projectId}/integrations/buildfyio/deployments`);
    },
    syncBuildfyioEnv(projectId: string) {
      return request<EnvSyncResult>(
        `/projects/${projectId}/integrations/buildfyio/sync-env`,
        { method: 'POST' },
      );
    },
  },

  teamIntegrations: {
    getGitHubStatus(teamId: string) {
      return request<TeamGitHubStatus>(`/team-integrations/${teamId}/github/status`);
    },
    getGitHubConnectUrl(teamId: string) {
      return request<{ url: string }>(`/team-integrations/${teamId}/github/connect-url`);
    },
    connectGitHubWithPat(teamId: string, token: string) {
      return request<void>(`/team-integrations/${teamId}/github/connect-pat`, {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
    },
    disconnectGitHub(teamId: string) {
      return request<{ message: string }>(`/team-integrations/${teamId}/github`, {
        method: 'DELETE',
      });
    },
    listGitHubRepos(teamId: string) {
      return request<GitHubRepo[]>(`/team-integrations/${teamId}/github/repos`);
    },
    listGitHubBranches(teamId: string, owner: string, repo: string) {
      return request<GitHubBranch[]>(
        `/team-integrations/${teamId}/github/branches?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`,
      );
    },
    getVercelStatus(teamId: string) {
      return request<TeamVercelStatus>(`/team-integrations/${teamId}/vercel/status`);
    },
    getVercelConnectUrl(teamId: string) {
      return request<{ url: string }>(`/team-integrations/${teamId}/vercel/connect-url`);
    },
    connectVercelWithToken(teamId: string, token: string) {
      return request<void>(`/team-integrations/${teamId}/vercel/connect`, {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
    },
    disconnectVercel(teamId: string) {
      return request<{ message: string }>(`/team-integrations/${teamId}/vercel`, {
        method: 'DELETE',
      });
    },
    listVercelProjects(teamId: string) {
      return request<VercelProject[]>(`/team-integrations/${teamId}/vercel/projects`);
    },
    getBuildfyioStatus(teamId: string) {
      return request<TeamBuildfyioStatus>(`/team-integrations/${teamId}/buildfyio/status`);
    },
    /** "Connect with Buildfyio": the Buildfyio sign-in URL (OAuth with PKCE) to send the browser to. */
    getBuildfyioConnectUrl(teamId: string) {
      return request<{ url: string }>(`/team-integrations/${teamId}/buildfyio/connect-url`);
    },
    /** The token is sent once, stored encrypted by the API and never returned. */
    connectBuildfyio(teamId: string, token: string) {
      return request<{ connected: boolean; user: string | null }>(`/team-integrations/${teamId}/buildfyio/connect`, {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
    },
    disconnectBuildfyio(teamId: string) {
      return request<void>(`/team-integrations/${teamId}/buildfyio`, {
        method: 'DELETE',
      });
    },
    listBuildfyioProjects(teamId: string, orgId?: string) {
      const qs = orgId ? `?orgId=${encodeURIComponent(orgId)}` : '';
      return request<BuildfyioProjectList>(`/team-integrations/${teamId}/buildfyio/projects${qs}`);
    },
    /**
     * Finishes a GitHub, Vercel or Buildfyio connection with this session: the provider's callback
     * passes `code` and `state` to /dashboard/team, which posts them here once.
     */
    completeOAuth(provider: 'github' | 'vercel' | 'buildfyio', code: string, state: string) {
      return request<{ provider: string; connected: boolean; error?: string }>('/team-integrations/oauth/complete', {
        method: 'POST',
        body: JSON.stringify({ provider, code, state }),
      });
    },
  },

  sql: {
    async execute(
      projectId: string,
      query: string,
      opts?: { page?: number; limit?: number; countTotal?: boolean; readOnly?: boolean; separateStatements?: boolean; runId?: string },
    ) {
      const send = (withRunId: boolean) =>
        request<SqlResult>('/sql/execute', {
          method: 'POST',
          headers: EXACT_VALUES,
          body: JSON.stringify({
            projectId,
            query,
            page: opts?.page,
            limit: opts?.limit,
            countTotal: opts?.countTotal,
            // Only sent when set, so older servers never see an unknown field.
            ...(opts?.readOnly ? { readOnly: true } : {}),
            ...(opts?.separateStatements ? { separateStatements: true } : {}),
            ...(withRunId && opts?.runId ? { runId: opts.runId } : {}),
          }),
        });
      if (!opts?.runId) return send(false);
      try {
        return await send(true);
      } catch (err) {
        // An API from before cancel (#41) refuses the unknown field: run again without it.
        if (isUnknownRunIdError(err)) return send(false);
        throw err;
      }
    },
    /** Stop a run started with this runId (#41). `cancelled: false`: it had already finished. */
    cancel(projectId: string, runId: string) {
      return request<{ cancelled: boolean }>('/sql/cancel', {
        method: 'POST',
        body: JSON.stringify({ projectId, runId }),
      });
    },
    /** The signed-in user's own last runs on the project, newest first (#41). */
    history(projectId: string) {
      return request<SqlHistoryEntry[]>(`/sql/history?projectId=${encodeURIComponent(projectId)}`);
    },
    /** Saved queries, shared with the project's team (#41). */
    listSaved(projectId: string) {
      return request<SqlSavedQuery[]>(`/sql/saved?projectId=${encodeURIComponent(projectId)}`);
    },
    createSaved(projectId: string, name: string, query: string) {
      return request<SqlSavedQuery>('/sql/saved', { method: 'POST', body: JSON.stringify({ projectId, name, query }) });
    },
    updateSaved(projectId: string, id: string, name: string, query: string) {
      return request<SqlSavedQuery>(`/sql/saved/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ projectId, name, query }),
      });
    },
    deleteSaved(projectId: string, id: string) {
      return request<{ deleted: boolean }>(
        `/sql/saved/${encodeURIComponent(id)}?projectId=${encodeURIComponent(projectId)}`,
        { method: 'DELETE' },
      );
    },
  },

  dataQuery: {
    executeJs(
      projectId: string,
      source: string,
      opts?: { page?: number; limit?: number },
    ) {
      return request<DataQueryResult>(`/v1/projects/${projectId}/data-query/js`, {
        method: 'POST',
        body: JSON.stringify({
          source,
          page: opts?.page,
          limit: opts?.limit,
        }),
      });
    },
    executeAggregation(projectId: string, entity: string, pipeline: unknown[]) {
      return request<DataQueryResult>(`/v1/projects/${projectId}/data-query/aggregation`, {
        method: 'POST',
        body: JSON.stringify({ entity, pipeline }),
      });
    },
    capabilities(projectId: string) {
      return request<DataQueryCapabilities>(`/v1/projects/${projectId}/data-query/capabilities`);
    },
    listSaved(projectId: string) {
      return request<SavedDataQueryItem[]>(`/v1/projects/${projectId}/data-query/saved`);
    },
    saveQuery(
      projectId: string,
      data: { name: string; source: string; entity?: string; mode?: 'js' | 'aggregation' },
    ) {
      return request<SavedDataQueryItem>(`/v1/projects/${projectId}/data-query/saved`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    deleteSaved(projectId: string, id: string) {
      return request<{ message: string }>(`/v1/projects/${projectId}/data-query/saved/${id}`, {
        method: 'DELETE',
      });
    },
  },

  notifications: {
    list() {
      return request<{ items: ApiNotification[]; unreadCount: number }>('/notifications?limit=50');
    },
    clear() {
      return request<{ deleted: number }>('/notifications', { method: 'DELETE' });
    },
    markRead(id: string) {
      return request<{ success: boolean }>(`/notifications/${id}/read`, { method: 'PATCH' });
    },
    markAllRead() {
      return request<{ updated: number }>('/notifications/read-all', { method: 'POST' });
    },
  },

  feedback: {
    async uploadAttachment(file: File): Promise<{
      url: string;
      mimeType: string;
      kind: 'image' | 'video';
    }> {
      const fd = new FormData();
      fd.append('file', file);
      const res = await authorizedFetch('/api/proxy/feedback/attachments', {
        method: 'POST',
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw await bodyError(body as RefusedBody, res.status, 'Upload failed');
      }
      return body as { url: string; mimeType: string; kind: 'image' | 'video' };
    },
    create(data: {
      url: string;
      title: string;
      description?: string;
      type?: string;
      attachments?: { url: string; mimeType: string; kind: 'image' | 'video' }[];
      appVersion?: string;
    }) {
      return request<{ id: string }>('/feedback', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    list() {
      return request<FeedbackListItem[]>('/feedback');
    },
    /** One server-side page (#378): the rows, a cursor for the next page and the filter counters. */
    listPage(params: {
      limit: number;
      cursor?: string | null;
      status?: string | null;
      type?: 'ISSUE' | 'IDEA' | null;
      q?: string;
      deleted?: boolean;
    }) {
      const qs = new URLSearchParams({ limit: String(params.limit) });
      if (params.cursor) qs.set('cursor', params.cursor);
      if (params.status) qs.set('status', params.status);
      if (params.type) qs.set('type', params.type);
      if (params.q) qs.set('q', params.q);
      if (params.deleted) qs.set('deleted', 'true');
      return request<{
        items: FeedbackListItem[];
        nextCursor: string | null;
        counts: { status: Record<string, number>; issue: number; idea: number; deleted: number; total: number };
      }>(`/feedback?${qs.toString()}`);
    },
    updateStatus(id: string, status: string) {
      return request<{ id: string; status: string }>(`/feedback/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
    },
    update(id: string, data: { title?: string; description?: string }) {
      return request<{ id: string; title: string; description: string | null }>(`/feedback/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    remove(id: string) {
      return request<{ success: boolean }>(`/feedback/${id}`, {
        method: 'DELETE',
      });
    },
    listComments(id: string) {
      return request<{
        id: string;
        feedbackId: string;
        userId: string;
        user?: { email: string } | null;
        comment: string;
        attachments?: unknown;
        parentCommentId?: string | null;
        createdAt: string;
      }[]>(`/feedback/${id}/comments`);
    },
    addComment(id: string, data: { comment: string; attachments?: { url: string; mimeType: string; kind: 'image' | 'video' }[]; parentCommentId?: string }) {
      return request<{
        id: string;
        feedbackId: string;
        userId: string;
        user?: { email: string } | null;
        comment: string;
        attachments?: unknown;
        parentCommentId?: string | null;
        createdAt: string;
      }>(`/feedback/${id}/comments`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    updateComment(id: string, commentId: string, comment: string) {
      return request<{
        id: string;
        comment: string;
        editedAt?: string | null;
      }>(`/feedback/${id}/comments/${commentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ comment }),
      });
    },
    removeComment(id: string, commentId: string) {
      return request<{ success: boolean }>(`/feedback/${id}/comments/${commentId}`, {
        method: 'DELETE',
      });
    },
    history(id: string) {
      return request<{
        id: string;
        feedbackId: string;
        userId: string;
        user?: { email: string } | null;
        action: string;
        detail?: string | null;
        createdAt: string;
      }[]>(`/feedback/${id}/history`);
    },
  },

  storage: {
    listBuckets(projectId: string) {
      return request<StorageBucket[]>(`/projects/${projectId}/storage/buckets`);
    },
    createBucket(
      projectId: string,
      name: string,
      isPublic = false,
      limits?: Partial<StorageBucketLimits>,
      accessRule?: 'default' | import('./types').StoragePolicyMode,
    ) {
      return request<StorageBucket>(`/projects/${projectId}/storage/buckets`, {
        method: 'POST',
        body: JSON.stringify({ name, public: isPublic, ...(limits ?? {}), ...(accessRule ? { accessRule } : {}) }),
      });
    },
    deleteBucket(projectId: string, bucketName: string) {
      return request<{ message: string }>(`/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}?force=true`, {
        method: 'DELETE',
      });
    },
    updateBucket(projectId: string, bucketName: string, isPublic: boolean) {
      return request<{ public: boolean }>(`/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}`, {
        method: 'PATCH',
        body: JSON.stringify({ public: isPublic }),
      });
    },
    /** Upload limits only; `null` removes a limit. Visibility is left as it is. */
    updateBucketLimits(projectId: string, bucketName: string, limits: Partial<StorageBucketLimits>) {
      return request<StorageBucketLimits>(`/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}`, {
        method: 'PATCH',
        body: JSON.stringify(limits),
      });
    },
    listObjects(projectId: string, bucketName: string, prefix = '') {
      const p = prefix ? `?prefix=${encodeURIComponent(prefix)}` : '';
      return request<StorageObject[]>(`/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects${p}`);
    },
    /**
     * One-request upload. With `onProgress` / `signal` it goes over XHR, which
     * reports upload progress and can be cancelled (#261); otherwise fetch.
     */
    async upload(
      projectId: string,
      bucketName: string,
      path: string,
      file: File,
      opts?: { onProgress?: (p: import('./types').UploadProgress) => void; signal?: AbortSignal },
    ) {
      const form = new FormData();
      form.append('file', file);
      const url = `/api/proxy/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects?path=${encodeURIComponent(path)}`;

      if (opts?.onProgress || opts?.signal) {
        const send = (token: string | null | undefined) => new Promise<{ status: number; body: any }>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', url);
          if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
          xhr.upload.onprogress = (e) => {
            if (!e.lengthComputable) return;
            opts.onProgress?.({ uploaded: e.loaded, total: e.total, percent: Math.floor((e.loaded / e.total) * 100) });
          };
          xhr.onload = () => {
            let body: any = {};
            try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* not JSON */ }
            resolve({ status: xhr.status, body });
          };
          xhr.onerror = () => reject(new Error("Can't reach the server. Check your connection and try again."));
          xhr.onabort = () => reject(Object.assign(new Error('Upload cancelled'), { name: 'AbortError' }));
          if (opts.signal) {
            if (opts.signal.aborted) return xhr.onabort?.(new ProgressEvent('abort'));
            opts.signal.addEventListener('abort', () => xhr.abort(), { once: true });
          }
          xhr.send(form);
        });
        let answer = await send(getAccessToken());
        if (answer.status === 401) {
          // Same rule as authorizedFetch: refresh once, then send the file again.
          const fresh = await refreshAccessToken();
          if (fresh) answer = await send(fresh);
        }
        if (answer.status >= 200 && answer.status < 300) return answer.body;
        throw await bodyError(answer.body, answer.status, 'Upload failed');
      }

      const res = await authorizedFetch(url, {
        method: 'POST',
        body: form,
      });

      if (!res.ok) {
        throw await responseError(res, 'Upload failed');
      }

      return res.json();
    },
    downloadUrl(projectId: string, bucketName: string, path: string) {
      return request<{ url: string; expiresIn: number }>(
        `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects/url?path=${encodeURIComponent(path)}`,
      );
    },
    deleteObjects(projectId: string, bucketName: string, paths: string[]) {
      return request<{ message: string }>(`/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects`, {
        method: 'DELETE',
        body: JSON.stringify({ paths }),
      });
    },
    createFolder(projectId: string, bucketName: string, path: string) {
      return request<{ name: string }>(`/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/folders`, {
        method: 'POST',
        body: JSON.stringify({ path }),
      });
    },
    publicUrl(projectId: string, bucketName: string, path = '') {
      const p = path ? `?path=${encodeURIComponent(path)}` : '';
      return request<{ public: boolean; url: string | null }>(
        `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/public-url${p}`,
      );
    },
    findExisting(projectId: string, bucketName: string, paths: string[]) {
      return request<{ existing: string[] }>(
        `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects/exists`,
        { method: 'POST', body: JSON.stringify({ paths }) },
      );
    },
    /** Rename one object to a new key in the same bucket (the destination is the whole key). */
    renameObject(projectId: string, bucketName: string, source: string, destination: string) {
      return request<{ name: string }>(
        `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects/rename`,
        { method: 'POST', body: JSON.stringify({ source, destination }) },
      );
    },
    moveObjects(projectId: string, bucketName: string, sources: string[], destFolder: string) {
      return request<{ moved: number }>(
        `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects/move`,
        { method: 'POST', body: JSON.stringify({ sources, destFolder }) },
      );
    },
    getPolicies(projectId: string) {
      return request<import('./types').StoragePolicy[]>(`/projects/${projectId}/storage/policies`);
    },
    setPolicy(projectId: string, bucketName: string, mode: import('./types').StoragePolicyMode, pathPrefix = '') {
      return request<import('./types').StoragePolicy>(
        `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/policy`,
        { method: 'PUT', body: JSON.stringify({ mode, pathPrefix }) },
      );
    },
    removePolicy(projectId: string, bucketName: string, pathPrefix = '') {
      return request<{ removed: number }>(
        `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/policy?pathPrefix=${encodeURIComponent(pathPrefix)}`,
        { method: 'DELETE' },
      );
    },
    /**
     * Large files go up in chunks through a resumable session, so no single
     * request has to carry the whole file through the proxy. A failed chunk is
     * retried after re-reading the server's offset.
     */
    async uploadResumable(
      projectId: string,
      bucketName: string,
      path: string,
      file: File,
      onProgress?: (progress: import('./types').UploadProgress) => void,
      signal?: AbortSignal,
    ) {
      type Session = { id: string; offset: number; size: number; chunkSize: number };
      const sessions = `/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/upload-sessions`;
      const session = await request<Session>(sessions, {
        method: 'POST',
        body: JSON.stringify({ path, size: file.size, contentType: file.type || undefined, chunkSize: UPLOAD_CHUNK_BYTES }),
      });
      const report = (uploaded: number) =>
        onProgress?.({ uploaded, total: file.size, percent: file.size === 0 ? 100 : Math.floor((uploaded / file.size) * 100) });

      let offset = session.offset;
      let failures = 0;
      report(offset);
      const abortSession = async () => {
        // Cancelled: free the server-side session (and its stored parts) at once.
        await request(`${sessions}/${session.id}`, { method: 'DELETE' }).catch(() => undefined);
        throw Object.assign(new Error('Upload cancelled'), { name: 'AbortError' });
      };
      while (offset < file.size) {
        if (signal?.aborted) await abortSession();
        const slice = file.slice(offset, Math.min(offset + session.chunkSize, file.size));
        let res: Response | null = null;
        try {
          res = await authorizedFetch(`/api/proxy${sessions}/${session.id}`, {
            signal,
            method: 'PATCH',
            headers: {
              'Upload-Offset': String(offset),
              'Content-Type': 'application/offset+octet-stream',
            },
            body: slice,
          });
        } catch (err: any) {
          if (err?.name === 'AbortError') await abortSession();
          if (!isNetworkError(err)) throw err;
          // A dropped connection costs one chunk, not the file.
          if (failures >= MAX_CHUNK_RETRIES) throw new Error(NETWORK_ERROR_MESSAGE);
        }
        if (res?.ok) {
          const body = await parseOkJsonBody<{ offset?: number }>(res);
          offset = typeof body?.offset === 'number' && body.offset > offset ? body.offset : offset + slice.size;
          failures = 0;
        } else if (!res || ((res.status === 409 || res.status >= 500) && failures < MAX_CHUNK_RETRIES)) {
          failures++;
          await new Promise((r) => setTimeout(r, 500 * 2 ** (failures - 1)));
          try {
            offset = (await request<Session>(`${sessions}/${session.id}`)).offset;
          } catch (err: any) {
            // Still no answer: the next round sends the same chunk again. A refusal (4xx) is final.
            if (typeof err?.status === 'number' && err.status < 500) throw err;
          }
        } else {
          throw await responseError(res, 'Upload failed');
        }
        report(offset);
      }
      return request<StorageObject>(`${sessions}/${session.id}/complete`, { method: 'POST' });
    },
  },

  folders: {
    list(teamId: string) {
      return request<import('./types').ProjectFolder[]>(`/project-folders?teamId=${teamId}`);
    },
    create(teamId: string, name: string, color?: string) {
      return request<import('./types').ProjectFolder>('/project-folders', {
        method: 'POST',
        body: JSON.stringify({ teamId, name, color }),
      });
    },
    update(id: string, data: { name?: string; color?: string }) {
      return request<import('./types').ProjectFolder>(`/project-folders/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    delete(id: string) {
      return request<{ success: boolean }>(`/project-folders/${id}`, {
        method: 'DELETE',
      });
    },
  },

  databaseTls: {
    get(projectId: string) {
      return request<DatabaseTlsStatus>(`/projects/${projectId}/database-tls`);
    },
  },

  networkRestrictions: {
    get(projectId: string) {
      return request<NetworkRestriction>(`/projects/${projectId}/network-restrictions`);
    },
    set(
      projectId: string,
      body: { enabled: boolean; allowedCidrs: string[]; tlsRequired?: boolean; confirmLockout?: boolean },
    ) {
      return request<NetworkRestriction>(`/projects/${projectId}/network-restrictions`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
    },
  },

  customDomains: {
    list(projectId: string) {
      return request<CustomDomainsOverview>(`/projects/${projectId}/custom-domains`);
    },
    add(projectId: string, hostname: string) {
      return request<CustomDomain>(`/projects/${projectId}/custom-domains`, {
        method: 'POST',
        body: JSON.stringify({ hostname }),
      });
    },
    verify(projectId: string, domainId: string) {
      return request<CustomDomain>(`/projects/${projectId}/custom-domains/${domainId}/verify`, { method: 'POST' });
    },
    remove(projectId: string, domainId: string) {
      return request<{ removed: true }>(`/projects/${projectId}/custom-domains/${domainId}`, { method: 'DELETE' });
    },
  },

  ai: {
    /** The project's own AI provider key (bring your own). The key itself is never returned. */
    getConfig(projectId: string) {
      return request<AiProjectConfig>(`/projects/${projectId}/ai-config`);
    },
    setConfig(projectId: string, body: { provider: string; apiKey?: string; model?: string }) {
      return request<AiProjectConfig>(`/projects/${projectId}/ai-config`, { method: 'PUT', body: JSON.stringify(body) });
    },
    testConfig(projectId: string, body: { provider: string; apiKey?: string; model?: string }) {
      return request<{ ok: true; provider: string; model: string }>(`/projects/${projectId}/ai-config/test`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    removeConfig(projectId: string) {
      return request<AiProjectConfig>(`/projects/${projectId}/ai-config`, { method: 'DELETE' });
    },
    /** This month's usage of the platform's AI key for the project's team, and the monthly cap. */
    getUsage(projectId: string) {
      return request<AiUsageSummary>(`/projects/${projectId}/ai-usage`);
    },
    /** Whether the assistant answers for this project (plan, platform key, own key); asked before the first message. */
    availability(projectId?: string) {
      const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
      return request<{ available: boolean; code?: string; message?: string }>(`/ai/availability${q}`);
    },
    chat(
      message: string,
      history: { role: 'user' | 'assistant'; content: string }[],
      context: {
        projectId?: string;
        projectName?: string;
        tables?: string[];
        page?: string;
        allProjects?: { id: string; name: string }[];
        mode?: 'ask' | 'plan' | 'agent';
      },
    ) {
      return request<{ reply: string }>('/ai/chat', {
        method: 'POST',
        body: aiChatBody(message, history, context),
      });
    },
    /**
     * The same chat, streamed (#161, ai_panel_v2). `onDelta` gets the reply
     * so far after each chunk. Stop = abort `signal`: the partial reply comes
     * back with `aborted: true` and the API stops the model.
     *
     * Falls back to the plain POST /ai/chat when the stream route is missing
     * (404: flag off or an older API) or the proxy answered 502/503/504 before
     * the stream began. A refusal (403 plan gate, 400) is thrown as is. A 401
     * refreshes the token once (authorizedFetch) and never logs anyone out on 5xx.
     */
    async chatStream(
      message: string,
      history: { role: 'user' | 'assistant'; content: string }[],
      context: AiChatContext,
      opts: { signal?: AbortSignal; onDelta?: (full: string) => void } = {},
    ): Promise<AiChatStreamResult> {
      const fallback = async (): Promise<AiChatStreamResult> => {
        const { reply } = await api.ai.chat(message, history, context);
        if (opts.signal?.aborted) return { reply: '', streamed: false, aborted: true };
        opts.onDelta?.(reply);
        return { reply, streamed: false };
      };
      const isAbort = (err: unknown) => (err as { name?: string })?.name === 'AbortError' || !!opts.signal?.aborted;

      let res: Response;
      try {
        res = await authorizedFetch('/api/proxy/ai/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: aiChatBody(message, history, context),
          signal: opts.signal,
        });
      } catch (err) {
        if (isAbort(err)) return { reply: '', streamed: true, aborted: true };
        if (isNetworkError(err)) return fallback();
        throw err;
      }
      if ([404, 502, 503, 504, 520, 521, 522, 523, 524].includes(res.status)) {
        return fallback();
      }
      if (!res.ok) throw await responseError(res, 'AI request failed');
      if (!(res.headers.get('content-type') || '').includes('text/event-stream') || !res.body) {
        return fallback();
      }

      return readAiChatStream(res.body, opts);
    },
    /**
     * Check SQL the assistant proposed without running it (EXPLAIN, or a
     * syntax check for schema changes, in a read-only transaction that is
     * rolled back). `precedingSql` is the SQL shown before it in the same
     * answer; it is never run.
     */
    validateSql(projectId: string, sql: string, precedingSql?: string) {
      return request<AiSqlValidation>('/ai/validate-sql', {
        method: 'POST',
        body: JSON.stringify({ projectId, sql, precedingSql }),
      });
    },
  },

  /**
   * Assistant history, stored per signed-in person rather than per browser.
   * Every route takes the user from the token, so there is no id to pass and
   * no way to ask for someone else's conversation.
   */
  aiChat: {
    listSessions(teamId: string) {
      return request<
        {
          id: string;
          title: string | null;
          projectId: string | null;
          createdAt: string;
          updatedAt: string;
          messageCount: number;
        }[]
      >(`/ai/chat/sessions?teamId=${encodeURIComponent(teamId)}`);
    },
    getSession(id: string) {
      return request<{
        id: string;
        title: string | null;
        messages: {
          id: string;
          role: string;
          content: string;
          /** #161: null for turns saved before modes were stored. */
          mode?: 'ask' | 'plan' | 'agent' | null;
          metadata?: Record<string, unknown> | null;
          createdAt: string;
        }[];
      }>(`/ai/chat/sessions/${encodeURIComponent(id)}`);
    },
    createSession(teamId: string, projectId?: string, title?: string) {
      return request<{ id: string; title: string | null }>('/ai/chat/sessions', {
        method: 'POST',
        body: JSON.stringify({ teamId, projectId, title }),
      });
    },
    appendMessages(
      id: string,
      messages: { role: string; content: string; mode?: string | null; metadata?: Record<string, unknown> | null }[],
    ) {
      return request<{ appended: number }>(
        `/ai/chat/sessions/${encodeURIComponent(id)}/messages`,
        { method: 'POST', body: JSON.stringify({ messages }) },
      );
    },
    deleteSession(id: string) {
      return request<{ deleted: boolean }>(`/ai/chat/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },
  },

  /** What the Overview lists across the projects of one organization, or of all of them (`all`). */
  overview: {
    attention(teamId: string) {
      return request<AttentionList>(`/overview/attention?teamId=${encodeURIComponent(teamId)}`);
    },
    activity(teamId: string, limit = 8) {
      return request<{ items: OverviewActivityItem[] }>(`/overview/activity?teamId=${encodeURIComponent(teamId)}&limit=${limit}`);
    },
  },

  billing: {
    plans(): Promise<any[]> {
      // Uses a dedicated cached route (5-min ISR) instead of the force-dynamic proxy
      return fetch('/api/billing-plans').then((r) => (r.ok ? r.json() : []));
    },
    /** Public launch-price settings, or null when unavailable (the cards then show plain prices). */
    publicLaunchPricing(): Promise<LaunchPricing | null> {
      return fetch('/api/launch-pricing').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    },
    cardGate(teamId: string) {
      return request<{ cardRequired: boolean; canAddCard: boolean }>(`/billing/card-gate?teamId=${teamId}`);
    },
    subscription(teamId: string) {
      return request<any>(`/billing/subscription?teamId=${teamId}`);
    },
    usage(teamId: string) {
      return request<any>(`/billing/usage?teamId=${teamId}`);
    },
    /** Usage per day or month of an organization, of all of them (`all`) or of one project. Without a range the API picks one that has figures. */
    usageHistory(of: { teamId: string } | { projectId: string }, range?: UsageRange) {
      const qs = new URLSearchParams(of);
      if (range) qs.set('range', range);
      return request<UsageHistory>(`/billing/usage-history?${qs}`);
    },
    /** What is used of each plan limit, for one organization or all of them (`all`). */
    planUsage(teamId: string) {
      return request<PlanUsage>(`/billing/plan-usage?teamId=${encodeURIComponent(teamId)}`);
    },
    /** Each enforced plan limit: usage, mode (off | warn | enforce), and whether it refuses now. */
    limits(teamId: string) {
      return request<any>(`/billing/limits?teamId=${teamId}`);
    },
    async downloadInvoicePdf(teamId: string, invoiceId: string, type: 'invoice' | 'receipt' = 'invoice'): Promise<Blob> {
      const res = await authorizedFetch(
        `/api/proxy/billing/invoices/${invoiceId}/pdf?teamId=${encodeURIComponent(teamId)}&type=${type}`,
      );
      if (!res.ok) throw new Error(`Failed to download ${type}`);
      return res.blob();
    },
    invoices(teamId: string) {
      return request<any[]>(`/billing/invoices?teamId=${teamId}`);
    },
    createCheckout(teamId: string, planName: string) {
      const successUrl = `${window.location.origin}/dashboard/billing?success=true`;
      const cancelUrl = `${window.location.origin}/dashboard/billing?canceled=true`;
      return request<{ url: string }>('/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ teamId, planName, successUrl, cancelUrl }),
      });
    },
    createPortal(teamId: string) {
      const returnUrl = `${window.location.origin}/dashboard/billing`;
      return request<{ url: string }>('/billing/portal', {
        method: 'POST',
        body: JSON.stringify({ teamId, returnUrl }),
      });
    },
    account(teamId: string) {
      return request<any>(`/billing/account?teamId=${teamId}`);
    },
    updateAccount(teamId: string, data: {
      companyName?: string;
      taxId?: string;
      vatNumber?: string;
      addressLine1?: string;
      addressLine2?: string;
      city?: string;
      state?: string;
      postalCode?: string;
      country?: string;
      billingEmail?: string;
      phone?: string;
    }) {
      return request<any>('/billing/account', {
        method: 'POST',
        body: JSON.stringify({ teamId, ...data }),
      });
    },
    paymentMethod(teamId: string) {
      return request<{ brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null } | null>(
        `/billing/payment-method?teamId=${teamId}`,
      );
    },
    createSetupIntent(teamId: string) {
      return request<{ clientSecret: string; customerId: string }>('/billing/setup-intent', {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    attachPaymentMethod(teamId: string, paymentMethodId: string, makeDefault = true) {
      return request<{ success: boolean }>('/billing/attach-payment-method', {
        method: 'POST',
        body: JSON.stringify({ teamId, paymentMethodId, makeDefault }),
      });
    },
    /** Every saved card, the default marked, and whether the last one may be removed. */
    paymentMethods(teamId: string) {
      return request<SavedCards>(`/billing/payment-methods?teamId=${encodeURIComponent(teamId)}`);
    },
    setDefaultPaymentMethod(teamId: string, paymentMethodId: string) {
      return request<{ success: boolean }>(`/billing/payment-methods/${encodeURIComponent(paymentMethodId)}/default`, {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    removePaymentMethod(teamId: string, paymentMethodId: string) {
      return request<{ success: boolean }>(
        `/billing/payment-methods/${encodeURIComponent(paymentMethodId)}?teamId=${encodeURIComponent(teamId)}`,
        { method: 'DELETE' },
      );
    },
    previewDowngrade(teamId: string) {
      return request<DowngradePreview>('/billing/downgrade-preview', {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    downgrade(teamId: string) {
      return request<{ message: string; scheduled: boolean; effectiveAt: string | null }>('/billing/downgrade', {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    cancelSubscription(teamId: string) {
      return request<{ message: string }>('/billing/cancel', {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    resumeSubscription(teamId: string) {
      return request<{ message: string }>('/billing/resume', {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    changePlan(teamId: string, planName: string) {
      return request<{ message: string; scheduled?: boolean; effectiveAt?: string }>('/billing/change-plan', {
        method: 'POST',
        body: JSON.stringify({ teamId, planName }),
      });
    },
    previewPlanChange(teamId: string, planName: string) {
      return request<{
        currentPlan: { name: string; displayName: string; priceMonthly: number };
        targetPlan: { name: string; displayName: string; priceMonthly: number };
        currency: string;
        dueNow: number;
        subtotal: number;
        total: number;
        prorationTotal: number;
        nextPaymentAttemptAt: string | null;
        currentPeriodEnd: string | null;
        firstChargeAt: string | null;
        firstChargeAmount: number;
        lines: Array<{
          description: string;
          amount: number;
          currency: string;
          proration: boolean;
          periodStart: string | null;
          periodEnd: string | null;
        }>;
      }>('/billing/preview-plan-change', {
        method: 'POST',
        body: JSON.stringify({ teamId, planName }),
      });
    },
    /** A cheaper paid plan: `kind: 'scheduled'` when it waits for the end of the paid period; otherwise the usual preview. */
    previewCheaperPlan(teamId: string, planName: string) {
      return request<
        | {
            kind: 'scheduled';
            currentPlan: { name: string; displayName: string; priceMonthly: number };
            newPlan: { name: string; displayName: string; priceMonthly: number };
            effectiveAt: string;
            amountDueNow: number;
            nextCharge: number;
            currency: string;
          }
        | { kind?: undefined; dueNow: number; currency: string }
      >('/billing/preview-plan-change', {
        method: 'POST',
        body: JSON.stringify({ teamId, planName }),
      });
    },
    /** Pays the invoice `invoiceId`; without one, the oldest outstanding invoice or the failed renewal/upgrade. */
    retryPayment(teamId: string, paymentMethodId?: string, invoiceId?: string) {
      return request<{ message: string; success: boolean }>('/billing/retry-payment', {
        method: 'POST',
        body: JSON.stringify({ teamId, paymentMethodId, invoiceId }),
      });
    },
    paypalConfig() {
      return request<{ enabled: boolean }>('/billing/paypal/config');
    },
    createPayPalOrder(teamId: string, invoiceId: string) {
      return request<{ orderId: string; approvalUrl: string }>(`/billing/invoices/${invoiceId}/paypal-order`, {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    capturePayPal(teamId: string, orderId: string) {
      return request<{ message: string; success: boolean }>('/billing/paypal/capture', {
        method: 'POST',
        body: JSON.stringify({ teamId, orderId }),
      });
    },
    payfyioConfig() {
      return request<{ enabled: boolean }>('/billing/payfyio/config');
    },
    createPayfyioInvoiceSession(teamId: string, invoiceId: string) {
      return request<{ sessionToken: string; publicId: string }>(`/billing/invoices/${invoiceId}/payfyio-session`, {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    payfyioDebt(teamId: string) {
      return request<{ payable: boolean; kind?: 'renewal' | 'upgrade'; amountCents?: number; currency?: string }>(
        `/billing/payfyio/debt?teamId=${encodeURIComponent(teamId)}`,
      );
    },
    createPayfyioDebtSession(teamId: string) {
      return request<{ sessionToken: string; publicId: string }>('/billing/payfyio/debt-session', {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
    },
    quickbooksStatus() {
      return request<{
        configured: boolean; connected: boolean; companyName: string | null;
        realmId: string | null; environment: string; autoCreate: boolean;
        connectedAt: string | null; redirectUri: string | null;
      }>('/admin/quickbooks/status');
    },
    quickbooksAuthorizeUrl() {
      return request<{ url: string }>('/admin/quickbooks/authorize-url');
    },
    quickbooksDashboard() {
      return request<any>('/admin/quickbooks/dashboard');
    },
    quickbooksTest() {
      return request<{ id: string; docNumber: string | null; url: string | null; amount: number }>(
        '/admin/quickbooks/test',
        { method: 'POST' },
      );
    },
    quickbooksSuspectSyncs() {
      return request<QuickbooksSuspectSyncs>('/admin/quickbooks/suspect-syncs');
    },
    quickbooksRetrySync(logId: string) {
      return request<QuickbooksRetryResult>(
        `/admin/quickbooks/retry/${encodeURIComponent(logId)}`,
        { method: 'POST' },
      );
    },
    quickbooksSetAutoCreate(autoCreate: boolean) {
      return request<{ autoCreate: boolean }>('/admin/quickbooks/settings', {
        method: 'PATCH', body: JSON.stringify({ autoCreate }),
      });
    },
    quickbooksDisconnect() {
      return request<{ connected: boolean }>('/admin/quickbooks/disconnect', { method: 'POST' });
    },
    requestStudentOtp(teamId: string, email: string) {
      return request<{ otpSent: boolean; message: string; messageCode?: string }>(
        '/billing/student-verification/request',
        { method: 'POST', body: JSON.stringify({ teamId, email }) },
      );
    },
    confirmStudentOtp(teamId: string, email: string, code: string) {
      return request<{ verified: boolean; discountPercent: number; message: string; messageCode?: string }>(
        '/billing/student-verification/confirm',
        { method: 'POST', body: JSON.stringify({ teamId, email, code }) },
      );
    },
    managementDoc(slug: string) {
      return request<{ slug: string; title: string; content: string; updatedAt: string | null }>(
        `/admin/management/doc/${slug}`,
      );
    },
    /** Create or replace a root-only management document (PUT upserts by slug). */
    managementDocSave(slug: string, body: { title?: string; content: string }) {
      return request<{ slug: string; title: string; content: string; updatedAt: string | null }>(
        `/admin/management/doc/${slug}`,
        { method: 'PUT', body: JSON.stringify(body) },
      );
    },
    managementPlans() {
      return request<ManagementPlan[]>('/billing/management/plans');
    },
    updateManagementPlan(
      planName: string,
      data: {
        displayName?: string;
        priceMonthly?: number;
        maxProjects?: number | null;
        maxStorageBytes?: string | null;
        maxTeamMembers?: number | null;
        maxDbSizeBytes?: string | null;
        maxApiRequests?: number | null;
        maxBandwidthBytes?: string | null;
        maxMau?: number | null;
        isPublic?: boolean;
      },
    ) {
      return request<ManagementPlan>(`/billing/management/plans/${encodeURIComponent(planName)}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    createManagementPlan(data: {
      name: string;
      displayName: string;
      priceMonthly?: number;
      maxProjects?: number | null;
      maxStorageBytes?: string | null;
      maxTeamMembers?: number | null;
      maxDbSizeBytes?: string | null;
      maxApiRequests?: number | null;
      maxBandwidthBytes?: string | null;
      maxMau?: number | null;
      isPublic?: boolean;
    }) {
      return request<ManagementPlan>('/billing/management/plans', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    deleteManagementPlan(planName: string) {
      return request<{ deletedPlan: string }>(
        `/billing/management/plans/${encodeURIComponent(planName)}`,
        { method: 'DELETE' },
      );
    },
    managementUserPackages() {
      return request<ManagementUserPackage[]>('/billing/management/user-packages');
    },
    managementUserPackagesForUsers(userIds: string[]) {
      if (!userIds.length) {
        return Promise.resolve([] as ManagementUserPackage[]);
      }
      const qs = `?userIds=${userIds.map((id) => encodeURIComponent(id)).join(',')}`;
      return request<ManagementUserPackage[]>(`/billing/management/user-packages${qs}`);
    },
    updateManagementUserPackage(userId: string, planName: string) {
      return request<{
        userId: string;
        teamId: string;
        teamName: string;
        planName: string;
        planDisplayName: string;
        planPriceMonthly: number;
      }>(`/billing/management/user-packages/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ planName }),
      });
    },
    /** Per-project cost breakdown for the team's current billing period. */
    projectCosts(teamId: string) {
      return request<TeamCostReport>(`/billing/project-costs?teamId=${encodeURIComponent(teamId)}`);
    },
    managementProjectCosts() {
      return request<PlatformCostReport>('/billing/management/project-costs');
    },
    refreshManagementProjectCosts() {
      return request<{ projects: number }>('/billing/management/project-costs/refresh', { method: 'POST' });
    },
    managementCostConfig() {
      return request<InfraCostConfig>('/billing/management/cost-config');
    },
    updateManagementCostConfig(
      patch: Partial<Omit<InfraCostConfig, 'server'>> & { server?: Partial<InfraCostConfig['server']> },
    ) {
      return request<InfraCostConfig>('/billing/management/cost-config', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
    },
    managementStripeOverview() {
      return request<any>('/billing/management/stripe-overview');
    },
    managementEmailReports() {
      return request<any>('/billing/management/email-reports');
    },
    updateManagementEmailReports(body: { schedule?: Record<string, boolean>; content?: Record<string, boolean> }) {
      return request<any>('/billing/management/email-reports', {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },
  },
  observability: {
    listRootAlerts(limit = 100) {
      return request<RootAlert[]>(`/observability/root-alerts?limit=${limit}`);
    },
    markRootAlertRead(id: string) {
      return request<RootAlert>(`/observability/root-alerts/${id}/read`, {
        method: 'PATCH',
      });
    },
    /** Alerts of one status (open by default) plus the counts for tabs and the shell badge. */
    listRootAlertsByStatus(status: RootAlertStatus = 'open', limit = 50) {
      return request<RootAlertList>(`/observability/root-alerts?status=${status}&limit=${limit}`);
    },
    /** Marks the alert done (resolved); the API marks it read too. */
    resolveRootAlert(id: string, note?: string) {
      return request<RootAlert>(`/observability/root-alerts/${id}/resolve`, {
        method: 'PATCH',
        body: JSON.stringify(note ? { note } : {}),
      });
    },
    reopenRootAlert(id: string) {
      return request<RootAlert>(`/observability/root-alerts/${id}/reopen`, {
        method: 'PATCH',
      });
    },
    /** Marks every read, still open alert done. */
    resolveReadRootAlerts() {
      return request<{ count: number }>(`/observability/root-alerts/resolve-read`, {
        method: 'POST',
      });
    },
    listAuditLogs(opts?: {
      page?: number;
      limit?: number;
      search?: string;
      severity?: string;
      success?: string;
      dateFrom?: string;
      dateTo?: string;
      asOf?: string;
    }) {
      const params = new URLSearchParams();
      if (opts?.asOf) params.set('asOf', opts.asOf);
      if (opts?.page) params.set('page', String(opts.page));
      if (opts?.limit) params.set('limit', String(opts.limit));
      if (opts?.search) params.set('search', opts.search);
      if (opts?.severity && opts.severity !== 'ALL') params.set('severity', opts.severity);
      if (opts?.success && opts.success !== 'ALL') params.set('success', opts.success);
      if (opts?.dateFrom) params.set('dateFrom', opts.dateFrom);
      if (opts?.dateTo) params.set('dateTo', opts.dateTo);
      const qs = params.toString();
      return request<{
        data: AuditLogEntry[];
        total: number;
        /** False when the count ran over its time budget and `total` is an estimate (#304). */
        totalExact?: boolean;
        page: number;
        limit: number;
        totalPages: number;
        asOf: string;
        /** Set when a text search had no start date: the server read only the last `days` days (#6). */
        defaultWindow?: { from: string; days: number } | null;
      }>(`/observability/audit-logs${qs ? `?${qs}` : ''}`);
    },
    getAuditLog(id: string) {
      return request<AuditLogEntry>(`/observability/audit-logs/${id}`);
    },
    auditSinkStatus() {
      return request<AuditSinkStatus>('/observability/audit-sink');
    },
    auditSinkTest() {
      return request<AuditSinkTestResult>('/observability/audit-sink/test', { method: 'POST' });
    },
  },

  embeddings: {
    getStatus(projectId: string) {
      return request<EmbeddingStatus>(`/projects/${projectId}/embeddings/status`);
    },
    /** Providers the project may choose from, and which platform keys exist. */
    providers(projectId: string) {
      return request<EmbeddingProviderCatalogue>(`/projects/${projectId}/embeddings/providers`);
    },
    /**
     * Switch provider / model / endpoint. Rejects with code
     * EMBEDDING_MODEL_CHANGE_REQUIRES_REEMBED until `reembed: true` confirms
     * rewriting the vectors the project already holds.
     */
    setProvider(projectId: string, body: SetEmbeddingProviderBody) {
      return request<SetEmbeddingProviderResult>(`/projects/${projectId}/embeddings/provider`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
    },
    reembed(projectId: string) {
      return request<{ queued: boolean; total: number }>(
        `/projects/${projectId}/embeddings/reembed`,
        { method: 'POST' },
      );
    },
    /** Provider, model, vector width and the country the project's text goes to. */
    disclosure(projectId: string) {
      return request<EmbeddingDisclosure>(`/projects/${projectId}/ai/disclosure`);
    },
    enable(projectId: string) {
      return request<{ message: string; projectId: string }>(
        `/projects/${projectId}/embeddings/enable`,
        { method: 'POST' },
      );
    },
    /** `dropData` also deletes the kb_embeddings tables; by default they are kept. */
    disable(projectId: string, opts: { dropData?: boolean } = {}) {
      return request<{ message: string; projectId: string }>(
        `/projects/${projectId}/embeddings/enable${opts.dropData ? '?dropData=true' : ''}`,
        { method: 'DELETE' },
      );
    },
    setApiKey(projectId: string, apiKey: string | null) {
      return request<{ message: string }>(
        `/projects/${projectId}/embeddings/api-key`,
        { method: 'POST', body: JSON.stringify({ apiKey }) },
      );
    },
  },

  tags: {
    list(teamId: string) {
      return request<import('./types').ProjectTag[]>(`/project-tags?teamId=${teamId}`);
    },
    create(teamId: string, name: string, color?: string) {
      return request<import('./types').ProjectTag>('/project-tags', {
        method: 'POST',
        body: JSON.stringify({ teamId, name, color }),
      });
    },
    update(id: string, data: { name?: string; color?: string }) {
      return request<import('./types').ProjectTag>(`/project-tags/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    delete(id: string) {
      return request<{ success: boolean }>(`/project-tags/${id}`, {
        method: 'DELETE',
      });
    },
  },
  /** Root console on admin.<domain> — every call is root-only. */
  console: {
    /** Every project's end users as a CSV; `errors` counts the projects that could not be read. */
    async authUsersCsv(): Promise<{ blob: Blob; filename: string; errors: number }> {
      const res = await authorizedFetch('/api/proxy/admin/console/auth-users?format=csv');
      if (!res.ok) {
        throw await responseError(res, 'Export failed');
      }
      return {
        blob: await res.blob(),
        filename: res.headers.get('content-disposition')?.match(/filename="?([^";]+)"?/i)?.[1] || 'auth-users.csv',
        errors: Number(res.headers.get('x-export-errors') || 0),
      };
    },
    overview() {
      return request<ConsoleOverview>('/admin/console/overview');
    },
    /** ROOT only: mark an organization internal (left out of the customer KPIs) or customer again. */
    setTeamInternal(teamId: string, isInternal: boolean) {
      return request<{ teamId: string; slug: string; isInternal: boolean }>(
        `/admin/console/teams/${encodeURIComponent(teamId)}/internal`,
        { method: 'PATCH', body: JSON.stringify({ isInternal }) },
      );
    },
    projects(includeDeleted = false) {
      return request<ConsoleProjectList>(`/admin/console/projects${includeDeleted ? '?includeDeleted=true' : ''}`);
    },
    project(id: string) {
      return request<ConsoleProjectDetail>(`/admin/console/projects/${encodeURIComponent(id)}`);
    },
    storage() {
      return request<ConsoleStorage>('/admin/console/storage');
    },
    disk() {
      return request<ConsoleDisk>('/admin/console/disk');
    },
    alerts() {
      return request<ConsoleAlertFeed>('/admin/console/alerts');
    },
    acknowledgeAlert(id: string) {
      return request<{ acknowledged: number }>(`/admin/console/alerts/${encodeURIComponent(id)}/acknowledge`, {
        method: 'POST',
      });
    },
    acknowledgeAllAlerts() {
      return request<{ acknowledged: number }>('/admin/console/alerts/acknowledge-all', { method: 'POST' });
    },
    refreshStorage() {
      return request<{ started: boolean }>('/admin/console/storage/refresh', { method: 'POST' });
    },
    /** The technical documentation pages (titles, sections, ages); bodies on request. */
    techDocs() {
      return request<TechDocSummary[]>('/admin/console/techdocs');
    },
    techDoc(slug: string) {
      return request<TechDocPage>(`/admin/console/techdocs/${encodeURIComponent(slug)}`);
    },
    /** The Tests page: planned checks and the latest runs. */
    tests() {
      return request<TestLabOverview>('/admin/console/tests');
    },
    testRun(id: string) {
      return request<TestRunDetail>(`/admin/console/tests/runs/${encodeURIComponent(id)}`);
    },
    /** Launch pricing window the website pricing page reads (ROOT only). */
    launchPricing() {
      return request<LaunchPricing>('/admin/console/launch-pricing');
    },
    setLaunchPricing(body: LaunchPricingSettings) {
      return request<LaunchPricing>('/admin/console/launch-pricing', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
    },
    /** Functions (Stage 19): overview, suspend, egress host log, default for new projects. */
    functions: {
      overview() {
        return request<FunctionsConsoleOverview>('/admin/console/functions');
      },
      egress(days = 1, projectId?: string) {
        const q = new URLSearchParams({ days: String(days) });
        if (projectId) q.set('projectId', projectId);
        return request<FunctionsEgressEntry[]>(`/admin/console/functions/egress?${q.toString()}`);
      },
      suspend(projectId: string, reason: string) {
        return request<{ suspended: boolean; sandboxStopped: boolean }>(`/admin/console/functions/projects/${encodeURIComponent(projectId)}/suspend`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        });
      },
      unsuspend(projectId: string) {
        return request<{ suspended: boolean }>(`/admin/console/functions/projects/${encodeURIComponent(projectId)}/unsuspend`, { method: 'POST' });
      },
      setDefaultOnForNewProjects(enabled: boolean) {
        return request<{ defaultOnForNewProjects: boolean }>('/admin/console/functions/default-on-for-new-projects', {
          method: 'PUT',
          body: JSON.stringify({ enabled }),
        });
      },
    },
  },

  /** Careers (root only): job postings, applications and their CVs. */
  careers: {
    summary() {
      return request<CareersSummary>('/admin/careers/summary');
    },
    setAccepting(enabled: boolean) {
      return request<{ accepting: boolean }>('/admin/careers/accepting', {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      });
    },
    postings() {
      return request<{ items: JobPostingListItem[] }>('/admin/careers/postings').then((r) => r.items);
    },
    posting(id: string) {
      return request<JobPosting>(`/admin/careers/postings/${encodeURIComponent(id)}`);
    },
    createPosting(body: JobPostingInput) {
      return request<JobPosting>('/admin/careers/postings', { method: 'POST', body: JSON.stringify(body) });
    },
    updatePosting(id: string, body: Partial<JobPostingInput>) {
      return request<JobPosting>(`/admin/careers/postings/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },
    deletePosting(id: string) {
      return request<unknown>(`/admin/careers/postings/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    publishPosting(id: string) {
      return request<JobPosting>(`/admin/careers/postings/${encodeURIComponent(id)}/publish`, { method: 'POST' });
    },
    closePosting(id: string) {
      return request<JobPosting>(`/admin/careers/postings/${encodeURIComponent(id)}/close`, { method: 'POST' });
    },
    reopenPosting(id: string) {
      return request<JobPosting>(`/admin/careers/postings/${encodeURIComponent(id)}/reopen`, { method: 'POST' });
    },
    applications(query: JobApplicationQuery = {}) {
      return request<JobApplicationPage>(`/admin/careers/applications${buildApplicationsQuery(query)}`);
    },
    application(id: string) {
      return request<JobApplication>(`/admin/careers/applications/${encodeURIComponent(id)}`);
    },
    /** `rating: null` clears the rating. Answers the full application with its events. */
    updateApplication(id: string, body: { status?: JobApplicationStatus; rating?: number | null }) {
      return request<JobApplication>(`/admin/careers/applications/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },
    addNote(id: string, noteBody: string) {
      return request<JobApplication>(`/admin/careers/applications/${encodeURIComponent(id)}/notes`, {
        method: 'POST',
        body: JSON.stringify({ body: noteBody }),
      });
    },
    deleteApplication(id: string) {
      return request<unknown>(`/admin/careers/applications/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    purgeExpired() {
      return request<{ deleted: number; failed: number }>('/admin/careers/applications/purge-expired', {
        method: 'POST',
      });
    },
    /** The CV as a blob with its original file name (the response is an attachment stream). */
    async cv(id: string): Promise<{ blob: Blob; filename: string }> {
      const url = `/api/proxy/admin/careers/applications/${encodeURIComponent(id)}/cv`;
      const res = await authorizedFetch(url);
      if (!res.ok) {
        throw await responseError(res, 'Download failed');
      }
      const header = res.headers.get('content-disposition') ?? '';
      const star = header.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      let filename = '';
      if (star) {
        try {
          filename = decodeURIComponent(star);
        } catch {
          filename = star;
        }
      }
      filename = filename || header.match(/filename="?([^";]+)"?/i)?.[1] || 'cv';
      return { blob: await res.blob(), filename };
    },
  },
  /** Availability measurement: the public status payload and the console's fuller view. */
  platformStatus: {
    public() {
      return request<PublicStatus>('/platform-status/public');
    },
    console() {
      return request<ConsoleStatus>('/platform-status/console');
    },
    createIncident(body: IncidentInput) {
      return request<IncidentView>('/platform-status/incidents', { method: 'POST', body: JSON.stringify(body) });
    },
    updateIncident(id: string, body: Partial<IncidentInput> & { postmortem?: string | null }) {
      return request<IncidentView>(`/platform-status/incidents/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },
    availability() {
      return request<{ monthAvailabilityPct: number | null; statusUrl: string }>('/platform-status/availability');
    },
    createCanary() {
      return request<{ projectId: string; anonKey: string; storageProbeUrl: string | null }>('/platform-status/canary', {
        method: 'POST',
      });
    },
  },

  /** Capacity: what the platform carries, how much more fits, and the what-if simulation (root console). */
  capacity: {
    overview() {
      return request<CapacityOverview>('/admin/capacity/overview');
    },
    history(days = 90) {
      return request<CapacityHistoryPoint[]>(`/admin/capacity/model/history?days=${days}`);
    },
    simulate(input: SimulationInput) {
      return request<SimulationResult>('/admin/capacity/simulate', { method: 'POST', body: JSON.stringify(input) });
    },
    benchmarks() {
      return request<CapacityBenchmarkRun[]>('/admin/capacity/benchmarks');
    },
    saveScenario(name: string, input: SimulationInput) {
      return request<{ saved: true }>('/admin/capacity/scenarios', { method: 'POST', body: JSON.stringify({ name, input }) });
    },
    scenarios() {
      return request<Record<string, SimulationInput>>('/admin/capacity/scenarios');
    },
  },
};

/** Event triggers of a function and their delivery log (Stage 16). Routes answer 404 while the server switch is off. */
export const functionTriggersApi = {
  path(projectId: string, slug: string, rest: string) {
    return `/projects/${projectId}/functions/${encodeURIComponent(slug)}/${rest}`;
  },
  list(projectId: string, slug: string) {
    return request<FunctionTrigger[]>(functionTriggersApi.path(projectId, slug, 'triggers'));
  },
  create(projectId: string, slug: string, body: { source: string; table?: string; schema?: string; bucket?: string; events?: string[] }) {
    return request<FunctionTrigger>(functionTriggersApi.path(projectId, slug, 'triggers'), { method: 'POST', body: JSON.stringify(body) });
  },
  update(projectId: string, slug: string, id: string, body: { enabled?: boolean; events?: string[] }) {
    return request<FunctionTrigger>(functionTriggersApi.path(projectId, slug, `triggers/${encodeURIComponent(id)}`), { method: 'PATCH', body: JSON.stringify(body) });
  },
  remove(projectId: string, slug: string, id: string) {
    return request<unknown>(functionTriggersApi.path(projectId, slug, `triggers/${encodeURIComponent(id)}`), { method: 'DELETE' });
  },
  events(projectId: string, slug: string, status?: string) {
    return request<FunctionEventItem[]>(functionTriggersApi.path(projectId, slug, `events?limit=50${status ? `&status=${encodeURIComponent(status)}` : ''}`));
  },
  retry(projectId: string, slug: string, id: string) {
    return request<{ retried: number }>(functionTriggersApi.path(projectId, slug, `events/${encodeURIComponent(id)}/retry`), { method: 'POST' });
  },
  retryDead(projectId: string, slug: string) {
    return request<{ retried: number }>(functionTriggersApi.path(projectId, slug, 'events/retry-dead'), { method: 'POST' });
  },
};

export interface FunctionTrigger {
  id: string;
  source: 'database' | 'storage' | 'auth';
  events: string[];
  schema: string | null;
  table: string | null;
  bucket: string | null;
  enabled: boolean;
  state: string;
  stateReason: string | null;
  maxAttempts: number;
  lastEventAt: string | null;
  circuit: { open: boolean; until: string | null };
}

export interface FunctionEventItem {
  id: string;
  type: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastErrorCode?: TextCode;
}
