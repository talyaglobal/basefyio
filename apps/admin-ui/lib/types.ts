export interface GitHubIntegration {
  connected: boolean;
  owner?: string;
  repo?: string;
  branch?: string;
  repoUrl?: string;
}

export interface VercelIntegration {
  connected: boolean;
  projectId?: string;
  projectName?: string;
  projectUrl?: string;
  dashboardUrl?: string;
  teamId?: string;
}

export interface BuildfyioIntegration {
  connected: boolean;
  orgId?: string;
  projectId?: string;
  projectName?: string;
  framework?: string | null;
  gitRepoFullName?: string | null;
  productionBranch?: string | null;
  dashboardUrl?: string | null;
  /** `team`: the project has no Buildfyio token of its own and uses its team's connection. */
  tokenSource?: 'project' | 'team';
}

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

export interface BuildfyioProjectList {
  orgs: BuildfyioOrg[];
  orgId: string | null;
  projects: BuildfyioProject[];
}

export interface BuildfyioDeployment {
  id: string;
  status: string;
  env: string | null;
  url: string | null;
  commitMessage: string | null;
  commitSha: string | null;
  branch: string | null;
  createdAt: string;
}

export interface TeamGitHubStatus {
  connected: boolean;
  expired?: boolean;
  login?: string;
  avatarUrl?: string;
  oauthConfigured: boolean;
}

/** Data access settings of a project (create dialog, Settings → Data access). */
export interface ProjectDataAccess {
  dataApi: boolean;
  autoGrantNewTables: boolean;
  rlsOnNewTables: boolean;
}

export type ComputeTierId = 'shared' | 'micro' | 'small' | 'medium' | 'large' | 'xl';

/** One metered figure on a project: this project's share, the organization total, and the plan cap. */
export interface MeteredResource {
  projectBytes: number;
  organizationBytes: number;
  /** Null = the plan has no cap. */
  limitBytes: number | null;
  measuredAt: string | null;
}

/** `GET /projects/:id/resources` */
export interface ProjectResources {
  region: { id: string; label: string; location: string };
  compute: {
    mode: 'shared' | 'dedicated';
    label: string;
    vcpu: number | null;
    memoryGb: number | null;
    reserved: boolean;
  };
  plan: { name: string; displayName: string } | null;
  uncapped: boolean;
  database: MeteredResource;
  storage: MeteredResource;
}

/** `GET /projects/compute-options?teamId=` */
export interface ComputeOptions {
  region: string;
  planAllowsDedicated: boolean;
  dedicatedAvailable: boolean;
  tiers: Array<{
    id: ComputeTierId;
    label: string;
    vcpu: number | null;
    memoryGb: number | null;
    available: boolean;
    reason: string | null;
  }>;
}

export interface TeamVercelStatus {
  connected: boolean;
  user?: string;
  teamId?: string;
  oauthConfigured: boolean;
}

export interface TeamBuildfyioStatus {
  connected: boolean;
  /** The Buildfyio account of the team token (email, else its first workspace). */
  user?: string;
  /** How the team connected: "Connect with Buildfyio" (OAuth) or a pasted API token. */
  method?: 'oauth' | 'token';
  /** Buildfyio ended the OAuth grant (revoked, or unused for 30 days): sign in again. */
  reason?: 'reconnect_required';
  /** "Connect with Buildfyio" is available on this server. */
  oauthConfigured?: boolean;
}

export interface GitHubCommit {
  sha: string;
  message: string;
  author: string;
  authorAvatar: string | null;
  date: string;
  url: string;
}

export interface GitHubRepo {
  id: number;
  full_name: string;
  name: string;
  owner: string;
  private: boolean;
  html_url: string;
  default_branch: string;
  description: string | null;
  updated_at: string;
}

export interface GitHubBranch {
  name: string;
  protected: boolean;
}

export interface VercelProject {
  id: string;
  name: string;
  framework: string | null;
  url: string | null;
  updatedAt: number;
}

export interface VercelDeployment {
  id: string;
  state: 'READY' | 'ERROR' | 'BUILDING' | 'QUEUED' | 'CANCELED';
  url: string | null;
  commitMessage: string | null;
  branch: string | null;
  createdAt: string;
}

/** Async create (#331): the setup of a project, from `GET /projects/:id/provisioning`. */
export type ProvisioningStepState = 'pending' | 'running' | 'done' | 'failed';
export interface ProjectProvisioning {
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  errorCode?: TextCode;
  steps: Array<{ key: 'database' | 'authentication' | 'api'; label: string; state: ProvisioningStepState }>;
}

export interface Project {
  /** Single-project read: whether this user may deactivate or delete it (absent on older API). */
  canManage?: boolean;
  /** Single-project read: whether this user may rename, describe or export it (absent on older API). */
  canAdminister?: boolean;
  id: string;
  name: string;
  slug: string;
  description: string | null;
  teamId: string;
  folderId: string | null;
  folder?: { id: string; name: string; color: string } | null;
  tags?: { tag: { id: string; name: string; color: string } }[];
  dbName: string;
  dbHost: string;
  dbPort: number;
  keycloakRealm: string;
  /** Null while the project is being set up (async create, #331). */
  anonKey: string;
  status: 'ACTIVE' | 'PAUSED' | 'DELETED' | 'PROVISIONING' | 'FAILED';
  /** Set when a team member deactivated it (PAUSED without a plan slot until a request or a member activates it); null when merely asleep. */
  deactivatedAt?: string | null;
  /** Setup progress while PROVISIONING or FAILED; null otherwise (absent on older API). */
  provisioning?: ProjectProvisioning | null;
  /** Database model chosen in the New Project wizard. */
  databaseType?: 'RELATIONAL' | 'NOSQL';
  /** Max rows the Data grid loads per table (plan-gated: 1000 / 10000 / 100000). */
  maxRowsPerTable?: number;
  /** Idle sweep switch; only meaningful for grandfathered/legacy organizations. */
  autoSleep?: boolean;
  /** Pooler connection cap override; null = plan / platform default. */
  maxDbConnections?: number | null;
  /** Where the data lives; `eu-central` is the only region today. */
  region?: string;
  /** `shared` or a dedicated size (`micro` … `xl`). */
  computeTier?: string;
  /** Data access (Settings → Data access). Missing on older API builds = the defaults. */
  dataApiEnabled?: boolean;
  autoGrantNewTables?: boolean;
  rlsOnNewTables?: boolean;
  createdAt: string;
  updatedAt: string;
  importSource?: 'MANUAL' | 'SUPABASE' | 'ZIP' | 'BRANCH';
  /** Newest finished import of any kind (Supabase, ZIP, Data > Import Data). */
  lastImportAt?: string | null;
  lastMigrationAt?: string | null;
  /** Set while the project's app still connects to the database without TLS. */
  dbTlsNoticeAt?: string | null;
  /** Persisted summary from the last completed Supabase import (if any). */
  supabaseImportLog?: unknown;
  github?: GitHubIntegration;
  vercel?: VercelIntegration;
  pgvectorEnabled?: boolean;
  pgvectorEnabledAt?: string | null;
  /** Set when this project is a preview branch of another; null for ordinary projects. */
  previewBranch?: PreviewBranch | null;
  parentProjectId?: string | null;
  branchName?: string | null;
  branchDataMode?: 'schema' | 'full' | null;
  branchSyncStatus?: 'pending' | 'ready' | 'partial' | 'failed' | null;
  branchSyncError?: string | null;
}

/** Single row from `GET /projects/:id/activity` */
export interface ProjectActivityItem {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  /** What `title` and `detail` say, when they are sentences of the API; read by useActivityText(). */
  titleCode?: TextCode;
  detailCode?: TextCode;
  metadata: unknown;
  createdAt: string;
  userId: string | null;
  actorName?: string;
}

/** A row of `GET /overview/activity`: the newest changes across projects. */
export interface OverviewActivityItem extends Pick<ProjectActivityItem, 'id' | 'kind' | 'title' | 'titleCode' | 'createdAt' | 'userId'> {
  projectId: string;
  projectName: string;
  actorName: string | null;
}

export interface ProjectFolder {
  id: string;
  name: string;
  color: string;
  teamId: string;
  createdAt: string;
  _count?: { projects: number };
}

export interface ProjectTag {
  id: string;
  name: string;
  color: string;
  teamId: string;
  createdAt: string;
  _count?: { assignments: number };
}

export interface ProjectListItem {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: 'ACTIVE' | 'PAUSED' | 'DEACTIVATED' | 'DELETED' | 'PROVISIONING' | 'FAILED';
  /** Database model chosen in the New Project wizard. */
  databaseType?: 'RELATIONAL' | 'NOSQL';
  folderId: string | null;
  folder?: { id: string; name: string; color: string } | null;
  tags?: { tag: { id: string; name: string; color: string } }[];
  createdBy?: string | null;
  createdByName?: string | null;
  projectSizeBytes?: number | null;
  createdAt: string;
  updatedAt: string;
  /** Set when status is DELETED; used for 24h trash retention. */
  deletedAt?: string | null;
  /** Set when status is DEACTIVATED; used for 14-day auto-purge countdown. */
  deactivatedAt?: string | null;
  /** Team id/name — populated by the all-teams trash listing. */
  teamId?: string;
  teamName?: string | null;
  /** Trash only: whether this user may restore / permanently delete it. */
  canManage?: boolean;
  /** Preview branch of another project when set. */
  parentProjectId?: string | null;
  branchName?: string | null;
  branchSyncStatus?: 'pending' | 'ready' | 'partial' | 'failed' | null;
}

export type OrganizationKind =
  | 'PERSONAL'
  | 'COMPANY'
  | 'STARTUP'
  | 'AGENCY'
  | 'EDUCATION'
  | 'NONPROFIT'
  | 'OPEN_SOURCE'
  | 'OTHER';

export interface Team {
  id: string;
  name: string;
  slug: string;
  isPersonal: boolean;
  role: 'OWNER' | 'ADMIN' | 'MEMBER';
  memberCount: number;
  projectCount: number;
  /** Members must sign in with an authenticator. */
  requireMfa?: boolean;
  /** Organization fields (an organization is a team row); older API builds omit them. */
  publicId?: string | null;
  kind?: OrganizationKind;
  /** `priceMonthly` is in cents; older API builds omit it. */
  plan?: { name: string; displayName: string; priceMonthly?: number } | null;
}

/** A team as the organization routes present it: addressed by `organizationId` (the public id). */
export interface Organization extends Team {
  organizationId: string;
  projects: { awake: number; deactivated: number };
}

export interface OrganizationOverview {
  id: string;
  organizationId: string;
  publicId: string | null;
  name: string;
  slug: string;
  kind: OrganizationKind;
  isPersonal: boolean;
  description: string | null;
  websiteUrl: string | null;
  logoUrl: string | null;
  requireMfa: boolean;
  createdAt: string;
  plan: { name: string; displayName: string } | null;
  counts: {
    members: number;
    projects: number;
    projectsAwake: number;
    projectsDeactivated: number;
    pendingInvites: number;
  };
  usage: Record<string, unknown> | null;
}

export interface OrganizationProject {
  id: string;
  name: string;
  slug: string;
  status: string;
  databaseType: string;
  createdAt: string;
  pausedAt: string | null;
}

/** Runtime switches the operator flips in the root console; `GET /api/features`. */
export interface FeatureFlags {
  organizations_ui: boolean;
  /** Phase 1 of the simplification: one sidebar, grouped project menu, Connect button, ⌘K. */
  nav_v2: boolean;
  /** Guided page tours in the dashboard (header Tour button, automatic first-visit tours). */
  guided_tours: boolean;
  /** #161: the rebuilt AI assistant panel (streaming, markdown, server-first sessions). */
  ai_panel_v2: boolean;
  /** Careers: whether job applications are accepted (root console switch). */
  careers: boolean;
}

/** Root console view of the flags: what is on for everyone and who has it ahead of everyone. */
export interface FeatureFlagManagement {
  flags: FeatureFlags;
  users: Record<keyof FeatureFlags, string[]>;
}

/** Launch pricing window (`pricing.launch`): public read, ROOT write in the console. */
export interface LaunchPricingSettings {
  /** ISO time in UTC, or null for no end date. */
  endsAt: string | null;
  proRegularUsd: number;
  enterpriseLaunchFromUsd: number;
  enterpriseRegularFromUsd: number;
}

/** What the public launch-pricing read returns (the same fields the admin setting has). */
export type PublicLaunchPricing = LaunchPricing;

export interface LaunchPricing extends LaunchPricingSettings {
  /** True while endsAt is in the future. */
  active: boolean;
}

export interface TeamMember {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  role: 'OWNER' | 'ADMIN' | 'MEMBER';
  joinedAt: string;
}

export interface TeamInvite {
  id: string;
  teamId: string;
  teamName: string;
  teamSlug: string;
  organization?: string;
  invitedBy: string;
  invitedByFullName?: string | null;
  invitedByEmail?: string | null;
  invitedEmail?: string | null;
  createdAt: string;
  expiresAt?: string;
}

export interface PendingInvite {
  id: string;
  invitedEmail?: string | null;
  invitedUser: { id: string | null; email: string | null };
  /** When the invite email was last sent (a re-invite moves it). */
  createdAt?: string;
  /** When the invite stops being acceptable; a re-invite starts a new window. */
  expiresAt?: string;
  expired?: boolean;
}

export interface AuthTokens {
  accessToken: string;
  /**
   * Absent from proxied auth answers: the Next proxy keeps the refresh token in
   * an HttpOnly cookie (#15). Present only from a URL fragment (OAuth, console
   * handoff) or when the token is too large for a cookie.
   */
  refreshToken?: string;
  idToken?: string;
  expiresIn: number;
  tokenType?: string;
  hasPendingInvites?: boolean;
  forcePasswordChange?: boolean;
}

/** Sign-in answered without tokens: the account has an authenticator and a code is needed. */
export interface LoginMfaRequired {
  mfaRequired: true;
}

/** Sign-in answered without tokens: a team requires an authenticator the account does not have yet. */
export interface LoginMfaEnrollmentRequired {
  mfaEnrollmentRequired: true;
  enrollUrl: string;
  requiredBy: string[];
}

export type LoginResult = AuthTokens | LoginMfaRequired | LoginMfaEnrollmentRequired;

export interface MfaFactor {
  id: string;
  type: string;
  userLabel: string | null;
  createdDate: number | null;
}

export interface MfaStatus {
  /** False when the server's sign-in flow does not verify codes; enrolment is then disabled. */
  available: boolean;
  enabled: boolean;
  enrolledAt: string | null;
  factors: MfaFactor[];
  requiredByTeams: Array<{ id: string; name: string }>;
  enrollUrl: string | null;
}

export interface TeamSecurity {
  requireMfa: boolean;
  requireMfaUpdatedAt: string | null;
  available: boolean;
  members: Array<{
    userId: string;
    email: string;
    name: string;
    role: 'OWNER' | 'ADMIN' | 'MEMBER';
    mfaEnabled: boolean;
  }>;
}

export interface AuditSinkTargetStatus {
  name: string;
  target: string;
  inFlight: boolean;
  sent: number;
  failed: number;
  lastSuccessAt: string | null;
  lastError: { at: string; message: string } | null;
}

export interface AuditSinkStatus {
  enabled: boolean;
  problems: string[];
  targets: AuditSinkTargetStatus[];
  queue: { depth: number; max: number };
  counters: { enqueued: number; dropped: number };
  batchSize: number;
  flushMs: number;
}

export interface AuditSinkTestResult {
  ok: boolean;
  enabled: boolean;
  problems: string[];
  targets: Array<{ name: string; ok: boolean; error: string | null }>;
}

export interface UserInfo {
  sub: string;
  email: string;
  preferred_username: string;
  roles: string[];
}

export interface UserProfile {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string;
  avatarUrl: string | null;
  githubUsername: string | null;
  notifySignIn: boolean;
  notifySignInNewDevice: boolean;
  notifyTeamInvite: boolean;
  notifyBrowserPush: boolean;
  role: string;
  createdAt: string;
  authProvider?: 'local' | 'google' | 'github';
  signOnMethod?: 'local' | 'google' | 'github';
  canEditIdentityFields?: boolean;
  canChangePassword?: boolean;
  forcePasswordChange?: boolean;
  /** False for an account that signed up with Google or GitHub and never set a password. */
  hasPassword?: boolean;
  /** Two-factor authentication is on: a password change also asks for the authenticator code. */
  mfaEnrolled?: boolean;
  /** Interface language the user chose; null when never chosen, absent when the API is older than this dashboard. */
  locale?: string | null;
  /** Guided-tour preferences; absent when the API is older than this dashboard (then no automatic tours). */
  tours?: TourPreferences;
}

/** Guided-tour preferences of the signed-in user (`GET /api/auth/profile` -> `tours`). */
export interface TourPreferences {
  autoEnabled: boolean;
  seen: string[];
}

export interface ManagementUser {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: 'USER' | 'ADMIN' | 'ROOT';
  isActive?: boolean;
  authProvider?: 'local' | 'google' | 'github';
  signOnMethod?: 'local' | 'google' | 'github';
  linkedProviders?: Array<'google' | 'github'>;
  hasPasswordAuth?: boolean;
  /** Keycloak gave no answer for this row in time: status and sign-in method are not known. */
  signInStateUnavailable?: boolean;
  /** Failed-login lockout expiry; account is locked while this is in the future. */
  lockedUntil?: string | null;
  createdAt: string;
  _count: { teamMembers: number };
}

export interface ManagementUsersPageResponse {
  users: ManagementUser[];
  total: number;
  /** Rows on this page whose sign-in state could not be read (#383). */
  signInStateUnavailable?: number;
}

export interface RolePermissionMatrix {
  role: 'USER' | 'ADMIN' | 'ROOT';
  canAccessManagement: boolean;
  canManageUsers: boolean;
  canManageTeams: boolean;
  canManagePlans: boolean;
  canManageUserPackages: boolean;
  canModerateFeedback: boolean;
  canViewAuditLogs: boolean;
  canViewRootAlerts: boolean;
}

export interface ManagementTeam {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  memberCount: number;
  projectCount: number;
  owner: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  } | null;
  publicId?: string | null;
  kind?: OrganizationKind;
  isPersonal?: boolean;
  plan?: { name: string; displayName: string } | null;
  organizationMigratedAt?: string | null;
  /** Marked internal by the owner: left out of the customer KPIs. */
  isInternal?: boolean;
  projectsAwake?: number;
  projectsDeactivated?: number;
}

export interface ManagementPlan {
  id: string;
  name: string;
  displayName: string;
  priceMonthly: number;
  maxProjects: number | null;
  maxStorageBytes: string | number | null;
  maxTeamMembers: number | null;
  maxDbSizeBytes: string | number | null;
  maxApiRequests: number | null;
  maxBandwidthBytes: string | number | null;
  maxMau: number | null;
  isPublic: boolean;
  /** Teams currently on this plan; a plan with teams cannot be deleted. */
  subscriptionCount?: number;
}

export interface ManagementUserPackage {
  userId: string;
  email: string;
  teamId: string | null;
  teamName: string | null;
  planName: string | null;
  planDisplayName: string | null;
  planPriceMonthly: number | null;
  subscriptionStatus: string | null;
}

export interface ManagementGscSitemapRow {
  path: string;
  type?: string;
  lastSubmitted?: string | null;
  lastDownloaded?: string | null;
  isPending?: boolean;
  warnings: number;
  errors: number;
}

export interface GscSearchPerformanceRow {
  date: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscDimensionRow {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  [key: string]: string | number;
}

export interface GscSearchPerformance {
  from: string;
  to: string;
  totals: { clicks: number; impressions: number; ctr: number; avgPosition: number };
  byDate: GscSearchPerformanceRow[];
  topQueries: (GscDimensionRow & { query: string })[];
  topPages: (GscDimensionRow & { page: string })[];
  byDevice: (GscDimensionRow & { device: string })[];
  byCountry: (GscDimensionRow & { country: string })[];
}

export type ManagementSearchConsoleSummary =
  | { configured: false; message?: string; textCodes?: TextCodes }
  | {
      configured: true;
      /** Codes of `error`, by the English line. */
      textCodes?: TextCodes;
      siteUrl: string;
      sites: { siteUrl: string; permissionLevel: string }[];
      sitemaps: ManagementGscSitemapRow[];
      urlInspection: Record<string, unknown> | null;
      searchPerformance: GscSearchPerformance | null;
      error?: string;
    };

export type ManagementAnalyticsTrafficSummary =
  | { configured: false; message?: string; textCodes?: TextCodes }
  | {
      configured: true;
      /** Codes of `error`, by the English line. */
      textCodes?: TextCodes;
      propertyId: string;
      byDate: Record<string, number | string>[];
      dimensionHeaders: string[];
      metricHeaders: string[];
      summary: Record<string, number>;
      topPages?: Record<string, number | string>[];
      trafficSources?: Record<string, number | string>[];
      byDevice?: Record<string, number | string>[];
      byCountry?: Record<string, number | string>[];
      error?: string;
    };

export interface RootAlert {
  id: string;
  kind: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | string;
  title: string;
  titleCode?: TextCode;
  message: string;
  messageCode?: TextCode;
  relatedAuditLogId: string | null;
  isRead: boolean;
  createdAt: string;
  /** Resolved from related audit: who performed the action */
  relatedActorDisplay?: string | null;
  /** Resolved from related audit: primary resource (e.g. affected user) */
  relatedTargetDisplay?: string | null;
  /** Marked done (resolved); absent on rows from an API that predates it. */
  isResolved?: boolean;
  resolvedAt?: string | null;
  resolvedById?: string | null;
  resolutionNote?: string | null;
  /** Name of the user who marked it done. */
  resolvedByDisplay?: string | null;
}

/** Which ROOT alerts a list shows. */
export type RootAlertStatus = 'open' | 'resolved' | 'all';

export interface RootAlertCounts {
  unread: number;
  open: number;
  resolved: number;
  /** Open alerts per severity, e.g. { CRITICAL: 1, HIGH: 3 }. */
  openBySeverity: Record<string, number>;
}

export interface RootAlertList {
  items: RootAlert[];
  counts: RootAlertCounts;
}

export interface AuditLogEntry {
  id: string;
  traceId: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  severity: string;
  success: boolean;
  beforeJson: Record<string, unknown> | null;
  afterJson: Record<string, unknown> | null;
  metadataJson: Record<string, unknown> | null;
  createdAt: string;
  /** Resolved user label for actorUserId */
  actorDisplayName?: string | null;
  /** Resolved label when resource is a user (or other known types later) */
  resourceDisplayName?: string | null;
}

export interface ProjectDeletionReasonEntry {
  id: string;
  /** trashed | restored | permanent (#190). Older activity-only rows are "trashed". */
  kind?: 'trashed' | 'restored' | 'permanent';
  isPreviewBranch?: boolean;
  source?: 'record' | 'activity';
  createdAt: string;
  actorUserId: string | null;
  actorName?: string | null;
  projectId: string;
  projectName: string | null;
  teamId?: string | null;
  teamName?: string | null;
  /** DELETED while in the 24-hour trash; null once the project is permanently removed. */
  projectStatus?: string | null;
  /** null: no reason was chosen. "none": "None of the above" (older rows used "none" for both). */
  reasonCode: string | null;
  reasonLabel: string | null;
  details: string | null;
}

export interface SqlResult {
  rows: Record<string, unknown>[];
  fields: { name: string; dataTypeId: number }[];
  rowCount: number;
  duration: number;
  /** Pagination metadata (only meaningful when `paginated` is true). */
  page?: number;
  limit?: number;
  paginated?: boolean;
  /** True when an unpaged script's rows were cut to the server cap (1000 per result set). */
  capped?: boolean;
  /** Bounded count of total rows; null when not requested or query failed. */
  total?: number | null;
  /** True when total was capped at 10k. */
  totalIsApprox?: boolean;
  /** RAISE NOTICE / WARNING messages the statement produced. */
  notices?: { severity: string; message: string; detail?: string; hint?: string }[];
  /** One entry per statement in a multi-statement script (in execution order). */
  resultSets?: {
    fields?: { name: string; dataTypeId: number }[];
    rows?: Record<string, unknown>[];
    rowCount: number | null;
  }[];
  /** "separate" when the statements ran one by one, continuing past errors (#325). */
  mode?: 'separate';
  /** One entry per statement when `mode` is "separate"; `resultSets` holds the successful ones in order. */
  statements?: {
    index: number;
    statement: string;
    ok: boolean;
    rowCount: number | null;
    error?: string;
    /** Not run: the SQL guard refuses it (GRANT, REVOKE, …); `error` says why (#24). */
    skipped?: boolean;
    line?: number;
    capped?: boolean;
    duration: number;
  }[];
  succeeded?: number;
  failed?: number;
  /** Statements the SQL guard refused, listed in `statements` with `skipped: true` (#24). */
  skipped?: number;
}

export interface ApiError {
  statusCode: number;
  message: string;
  timestamp: string;
}

export interface TableInfo {
  name: string;
  schema: string;
  rowCount: number;
}

export interface ColumnInfo {
  name: string;
  type: string;
  /** The type's own name; `type` reads USER-DEFINED for an enum or domain. */
  udtName?: string;
  /** Generated-always or identity-always: the database computes it and refuses a written value. */
  isGenerated?: boolean;
  /** Identity column (BY DEFAULT or ALWAYS): the database fills it when no value is given. */
  isIdentity?: boolean;
  nullable: boolean;
  defaultValue: string | null;
  isPrimary: boolean;
  /** A single-column unique index or constraint (not the primary key). */
  isUnique?: boolean;
}

export interface ForeignKeyInfo {
  constraintName: string;
  columnName: string;
  foreignTableName: string;
  foreignColumnName: string;
}

export interface TableRows {
  rows: Record<string, unknown>[];
  fields: { name: string; dataTypeId: number }[];
  total: number;
  /** When searching, total is capped at 10k; this flag tells the UI to render "10.000+". */
  totalIsApprox?: boolean;
  page: number;
  limit: number;
  totalPages: number;
}

// ── NoSQL / Collections ────────────────────────────────────

export interface CollectionInfo {
  name: string;
  documentCount: number;
}

export interface DocumentRecord {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface DocumentListResult {
  data: DocumentRecord[];
  total: number;
  limit: number;
  offset: number;
}

// ── Data Engine ──────────────────────────────────────────

export interface EntityDefinitionInfo {
  id: string;
  /** Present when listed with withCounts; null when the count could not be read. */
  documentCount?: number | null;
  logicalName: string;
  displayName: string;
  physicalCollection: string;
  storageStrategy: string;
  schemaVersion: number;
  fields: unknown[];
  rules: unknown[];
  generatedByAI: boolean;
  description?: string;
  icon?: string;
  createdAt: string;
  updatedAt: string;
}

export type EntityVectorConfig =
  | { mode: 'client'; dimensions: number; updatedAt: string }
  | { mode: 'platform'; dimensions: number; sourcePaths: string[]; modelTag: string; updatedAt: string };

export interface EntityVectorReembed {
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  done: number;
  total: number;
  failed: number;
  model: string;
  dimensions: number | null;
  lastError: string | null;
  lastErrorCode?: TextCode;
  startedAt?: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface EntityVectorStatus {
  mode: 'client' | 'platform' | null;
  dimensions: number | null;
  embedded: number;
  total: number;
  maxScan: number | null;
  strategy: string | null;
  modelTag: string | null;
  sourcePaths: string[] | null;
  currentModelTag: string | null;
  mismatch: boolean;
  pending: number | null;
  failed: number | null;
  reembed: EntityVectorReembed | null;
  platformKeyAllowed: boolean | null;
  dailyTokens: { limit: number | null; used: number | null; resetsAt: string | null } | null;
}

export interface EntityVectorSearchResult {
  data: Array<DataEngineDoc & { _distance: number; _score: number }>;
  scanned: number;
  strategy: string;
}

export interface DataEngineDoc {
  _id: string;
  _entity: string;
  _projectId: string;
  _schemaVersion: number;
  _version: number;
  _eventSequence: number;
  _status: string;
  _createdAt: string;
  _updatedAt: string;
  _createdBy: string;
  _deletedAt: string | null;
  [key: string]: unknown;
}

export interface DataEnginePage {
  data: DataEngineDoc[];
  total: number;
  hasMore: boolean;
  nextCursor?: string;
}

export interface DataEngineHealth {
  available: boolean;
  reachable: boolean;
}

// ── Data Query (provider-aware query editor) ──────────────

export interface DataQueryResult {
  rows: Record<string, unknown>[];
  fields: { name: string; dataTypeId: number }[];
  rowCount: number;
  duration: number;
  page: number;
  limit: number;
  paginated: boolean;
  total: number | null;
  totalIsApprox?: boolean;
  target: 'entity' | 'collection';
  entity: string;
  action: 'find' | 'count' | 'aggregate';
}

export interface DataQueryCapabilities {
  engineAvailable: boolean;
  queryModes: ('js' | 'aggregation')[];
  capabilities: {
    transactions: boolean;
    fullTextSearch: boolean;
    vectorSearch: boolean;
    ttl: boolean;
    aggregationPipeline: boolean;
  } | null;
}

export interface SavedDataQueryItem {
  id: string;
  name: string;
  mode: string;
  entity: string | null;
  source: string;
  createdAt: string;
}

export interface RealmUser {
  id: string;
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  enabled: boolean;
  emailVerified?: boolean;
  phoneNumber?: string | null;
  phoneVerified?: boolean;
  /** Created by anonymous sign-in; the email is a placeholder. */
  isAnonymous?: boolean;
  createdTimestamp: number;
}

export interface RealmSession {
  id: string;
  ipAddress: string | null;
  start: number | null;
  lastAccess: number | null;
  clients: string[];
  location?: string | null;
}

export interface RealmSessionFull extends RealmSession {
  userId: string | null;
  username: string | null;
}

export interface RealmUserDetail {
  id: string;
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  enabled: boolean;
  emailVerified?: boolean;
  phoneNumber?: string | null;
  phoneVerified?: boolean;
  createdTimestamp: number;
  providers: string[];
  sessions: RealmSession[];
  sessionCount: number;
  lastSignIn: number | null;
  /** Second factor: enrolled, and whether enrollment is required at the next sign-in. */
  mfa?: { enrolled: boolean; enrollmentRequired: boolean; recoveryCodesLeft: number; verifiedAt: string | null } | null;
}

export interface MfaFactor {
  id: string;
  type: string;
  userLabel: string | null;
  createdDate: number | null;
  /** 'basefyio' — authenticator app enrolled through the SDK; 'keycloak' — set up in the hosted login. */
  source?: 'keycloak' | 'basefyio';
}

export interface MfaUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  factors: MfaFactor[];
}

export interface RealmPolicies {
  bruteForceProtected: boolean;
  permanentLockout: boolean;
  failureFactor: number;
  waitIncrementSeconds: number;
  maxFailureWaitSeconds: number;
  passwordPolicy: string;
  /** Single-use refresh tokens (rotation with reuse refused). Absent on older servers. */
  revokeRefreshToken?: boolean;
  password: {
    minLength: number;
    requireUppercase: boolean;
    requireLowercase: boolean;
    requireDigits: boolean;
    requireSpecial: boolean;
    historyCount: number;
    expiryDays: number;
  };
}

export interface ProjectApiKeys {
  anonKey: string;
  serviceKey: { masked: string; revealable: boolean; lastUsedAt: string | null };
  secretKeys: Array<{ id: string; name: string; hint: string; createdAt: string; lastUsedAt: string | null }>;
  canManage: boolean;
}

export interface RealmInfo {
  name: string;
  enabled: boolean;
  userCount: number;
  clientCount: number;
  registrationAllowed: boolean;
  loginWithEmailAllowed: boolean;
}

export interface ProjectAuthConfig {
  allowSignup: boolean;
  requireEmailVerify: boolean;
  minPasswordLength: number;
  tokenExpirySeconds: number;
  emailProvider: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUser: string | null;
  smtpPass: string | null;
  senderEmail: string | null;
  senderName: string | null;
  resendApiKey: string | null;
  tsmartsendApiKey: string | null;
  sendgridApiKey: string | null;
  sesAccessKey: string | null;
  sesSecretKey: string | null;
  sesRegion: string | null;
  verifyEmailSubject: string | null;
  verifyEmailBody: string | null;
  resetPasswordSubject: string | null;
  resetPasswordBody: string | null;
  welcomeSubject: string | null;
  welcomeBody: string | null;
  inviteUserSubject: string | null;
  inviteUserBody: string | null;
  magicLinkSubject: string | null;
  magicLinkBody: string | null;
  changeEmailSubject: string | null;
  changeEmailBody: string | null;
  reauthSubject: string | null;
  reauthBody: string | null;
  /** App URLs a social sign-in may return the browser to. */
  redirectUrls: string[];
  googleEnabled: boolean;
  googleClientId: string | null;
  googleClientSecret: string | null;
  githubEnabled: boolean;
  githubClientId: string | null;
  githubClientSecret: string | null;
  microsoftEnabled: boolean;
  microsoftClientId: string | null;
  microsoftClientSecret: string | null;
  appleEnabled: boolean;
  appleClientId: string | null;
  appleClientSecret: string | null;
  gitlabEnabled: boolean;
  gitlabClientId: string | null;
  gitlabClientSecret: string | null;
  linkedinEnabled: boolean;
  linkedinClientId: string | null;
  linkedinClientSecret: string | null;
  facebookEnabled: boolean;
  facebookClientId: string | null;
  facebookClientSecret: string | null;
  twitterEnabled: boolean;
  twitterClientId: string | null;
  twitterClientSecret: string | null;
  /** Anonymous sign-in (client.auth.signInAnonymously) is allowed. */
  allowAnonymous?: boolean;
  /** Users flagged "Require MFA enrollment" get no session until they enroll. */
  mfaEnforceEnrollment?: boolean;
  /** Bot protection: a CAPTCHA token is required on sign-up, sign-in, magic link and password reset. */
  captchaEnabled?: boolean;
  captchaProvider?: 'turnstile' | 'hcaptcha' | null;
  /** Public site key the app renders the widget with. */
  captchaSiteKey?: string | null;
  /** The secret is write-only; this only says whether one is stored. */
  captchaSecretKeySet?: boolean;
  /** Passkey (WebAuthn) sign-in on the project's hosted login page. */
  passkeyEnabled?: boolean;
}

/** A role's verify-full strings; null or absent while that path is not live. */
export interface VerifiedRoleUris {
  directUri?: string | null;
  verifiedPoolerUri?: string | null;
}

export interface ConnectionStrings {
  uri: string;
  poolerUri: string;
  host: string;
  port: number;
  database: string;
  user: string;
  /** Always null here: the values come from `api.projects.revealSecrets` (#14). */
  password: string | null;
  poolerHost: string;
  poolerPort: number;
  restUrl: string;
  publicBaseUrl: string;
  keycloakRealm: string;
  keycloakUrl: string;
  anonKey: string;
  /** Always null here; see `password`. */
  serviceKey: string | null;
  canResetDbPassword?: boolean;
  /** The caller may reveal the credentials (owner, admin or the credentials permission). */
  canRevealSecrets?: boolean;
  /** True: the URIs carry `[YOUR-PASSWORD]` and every password is null. */
  secretsMasked?: boolean;
  /**
   * Verified (verify-full) strings on the project's own database host. Null, or absent, until the platform
   * says that path is live for this project: only then are they shown.
   */
  directUri?: string | null;
  verifiedPoolerUri?: string | null;
  databaseTls?: {
    enabled: boolean;
    host: string | null;
    certificateReady: boolean;
    rootCertFile: string;
    direct: { available: boolean; port: number | null };
    verifiedPooler: { available: boolean; port: number | null };
  };
  /** SELECT-only companion role (<user>_readonly); null until the team creates it. */
  readonly?: ({ user: string; password: string | null; uri: string; poolerUri: string } & VerifiedRoleUris) | null;
  /** Extra named login roles created by the project owner. */
  extraRoles?: Array<{
    id: string;
    label: string;
    user: string;
    password: string | null;
    memberOf: string;
    uri: string;
    poolerUri: string;
    createdAt: string;
  } & VerifiedRoleUris>;
  /** Pooler connection cap for this database and where it comes from. */
  pooler?: {
    effective: number | null;
    source: 'project' | 'plan' | 'platform' | 'none';
    planCeiling: number;
  };
}

/** `POST /projects/:id/secrets/reveal`: the credentials in clear (#14). */
export interface ConnectionSecrets {
  password: string | null;
  uri: string;
  poolerUri: string;
  /** Null once an application has used the service key: rotate it or create a secret key. */
  serviceKey: string | null;
  /** The verified strings in clear; null or absent when that path is not live. */
  directUri?: string | null;
  verifiedPoolerUri?: string | null;
  serviceKeyRevealable: boolean;
  readonly: ({ user: string; password: string | null; uri: string; poolerUri: string } & VerifiedRoleUris) | null;
  extraRoles: Array<{ id: string; user: string; password: string | null; uri: string; poolerUri: string } & VerifiedRoleUris>;
}

export interface StorageBucket {
  id: string;
  name: string;
  public: boolean;
  createdAt: string;
  objectCount: number;
  totalSize: number;
  /** Largest accepted upload in bytes; null = no bucket limit. */
  fileSizeLimit?: number | null;
  /** Accepted media types (`image/*` wildcards); null = any type. */
  allowedMimeTypes?: string[] | null;
}

export interface StorageBucketLimits {
  fileSizeLimit: number | null;
  allowedMimeTypes: string[] | null;
}

export interface StorageObject {
  name: string;
  prefix?: string;
  size: number;
  lastModified: string;
  etag?: string;
}

/** How API-key callers may reach a bucket or a key prefix; team members and the service key are never restricted. */
export type StoragePolicyMode = 'public-read' | 'authenticated-read' | 'owner-write' | 'owner-only';

export interface StoragePolicy {
  id: string;
  projectId: string;
  bucket: string;
  /** '' = the whole bucket */
  pathPrefix: string;
  mode: StoragePolicyMode;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UploadProgress {
  uploaded: number;
  total: number;
  percent: number;
}

export interface SupabaseImportRequest {
  supabaseUrl: string;
  serviceRoleKey: string;
  /** Rare fallback: direct Postgres copy if PostgREST still cannot read a table */
  databasePassword?: string;
  name: string;
  teamId: string;
  /** When set, import runs into this existing basefyio project (same DB/realm). */
  existingProjectId?: string;
  /**
   * 'sync' compares the project against the source and fetches only what it has
   * gained — minutes rather than hours once the first import is done. Requires
   * existingProjectId.
   */
  mode?: 'full' | 'sync';
  /**
   * Sync only: add the source's primary key to tables imported without one
   * before comparing them. Off by default; each repaired table is locked
   * briefly while its index builds.
   */
  repairKeys?: boolean;
  /** Picked source tables as "schema.table"; absent means every table. */
  tables?: string[];
  /**
   * Copy the source's non-unique indexes; absent means true. Primary keys and
   * unique constraints are always copied. Only the schema copy (with the
   * database password) reads it.
   */
  includeIndexes?: boolean;
  /** Copy the source's foreign keys (referential integrity); absent means true. */
  includeForeignKeys?: boolean;
}

/** Add the source's primary keys to imported tables that arrived without one. */
export interface RepairImportKeysRequest {
  supabaseUrl: string;
  serviceRoleKey: string;
  databasePassword?: string;
  /** Report what would be done without running any DDL. */
  dryRun?: boolean;
  /** Only these tables; defaults to every table without a key. */
  tables?: string[];
}

export type PrimaryKeyRepairStatus =
  | 'present'
  | 'added'
  | 'would_add'
  | 'no_source_key'
  | 'column_missing'
  | 'not_unique'
  | 'failed'
  | 'pending';

export interface PrimaryKeyRepairResult {
  table: string;
  columns: string[];
  status: PrimaryKeyRepairStatus;
  duplicateGroups?: number;
  nullRows?: number;
  sql?: string;
  error?: string;
  errorCode?: TextCode;
}

export interface PrimaryKeyRepairSummary {
  dryRun: boolean;
  examined: number;
  added: number;
  wouldAdd: number;
  skipped: number;
  failed: number;
  pending: number;
  results: PrimaryKeyRepairResult[];
}

export interface SupabaseImportJobResponse {
  jobId: string;
  project: {
    id: string;
    name: string;
    slug: string;
  };
  /** True when import targeted an existing project (re-import). */
  reimport?: boolean;
}

export interface ProjectExportRequest {
  includeDatabase?: boolean;
  includeAuth?: boolean;
  includeStorage?: boolean;
  includeConfig?: boolean;
}

export interface ProjectExportJobResponse {
  jobId: string;
}

export interface ProjectArchiveImportResponse {
  project: {
    id: string;
    name: string;
    slug: string;
  };
  importedName: string;
  appliedName: string;
  warnings: string[];
  textCodes?: TextCodes;
  /** Overwrite only: the Cloud Backups key of the copy saved before the restore (#299). */
  rollbackCopy?: string | null;
}

export interface CloudBackupItem {
  objectKey: string;
  filename: string;
  size: number;
  /** When the storage server received the file; copying a bucket resets it. */
  lastModified: string;
  /** When the backup itself was made. Absent from an older API. */
  takenAt?: string;
  /** auto = scheduled daily backup (14-day retention); manual = user export (24h). */
  kind?: 'manual' | 'auto';
  /** Stored encrypted at rest (BACKUP_ENCRYPT_LOCAL); restore decrypts transparently. */
  encrypted?: boolean;
}

export type BackupVerificationStatus = 'RUNNING' | 'PASSED' | 'FAILED' | 'SKIPPED';

/** One restore drill: the newest nightly archive rebuilt into a throwaway database and compared. */
export interface BackupVerification {
  id: string;
  projectId: string;
  trigger: 'scheduled' | 'manual' | string;
  status: BackupVerificationStatus;
  backupObjectKey: string | null;
  backupTakenAt: string | null;
  archiveBytes: number | null;
  tablesExpected: number | null;
  tablesRestored: number | null;
  rowsMismatched: number | null;
  psqlErrorCount: number | null;
  /** False for archives that predate dump-time counts: only table presence was checked. */
  countsCompared: boolean;
  details: {
    missingTables?: string[];
    mismatches?: { schema: string; table: string; expected: number; actual: number | null }[];
    compared?: number;
    psqlErrors?: string[];
  } | null;
  error: string | null;
  errorCode?: TextCode | null;
  /** No restore-drill role is set up on the server, so nothing was checked (shown as "Not configured"). */
  notConfigured?: boolean;
  requestedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
}

/** `GET /projects/:id/backups/health` */
export interface BackupHealth {
  offsite: {
    enabled: boolean;
    encrypted: boolean;
    misconfigured: boolean;
    reason: string | null;
    reasonCode?: TextCode | null;
    endpoint: string | null;
    bucket: string | null;
    /** Keyed by the local object key of a backup. */
    copies: Record<string, { status: 'UPLOADED' | 'FAILED'; createdAt: string; encrypted: boolean; error: string | null }>;
  };
  localEncryption: boolean;
  verification: { enabled: boolean; running: boolean; latest: BackupVerification | null };
  verifications: BackupVerification[];
}

/** The branch facet of a project created as a preview branch of another. */
export interface PreviewBranch {
  parentProjectId: string;
  parentName: string | null;
  parentSlug: string | null;
  branchName: string;
  dataMode: 'schema' | 'full' | null;
  syncStatus: 'pending' | 'ready' | 'partial' | 'failed' | null;
  syncError: string | null;
  syncErrorCode?: TextCode;
}

export interface PreviewBranchListItem {
  id: string;
  name: string;
  slug: string;
  status: string;
  branchName: string;
  dataMode: 'schema' | 'full' | null;
  syncStatus: 'pending' | 'ready' | 'partial' | 'failed' | null;
  syncError: string | null;
  syncErrorCode?: TextCode;
  createdAt: string;
  createdBy: string | null;
  /** Setup of the branch's database and realm (#297): steps while PROVISIONING, the reason when FAILED. Absent on older API. */
  setup?: ProjectProvisioning;
}

export interface PreviewBranchCreateResponse {
  project: { id: string; name: string; slug: string; status: string; teamId: string; createdAt: string };
  previewBranch: PreviewBranch | null;
}

/** What range of timestamps a project database can be recovered to. */
export interface PitrRecoveryWindow {
  /** Oldest reachable timestamp; null until the first base backup is taken. */
  earliest: string | null;
  /** Newest reachable timestamp — how current the shipped change log is. */
  latest: string | null;
  /**
   * Oldest instant that can be reconstructed exactly. Earlier than this only
   * whole snapshots exist, so a restore lands on the nearest one. Null until the
   * first physical base backup is taken.
   */
  continuousFrom: string | null;
  baseBackupCount: number;
  walSegmentCount: number;
  retentionDays: number;
  /**
   * `docker`: self-hosted compose driver. `cluster`: the platform's continuous
   * backup archive (every instant in the window is exact). `unavailable`:
   * exact recovery is switched off on this platform. Absent on older APIs.
   */
  mode?: 'docker' | 'cluster' | 'unavailable';
  exactRecovery?: boolean;
  /** Cluster mode: whether the change log archive is current (null when unknown). */
  archivingHealthy?: boolean | null;
}

/** A point-in-time restore running in the background. */
export interface PitrRestoreJob {
  jobId: string;
  projectId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  /** waiting | preparing | downloading | replaying | extracting | restoring | done */
  phase: string;
  /** Progress while running; the outcome (or the reason it failed) afterwards. */
  message: string | null;
  messageCode?: TextCode;
  targetTime: string;
  /** 'wal-replay' (exact) or 'snapshot' (nearest nightly dump), once known. */
  method: string | null;
  exact: boolean | null;
  restoredTo: string | null;
  /** 1 = next to start; null unless queued. */
  queuePosition: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** How the source's row count was obtained during an import. */
export type SourceCountMethod = 'direct' | 'rest' | 'rest-planned' | 'unavailable';

export type PrimaryKeyState = 'present' | 'added' | 'missing' | 'unknown';

/** One imported table reconciled against the source. */
export interface TableReconciliation {
  table: string;
  /** Rows the source reports; null when it could not be counted. */
  sourceRows: number | null;
  /** Rows the run believes it wrote (full import) or added (sync). */
  importedRows: number;
  /** Rows the destination holds after the run. */
  destinationRows: number | null;
  /** Source and destination disagree (never set from an estimated count). */
  rowCountMismatch: boolean;
  sourceCountMethod: SourceCountMethod;
  primaryKey: PrimaryKeyState;
  strategy?: string;
  note?: string;
}

/**
 * What an English line of the API says in machine-readable form: the dashboard shows the text of `code` from
 * messages/<locale>/serverTexts.json (lib/i18n/server-texts.ts).
 */
export interface TextCode {
  code: string;
  params?: Record<string, string | number>;
  /** The params that are such a line themselves. */
  nested?: Record<string, TextCode>;
}

/** The codes of the lines of a report, by line. A line without one, and an older server, show the line. */
export type TextCodes = Record<string, TextCode>;

export interface ImportProgressData {
  database: { tables: number; rows: number; failedTables: string[] };
  auth: {
    users: number;
    skipped: number;
    emailsSent: number;
    /** Users whose existing password carried over (checked on their first sign-in). */
    passwords?: number;
  };
  storage: {
    buckets: number;
    objects: number;
    /** Objects the source listing reported, for comparison against `objects`. */
    expectedObjects?: number;
  };
  warnings: string[];
  /**
   * Counts read back from the destination after the import, as opposed to what
   * the importer reported sending. `emptyTables` is the signal that matters:
   * tables that arrived without rows usually mean RLS blocked the read because
   * no source database password was supplied.
   */
  verification?: {
    tablesInTarget: number;
    rowsInTarget: number;
    emptyTables: string[];
    matchesReported: boolean;
    checkedAt: string;
    objectsInTarget?: number;
    bucketsInTarget?: number;
  };
  /** One line per table: source count, rows sent, rows here, key state. */
  tables?: TableReconciliation[];
  /** What the source holds that the run did not bring (document sources; absent on older reports). */
  notMigrated?: NotMigratedEntry[];
  /** Codes of the lines above (warnings, table notes, reasons). */
  textCodes?: TextCodes;
}

/** Something a migration did not bring, by kind ('document', 'field', 'security rules', ...). */
export interface NotMigratedEntry {
  kind: string;
  /** The collection or table it concerns. */
  name?: string;
  count: number;
  reason: string;
  /** A few source ids (document paths), so they can be found. */
  ids?: string[];
  /** A machine-readable reason (Firestore discovery gaps); sent back with the approved proposal. */
  code?: string;
}

function normalizeNotMigrated(raw: unknown): NotMigratedEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const rows = raw.filter(
    (e): e is NotMigratedEntry =>
      !!e && typeof e === 'object' && typeof (e as NotMigratedEntry).kind === 'string' && typeof (e as NotMigratedEntry).reason === 'string',
  );
  return rows.length ? rows : undefined;
}

function normalizeReconciliation(raw: unknown): TableReconciliation[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const rows = raw.filter(
    (t): t is TableReconciliation =>
      !!t && typeof t === 'object' && typeof (t as TableReconciliation).table === 'string',
  );
  return rows.length ? rows : undefined;
}

/** Ensures SSE/job payloads always yield full lists for the result UI. */
export function normalizeImportProgressData(
  raw: Partial<ImportProgressData> | null | undefined,
): ImportProgressData {
  return {
    database: {
      tables: raw?.database?.tables ?? 0,
      rows: raw?.database?.rows ?? 0,
      failedTables: Array.isArray(raw?.database?.failedTables)
        ? raw.database.failedTables
        : [],
    },
    auth: {
      users: raw?.auth?.users ?? 0,
      skipped: raw?.auth?.skipped ?? 0,
      emailsSent: raw?.auth?.emailsSent ?? 0,
      passwords: typeof raw?.auth?.passwords === 'number' ? raw.auth.passwords : undefined,
    },
    storage: {
      buckets: raw?.storage?.buckets ?? 0,
      objects: raw?.storage?.objects ?? 0,
      expectedObjects: raw?.storage?.expectedObjects,
    },
    warnings: Array.isArray(raw?.warnings) ? raw.warnings : [],
    // Carried through rather than rebuilt: this is the only field that reports
    // what the destination actually holds, and dropping it here would leave the
    // result screen showing the importer's own optimistic tallies.
    verification: raw?.verification,
    tables: normalizeReconciliation(raw?.tables),
    ...(normalizeNotMigrated(raw?.notMigrated) ? { notMigrated: normalizeNotMigrated(raw?.notMigrated) } : {}),
    ...(raw?.textCodes && typeof raw.textCodes === 'object' ? { textCodes: raw.textCodes } : {}),
  };
}

/** A sync run's own report, kept beside the full-import snapshot. */
export type ProjectSupabaseSyncLog = ImportProgressData & {
  completedAt?: string;
};

export type ProjectSupabaseImportLog = ImportProgressData & {
  completedAt?: string;
  /** The most recent sync; its totals mean "rows added", not "rows here". */
  lastSync?: ProjectSupabaseSyncLog;
};

export function parseProjectSupabaseImportLog(
  raw: unknown,
): ProjectSupabaseImportLog | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const base = normalizeImportProgressData(o as Partial<ImportProgressData>);
  const completedAt =
    typeof o.completedAt === 'string' ? o.completedAt : undefined;
  const syncRaw = o.lastSync;
  const lastSync =
    syncRaw && typeof syncRaw === 'object'
      ? {
          ...normalizeImportProgressData(syncRaw as Partial<ImportProgressData>),
          completedAt:
            typeof (syncRaw as Record<string, unknown>).completedAt === 'string'
              ? ((syncRaw as Record<string, unknown>).completedAt as string)
              : undefined,
        }
      : undefined;
  return { ...base, completedAt, ...(lastSync ? { lastSync } : {}) };
}

export interface ImportJobProgressEvent {
  step: 'database' | 'auth' | 'storage' | 'verify' | 'completed' | 'failed';
  detail: string;
  detailCode?: TextCode;
  percent: number;
  progress?: ImportProgressData;
  error?: string;
  /** Active fetch strategy label (e.g. "PostgREST", "Direct SQL", "HTTP REST", "CSV") */
  strategy?: string;
}

export interface ExportJobResult {
  bucket: string;
  objectKey: string;
  filename: string;
  size: number;
  /** What the Storage part of the archive holds; absent when Storage was not exported. */
  storage?: { buckets: number; objects: number; bytes: number; skipped?: string; missing?: number };
}

export interface ExportJobProgressEvent {
  step:
    | 'database'
    | 'auth'
    | 'storage'
    | 'metadata'
    | 'packaging'
    | 'completed'
    | 'failed';
  detail: string;
  detailCode?: TextCode;
  percent: number;
  error?: string;
}

/** One source table as the migration screen lists it (validate answer). */
export interface SourceTableInfo {
  schema: string;
  name: string;
  /** Estimated rows; null when unknown (API listing, or never analysed). */
  rows: number | null;
  /** Indexes, the primary key's included; null when unknown (API listing). */
  indexes: number | null;
  primaryKey: boolean | null;
  uniques: number | null;
  /** Referenced tables as "schema.table", one per foreign key. */
  references: string[];
  /** Estimated size in bytes, when the source says (direct listings); absent or null otherwise. */
  bytes?: number | null;
}

export interface SupabaseValidateResult {
  valid: boolean;
  projectName: string;
  tableCount: number;
  /** Absent from servers that predate the table pick. */
  tables?: SourceTableInfo[];
  /** 'direct' when listed from the source catalogue (database password), 'api' otherwise. */
  catalog?: 'direct' | 'api';
  /** Why the database password did not open a direct connection. */
  directError?: string;
}
/* ─────────────────── Firestore migration ─────────────────── */

/** Which optional migration sources the server offers; a source that is off is not shown at all. */
export interface MigrationSourcesAvailability {
  firestore: boolean;
  /** Absent from servers that predate the PostgreSQL source. */
  postgres?: boolean;
  /** Present (true) only while the MongoDB source is on. */
  mongodb?: boolean;
  /** Present (true) only while the MySQL source is on. */
  mysql?: boolean;
  /** Present (true) only while the Couchbase source is on. */
  couchbase?: boolean;
  /** Present (true) only while the SQL Server source is on. */
  mssql?: boolean;
  /** Present (true) only while the PocketBase source is on. */
  pocketbase?: boolean;
  /** Present (true) only while the Appwrite source is on. */
  appwrite?: boolean;
}

/** One Firestore collection path pattern ("users", "users/{}/posts") as validate lists it. */
export interface FirestoreCollectionInfo {
  unit: string;
  kind: 'collection' | 'subcollection';
  parent?: string;
  estimatedRows: number | null;
  estimatedBytes: number | null;
}

export type ProposedFieldType =
  | 'string' | 'number' | 'integer' | 'boolean' | 'timestamp' | 'binary'
  | 'reference' | 'geopoint' | 'object' | 'array' | 'null' | 'mixed';

export interface ProposedField {
  path: string;
  types: ProposedFieldType[];
  presence: number;
  references?: string;
}

export interface ProposedUnitMapping {
  source: string;
  as: 'collection' | 'table' | 'child-table';
  target: string;
  parent?: { unit: string; path: string };
  fields: ProposedField[];
  skip?: boolean;
}

/** The mapping a document migration proposes; the user approves it before Start. */
export interface MigrationProposal {
  version: 1;
  source: string;
  target: 'RELATIONAL' | 'NOSQL';
  sampled: Record<string, number>;
  units: ProposedUnitMapping[];
  notMigrated: NotMigratedEntry[];
  estimate: { bytes: number | null; rows: number | null; seconds: number | null };
  createdAt: string;
  notes?: string[];
}

export interface FirestoreValidateResult {
  valid: boolean;
  sourceProjectId: string;
  projectName: string;
  collections: FirestoreCollectionInfo[];
  proposal: MigrationProposal;
}

/* ─────────────────── Migration: databases on a source server ─────────────────── */

/** One database a source server lists (Appwrite: `name` is the database ID, `label` its display name). */
export interface ListedDatabase {
  name: string;
  /** Bytes, when the server reports a size. */
  sizeBytes: number | null;
  label?: string;
}

/**
 * The answer of a validate sent without a database (PostgreSQL, MySQL, SQL Server, MongoDB; Couchbase without a
 * bucket): the server was reached and lists the databases this login can see. Nothing of a database was read; the
 * person picks one and validates again with it. Each start copies one database (a run over several starts each in turn).
 */
export interface DatabaseListResult {
  valid: true;
  chooseDatabase: true;
  host: string;
  user?: string;
  version?: string;
  databases: ListedDatabase[];
  /** The cap the list was cut at (200). */
  databaseLimit: number;
  /** The server holds more databases than the list shows. */
  moreDatabases: boolean;
  warnings: string[];
  textCodes?: TextCodes;
  tls: { verified: boolean };
}

/* ─────────────────── PostgreSQL migration ─────────────────── */

/** How the source server is reached: a connection string, or the separate fields (never both). */
export interface PostgresConnectionInput {
  /** postgres:// or postgresql:// URL; mutually exclusive with the fields below. */
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** Explicit opt-in: encrypted, but the server's certificate is not verified (self-signed servers). */
  trustCertificate?: boolean;
  /** PEM of the server's CA, up to 16 KB. */
  caCertificate?: string;
}

export interface PostgresValidateRequest extends PostgresConnectionInput {
  teamId: string;
}

export interface PostgresValidateResult {
  valid: true;
  host: string;
  database: string;
  user: string;
  /** For example "PostgreSQL 16.4". */
  version: string;
  /** The whole source database. */
  sizeBytes: number | null;
  /** The team's limit; null when there is none. */
  maxSourceBytes: number | null;
  /** The whole database is above the limit (fewer tables may still fit; the start checks the picked ones). */
  tooLarge: boolean;
  tableCount: number;
  estimatedRows: number | null;
  /** The public schema's tables, in the shape the Supabase validate returns. */
  tables: Array<SourceTableInfo & { bytes?: number | null }>;
  /** Known before the copy: roles, other schemas, unavailable extensions, large objects, ... */
  notMigrated: NotMigratedEntry[];
  canWrite: boolean;
  /** Present when the account can write to the source: shown as a warning, it does not block Start. */
  writeWarning?: string;
  warnings: string[];
  textCodes?: TextCodes;
  tls: { verified: boolean };
}

export interface PostgresImportRequest extends PostgresConnectionInput {
  teamId: string;
  name: string;
  /** "public.name" keys; absent copies every listed table. */
  tables?: string[];
  includeIndexes?: boolean;
  includeForeignKeys?: boolean;
}

/* ─────────────────── MySQL migration ─────────────────── */

/**
 * A MySQL (or MariaDB, PlanetScale, ...) connection: a mysql:// or mariadb:// string, or the separate fields (never
 * both). The database is required. The shape is the PostgreSQL one; the server's rules differ (see the API reference).
 */
export type MysqlConnectionInput = PostgresConnectionInput;

/** The answer of POST /projects/migrate/mysql/validate: the PostgreSQL shape; `version` is e.g. "MySQL 8.0.36". */
export type MysqlValidateResult = PostgresValidateResult;

export type MysqlImportRequest = PostgresImportRequest;

/* ─────────────────── SQL Server migration ─────────────────── */

/**
 * A SQL Server (or Azure SQL Database) connection: an mssql:// / sqlserver:// URL, a JDBC string or an ADO.NET
 * string (Server=...;Database=...), or the separate fields (never both). The database is required.
 */
export type MssqlConnectionInput = PostgresConnectionInput;

/**
 * The answer of POST /projects/migrate/mssql/validate: the PostgreSQL shape; `version` is e.g. "SQL Server 2022
 * (16.0.4135)". Every table lands in `public`; `source` is where a table comes from ("sales.customers").
 */
export type MssqlValidateResult = Omit<PostgresValidateResult, 'tables'> & {
  tables: Array<PostgresValidateResult['tables'][number] & { source?: string }>;
};

export type MssqlImportRequest = PostgresImportRequest;

/* ─────────────────── PocketBase migration ─────────────────── */

/**
 * A PocketBase server: its https:// URL and a superuser email and password, or an API token (never both). The server
 * checks the URL and only reads.
 */
export interface PocketbaseConnectionInput {
  url: string;
  email?: string;
  password?: string;
  token?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

/**
 * The answer of POST /projects/migrate/pocketbase/validate: the SQL Server shape. `tables` are the base and auth
 * collections that will be copied (one table each in `public`); `version` is "PocketBase 0.23 or newer" or "PocketBase
 * (before 0.23)"; `sizeBytes` is an estimate from a sample of records.
 */
export type PocketbaseValidateResult = MssqlValidateResult;

export interface PocketbaseImportRequest extends PocketbaseConnectionInput {
  teamId: string;
  name: string;
  /** "public.name" keys; absent copies every listed collection. */
  tables?: string[];
  includeIndexes?: boolean;
  includeForeignKeys?: boolean;
}

/* ─────────────────── Appwrite migration ─────────────────── */

/** An Appwrite project: the https endpoint, the project ID, an API key with read scopes, and optionally one database. */
export interface AppwriteConnectionInput {
  endpoint: string;
  projectId: string;
  apiKey: string;
  databaseId?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

/**
 * The answer of POST /projects/migrate/appwrite/validate: the SQL Server shape. `tables` are the collections (one
 * table each in `public`); `user` is the project ID; `version` is e.g. "Appwrite 1.6.1"; `sizeBytes` is an estimate
 * from a sample of documents.
 */
export type AppwriteValidateResult = MssqlValidateResult & {
  /** Sent without a database ID (every database is copied): the project's databases, to pick one instead. */
  databases?: ListedDatabase[];
  moreDatabases?: boolean;
};

export interface AppwriteImportRequest extends AppwriteConnectionInput {
  teamId: string;
  name: string;
  /** "public.name" keys; absent copies every listed collection. */
  tables?: string[];
  includeIndexes?: boolean;
  includeForeignKeys?: boolean;
}

export interface FirestoreImportRequest {
  serviceAccount: string;
  teamId: string;
  name: string;
  existingProjectId?: string;
  proposal: MigrationProposal;
}

/* ─────────────────── MongoDB migration ─────────────────── */

/** How the source is reached: the connection string (it holds the password) and the database to copy. */
export interface MongoConnectionInput {
  /** mongodb:// or mongodb+srv:// */
  connectionString: string;
  /** Default: the database in the string's path. */
  database?: string;
  /** Explicit opt-in: encrypted, but the server's certificate is not verified (self-signed servers). */
  trustCertificate?: boolean;
  /** PEM of the server's CA, up to 16 KB. */
  caCertificate?: string;
}

export interface MongoValidateResult {
  valid: true;
  /** The hosts, or the cluster name with " (SRV)". */
  host: string;
  database: string;
  user: string;
  /** "host:port" of the member read from. */
  member: string;
  kind: 'replica set member' | 'sharded cluster router' | 'standalone server';
  /** For example "MongoDB 7.0.14". */
  version: string;
  sizeBytes: number | null;
  maxSourceBytes: number | null;
  tooLarge: boolean;
  collectionCount: number;
  estimatedDocuments: number | null;
  /** The collections in the shape the other document source lists them (kind is always "collection"). */
  collections: FirestoreCollectionInfo[];
  proposal: MigrationProposal;
  canWrite: boolean;
  writeWarning?: string;
  warnings: string[];
  textCodes?: TextCodes;
  tls: { verified: boolean };
}

export interface MongoImportRequest extends MongoConnectionInput {
  teamId: string;
  name: string;
  proposal: MigrationProposal;
}

/* ─────────────────── Couchbase migration ─────────────────── */

/** How the source is reached: a couchbases:// string OR a host and port, the bucket, and the login (the password is a secret). */
export interface CouchbaseConnectionInput {
  /** couchbases://host1,host2 (hosts only). */
  connectionString?: string;
  host?: string;
  /** The Query service's TLS port; default 18093. */
  port?: number;
  /** Absent: the validate lists the buckets to pick one. */
  bucket?: string;
  username: string;
  password: string;
  /** Explicit opt-in: encrypted, but the cluster's certificate is not verified (self-signed clusters). */
  trustCertificate?: boolean;
  /** PEM of the cluster's CA, up to 16 KB. */
  caCertificate?: string;
}

export interface CouchbaseValidateResult {
  valid: true;
  /** "host1, host2:18093". */
  host: string;
  bucket: string;
  user: string;
  /** For example "Couchbase Server 7.6.2". */
  version: string;
  sizeBytes: number | null;
  maxSourceBytes: number | null;
  tooLarge: boolean;
  collectionCount: number;
  estimatedDocuments: number | null;
  /** "scope.collection" units, in the shape the other document sources list them. */
  collections: FirestoreCollectionInfo[];
  proposal: MigrationProposal;
  canWrite: boolean;
  writeWarning?: string;
  warnings: string[];
  textCodes?: TextCodes;
  tls: { verified: boolean };
}

export interface CouchbaseImportRequest extends CouchbaseConnectionInput {
  teamId: string;
  name: string;
  proposal: MigrationProposal;
}

/* ─────────────────── Data Import wizard types ─────────────────── */

export type DataImportColumnType =
  | 'boolean'
  | 'integer'
  | 'bigint'
  | 'numeric'
  | 'uuid'
  | 'date'
  | 'timestamptz'
  | 'jsonb'
  | 'text';

/** Character sets the importer reads; 'auto' detects (Windows-1254 when not UTF-8). */
export type DataImportEncoding =
  | 'utf-8'
  | 'utf-16le'
  | 'utf-16be'
  | 'windows-1254'
  | 'windows-1252'
  | 'iso-8859-9';

/** How text values are read: decimal separator, day/month order, empty cells and spaces. */
export interface DataImportValueFormat {
  decimalSeparator?: '.' | ',';
  dateOrder?: 'DMY' | 'MDY';
  /** Text columns: an empty cell becomes NULL (true, default) or an empty string. */
  emptyAsNull?: boolean;
  /** Text columns: strip surrounding spaces (true, default) or keep them. */
  trimText?: boolean;
  /** Text columns: remove the apostrophe a basefyio CSV export puts before =, +, -, @ cells (true, default). */
  stripFormulaGuard?: boolean;
}

export interface DataImportInferredColumn {
  name: string;
  originalName: string;
  type: DataImportColumnType;
  nullable: boolean;
  sampleValues: string[];
}

export interface DataImportInspectResult {
  sourceKey: string;
  filename: string;
  format: 'csv' | 'xlsx' | 'json';
  totalRowsApprox: number;
  /** True when every row was parsed, so totalRowsApprox is exact. */
  totalRowsExact?: boolean;
  /** Character set the text was read with (CSV/JSON only). */
  encoding?: DataImportEncoding;
  /** True when that character set was detected rather than chosen. */
  encodingDetected?: boolean;
  /** Decimal separator and date order detected from the sample. */
  detectedFormat?: { decimalSeparator: '.' | ','; dateOrder: 'DMY' | 'MDY' };
  /** Plain-language notes: encoding guesses, files without data rows, … */
  warnings?: string[];
  textCodes?: TextCodes;
  headers: string[];
  inferredColumns: DataImportInferredColumn[];
  sampleRows: unknown[][];
  existingTables: Array<{ schema: string; name: string }>;
  /** Echo of the firstRowIsHeader flag the inspect used. UI surfaces it as a
   *  checkbox; toggling re-runs inspect. */
  firstRowIsHeader: boolean;
}

export interface DataImportColumnMapping {
  source: string;
  target: string;
  type: DataImportColumnType;
  nullable?: boolean;
}

export interface DataImportPlan {
  sourceKey: string;
  /** Extra staged source keys when the user uploaded multiple files in one
   *  wizard session. All files share the schema from `sourceKey`. */
  additionalSourceKeys?: string[];
  filename: string;
  format: 'csv' | 'xlsx' | 'json';
  firstRowIsHeader?: boolean;
  encoding?: DataImportEncoding | 'auto';
  valueFormat?: DataImportValueFormat;
  targetMode: 'existing' | 'new';
  tableName: string;
  schemaName?: string;
  conflictMode: 'skip' | 'update' | 'fail';
  conflictColumns?: string[];
  columns: DataImportColumnMapping[];
}

export interface DataImportProgress {
  step: 'parse' | 'insert' | 'done';
  detail: string;
  detailCode?: TextCode;
  rowsRead?: number;
  rowsInserted?: number;
  rowsUpdated?: number;
  rowsSkipped?: number;
  rowsBad?: number;
  percent?: number;
}

export interface DataImportResult {
  rowsRead: number;
  rowsInserted: number;
  /** Existing rows replaced in update mode. */
  rowsUpdated?: number;
  rowsSkippedConflict: number;
  rowsBad: number;
  errorKey?: string;
  durationMs: number;
  /** The first failed rows (file index, data-row number, reason). */
  badRowsSample?: Array<{ file: number; row: number; reason: string }>;
  warnings?: string[];
  textCodes?: TextCodes;
}

export interface DataImportJobStatus {
  id: string;
  state: string;
  progress: DataImportProgress | Record<string, unknown> | number | null;
  result?: DataImportResult;
  failedReason?: string;
  failedCode?: TextCode;
}


// ── Flows (project automation) ───────────────────────────────────────────────
export type FlowTriggerType = 'manual' | 'webhook' | 'schedule';
export type FlowActionType = 'log' | 'http.request' | 'sql.read';

export interface FlowTrigger {
  type: FlowTriggerType;
  webhookPath?: string;
  cron?: string;
}

export interface FlowAction {
  type: FlowActionType;
  message?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
  /** http.request: longest the whole call may take, 1000 to 30000 ms (#165). */
  timeoutMs?: number;
  /** sql.read: one read statement on the project's database (#165). */
  query?: string;
  continueOnError?: boolean;
}

export interface FlowInput {
  name: string;
  trigger: FlowTrigger;
  actions: FlowAction[];
  enabled?: boolean;
}

export interface Flow {
  id: string;
  projectId: string;
  name: string;
  enabled: boolean;
  trigger: FlowTrigger;
  actions: FlowAction[];
  createdAt: string;
  updatedAt: string;
}

export interface FlowRun {
  id: string;
  flowId: string;
  projectId: string;
  status: 'queued' | 'running' | 'success' | 'failed';
  input?: unknown;
  result?: unknown;
  error?: string | null;
  errorCode?: TextCode;
  startedAt?: string | null;
  finishedAt?: string | null;
  createdAt: string;
}

// ── Blueprint (Excel → App) ──────────────────────────────────────────────────
export interface BlueprintSheet {
  name: string;
  headers: string[];
  rows: unknown[][];
  /** Data rows the source file holds, when `rows` was cut to the import limit (#628). */
  totalRows?: number;
}

export interface AnalyzeBlueprintInput {
  teamId: string;
  name?: string;
  projectId?: string;
  sheets: BlueprintSheet[];
  excludeSheets?: string[];
}

export interface InferredColumn {
  name: string;
  originalName: string;
  type: string;
  nullable: boolean;
  sampleValues: string[];
}

export interface DataModelTable {
  name: string;
  label: string;
  columns: InferredColumn[];
  /** The column chosen as primary key; absent: a generated `id`. */
  primaryKey?: string;
}

export interface DataModel {
  tables: DataModelTable[];
  relations?: Array<{ fromTable: string; fromColumn: string; toTable: string; toColumn: string }>;
  warnings?: string[];
}

export interface AppRole {
  name: string;
  permissions: Record<string, string[]>;
}

export interface ApplicationModel {
  name: string;
  roles: AppRole[];
  navigation: Array<{ label: string; table: string }>;
  tables: string[];
}

export type BlueprintStatus = 'DRAFT' | 'APPROVED' | 'GENERATING' | 'GENERATED' | 'FAILED';

export interface BlueprintSummary {
  id: string;
  name: string;
  status: BlueprintStatus;
  domain: string | null;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApplicationVersion {
  id: string;
  version: number;
  changeSummary: string | null;
  createdAt: string;
}

export interface BlueprintDetail extends BlueprintSummary {
  /** Codes of the warnings of the data model, by the English line. */
  textCodes?: TextCodes;
  teamId: string;
  dataModel: DataModel;
  businessModel: { domain: string; actors: string[]; objects: string[]; kpis: string[] } | null;
  applicationModel: ApplicationModel | null;
  /** The shape of the tables as last created or migrated; set once tables exist. */
  generatedDataModel?: DataModel | null;
  versions?: ApplicationVersion[];
}

export interface BlueprintGenerateResult {
  status: string;
  projectId: string;
  created: number;
  skipped: number;
  tables: Array<{ table: string; created: boolean; reason?: string }>;
  /** Rows imported per created table. */
  rows: Record<string, number>;
  /** The model has changes the existing tables do not have yet: plan a migration. */
  pendingChanges: boolean;
  notes: string[];
  /** Codes of the notes, by the English line. */
  textCodes?: TextCodes;
}

// ── Schema migrations ────────────────────────────────────────────────────────
export type MigrationChangeKind =
  | 'create_table'
  | 'drop_table'
  | 'add_column'
  | 'drop_column'
  | 'alter_column_type'
  | 'change_primary_key'
  | 'add_foreign_key'
  | 'drop_foreign_key';

export type MigrationSafety = 'safe' | 'review' | 'destructive';

export interface MigrationChange {
  kind: MigrationChangeKind;
  table: string;
  column?: string;
  detail: string;
  detailCode?: TextCode;
  safety: MigrationSafety;
}

export interface MigrationPlan {
  changes: MigrationChange[];
  statements: string[];
  newTables: unknown[];
  hasDestructive: boolean;
}

export interface MigrationRun {
  id: string;
  blueprintId: string;
  projectId: string;
  status: 'PENDING' | 'APPLIED' | 'FAILED';
  plan: MigrationPlan;
  appliedCount: number;
  error?: string | null;
  createdAt: string;
  appliedAt?: string | null;
}

// ── Distribution analytics (GitHub repo + npm downloads) ─────────────────────
export interface GithubTrafficSeries {
  count?: number;
  uniques?: number;
  daily?: Array<{ day: string; count: number; uniques: number }>;
  error?: string;
}
export interface GithubReferrer { referrer: string; count: number; uniques: number }
export interface GithubPath { path: string; title?: string; count: number; uniques: number }
export interface GithubDistribution {
  repo: string;
  cloneStatsAvailable: boolean;
  stars?: number;
  forks?: number;
  watchers?: number;
  openIssues?: number;
  lastPush?: string;
  clones?: GithubTrafficSeries;
  views?: GithubTrafficSeries;
  referrers?: GithubReferrer[];
  paths?: GithubPath[];
  clonesHint?: string;
  error?: string;
}
export interface NpmPackageStats {
  package: string;
  lastDay?: number | null;
  lastWeek?: number | null;
  lastMonth?: number | null;
  daily?: Array<{ day: string; downloads: number }>;
  error?: string;
}
export interface ManagementDistributionStats {
  configured?: boolean;
  github?: GithubDistribution;
  npm?: NpmPackageStats[];
  note?: string;
  error?: string;
  textCodes?: TextCodes;
}

// ── Platform API Tokens ──────────────────────────────────────────────────────
export interface ApiTokenScope { scope: string; description: string; }
export interface ApiTokenScopeGroup { resource: string; label: string; category: string; description?: string; scopes: ApiTokenScope[]; }
export interface ApiToken {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  teamId: string | null;
  status: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}
export interface CreateApiTokenInput { name: string; scopes: string[]; teamId?: string; expiresAt?: string; }
export interface CreatedApiToken extends ApiToken { token: string; }

// ── Marketing Agency ─────────────────────────────────────────────────────────
export type MarketingCampaignStatus =
  | 'DRAFT'
  | 'GENERATING'
  | 'READY'
  | 'PUBLISHING'
  | 'PUBLISHED'
  | 'FAILED';
export type MarketingAssetKind = 'IMAGE' | 'VIDEO' | 'AUDIO';
export type MarketingAssetStatus = 'PENDING' | 'READY' | 'FAILED';
export type MarketingPublishMode = 'draft' | 'now' | 'schedule';

export interface MarketingAsset {
  id: string;
  campaignId: string;
  kind: MarketingAssetKind;
  status: MarketingAssetStatus;
  provider: string;
  model: string | null;
  prompt: string | null;
  url: string | null;
  selected: boolean;
  error: string | null;
  errorCode?: TextCode;
  createdAt: string;
}

export interface MarketingCampaign {
  id: string;
  name: string;
  brief: string;
  channel: string;
  integrationId: string | null;
  status: MarketingCampaignStatus;
  language: string;
  tone: string | null;
  caption: string | null;
  hashtags: string[];
  imagePrompt: string | null;
  videoPrompt: string | null;
  voiceScript: string | null;
  pubblerPostId: string | null;
  publishMode: string | null;
  publishedAt: string | null;
  error: string | null;
  errorCode?: TextCode;
  createdAt: string;
  updatedAt: string;
  assets: MarketingAsset[];
}

/** Which legs of the pipeline have credentials, so the UI can say what is missing. */
export interface MarketingAgencyStatus {
  copy: boolean;
  visuals: boolean;
  voice: boolean;
  publishing: boolean;
  falModels: { image: string; video: string };
  defaultChannelId: string | null;
}

export interface MarketingChannel {
  id: string;
  name: string;
  identifier: string;
  picture: string | null;
  disabled: boolean;
}

export interface MarketingVoice {
  id: string;
  name: string;
  previewUrl: string | null;
}

export interface CreateMarketingCampaignInput {
  name: string;
  brief: string;
  channel?: string;
  language?: string;
  tone?: string;
  integrationId?: string;
}

// ── Project cost breakdown (Billing) ─────────────────────

export type CostLineKey = 'compute' | 'database' | 'storage' | 'egress' | 'api_requests';
export type CostLineUnit = 'hours' | 'GB' | 'requests';

export interface PeriodProgress {
  start: string;
  end: string;
  now: string;
  totalHours: number;
  elapsedHours: number;
  /** 0..1 */
  elapsedFraction: number;
  daysLeft: number;
}

/** Customer-facing line: priced figures only. */
export interface CustomerCostLine {
  key: CostLineKey;
  label: string;
  quantity: number;
  unit: CostLineUnit;
  detail: string;
  amountUsd: number;
  projectedUsd: number;
}

export interface CustomerProjectCost {
  projectId: string;
  name: string;
  slug: string;
  status: string;
  computeTier: string;
  activeHours: number;
  lines: CustomerCostLine[];
  amountUsd: number;
  projectedUsd: number;
}

export interface CustomerRates {
  computeTiers: Array<{ name: string; vcpu: number; memoryGb: number; hourlyUsd: number; monthlyUsd: number }>;
  diskUsdPerGbMonth: number;
  egressUsdPerGb: number;
  apiRequestsUsdPerMillion: number;
}

export interface TeamCostReport {
  currency: 'usd';
  generatedAt: string;
  period: PeriodProgress;
  plan: { name: string; displayName: string; priceMonthlyUsd: number } | null;
  projects: CustomerProjectCost[];
  totals: { amountUsd: number; projectedUsd: number };
  /** What the listed projects metered this period. */
  metered: { apiRequests: number; bandwidthBytes: number };
  /**
   * The Usage card read in the same request, split into the rows, projects in the
   * trash or deactivated, and the rest. Null when the team usage could not be read.
   */
  reconciliation?: {
    team: { apiRequests: number; bandwidthBytes: number; storageBytes: number; dbSizeBytes: number };
    rows: { apiRequests: number; bandwidthBytes: number; storageBytes: number; dbSizeBytes: number };
    inactive: { projects: number; apiRequests: number; bandwidthBytes: number };
    other: { apiRequests: number; bandwidthBytes: number };
  } | null;
  rates: CustomerRates;
  storagePending: boolean;
}

export interface ComputeTier {
  name: string;
  vcpu: number;
  memoryGb: number;
}

export interface SharedTierRule {
  maxDbGb: number | null;
  tier: string;
}

export interface InfraCostConfig {
  currency: 'usd';
  markup: number;
  server: {
    label: string;
    monthlyCostUsd: number;
    vcpu: number;
    memoryGb: number;
    volumeGb: number;
  };
  diskUsdPerGbMonth: number;
  egressUsdPerGb: number;
  apiRequestsUsdPerMillion: number;
  computeTiers: ComputeTier[];
  sharedTierByDbSize: SharedTierRule[];
  /** Other monthly infrastructure items; they count in the actual bill only. Missing on older APIs. */
  extraMonthlyCosts?: { label: string; monthlyCostUsd: number }[];
}

/** Management line: our raw cost next to the customer price. */
export interface CostLine {
  key: CostLineKey;
  label: string;
  quantity: number;
  unit: CostLineUnit;
  detail: string;
  rawUsd: number;
  pricedUsd: number;
  projectedRawUsd: number;
  projectedPricedUsd: number;
}

export interface ProjectCostReport {
  projectId: string;
  name: string;
  slug: string;
  status: string;
  computeTier: string;
  activeHours: number;
  dbSizeBytes: number;
  storageBytes: number;
  apiRequests: number;
  bandwidthBytes: number;
  lines: CostLine[];
  rawUsd: number;
  pricedUsd: number;
  projectedRawUsd: number;
  projectedPricedUsd: number;
}

export interface CostTotals {
  rawUsd: number;
  pricedUsd: number;
  projectedRawUsd: number;
  projectedPricedUsd: number;
}

export interface PlatformTeamCost {
  teamId: string;
  teamName: string;
  teamSlug: string;
  plan: { name: string; displayName: string; priceMonthlyUsd: number; status: string } | null;
  projects: ProjectCostReport[];
  totals: CostTotals;
  marginUsd: number;
}

export interface PlatformCostReport {
  currency: 'usd';
  generatedAt: string;
  period: PeriodProgress;
  config: InfraCostConfig;
  summary: {
    teams: number;
    projects: number;
    actualMonthlyBillUsd: number;
    allocatedRawUsd: number;
    allocatedPricedUsd: number;
    planRevenueUsd: number;
    payingTeams: number;
    pastDueTeams?: number;
    pastDueRevenueUsd?: number;
    marginVsAllocatedUsd: number;
    marginVsBillUsd: number;
    recoveryRatio: number;
    tierEstimateRawUsd: number;
    billShare: number;
    /** Every figure covers customer teams only. */
    scope?: 'customer teams only';
    /** Organizations marked internal: not in the figures above. */
    internal?: { teams: number; projects: number; payingSubscriptions: number };
  };
  teams: PlatformTeamCost[];
  storagePending: boolean;
}


/** This month's platform-key AI usage for the project's team (USD billed, with the monthly cap). */
export interface AiUsageSummary {
  enabled: boolean;
  month: string;
  markup: number;
  billedUsd: number;
  costUsd: number;
  capUsd: number;
  calls: number;
}

/** Who may open a direct database connection to a project, and whether TLS is required. */
/** `GET /projects/:id/database-tls`: the project's database CA and which verified paths are live. */
export interface DatabaseTlsStatus {
  enabled: boolean;
  /** The project has its certificate and the CA can be downloaded. */
  available: boolean;
  host: string | null;
  /** SHA-256 of the CA certificate, `AA:BB:…`. */
  caFingerprintSha256: string | null;
  caExpiresAt: string | null;
  serverCertificateExpiresAt: string | null;
  caDownloadUrl: string | null;
  /** The file name the connection strings name in `sslrootcert`. */
  rootCertFile: string;
  /** `maxConnections`: the gate's per-project cap on signed-in direct sessions, counted per API replica. */
  direct: { available: boolean; port: number | null; maxConnections?: number | null };
  verifiedPooler: { available: boolean; port: number | null };
}

export interface NetworkRestriction {
  enabled: boolean;
  allowedCidrs: string[];
  tlsRequired: boolean;
  /** The platform refuses unencrypted connections for every project, so the per-project TLS switch has no effect. */
  tlsEnforcedByPlatform: boolean;
  maxCidrs: number;
  /** Whether the pooler applies the rules at all. */
  enforced: boolean;
  /** Whether the pooler is known to see real client addresses. */
  clientAddressesVerified: boolean;
}

export type CustomDomainStatus = 'pending_dns' | 'verified' | 'issuing' | 'active' | 'failed';

/** One hostname that serves a project's API (feedback #1). */
export interface CustomDomain {
  id: string;
  hostname: string;
  kind: 'custom' | 'platform';
  status: CustomDomainStatus;
  records: Array<{ type: 'CNAME' | 'TXT'; name: string; value: string; purpose: string }>;
  lastCheck: { txt: boolean; route: boolean; detail?: string } | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  lastErrorCode?: TextCode | null;
  verifiedAt: string | null;
  activatedAt: string | null;
  createdAt: string;
}

export interface CustomDomainsOverview {
  enabled: boolean;
  planAllows: boolean;
  planMessage: string | null;
  canManage: boolean;
  cnameTarget: string;
  platformSuffix: string | null;
  maxPerProject: number;
  provisioner: 'manual' | 'kubernetes';
  /** Monthly price per domain in cents; null while it is not charged. */
  priceMonthlyCents: number | null;
  domains: CustomDomain[];
}

export interface AiProjectConfig {
  configured: boolean;
  provider: 'openai' | 'gemini' | 'claude' | null;
  model: string | null;
  keyHint: string | null;
  defaultModels: Record<'openai' | 'gemini' | 'claude', string>;
  suggestedModels?: Record<'openai' | 'gemini' | 'claude', string[]>;
}

export interface AuthUsersTableStatus {
  enabled: boolean;
  syncedAt: string | null;
  rows: number | null;
  table: 'absent' | 'table' | 'other';
}

export interface QuickbooksSyncRow {
  id: string;
  invoiceId: string;
  salesReceiptId: string | null;
  amountCents: number;
  currency: string;
  customerName: string | null;
  status: 'success' | 'failed' | 'deleted' | string;
  error: string | null;
  errorCode?: TextCode;
  intuitTid: string | null;
  createdAt: string;
  url: string | null;
}

export interface QuickbooksSuspectSync {
  id: string;
  invoiceId: string;
  teamId: string | null;
  amountCents: number;
  currency: string;
  customerName: string | null;
  intuitTid: string | null;
  createdAt: string;
  /** Another log row for the same invoice already holds a receipt id. */
  hasReceiptElsewhere: boolean;
}

export interface QuickbooksSuspectSyncs {
  count: number;
  shown: number;
  totalAmountCents: number;
  rows: QuickbooksSuspectSync[];
}

export interface QuickbooksRetryResult {
  outcome: 'created' | 'already_synced';
  salesReceiptId: string;
  url: string;
}

/** The human check a password needs after repeated failed sign-ins (mobile sign-in). */
export type LoginChallenge = { provider: 'turnstile'; siteKey: string } | { provider: 'question'; question: string };
