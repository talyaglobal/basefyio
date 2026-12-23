'use client';

import { customerPlanLabel } from '@/lib/plan-label';
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { createdByThisRequest } from '@/lib/created-project';
import { latestRequest } from '@/lib/latest-request';
import { api, type EventStreamHandle } from '@/lib/api';
import { useImportProgress } from '@/lib/import-progress-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DataAccessCheckboxes, DEFAULT_DATA_ACCESS } from '@/components/data-access-options';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  ArrowLeft,
  Database,
  Shield,
  HardDrive,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Minus,
  Lock,
  Play,
  Square,
  ExternalLink,
  Link2,
} from 'lucide-react';
import {
  normalizeImportProgressData,
  type ImportProgressData,
  type ImportJobProgressEvent,
  type ProjectListItem,
  type ComputeOptions,
  type ComputeTierId,
  type ProjectDataAccess,
  type TeamGitHubStatus,
  type SourceTableInfo,
  type FirestoreValidateResult,
  type PostgresValidateResult,
  type MongoValidateResult,
  type CouchbaseValidateResult,
  type MysqlValidateResult,
  type DatabaseListResult,
  type MssqlValidateResult,
  type PocketbaseValidateResult,
  type AppwriteValidateResult,
} from '@/lib/types';
import { billingPlansPath, useDashboard, useOrgNoun } from '@/lib/dashboard-context';
import { saveProjectSupabaseImportLog } from '@/lib/import-log-storage';
import { DatabaseAdvisor } from '@/components/database-advisor';
import { DatabaseTypeStep, type ProjectDatabaseType } from '@/components/create-project-type-step';
import { ImportReconciliationTable } from '@/components/import-reconciliation-table';
import { ProjectPlanSummary } from '@/components/project-plan-summary';
import { projectLimitReached, resolvePlanLimits, type PlanLimits } from '@/lib/plan-resources';
import { MigrationPanes } from '@/components/migration-panes';
import { MigrationConsoleLog } from '@/components/migration-console-log';
import { MigrationTablePicker } from '@/components/migration-table-picker';
import { MigrationDatabaseList, type MultiPick } from '@/components/migration-database-list';
import { MigrationBatchPlan, MigrationBatchProgress } from '@/components/migration-batch-progress';
import {
  batchCounts,
  batchDatabases,
  batchEstimate,
  batchProgressText,
  batchPickBlocker,
  batchProjectNames,
  documentBatchProposal,
  interruptibleSleep,
  isDocumentBatch,
  newBatch,
  runMigrationBatch,
  setPickedMany,
  supportsBatch,
  togglePicked,
  type BatchJobEnd,
  type BatchSource,
  type BatchState,
  type DocumentBatchProposal,
} from '@/lib/migration-batch';
import {
  appwriteChoice,
  awaitingDatabase,
  changeDatabase,
  choiceFor,
  databaseListLines,
  databaseNoun,
  DATABASE_FIELD_HINT,
  isDatabaseList,
  MONGO_DATABASE_FIELD_HINT,
  listChoice,
  pickDatabase,
  type DatabaseChoice,
  type DatabaseListSource,
} from '@/lib/migration-databases';
import { MigrationSchemaOptions } from '@/components/migration-schema-options';
import { MigrationProposalPanel } from '@/components/migration-proposal';
import {
  appendConsoleLines,
  connectFailureHint,
  progressEventLines,
  queueStateLine,
  redactSecrets,
  resultLines,
  schemaPlanLines,
  sourceHost,
  validationLines,
  type ConsoleEntry,
  type ConsoleLine,
  type ProgressCursor,
} from '@/lib/migration-console';
import {
  countOrSkipped,
  cutReferences,
  estimateCopySeconds,
  externalReferences,
  selectionForApi,
  summarizeSelection,
  tableKey,
  withReferencedTables,
  type SchemaObjectChoice,
} from '@/lib/migration-tables';
import {
  MAX_KEY_FILE_BYTES,
  formatBytes,
  formatDuration,
  approvedProposal,
  collectionsAsTables,
  dataNotMigrated,
  firestorePlanLines,
  firestoreResultLines,
  firestoreValidationLines,
  keyFileSecrets,
  notMigratedLines,
  readKeyFile,
  summarizeProposal,
  unitKey,
} from '@/lib/firestore-migration';
import {
  EMPTY_POSTGRES_FORM,
  MAX_CA_BYTES,
  connectionDisplay,
  connectionInput,
  connectionProblem,
  connectionSecrets,
  importBody,
  notMigratedTotal,
  parsePort,
  postgresPlanLines,
  postgresResultLines,
  postgresValidationLines,
  type PostgresForm,
} from '@/lib/postgres-migration';
import {
  EMPTY_MONGO_FORM,
  MAX_MONGO_CA_BYTES,
  mongoConnectionDisplay,
  mongoConnectionInput,
  mongoConnectionProblem,
  mongoConnectionSecrets,
  mongoDatabase,
  mongoImportBody,
  mongoPlanLines,
  mongoResultLines,
  mongoValidationLines,
  readOnlyUserCommand,
  type MongoForm,
} from '@/lib/mongodb-migration';
import {
  EMPTY_COUCHBASE_FORM,
  couchbaseConnectionDisplay,
  couchbaseConnectionInput,
  couchbaseConnectionProblem,
  couchbaseConnectionSecrets,
  couchbaseImportBody,
  couchbasePlanLines,
  couchbaseResultLines,
  couchbaseValidationLines,
  type CouchbaseForm,
} from '@/lib/couchbase-migration';
import { CouchbaseConnectionForm } from '@/components/couchbase-connection-form';
import {
  EMPTY_MYSQL_FORM,
  mysqlConnectionDisplay,
  mysqlConnectionInput,
  mysqlConnectionProblem,
  mysqlConnectionSecrets,
  mysqlImportBody,
  mysqlPlanLines,
  mysqlResultLines,
  mysqlValidationLines,
  type MysqlForm,
} from '@/lib/mysql-migration';
import { MysqlConnectionForm } from '@/components/mysql-connection-form';
import { MigrationSteps } from '@/components/migration-steps';
import {
  EMPTY_MSSQL_FORM,
  mssqlConnectionDisplay,
  mssqlConnectionInput,
  mssqlConnectionProblem,
  mssqlConnectionSecrets,
  mssqlImportBody,
  mssqlPlanLines,
  mssqlResultLines,
  mssqlValidationLines,
  type MssqlForm,
} from '@/lib/mssql-migration';
import { MssqlConnectionForm } from '@/components/mssql-connection-form';
import {
  EMPTY_POCKETBASE_FORM,
  pocketbaseConnectionDisplay,
  pocketbaseConnectionInput,
  pocketbaseConnectionProblem,
  pocketbaseConnectionSecrets,
  pocketbaseImportBody,
  pocketbasePlanLines,
  pocketbaseResultLines,
  pocketbaseValidationLines,
  type PocketbaseForm,
} from '@/lib/pocketbase-migration';
import { PocketbaseConnectionForm } from '@/components/pocketbase-connection-form';
import {
  EMPTY_APPWRITE_FORM,
  appwriteConnectionDisplay,
  appwriteConnectionInput,
  appwriteConnectionProblem,
  appwriteConnectionSecrets,
  appwriteImportBody,
  appwritePlanLines,
  appwriteResultLines,
  appwriteValidationLines,
  type AppwriteForm,
} from '@/lib/appwrite-migration';
import { AppwriteConnectionForm } from '@/components/appwrite-connection-form';
import { FormSelect } from '@/components/ui/form-select';
import { AppwriteLogo, CouchbaseLogo, FirestoreLogo, MariaDbLogo, MongoDbLogo, MySqlLogo, PocketBaseLogo, PostgreSqlLogo, SqlServerLogo } from '@/components/migration-source-logos';

export interface ReimportTarget {
  projectId: string;
  projectName: string;
}

export type ReimportSource = 'supabase' | 'zip';

interface CreateProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
  teamId: string;
  /** When set, opens re-import flow for this existing project. */
  reimportTarget?: ReimportTarget | null;
  reimportSource?: ReimportSource | null;
  /** 'sync' fetches only what the source has gained; 'full' rebuilds. */
  reimportMode?: 'full' | 'sync';
}

/**
 * Sources that connect directly to another server. Supabase works today; the rest follow.
 * Document sources ('document') will get a reviewed mapping proposal between validation and start.
 */
type MigrationSourceId = 'supabase' | 'firestore' | 'postgresql' | 'mongodb' | 'couchbase' | 'mysql' | 'mariadb' | 'mssql' | 'pocketbase' | 'appwrite';
interface MigrationSource {
  id: MigrationSourceId;
  name: string;
  hint: string;
  kind: 'relational' | 'document';
  available: boolean;
}
const MIGRATION_SOURCES: MigrationSource[] = [
  { id: 'supabase', name: 'Supabase', hint: 'Project URL and service key: tables, users and storage', kind: 'relational', available: true },
  // Listed only when the server switches it on for the team (MIGRATION_SOURCE_FIRESTORE); otherwise not shown at all.
  { id: 'firestore', name: 'Firestore', hint: 'Service account key file: collections and subcollections', kind: 'document', available: true },
  // Selectable only when the server switches it on for the team; until then it stays in the "More sources soon" line.
  { id: 'postgresql', name: 'PostgreSQL', hint: 'Connection string or host and credentials: tables, keys and indexes', kind: 'relational', available: false },
  // Selectable only when the server switches it on for the team (MIGRATION_SOURCE_MONGODB, MIGRATION_SOURCE_MYSQL,
  // MIGRATION_SOURCE_COUCHBASE, MIGRATION_SOURCE_MSSQL, MIGRATION_SOURCE_POCKETBASE,
  // MIGRATION_SOURCE_APPWRITE); until then
  // each stays in the "soon" line.
  { id: 'mongodb', name: 'MongoDB', hint: 'Connection string and database: collections and their indexes', kind: 'document', available: false },
  { id: 'couchbase', name: 'Couchbase', hint: 'Connection string, bucket and login: scopes and collections', kind: 'document', available: false },
  { id: 'mysql', name: 'MySQL', hint: 'MySQL, MariaDB or PlanetScale: tables, keys and indexes', kind: 'relational', available: false },
  // MariaDB (and a MariaDB or MySQL server behind phpMyAdmin) runs through the MySQL source: same switch, same routes.
  { id: 'mariadb', name: 'MariaDB', hint: 'MariaDB, or the MySQL or MariaDB server behind phpMyAdmin: tables, keys and indexes', kind: 'relational', available: false },
  { id: 'mssql', name: 'SQL Server', hint: 'SQL Server 2016 or newer, or Azure SQL Database: tables, keys and indexes', kind: 'relational', available: false },
  { id: 'pocketbase', name: 'PocketBase', hint: 'Server URL and a superuser login: collections, relations and indexes', kind: 'relational', available: false },
  { id: 'appwrite', name: 'Appwrite', hint: 'Endpoint, project ID and an API key: database collections, relationships and indexes', kind: 'relational', available: false },
];
/** The source chosen when the screen opens. */
const DEFAULT_MIGRATION_SOURCE: MigrationSourceId = 'supabase';

/** 'import', 'importing' and 'result' are the three states of the migration screen (one layout). */
type DialogView = 'db-type' | 'advisor' | 'create' | 'import' | 'import-zip' | 'importing' | 'result';


/** Shown on the source pane; true because the job seals the credentials and clears them after the run. */
const SOURCE_CREDENTIALS_STATEMENT =
  'Your source credentials are sent over TLS and kept encrypted only while the migration runs. They are cleared when it finishes and are never stored with your project.';


/**
 * Time spent so far, not time left.
 *
 * A remaining-time estimate was projected from the percentage, but the phases
 * are nothing alike: the schema copy, the user accounts and tens of gigabytes of
 * files each move the bar at their own rate, so the figure was wrong in both
 * directions and kept revising itself. Elapsed time cannot be wrong.
 */
function formatElapsedSeconds(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 0) return '';
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${mins}m elapsed`;
  if (mins > 0) return `${mins}m ${secs}s elapsed`;
  return `${secs}s elapsed`;
}

/**
 * What the pasted key actually is.
 *
 * The anon and service_role keys are both JWTs beginning "eyJ", the field is
 * masked, and a wrong one fails only after the import starts — with a message
 * the operator has no way to check against the key in front of them. Decoding
 * the payload here shows the role and the project it belongs to before anything
 * is submitted. Nothing leaves the browser; the payload segment of a JWT is not
 * encrypted, only base64url.
 */
function inspectSupabaseKey(raw: string): {
  role: string;
  ref?: string;
  ok: boolean;
} | null {
  const key = raw.trim();
  if (!key) return null;

  if (key.startsWith('sb_publishable_')) return { role: 'publishable (public)', ok: false };
  if (key.startsWith('sb_secret_')) return { role: 'secret', ok: true };

  const parts = key.split('.');
  if (parts.length < 2) return null;

  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { role?: string; ref?: string };
    if (!payload.role) return null;
    return {
      role: payload.role,
      ref: payload.ref,
      ok: payload.role === 'service_role',
    };
  } catch {
    return null;
  }
}

/** The brand mark of a migration source, in the slot of a list row. */
function MigrationSourceMark({ id }: { id: MigrationSourceId }) {
  const cls = 'h-4 w-4 shrink-0';
  switch (id) {
    case 'supabase': return <SupabaseLogo className={cls} />;
    case 'firestore': return <FirestoreLogo className={cls} />;
    case 'postgresql': return <PostgreSqlLogo className={cls} />;
    case 'mongodb': return <MongoDbLogo className={cls} />;
    case 'mysql': return <MySqlLogo className={cls} />;
    case 'mariadb': return <MariaDbLogo className={cls} />;
    case 'mssql': return <SqlServerLogo className={cls} />;
    case 'pocketbase': return <PocketBaseLogo className={cls} />;
    case 'appwrite': return <AppwriteLogo className={cls} />;
    case 'couchbase': return <CouchbaseLogo className={cls} />;
    default: return <Database className={cls} aria-hidden />;
  }
}

function SupabaseLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 109 113" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M63.7076 110.284C60.8481 113.885 55.0502 111.912 54.9813 107.314L53.9738 40.0627H99.1935C108.384 40.0627 113.406 50.7848 107.456 57.7107L63.7076 110.284Z" fill="url(#paint0_linear)"/>
      <path d="M63.7076 110.284C60.8481 113.885 55.0502 111.912 54.9813 107.314L53.9738 40.0627H99.1935C108.384 40.0627 113.406 50.7848 107.456 57.7107L63.7076 110.284Z" fill="url(#paint1_linear)" fillOpacity="0.2"/>
      <path d="M45.317 2.07103C48.1765 -1.53037 53.9745 0.442937 54.0434 5.04075L54.4849 72.2922H9.83113C0.641182 72.2922 -4.38119 61.5701 1.56878 54.6442L45.317 2.07103Z" fill="#3ECF8E"/>
      <defs>
        <linearGradient id="paint0_linear" x1="53.9738" y1="54.974" x2="94.1635" y2="71.8295" gradientUnits="userSpaceOnUse">
          <stop stopColor="#249361"/>
          <stop offset="1" stopColor="#3ECF8E"/>
        </linearGradient>
        <linearGradient id="paint1_linear" x1="36.1558" y1="30.578" x2="54.4844" y2="65.0806" gradientUnits="userSpaceOnUse">
          <stop/>
          <stop offset="1" stopOpacity="0"/>
        </linearGradient>
      </defs>
    </svg>
  );
}

/** A warning line inside the source pane. */
function SourceWarning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-2 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 break-words">{children}</p>
    </div>
  );
}

/** The rules the API applies to a chosen database password (same as a rotated one). */
function passwordProblems(pw: string): string[] {
  const out: string[] = [];
  if (pw.length < 12) out.push('at least 12 characters');
  if (!/[a-z]/.test(pw)) out.push('a lowercase letter');
  if (!/[A-Z]/.test(pw)) out.push('an uppercase letter');
  if (!/[0-9]/.test(pw)) out.push('a number');
  if (!/[^A-Za-z0-9]/.test(pw)) out.push('a special character');
  if (/\s/.test(pw)) out.push('no spaces');
  return out;
}

/** 32 characters from the browser's CSPRNG, with every character class the rules ask for. */
function generateDbPassword(): string {
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const special = '-_.~';
  const all = lower + upper + digits + special;
  const words = new Uint32Array(64);
  crypto.getRandomValues(words);
  const pick = (set: string, n: number) => set[n % set.length];
  const chars = [pick(lower, words[0]), pick(upper, words[1]), pick(digits, words[2]), pick(special, words[3])];
  for (let i = 4; i < 32; i++) chars.push(pick(all, words[i]));
  // Fisher-Yates with fresh random words, so the four fixed classes are not always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = words[32 + i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** One row of the New project form: label (and hint) on the left from md up, the control on the right. */
function FormRow({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-2 md:grid-cols-[160px_minmax(0,1fr)] md:gap-6">
      <div className="space-y-0.5 md:pt-2">
        {htmlFor ? (
          <Label htmlFor={htmlFor} className="text-sm font-medium">{label}</Label>
        ) : (
          <p className="text-sm font-medium leading-none">{label}</p>
        )}
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="min-w-0 space-y-1.5">{children}</div>
    </div>
  );
}

const REGION_OPTIONS = [{ id: 'eu-central', label: 'Default' }] as const;
const COMING_SOON_REGIONS = ['US East', 'US West', 'Asia Pacific'] as const;

export function CreateProjectDialog({
  open,
  onOpenChange,
  onCreated,
  teamId,
  reimportTarget = null,
  reimportSource = null,
  reimportMode = 'full',
}: CreateProjectDialogProps) {
  const router = useRouter();
  const { teams, profile } = useDashboard();
  const [view, setView] = useState<DialogView>('db-type');
  // Where the project lands: the active team unless the person picks another here.
  const [targetTeamId, setTargetTeamId] = useState(teamId);
  useEffect(() => { if (open) setTargetTeamId(teamId); }, [open, teamId]);
  const teamPicker = !reimportTarget && teams.length > 1 ? (
    <div className="space-y-2">
      <Label htmlFor="project-team">Team</Label>
      <FormSelect
        id="project-team"
        value={targetTeamId}
        onChange={(e) => { setTargetTeamId(e.target.value); setZipExistingProjectId(''); setZipConfirmName(''); }}
        className="h-9 w-full"
>
        {teams.map((t) => (
          <option key={t.id} value={t.id}>{t.name}</option>
        ))}
      </FormSelect>
      <p className="text-xs text-muted-foreground">The project is created in this team and its members get access.</p>
    </div>
  ) : null;

  const [databaseType, setDatabaseType] = useState<ProjectDatabaseType | null>(null);
  // Set only when the user came through the advisor; cleared when they pick a model by hand.
  const [advisorTemplate, setAdvisorTemplate] = useState<{ templateName: string; templateKey: string; entities: string[] } | null>(null);
  // The advisor's starter tables are created with the project unless the user unticks this (#240).
  const [createStarter, setCreateStarter] = useState(true);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  // Seconds since "Create project" was pressed; the dialog says what is happening meanwhile (#348, #331).
  const orgNoun = useOrgNoun();
  // The `create` view's options. An empty password means the server generates one.
  const [dbPassword, setDbPassword] = useState('');
  const [computeTier, setComputeTier] = useState<ComputeTierId>('shared');
  const [dataAccess, setDataAccess] = useState<ProjectDataAccess>(DEFAULT_DATA_ACCESS);
  // The deployment's defaults for a new project (#315); the built-in ones until they arrive.
  const [serverDataAccess, setServerDataAccess] = useState<ProjectDataAccess>(DEFAULT_DATA_ACCESS);
  useEffect(() => {
    let live = true;
    api.projects
      .dataAccessDefaults()
      .then(({ dataApi, autoGrantNewTables, rlsOnNewTables }) => {
        if (!live) return;
        const d = { dataApi, autoGrantNewTables, rlsOnNewTables };
        setServerDataAccess(d);
        setDataAccess(d);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const [computeOptions, setComputeOptions] = useState<ComputeOptions | null>(null);
  const [githubStatus, setGithubStatus] = useState<TeamGitHubStatus | null>(null);
  const [githubConnecting, setGithubConnecting] = useState(false);
  const [freePlanMaxProjects, setFreePlanMaxProjects] = useState<number | null>(null);
  const [publicPlans, setPublicPlans] = useState<PlanLimits[]>([]);
  /** The organization's project count from its usage row; null when unknown (no billing access). */
  const [teamProjectCount, setTeamProjectCount] = useState<number | null>(null);
  const targetTeam = teams.find((t) => t.id === targetTeamId) ?? null;
  const planLimits = resolvePlanLimits(targetTeam?.plan?.name, publicPlans);
  const atProjectLimit = projectLimitReached(teamProjectCount, planLimits);
  const computeTierOptions: ComputeOptions['tiers'] = computeOptions?.tiers ?? [
    { id: 'shared', label: 'Shared', vcpu: null, memoryGb: null, available: true, reason: null },
  ];

  useEffect(() => {
    if (!open || view !== 'create' || !targetTeamId) return;
    let cancelled = false;
    setComputeOptions(null);
    setGithubStatus(null);
    setTeamProjectCount(null);
    api.billing
      .usage(targetTeamId)
      .then((u) => {
        if (!cancelled && typeof u?.projectCount === 'number') setTeamProjectCount(u.projectCount);
      })
      .catch(() => { /* members without billing access: the server still checks */ });
    // A dedicated size the newly chosen team cannot place falls back to shared.
    setComputeTier('shared');
    api.projects
      .computeOptions(targetTeamId)
      .then((o) => { if (!cancelled) setComputeOptions(o); })
      .catch(() => { /* older API: shared only */ });
    api.teamIntegrations
      .getGitHubStatus(targetTeamId)
      .then((g) => { if (!cancelled) setGithubStatus(g); })
      .catch(() => { /* no GitHub row then */ });
    return () => { cancelled = true; };
  }, [open, view, targetTeamId]);

  // Step 1: tell the user that the organization is full before they fill in the form.
  useEffect(() => {
    if (!open || view !== 'db-type' || !targetTeamId) return;
    let cancelled = false;
    api.billing
      .usage(targetTeamId)
      .then((u) => {
        if (!cancelled && typeof u?.projectCount === 'number') setTeamProjectCount(u.projectCount);
      })
      .catch(() => { /* the server still checks */ });
    if (publicPlans.length === 0) {
      api.billing
        .plans()
        .then((plans) => { if (!cancelled && Array.isArray(plans)) setPublicPlans(plans); })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [open, view, targetTeamId, publicPlans.length]);

  useEffect(() => {
    if (!open || view !== 'create' || freePlanMaxProjects !== null) return;
    api.billing
      .plans()
      .then((plans) => {
        setPublicPlans(Array.isArray(plans) ? plans : []);
        const free = plans.find((p: any) => p?.name === 'free');
        if (typeof free?.maxProjects === 'number') setFreePlanMaxProjects(free.maxProjects);
      })
      .catch(() => {});
  }, [open, view, freePlanMaxProjects]);

  async function connectGitHub() {
    setGithubConnecting(true);
    try {
      const { url } = await api.teamIntegrations.getGitHubConnectUrl(targetTeamId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      toast.error(err.message || 'Could not start the GitHub connection');
    } finally {
      setGithubConnecting(false);
    }
  }

  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [serviceRoleKey, setServiceRoleKey] = useState('');
  const [databasePassword, setDatabasePassword] = useState('');
  /** Sync only: key tables that arrived without a primary key before comparing them. */
  const [repairKeys, setRepairKeys] = useState(false);
  /** Whether the schema copy carries indexes and foreign keys; it needs the database password, so they count only with it. */
  const [schemaChoice, setSchemaChoice] = useState<SchemaObjectChoice>({ indexes: true, foreignKeys: true });
  const [migrationSource, setMigrationSource] = useState<MigrationSourceId>(DEFAULT_MIGRATION_SOURCE);
  const isPostgres = migrationSource === 'postgresql';
  const isMongo = migrationSource === 'mongodb';
  const isMysql = migrationSource === 'mysql' || migrationSource === 'mariadb';
  const isMssql = migrationSource === 'mssql';
  const isPocketbase = migrationSource === 'pocketbase';
  const isAppwrite = migrationSource === 'appwrite';
  const isCouchbase = migrationSource === 'couchbase';
  // A PostgreSQL, MySQL, SQL Server, PocketBase or Appwrite source is always a direct connection, so the schema copy (indexes, foreign keys)
  // always applies.
  const passwordGiven = isPostgres || isMysql || isMssql || isPocketbase || isAppwrite || !!databasePassword.trim();
  // A sync copies rows only, so the choice does not apply to it.
  const schemaChoiceApplies = passwordGiven && reimportMode !== 'sync';
  const activeSchemaChoice = useMemo<SchemaObjectChoice>(
    () => (schemaChoiceApplies ? schemaChoice : {}),
    [schemaChoiceApplies, schemaChoice],
  );
  const foreignKeysOn = passwordGiven && (reimportMode === 'sync' || schemaChoice.foreignKeys !== false);
  const [importName, setImportName] = useState('');
  const [importNameManual, setImportNameManual] = useState(false);
  const [validating, setValidating] = useState(false);
  /** A test answers for the connection it was started with; one that was edited meanwhile gets no tables from it. */
  const [sourceTests] = useState(latestRequest);
  const dropSourceTest = () => { sourceTests.next(); setValidating(false); };

  const keyInfo = useMemo(() => inspectSupabaseKey(serviceRoleKey), [serviceRoleKey]);
  const urlRef = useMemo(() => {
    try {
      return new URL(supabaseUrl.trim()).hostname.split('.')[0] ?? '';
    } catch {
      return '';
    }
  }, [supabaseUrl]);
  const [validated, setValidated] = useState(false);
  const urlInvalid = useMemo(() => {
    const v = supabaseUrl.trim();
    if (!v) return false;
    try {
      return !/^https?:$/.test(new URL(v).protocol);
    } catch {
      return true;
    }
  }, [supabaseUrl]);
  const validateHint = !supabaseUrl.trim()
    ? 'Enter the Supabase project URL to validate.'
    : urlInvalid
      ? 'Fix the project URL to validate.'
      : !serviceRoleKey.trim()
        ? 'Paste the service_role key to validate.'
        : '';
  const [tableCount, setTableCount] = useState(0);
  /** The source's tables from the validate answer; null when the server did not list them. */
  const [sourceTables, setSourceTables] = useState<SourceTableInfo[] | null>(null);
  const [sourceCatalog, setSourceCatalog] = useState<'direct' | 'api'>('api');
  const [selectedTables, setSelectedTables] = useState<Set<string>>(() => new Set());
  /** Whether the server offers Firestore to this team; the card is not rendered while this is false. */
  const [firestoreAvailable, setFirestoreAvailable] = useState(false);
  /** The key file's text: in memory only, never stored, cleared with the other source credentials. */
  const [keyText, setKeyText] = useState('');
  const [keyFileName, setKeyFileName] = useState('');
  const [keyError, setKeyError] = useState('');
  const keyInputRef = useRef<HTMLInputElement>(null);
  const keyFile = useMemo(() => {
    if (!keyText) return null;
    const parsed = readKeyFile(keyText);
    return parsed.ok ? parsed.key : null;
  }, [keyText]);
  const [firestoreSource, setFirestoreSource] = useState<FirestoreValidateResult | null>(null);
  const [selectedUnits, setSelectedUnits] = useState<Set<string>>(() => new Set());
  /** Whether the server offers PostgreSQL to this team; it is not selectable while this is false. */
  const [postgresAvailable, setPostgresAvailable] = useState(false);
  /** The PostgreSQL connection as typed: in memory only, never stored, cleared with the other source credentials. */
  const [pgForm, setPgForm] = useState<PostgresForm>(EMPTY_POSTGRES_FORM);
  const [pgSource, setPgSource] = useState<PostgresValidateResult | null>(null);
  const pgTrustLoggedRef = useRef(false);
  const pgProblem = connectionProblem(pgForm);
  /** Whether the server offers MongoDB to this team; it is not selectable while this is false. */
  const [mongoAvailable, setMongoAvailable] = useState(false);
  /** The MongoDB connection as typed: in memory only, never stored, cleared with the other source credentials. */
  const [mongoForm, setMongoForm] = useState<MongoForm>(EMPTY_MONGO_FORM);
  const [mongoSource, setMongoSource] = useState<MongoValidateResult | null>(null);
  const mongoProblem = mongoConnectionProblem(mongoForm);
  /** Whether the server offers MySQL to this team; it is not selectable while this is false. */
  const [mysqlAvailable, setMysqlAvailable] = useState(false);
  /** The MySQL connection as typed: in memory only, never stored, cleared with the other source credentials. */
  const [mysqlForm, setMysqlForm] = useState<MysqlForm>(EMPTY_MYSQL_FORM);
  const [mysqlSource, setMysqlSource] = useState<MysqlValidateResult | null>(null);
  const mysqlTrustLoggedRef = useRef(false);
  const mysqlProblem = mysqlConnectionProblem(mysqlForm);
  /** Whether the server offers SQL Server to this team; it is not selectable while this is false. */
  const [mssqlAvailable, setMssqlAvailable] = useState(false);
  /** The SQL Server connection as typed: in memory only, never stored, cleared with the other source credentials. */
  const [mssqlForm, setMssqlForm] = useState<MssqlForm>(EMPTY_MSSQL_FORM);
  const [mssqlSource, setMssqlSource] = useState<MssqlValidateResult | null>(null);
  const mssqlTrustLoggedRef = useRef(false);
  const mssqlProblem = mssqlConnectionProblem(mssqlForm);
  /** Whether the server offers PocketBase to this team; it is not selectable while this is false. */
  const [pocketbaseAvailable, setPocketbaseAvailable] = useState(false);
  /** The PocketBase connection as typed: in memory only, never stored, cleared with the other source credentials. */
  const [pocketbaseForm, setPocketbaseForm] = useState<PocketbaseForm>(EMPTY_POCKETBASE_FORM);
  const [pocketbaseSource, setPocketbaseSource] = useState<PocketbaseValidateResult | null>(null);
  const pocketbaseTrustLoggedRef = useRef(false);
  const pocketbaseProblem = pocketbaseConnectionProblem(pocketbaseForm);
  /** Whether the server offers Appwrite to this team; it is not selectable while this is false. */
  const [appwriteAvailable, setAppwriteAvailable] = useState(false);
  /** The Appwrite connection as typed: in memory only, never stored, cleared with the other source credentials. */
  const [appwriteForm, setAppwriteForm] = useState<AppwriteForm>(EMPTY_APPWRITE_FORM);
  const [appwriteSource, setAppwriteSource] = useState<AppwriteValidateResult | null>(null);
  const appwriteTrustLoggedRef = useRef(false);
  const appwriteProblem = appwriteConnectionProblem(appwriteForm);
  /** Whether the server offers Couchbase to this team; it is not selectable while this is false. */
  const [couchbaseAvailable, setCouchbaseAvailable] = useState(false);
  /** The Couchbase connection as typed: in memory only, never stored, cleared with the other source credentials. */
  const [couchbaseForm, setCouchbaseForm] = useState<CouchbaseForm>(EMPTY_COUCHBASE_FORM);
  const [couchbaseSource, setCouchbaseSource] = useState<CouchbaseValidateResult | null>(null);
  const couchbaseTrustLoggedRef = useRef(false);
  const couchbaseProblem = couchbaseConnectionProblem(couchbaseForm);
  /**
   * The databases a source server listed after a test without a database, and the one picked from them. Tagged with
   * its source; any edit of that source's connection drops it.
   */
  const [dbChoice, setDbChoice] = useState<DatabaseChoice | null>(null);
  /** A run over several databases (lib/migration-batch.ts): null for a single migration. */
  const [batch, setBatch] = useState<BatchState | null>(null);
  /** Set when the person stops the run (or closes the dialog during it): no further database is started. */
  const batchStopRef = useRef(false);
  /** Ends the wait on the job being followed when the run is stopped. */
  const batchFollowEndRef = useRef<((end: BatchJobEnd) => void) | null>(null);
  const batchRunning = !!batch && !batch.finished;
  // The next database of a run over several starts from this page: leaving it would leave the rest unstarted.
  useEffect(() => {
    if (!batchRunning) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [batchRunning]);
  const [proposalApproved, setProposalApproved] = useState(false);
  /** The last run failed: the start control reads "Retry". */
  const [lastRunFailed, setLastRunFailed] = useState(false);
  /** The last PostgreSQL or MongoDB connection answer that failed, shown under the form with its static certificate line. */
  const [sourceFailure, setSourceFailure] = useState('');
  /** The console. Lines are redacted when they are added; nothing here is persisted. */
  const [consoleLines, setConsoleLines] = useState<ConsoleLine[]>([]);
  const consoleIdRef = useRef(0);
  const progressCursorRef = useRef<ProgressCursor | null>(null);
  /** The credentials of the run that is streaming, for redaction only; emptied when it ends or the dialog closes. */
  const runSecretsRef = useRef<string[]>([]);
  const secretsRef = useRef<string[]>([]);
  secretsRef.current = [
    serviceRoleKey,
    databasePassword,
    ...(keyText ? keyFileSecrets(keyText, keyFile) : []),
    ...connectionSecrets(pgForm),
    ...mongoConnectionSecrets(mongoForm),
    ...mysqlConnectionSecrets(mysqlForm),
    ...mssqlConnectionSecrets(mssqlForm),
    ...pocketbaseConnectionSecrets(pocketbaseForm),
    ...appwriteConnectionSecrets(appwriteForm),
    ...couchbaseConnectionSecrets(couchbaseForm),
  ];
  const [importPercent, setImportPercent] = useState(0);
  const importStartRef = useRef<number>(0);
  const importPercentRef = useRef(0);
  const importEtaStartMsRef = useRef(0);
  const [importEta, setImportEta] = useState<string>('');
  const [importStrategy, setImportStrategy] = useState<string>('');
  const etaLastTickSecRef = useRef(-1);
  const etaRafRef = useRef<number | null>(null);

  const { activeImport, startTracking, cancelImport, setModalShowingImport, setOnReopenModal } =
    useImportProgress();
  const activeImportRef = useRef(activeImport);
  activeImportRef.current = activeImport;

  const [importResult, setImportResult] = useState<ImportProgressData | null>(null);
  const importResultHasIssues =
    !!importResult &&
    (importResult.warnings.length > 0 ||
      importResult.database.failedTables.length > 0 ||
      importResult.auth.skipped > 0);
  const [importProjectName, setImportProjectName] = useState('');
  const [importProjectId, setImportProjectId] = useState<string | null>(null);
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipImportMode, setZipImportMode] = useState<'duplicate' | 'override'>('duplicate');
  const [zipNameMode, setZipNameMode] = useState<'existing' | 'new'>('existing');
  const [zipNewName, setZipNewName] = useState('');
  const [zipExistingProjectId, setZipExistingProjectId] = useState('');
  const [zipConfirmName, setZipConfirmName] = useState('');
  const [teamProjects, setTeamProjects] = useState<ProjectListItem[]>([]);
  const zipOverrideTargetName =
    teamProjects.find((p) => p.id === zipExistingProjectId)?.name ??
    (reimportTarget?.projectId === zipExistingProjectId ? reimportTarget.projectName : '');
  const [zipImporting, setZipImporting] = useState(false);
  const eventSourceRef = useRef<EventStreamHandle | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const dismissedDuringImportRef = useRef(false);
  /** True while the current job is a re-import (cancel must not delete project). */
  const reimportJobRef = useRef(false);

  /** Add console lines, redacting the credentials the dialog holds and the running job's. */
  const log = useCallback((entries: ConsoleEntry[]) => {
    if (entries.length === 0) return;
    const secrets = [...secretsRef.current, ...runSecretsRef.current];
    const nextId = consoleIdRef.current;
    consoleIdRef.current += entries.length;
    setConsoleLines((prev) => appendConsoleLines(prev, entries, { nextId, at: Date.now(), secrets }));
  }, []);

  /** One progress event (local stream or the shared tracker), written only where it says something new. */
  const logProgress = useCallback(
    (event: Pick<ImportJobProgressEvent, 'step' | 'detail' | 'strategy' | 'error'>) => {
      const { lines, cursor } = progressEventLines(event, progressCursorRef.current);
      progressCursorRef.current = cursor;
      log(lines);
    },
    [log],
  );

  /** Drop the source credentials from this dialog (finished run, minimised run, close). */
  const clearSourceSecrets = useCallback(() => {
    setServiceRoleKey('');
    setDatabasePassword('');
    setKeyText('');
    setPgForm((f) => ({ ...f, connectionString: '', password: '' }));
    setMongoForm((f) => ({ ...f, connectionString: '' }));
    setMysqlForm((f) => ({ ...f, connectionString: '', password: '' }));
    setMssqlForm((f) => ({ ...f, connectionString: '', password: '' }));
    setPocketbaseForm((f) => ({ ...f, password: '', token: '' }));
    setAppwriteForm((f) => ({ ...f, apiKey: '' }));
    setCouchbaseForm((f) => ({ ...f, password: '' }));
    if (keyInputRef.current) keyInputRef.current.value = '';
    runSecretsRef.current = [];
  }, []);

  /** The source changed: the validated listing and the pick no longer describe it. */
  function invalidateSource() {
    dropSourceTest();
    setValidated(false);
    setSourceTables(null);
    setSelectedTables(new Set());
  }

  /** The connection changed (or the source type): the tested listing and the pick no longer describe it. */
  function invalidatePostgres() {
    invalidateSource();
    setPgSource(null);
    setSourceFailure('');
  }

  /** Edit the PostgreSQL connection; whatever was tested no longer applies. */
  function updatePg(patch: Partial<PostgresForm>) {
    setPgForm((prev) => ({ ...prev, ...patch }));
    // A typed change: the listed databases may not belong to this connection any more.
    setDbChoice(null);
    invalidatePostgres();
  }

  /** The MySQL connection changed (or the source type): the tested listing and the pick no longer describe it. */
  function invalidateMysql() {
    invalidateSource();
    setMysqlSource(null);
    setSourceFailure('');
  }

  /** Edit the MySQL connection; whatever was tested no longer applies. */
  function updateMysql(patch: Partial<MysqlForm>) {
    setMysqlForm((prev) => ({ ...prev, ...patch }));
    // A typed change: the listed databases may not belong to this connection any more.
    setDbChoice(null);
    invalidateMysql();
  }

  /** The SQL Server connection changed (or the source type): the tested listing and the pick no longer describe it. */
  function invalidateMssql() {
    invalidateSource();
    setMssqlSource(null);
    setSourceFailure('');
  }

  /** Edit the SQL Server connection; whatever was tested no longer applies. */
  function updateMssql(patch: Partial<MssqlForm>) {
    setMssqlForm((prev) => ({ ...prev, ...patch }));
    // A typed change: the listed databases may not belong to this connection any more.
    setDbChoice(null);
    invalidateMssql();
  }

  /** The PocketBase connection changed (or the source type): the tested listing and the pick no longer describe it. */
  function invalidatePocketbase() {
    invalidateSource();
    setPocketbaseSource(null);
    setSourceFailure('');
  }

  /** Edit the PocketBase connection; whatever was tested no longer applies. */
  function updatePocketbase(patch: Partial<PocketbaseForm>) {
    setPocketbaseForm((prev) => ({ ...prev, ...patch }));
    invalidatePocketbase();
  }

  /** The Appwrite connection changed (or the source type): the tested listing and the pick no longer describe it. */
  function invalidateAppwrite() {
    invalidateSource();
    setAppwriteSource(null);
    setSourceFailure('');
  }

  /** Edit the Appwrite connection; whatever was tested no longer applies. */
  function updateAppwrite(patch: Partial<AppwriteForm>) {
    setAppwriteForm((prev) => ({ ...prev, ...patch }));
    // A typed change: the listed databases may not belong to this connection any more.
    setDbChoice(null);
    invalidateAppwrite();
  }

  /** The MongoDB connection changed (or the source type): the collections, the pick and the approval no longer apply. */
  function invalidateMongo() {
    dropSourceTest();
    setSourceFailure('');
    setMongoSource(null);
    setSelectedUnits(new Set());
    setProposalApproved(false);
  }

  /** Edit the MongoDB connection; whatever was tested no longer applies. */
  function updateMongo(patch: Partial<MongoForm>) {
    setMongoForm((prev) => ({ ...prev, ...patch }));
    // A typed change: the listed databases may not belong to this connection any more.
    setDbChoice(null);
    invalidateMongo();
  }

  /** The Couchbase connection changed (or the source type): the collections, the pick and the approval no longer apply. */
  function invalidateCouchbase() {
    dropSourceTest();
    setSourceFailure('');
    setCouchbaseSource(null);
    setSelectedUnits(new Set());
    setProposalApproved(false);
  }

  /** Edit the Couchbase connection; whatever was tested no longer applies. */
  function updateCouchbase(patch: Partial<CouchbaseForm>) {
    setCouchbaseForm((prev) => ({ ...prev, ...patch }));
    // A typed change: the listed databases may not belong to this connection any more.
    setDbChoice(null);
    invalidateCouchbase();
  }

  /** A new key file (or none): the collections, the pick and the approval belong to the old one. */
  function invalidateFirestore() {
    dropSourceTest();
    setFirestoreSource(null);
    setSelectedUnits(new Set());
    setProposalApproved(false);
  }

  /** Read the chosen key file in the browser. Its text stays in this dialog's memory until the run starts. */
  async function handleKeyFile(file: File | null) {
    invalidateFirestore();
    setKeyError('');
    setKeyText('');
    setKeyFileName(file?.name ?? '');
    if (!file) return;
    if (file.size > MAX_KEY_FILE_BYTES) {
      setKeyError('This file is too large to be a service account key.');
      return;
    }
    const text = await file.text();
    const parsed = readKeyFile(text);
    if (!parsed.ok) {
      setKeyError(parsed.error);
      return;
    }
    setKeyText(text);
    if (!importNameManual) setImportName(parsed.key.projectId);
  }

  // Optional sources are asked for each time the screen opens; a source the server does not offer is not shown.
  useEffect(() => {
    if (!open || view !== 'import' || reimportTarget || !targetTeamId) return;
    let cancelled = false;
    api.projects
      .migrationSources(targetTeamId)
      .then((r) => {
        if (cancelled) return;
        setFirestoreAvailable(r?.firestore === true);
        setPostgresAvailable(r?.postgres === true);
        setMongoAvailable(r?.mongodb === true);
        setMysqlAvailable(r?.mysql === true);
        setMssqlAvailable(r?.mssql === true);
        setPocketbaseAvailable(r?.pocketbase === true);
        setAppwriteAvailable(r?.appwrite === true);
        setCouchbaseAvailable(r?.couchbase === true);
      })
      .catch(() => {
        if (cancelled) return;
        setFirestoreAvailable(false);
        setPostgresAvailable(false);
        setMongoAvailable(false);
        setMysqlAvailable(false);
        setMssqlAvailable(false);
        setPocketbaseAvailable(false);
        setAppwriteAvailable(false);
        setCouchbaseAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, view, reimportTarget, targetTeamId]);
  const firestoreShown = firestoreAvailable && !reimportTarget;
  const postgresShown = postgresAvailable && !reimportTarget;
  const mongoShown = mongoAvailable && !reimportTarget;
  const mysqlShown = mysqlAvailable && !reimportTarget;
  const mssqlShown = mssqlAvailable && !reimportTarget;
  const pocketbaseShown = pocketbaseAvailable && !reimportTarget;
  const appwriteShown = appwriteAvailable && !reimportTarget;
  const couchbaseShown = couchbaseAvailable && !reimportTarget;
  useEffect(() => {
    if (view !== 'import') return;
    if (
      (!firestoreShown && migrationSource === 'firestore') ||
      (!postgresShown && migrationSource === 'postgresql') ||
      (!mongoShown && migrationSource === 'mongodb') ||
      (!mysqlShown && (migrationSource === 'mysql' || migrationSource === 'mariadb')) ||
      (!mssqlShown && migrationSource === 'mssql') ||
      (!pocketbaseShown && migrationSource === 'pocketbase') ||
      (!appwriteShown && migrationSource === 'appwrite') ||
      (!couchbaseShown && migrationSource === 'couchbase')
    ) {
      setMigrationSource('supabase');
    }
  }, [firestoreShown, postgresShown, mongoShown, mysqlShown, mssqlShown, pocketbaseShown, appwriteShown, couchbaseShown, migrationSource, view]);

  const redact = (text: string) => redactSecrets(text, [...secretsRef.current, ...runSecretsRef.current]);

  const stopEtaAnimation = useCallback(() => {
    if (etaRafRef.current != null) {
      cancelAnimationFrame(etaRafRef.current);
      etaRafRef.current = null;
    }
    etaLastTickSecRef.current = -1;
    importEtaStartMsRef.current = 0;
  }, []);

  const runEtaFrame = useCallback(() => {
    const start = importEtaStartMsRef.current;
    if (start === 0 || importPercentRef.current >= 100) {
      etaRafRef.current = null;
      return;
    }

    const tickSec = Math.max(0, Math.floor((Date.now() - start) / 1000));
    if (tickSec !== etaLastTickSecRef.current) {
      etaLastTickSecRef.current = tickSec;
      setImportEta(formatElapsedSeconds(tickSec));
    }

    etaRafRef.current = requestAnimationFrame(runEtaFrame);
  }, []);

  const ensureEtaRaf = useCallback(() => {
    if (etaRafRef.current == null) {
      etaRafRef.current = requestAnimationFrame(runEtaFrame);
    }
  }, [runEtaFrame]);

  const updatePercentAndEta = useCallback(
    (pct: number) => {
      importPercentRef.current = pct;
      setImportPercent(pct);

      const ai = activeImportRef.current;
      const startMs =
        ai?.status === 'running' && ai.startedAt ? ai.startedAt : importStartRef.current;
      importEtaStartMsRef.current = startMs;

      if (pct >= 100 || startMs === 0) {
        stopEtaAnimation();
        setImportEta('');
        return;
      }

      const secNow = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
      etaLastTickSecRef.current = secNow;
      setImportEta(formatElapsedSeconds(secNow));

      ensureEtaRaf();
    },
    [stopEtaAnimation, ensureEtaRaf],
  );

  useEffect(() => {
    return () => {
      eventSourceRef.current?.close();
      stopEtaAnimation();
    };
  }, [stopEtaAnimation]);

  // The form is prepared once for each opening: the progress of an import that runs meanwhile must
  // not empty what was typed, and its end must not replace the result with an empty form.
  const preparedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !reimportTarget) {
      preparedFor.current = null;
      return;
    }
    const opening = `${reimportTarget.projectId}:${reimportSource}`;
    const prepared = preparedFor.current === opening;
    preparedFor.current = opening;

    const runningSameProject =
      activeImport?.status === 'running' &&
      reimportTarget.projectId === activeImport.projectId;

    if (runningSameProject) {
      setView('importing');
      setImportProjectName(activeImport.projectName);
      updatePercentAndEta(activeImport.percent);
      if (activeImport.strategy) setImportStrategy(activeImport.strategy);
      return;
    }
    if (prepared) return;

    if (reimportSource === 'zip') {
      setView('import-zip');
      setZipImportMode('override');
      setZipExistingProjectId(reimportTarget.projectId);
      setZipNameMode('existing');
      setZipNewName('');
      setZipFile(null);
      return;
    }

    setView('import');
    setImportName(reimportTarget.projectName);
    setImportNameManual(true);
    setValidated(false);
    setSupabaseUrl('');
    setServiceRoleKey('');
    setDatabasePassword('');
    setSourceTables(null);
    setSelectedTables(new Set());
  }, [
    open,
    reimportTarget?.projectId,
    reimportTarget?.projectName,
    reimportSource,
    activeImport?.status,
    activeImport?.projectId,
    activeImport?.projectName,
    activeImport?.percent,
    activeImport?.strategy,
    updatePercentAndEta,
  ]);

  // Belt-and-suspenders: whenever the dialog closes with a running import,
  // ensure the toast becomes visible regardless of how the close happened.
  useEffect(() => {
    if (!open && activeImport?.status === 'running') {
      setModalShowingImport(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Register the reopen callback so the toast can reopen this dialog
  useEffect(() => {
    const reopenFn = () => {
      const current = activeImportRef.current;
      if (current && current.status === 'running') {
        setView('importing');
        setImportProjectName(current.projectName);
        updatePercentAndEta(current.percent);
        onOpenChange(true);
      }
    };

    setOnReopenModal(reopenFn);
    return () => setOnReopenModal(null);
  }, [onOpenChange, setOnReopenModal, updatePercentAndEta]);

  // Keep ETA / percent / strategy in sync while import runs (including when modal is minimized).
  useEffect(() => {
    if (!activeImport) return;
    if (activeImport.status === 'failed') {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = activeImport.percent;
      return;
    }
    updatePercentAndEta(activeImport.percent);
    if (activeImport.strategy) setImportStrategy(activeImport.strategy);
  }, [
    activeImport?.jobId,
    activeImport?.percent,
    activeImport?.status,
    activeImport?.startedAt,
    activeImport?.strategy,
    updatePercentAndEta,
    stopEtaAnimation,
  ]);

  // While no local stream is open (the dialog was minimised and reopened), the shared
  // tracker feeds the console and finishes the run.
  useEffect(() => {
    if (view !== 'importing' || !activeImport) return;
    if (eventSourceRef.current) return; // local SSE is active, skip

    if (activeImport.status === 'completed' && activeImport.result) {
      const progress = normalizeImportProgressData(activeImport.result);
      log(
        migrationSource === 'firestore'
          ? firestoreResultLines(progress)
          : isMongo
            ? mongoResultLines(progress)
            : isCouchbase
              ? couchbaseResultLines(progress)
              : isPostgres
              ? postgresResultLines(progress)
              : isMysql
                ? mysqlResultLines(progress)
                : isMssql
                  ? mssqlResultLines(progress)
                  : isPocketbase
                    ? pocketbaseResultLines(progress)
                    : isAppwrite
                      ? appwriteResultLines(progress)
                      : resultLines(progress, { sync: reimportMode === 'sync' }),
      );
      setImportResult(progress);
      setImportProjectName(activeImport.projectName);
      if (activeImport.projectId) setImportProjectId(activeImport.projectId);
      clearSourceSecrets();
      setView('result');
      return;
    }

    if (activeImport.status === 'failed') {
      logProgress({ step: 'failed', detail: '', error: activeImport.error || 'Import failed' });
      setLastRunFailed(true);
      setView('import');
      return;
    }

    if (activeImport.status !== 'running') return;
    logProgress({ step: activeImport.step as ImportJobProgressEvent['step'], detail: activeImport.detail, strategy: activeImport.strategy });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    view,
    activeImport?.step,
    activeImport?.percent,
    activeImport?.detail,
    activeImport?.status,
    activeImport?.result,
    activeImport?.projectId,
    activeImport?.projectName,
  ]);

  function resetState() {
    setBatch(null);
    batchStopRef.current = false;
    setView('db-type');
    setDatabaseType(null);
    setAdvisorTemplate(null);
    setName('');
    setDescription('');
    setDbPassword('');
    setComputeTier('shared');
    setDataAccess(serverDataAccess);
    setSupabaseUrl('');
    setServiceRoleKey('');
    setDatabasePassword('');
    setImportName('');
    setImportNameManual(false);
    dropSourceTest();
    setValidated(false);
    setTableCount(0);
    setSourceTables(null);
    setSourceCatalog('api');
    setSelectedTables(new Set());
    setSchemaChoice({ indexes: true, foreignKeys: true });
    setMigrationSource(DEFAULT_MIGRATION_SOURCE);
    setKeyText('');
    setKeyFileName('');
    setKeyError('');
    setPgForm(EMPTY_POSTGRES_FORM);
    setPgSource(null);
    pgTrustLoggedRef.current = false;
    setMongoForm(EMPTY_MONGO_FORM);
    setMongoSource(null);
    setMysqlForm(EMPTY_MYSQL_FORM);
    setMysqlSource(null);
    mysqlTrustLoggedRef.current = false;
    setMssqlForm(EMPTY_MSSQL_FORM);
    setMssqlSource(null);
    mssqlTrustLoggedRef.current = false;
    setPocketbaseForm(EMPTY_POCKETBASE_FORM);
    setPocketbaseSource(null);
    pocketbaseTrustLoggedRef.current = false;
    setAppwriteForm(EMPTY_APPWRITE_FORM);
    setAppwriteSource(null);
    appwriteTrustLoggedRef.current = false;
    setCouchbaseForm(EMPTY_COUCHBASE_FORM);
    setCouchbaseSource(null);
    couchbaseTrustLoggedRef.current = false;
    setDbChoice(null);
    setFirestoreSource(null);
    setSelectedUnits(new Set());
    setProposalApproved(false);
    setLastRunFailed(false);
    setConsoleLines([]);
    progressCursorRef.current = null;
    runSecretsRef.current = [];
    setImportPercent(0);
    importPercentRef.current = 0;
    setImportEta('');
    setImportStrategy('');
    importStartRef.current = 0;
    stopEtaAnimation();
    setImportResult(null);
    setImportProjectName('');
    setImportProjectId(null);
    setZipFile(null);
    setZipImportMode('duplicate');
    setZipNameMode('existing');
    setZipNewName('');
    setZipExistingProjectId('');
    setZipConfirmName('');
    setTeamProjects([]);
    setZipImporting(false);
    setLoading(false);
    setCancelling(false);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
  }

  async function handleValidateSupabase() {
    if (!supabaseUrl.trim() || !serviceRoleKey.trim()) return;
    const host = sourceHost(supabaseUrl);
    const passwordGiven = databasePassword.trim() !== '';
    invalidateSource();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to Supabase at ${host || 'the given URL'}${passwordGiven ? ', with the database password for a direct connection' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validateSupabase(
        supabaseUrl.replace(/\/+$/, ''),
        serviceRoleKey,
        databasePassword,
      );
      if (!isCurrent()) return;
      setValidated(true);
      setTableCount(result.tableCount);
      if (Array.isArray(result.tables)) {
        setSourceTables(result.tables);
        // Default: everything, so nothing is left behind unless someone unticks it.
        setSelectedTables(new Set(result.tables.map(tableKey)));
      }
      setSourceCatalog(result.catalog ?? 'api');
      if (!importNameManual && result.projectName) {
        setImportName(result.projectName);
      }
      log(validationLines(result, host, passwordGiven));
      toast.success(`Connected. Found ${result.tableCount} tables.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setValidated(false);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  async function handleValidateFirestore() {
    if (!keyFile || !keyText) return;
    invalidateFirestore();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      { level: 'info', text: `Connecting to Firestore (project ${keyFile.projectId}) as ${keyFile.clientEmail}` },
    ]);
    try {
      const result = await api.projects.validateFirestore(keyText, targetTeamId);
      if (!isCurrent()) return;
      setFirestoreSource(result);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedUnits(new Set(result.collections.map((c) => unitKey(c.unit))));
      if (!importNameManual && result.projectName) setImportName(result.projectName);
      log(firestoreValidationLines(result.collections, result.sourceProjectId));
      toast.success(`Connected. Found ${result.collections.length} collection${result.collections.length === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  /** A test without a database answered the server's databases: show them to pick one. */
  function showDatabaseList(source: DatabaseListSource, product: string, result: DatabaseListResult) {
    setDbChoice(listChoice(source, result));
    log(databaseListLines(result, { product, source }));
    const n = result.databases.length;
    const noun = source === 'couchbase' ? 'bucket' : 'database';
    if (n === 0) toast.warning(`Connected, but this login can see no ${noun}s.`);
    else toast.success(`Connected. Pick ${supportsBatch(source) && n > 1 ? 'one or more' : 'one'} of ${n}${result.moreDatabases ? '+' : ''} ${noun}${n === 1 ? '' : 's'}.`);
  }

  /** A database picked from the list: it fills the form and the connection is tested again for it. */
  function pickSourceDatabase(source: DatabaseListSource, name: string | null) {
    setDbChoice((c) => (c ? pickDatabase(c, name) : c));
    const value = name ?? '';
    switch (source) {
      case 'postgres': {
        const form = { ...pgForm, database: value };
        setPgForm(form);
        void handleValidatePostgres(form);
        break;
      }
      case 'mysql': {
        const form = { ...mysqlForm, database: value };
        setMysqlForm(form);
        void handleValidateMysql(form);
        break;
      }
      case 'mssql': {
        const form = { ...mssqlForm, database: value };
        setMssqlForm(form);
        void handleValidateMssql(form);
        break;
      }
      case 'mongodb': {
        const form = { ...mongoForm, database: value };
        setMongoForm(form);
        void handleValidateMongo(form);
        break;
      }
      case 'couchbase': {
        const form = { ...couchbaseForm, bucket: value };
        setCouchbaseForm(form);
        void handleValidateCouchbase(form);
        break;
      }
      case 'appwrite': {
        const form = { ...appwriteForm, databaseId: value };
        setAppwriteForm(form);
        void handleValidateAppwrite(form);
        break;
      }
    }
  }

  /** "Change database": back to the list; the picked database and what was tested for it no longer apply. */
  function changeSourceDatabase(source: DatabaseListSource) {
    setDbChoice((c) => (c ? changeDatabase(c) : c));
    switch (source) {
      case 'postgres':
        setPgForm((f) => ({ ...f, database: '' }));
        invalidatePostgres();
        break;
      case 'mysql':
        setMysqlForm((f) => ({ ...f, database: '' }));
        invalidateMysql();
        break;
      case 'mssql':
        setMssqlForm((f) => ({ ...f, database: '' }));
        invalidateMssql();
        break;
      case 'mongodb':
        setMongoForm((f) => ({ ...f, database: '' }));
        invalidateMongo();
        break;
      case 'couchbase':
        setCouchbaseForm((f) => ({ ...f, bucket: '' }));
        invalidateCouchbase();
        break;
      case 'appwrite':
        break;
    }
  }

  /** Tick or untick databases of a list that can run several (PostgreSQL, MySQL, SQL Server). */
  function tickSourceDatabases(names: string[], on: boolean) {
    if (!dbChoice) return;
    const next = names.length === 1 ? togglePicked(dbChoice, names[0], on) : setPickedMany(dbChoice, names, on);
    setDbChoice(next);
    // Two or more: the name field becomes an optional prefix, so a name filled in from an earlier pick goes.
    if (next.pickedMany.length >= 2 && !importNameManual) setImportName('');
  }

  /** The list's checkboxes for a source that can run several databases. */
  function multiPick(source: BatchSource): MultiPick {
    return {
      onToggle: (name, on) => tickSourceDatabases([name], on),
      onSetMany: (names, on) => tickSourceDatabases(names, on),
      onContinue: (name) => pickSourceDatabase(source, name),
    };
  }

  async function handleValidatePostgres(formArg?: PostgresForm) {
    const form = formArg ?? pgForm;
    if (connectionProblem(form)) return;
    const display = connectionDisplay(form);
    invalidatePostgres();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to PostgreSQL${display ? ` at ${display}` : ''}${form.trustCertificate ? ', trusting the server certificate' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validatePostgres(connectionInput(form), targetTeamId);
      if (!isCurrent()) return;
      if (isDatabaseList(result)) {
        showDatabaseList('postgres', 'PostgreSQL', result);
        return;
      }
      setPgSource(result);
      setValidated(true);
      setTableCount(result.tableCount);
      setSourceTables(result.tables);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedTables(new Set(result.tables.map(tableKey)));
      if (!importNameManual && result.database) setImportName(result.database.slice(0, 64));
      log(postgresValidationLines(result));
      toast.success(`Connected. Found ${result.tableCount} table${result.tableCount === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setSourceFailure(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  async function handleValidateMysql(formArg?: MysqlForm) {
    const form = formArg ?? mysqlForm;
    if (mysqlConnectionProblem(form)) return;
    const display = mysqlConnectionDisplay(form);
    invalidateMysql();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to MySQL${display ? ` at ${display}` : ''}${form.trustCertificate ? ', trusting the server certificate' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validateMysql(mysqlConnectionInput(form), targetTeamId);
      if (!isCurrent()) return;
      if (isDatabaseList(result)) {
        showDatabaseList('mysql', 'MySQL', result);
        return;
      }
      setMysqlSource(result);
      setValidated(true);
      setTableCount(result.tableCount);
      setSourceTables(result.tables);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedTables(new Set(result.tables.map(tableKey)));
      if (!importNameManual && result.database) setImportName(result.database.slice(0, 64));
      log(mysqlValidationLines(result));
      toast.success(`Connected. Found ${result.tableCount} table${result.tableCount === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setSourceFailure(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  async function handleValidateMssql(formArg?: MssqlForm) {
    const form = formArg ?? mssqlForm;
    if (mssqlConnectionProblem(form)) return;
    const display = mssqlConnectionDisplay(form);
    invalidateMssql();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to SQL Server${display ? ` at ${display}` : ''}${form.trustCertificate ? ', trusting the server certificate' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validateMssql(mssqlConnectionInput(form), targetTeamId);
      if (!isCurrent()) return;
      if (isDatabaseList(result)) {
        showDatabaseList('mssql', 'SQL Server', result);
        return;
      }
      setMssqlSource(result);
      setValidated(true);
      setTableCount(result.tableCount);
      setSourceTables(result.tables);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedTables(new Set(result.tables.map(tableKey)));
      if (!importNameManual && result.database) setImportName(result.database.slice(0, 64));
      log(mssqlValidationLines(result));
      toast.success(`Connected. Found ${result.tableCount} table${result.tableCount === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setSourceFailure(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  async function handleValidatePocketbase() {
    if (pocketbaseProblem) return;
    const display = pocketbaseConnectionDisplay(pocketbaseForm);
    invalidatePocketbase();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to PocketBase${display ? ` at ${display}` : ''}${pocketbaseForm.trustCertificate ? ', trusting the server certificate' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validatePocketbase(pocketbaseConnectionInput(pocketbaseForm), targetTeamId);
      if (!isCurrent()) return;
      setPocketbaseSource(result);
      setValidated(true);
      setTableCount(result.tableCount);
      setSourceTables(result.tables);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedTables(new Set(result.tables.map(tableKey)));
      if (!importNameManual && result.database) setImportName(result.database.slice(0, 64));
      log(pocketbaseValidationLines(result));
      toast.success(`Connected. Found ${result.tableCount} collection${result.tableCount === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setSourceFailure(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  async function handleValidateAppwrite(formArg?: AppwriteForm) {
    const form = formArg ?? appwriteForm;
    if (appwriteConnectionProblem(form)) return;
    const display = appwriteConnectionDisplay(form);
    invalidateAppwrite();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to Appwrite${display ? ` at ${display}` : ''}${form.trustCertificate ? ', trusting the server certificate' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validateAppwrite(appwriteConnectionInput(form), targetTeamId);
      if (!isCurrent()) return;
      setAppwriteSource(result);
      // Tested without a database ID (every database is copied): its databases are offered to pick one instead.
      if (!form.databaseId.trim()) setDbChoice(appwriteChoice(result));
      setValidated(true);
      setTableCount(result.tableCount);
      setSourceTables(result.tables);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedTables(new Set(result.tables.map(tableKey)));
      if (!importNameManual && result.database) setImportName(result.database.slice(0, 64));
      log(appwriteValidationLines(result));
      toast.success(`Connected. Found ${result.tableCount} collection${result.tableCount === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setSourceFailure(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  async function handleValidateMongo(formArg?: MongoForm) {
    const form = formArg ?? mongoForm;
    if (mongoConnectionProblem(form)) return;
    const display = mongoConnectionDisplay(form);
    invalidateMongo();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to MongoDB${display ? ` at ${display}` : ''}${form.trustCertificate ? ', trusting the server certificate' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validateMongo(mongoConnectionInput(form), targetTeamId);
      if (!isCurrent()) return;
      if (isDatabaseList(result)) {
        showDatabaseList('mongodb', 'MongoDB', result);
        return;
      }
      setMongoSource(result);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedUnits(new Set(result.collections.map((c) => unitKey(c.unit))));
      if (!importNameManual && result.database) setImportName(result.database.slice(0, 64));
      log(mongoValidationLines(result));
      toast.success(`Connected. Found ${result.collectionCount} collection${result.collectionCount === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setSourceFailure(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  async function handleValidateCouchbase(formArg?: CouchbaseForm) {
    const form = formArg ?? couchbaseForm;
    if (couchbaseConnectionProblem(form)) return;
    const display = couchbaseConnectionDisplay(form);
    invalidateCouchbase();
    const isCurrent = sourceTests.next();
    setValidating(true);
    log([
      { level: 'step', text: 'Source' },
      {
        level: 'info',
        text: `Connecting to Couchbase${display ? ` at ${display}` : ''}${form.trustCertificate ? ', trusting the cluster certificate' : ''}`,
      },
    ]);
    try {
      const result = await api.projects.validateCouchbase(couchbaseConnectionInput(form), targetTeamId);
      if (!isCurrent()) return;
      if (isDatabaseList(result)) {
        showDatabaseList('couchbase', 'Couchbase', result);
        return;
      }
      setCouchbaseSource(result);
      // Default: everything, so nothing is left behind unless someone unticks it.
      setSelectedUnits(new Set(result.collections.map((c) => unitKey(c.unit))));
      if (!importNameManual && result.bucket) setImportName(result.bucket.slice(0, 64));
      log(couchbaseValidationLines(result));
      toast.success(`Connected. Found ${result.collectionCount} collection${result.collectionCount === 1 ? '' : 's'}.`);
    } catch (err: any) {
      if (!isCurrent()) return;
      const message = redact(err?.message || 'Connection failed');
      log([{ level: 'error', text: `Validation failed: ${message}` }]);
      toast.error(message);
      setSourceFailure(message);
    } finally {
      if (isCurrent()) setValidating(false);
    }
  }

  function hasUnsavedChanges(): boolean {
    // 'db-type' is included so a name typed on step 2 is not silently lost
    // after navigating back to step 1 and closing.
    if (view !== 'db-type' && view !== 'create' && view !== 'import' && view !== 'import-zip') {
      return false;
    }
    return (
      name.trim() !== '' ||
      description.trim() !== '' ||
      dbPassword.trim() !== '' ||
      supabaseUrl.trim() !== '' ||
      serviceRoleKey.trim() !== '' ||
      databasePassword.trim() !== '' ||
      keyText !== '' ||
      pgForm.connectionString.trim() !== '' ||
      pgForm.password !== '' ||
      pgForm.host.trim() !== '' ||
      pgForm.database.trim() !== '' ||
      pgForm.user.trim() !== '' ||
      pgForm.caCertificate.trim() !== '' ||
      couchbaseForm.password !== '' ||
      couchbaseForm.connectionString.trim() !== '' ||
      couchbaseForm.host.trim() !== '' ||
      (!reimportTarget && importName.trim() !== '') ||
      zipFile !== null ||
      zipNewName.trim() !== ''
    );
  }

  async function handleOpenChange(isOpen: boolean) {
    if (!isOpen) {
      // A run over several databases is driven from this window: it closes once the run ends or is stopped.
      if (batchRunning) {
        toast.info('Stop the migrations first, or wait until the last database ends.');
        return;
      }
      if (view === 'importing') {
        dismissedDuringImportRef.current = true;
        eventSourceRef.current?.close();
        eventSourceRef.current = null;
        // The job has the credentials (sealed); a minimised dialog does not need them.
        clearSourceSecrets();
        setModalShowingImport(false);
        onOpenChange(false);
        return;
      }
      if (
        hasUnsavedChanges() &&
        !(await confirmDialog({
          title: 'Unsaved changes',
          description: 'You have unsaved changes. Discard them and close?',
          confirmText: 'Discard',
          destructive: true,
        }))
      ) {
        return;
      }
      resetState();
    }
    onOpenChange(isOpen);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    const startedAt = Date.now();
    try {
      const relational = (databaseType ?? 'RELATIONAL') === 'RELATIONAL';
      const project = await api.projects.create({
        name,
        description: description || undefined,
        teamId: targetTeamId,
        databaseType: databaseType ?? 'RELATIONAL',
        dbPassword: dbPassword.trim() || undefined,
        computeTier,
        region: 'eu-central',
        ...(relational ? { dataAccess } : {}),
        ...(relational && advisorTemplate && createStarter ? { starter: advisorTemplate.templateKey } : {}),
      }, { async: true });
      // Async create (#331): a 202 brings the project back in PROVISIONING within a second or
      // two; its page shows the setup steps live. An API with async off answers when ready.
      if (project.status === 'PROVISIONING') {
        toast.success(`Setting up "${project.name}"…`);
      } else {
        toast.success(`Project "${project.name}" created`);
      }
      resetState();
      onCreated();
      onOpenChange(false);
      router.push(`/dashboard/projects/${project.id}`);
    } catch (err: any) {
      // A gateway timeout or 5xx can arrive after the server already created the project.
      // Look it up by name before reporting failure, so nobody retries into a duplicate.
      const uncertain = !err?.status || err.status >= 500;
      if (uncertain && targetTeamId) {
        // The server may still be provisioning (it can take minutes): keep the dialog busy and
        // look again every 5 s for up to 4 minutes, with a visible message, before giving up.
        const loadingId = toast.loading('Still creating the project, this can take a few minutes…');
        {
          for (let i = 0; i < 48; i++) {
            try {
              const existing = (await api.projects.list(targetTeamId)).find((p) => createdByThisRequest(p, name, startedAt));
              if (existing) {
                // A PROVISIONING project is opened at once: its page polls the setup status.
                toast.success(
                  existing.status === 'PROVISIONING'
                    ? `Setting up "${existing.name}"…`
                    : `Project "${existing.name}" was created (the server answered slowly)`,
                  { id: loadingId },
                );
                resetState();
                onCreated();
                onOpenChange(false);
                router.push(`/dashboard/projects/${existing.id}`);
                return;
              }
            } catch {
              /* keep looking */
            }
            await new Promise((r) => setTimeout(r, 5000));
          }
          toast.dismiss(loadingId);
        }
      }
      toast.error(
        err?.message ||
          'Creating the project is taking longer than expected. Check the project list before trying again; it may still appear.',
      );
    } finally {
      setLoading(false);
    }
  }

  /** The plan written to the console when a run starts: what is read, what is created, what is left out. */
  function planLines(): ConsoleEntry[] {
    const host = sourceHost(supabaseUrl);
    const out: ConsoleEntry[] = [{ level: 'step', text: 'Plan' }];
    out.push({
      level: 'info',
      text: `Source: Supabase at ${host || 'the given URL'} (${sourceCatalog === 'direct' ? 'direct database connection' : databasePassword.trim() ? 'API, database password supplied' : 'API only'})`,
    });
    out.push({
      level: 'info',
      text: reimportTarget
        ? `Target: existing project "${reimportTarget.projectName}" (${reimportMode === 'sync' ? 'sync: only what the source gained' : 'full re-import'})`
        : `Target: new project "${importName.trim()}" with a relational database (PostgreSQL)`,
    });
    if (sourceTables) {
      const sum = summarizeSelection(sourceTables, selectedTables, activeSchemaChoice);
      const rows = sum.rowsUnknown === sum.tables ? '' : `, about ${sum.rows.toLocaleString('en-US')} rows${sum.rowsUnknown ? ` (${sum.rowsUnknown} not counted)` : ''}`;
      out.push({ level: 'info', text: `Tables: ${sum.tables} of ${sourceTables.length} selected${rows}` });
      out.push(...schemaPlanLines(sum));
      for (const cut of (foreignKeysOn ? cutReferences(sourceTables, selectedTables) : []).slice(0, 20)) {
        out.push({ level: 'warn', text: `Foreign key ${cut.from} → ${cut.to} will be left out: ${cut.to} is not selected` });
      }
      const external = foreignKeysOn ? externalReferences(sourceTables, selectedTables) : [];
      if (external.length > 0) {
        out.push({
          level: 'info',
          text: `${external.length} foreign key(s) point outside the public schema (for example ${external[0].from} → ${external[0].to}); keys to auth.users are left out because users live in the project's identity service`,
        });
      }
    }
    if (!databasePassword.trim()) {
      out.push({
        level: 'warn',
        text: 'No database password: tables are rebuilt from the API with their primary keys only. Secondary indexes, unique constraints and foreign keys need the direct connection.',
      });
    }
    out.push({ level: 'info', text: 'Users and storage are migrated in full.' });
    return out;
  }

  async function handleImport(e: React.FormEvent) {
    e.preventDefault();
    if (!canStart) return;
    if (batchSource && batchDbs) {
      await handleImportBatch(batchSource, batchDbs.map((d) => d.name), batchNames);
      return;
    }
    if (migrationSource === 'firestore') {
      await handleImportFirestore();
      return;
    }
    if (isPostgres) {
      await handleImportPostgres();
      return;
    }
    if (isMysql) {
      await handleImportMysql();
      return;
    }
    if (isMssql) {
      await handleImportMssql();
      return;
    }
    if (isPocketbase) {
      await handleImportPocketbase();
      return;
    }
    if (isAppwrite) {
      await handleImportAppwrite();
      return;
    }
    if (isMongo) {
      await handleImportMongo();
      return;
    }
    if (isCouchbase) {
      await handleImportCouchbase();
      return;
    }
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = !!reimportTarget;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = [serviceRoleKey, databasePassword].filter((v) => v.trim() !== '');
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(planLines());
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    const tables = sourceTables ? selectionForApi(sourceTables, selectedTables) : undefined;

    try {
      const result = await api.projects.importFromSupabase({
        supabaseUrl: supabaseUrl.replace(/\/+$/, ''),
        serviceRoleKey,
        ...(databasePassword.trim() ? { databasePassword: databasePassword.trim() } : {}),
        name: reimportTarget?.projectName ?? importName,
        teamId: targetTeamId,
        ...(reimportTarget
          ? { existingProjectId: reimportTarget.projectId }
          : {}),
        ...(reimportMode === 'sync'
          ? { mode: 'sync' as const, ...(repairKeys ? { repairKeys: true } : {}) }
          : {}),
        ...(tables ? { tables } : {}),
        // Only the schema copy (with the password) reads these; a sync copies rows only.
        ...(schemaChoiceApplies
          ? { includeIndexes: schemaChoice.indexes !== false, includeForeignKeys: schemaChoice.foreignKeys !== false }
          : {}),
      });

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([
        {
          level: 'success',
          text: `Job ${result.jobId} queued for ${result.reimport ? 'the existing' : 'the new'} project "${result.project.name}"`,
        },
      ]);

      // Always start global tracking so the job is persisted and the context SSE runs.
      startTracking(
        result.jobId,
        result.project.name,
        onCreated,
        importStartRef.current,
        result.project.id,
      );

      // Only mark the modal as "showing import" if the dialog wasn't dismissed
      // while the API call was in-flight (race condition guard).
      if (!dismissedDuringImportRef.current) {
        setModalShowingImport(true);
      }

      // Local SSE is only needed while the modal is open.
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const rawProgress = data?.progress ?? data?.result ?? data;
          const normalized = normalizeImportProgressData(rawProgress);
          // A server message that echoed a credential never reaches the screen or the saved log.
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };

          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }

          log(resultLines(progress, { sync: reimportMode === 'sync' }));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const hasIssues =
            progress.warnings.length > 0 ||
            progress.database.failedTables.length > 0 ||
            progress.auth.skipped > 0;
          const listed = progress.warnings.length;
          if (hasIssues) {
            toast.warning(
              listed > 0
                ? `Migration finished with ${listed} message${listed === 1 ? '' : 's'}. See the console.`
                : 'Migration finished with some issues. See the console.',
              { duration: 8000 },
            );
          } else {
            toast.success(
              reimportTarget
                ? `Re-import completed for "${result.project.name}"`
                : `Project "${result.project.name}" migrated from Supabase`,
            );
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          setLastRunFailed(true);
          setView('import');
        },
      });

      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /**
   * Start a run over several databases (lib/migration-batch.ts): one new project per database, started one after the
   * other from this window because the server runs one migration per team at a time. Each database is tested with its
   * name, started (every table; MongoDB and Couchbase: the proposal approved for every collection, through the same
   * request builders as a single pick), and followed until its job ends; a failure is recorded and the next one starts.
   */
  async function handleImportBatch(source: BatchSource, databases: string[], projectNames: string[]) {
    // The run keeps its own copy of the connection; the dialog's copy is cleared now, the run's when it ends.
    const pg = pgForm;
    const my = mysqlForm;
    const ms = mssqlForm;
    const mo = mongoForm;
    const cb = couchbaseForm;
    const choice = schemaChoice;
    const teamId = targetTeamId;
    const noun = databaseNoun(source);
    const documents = isDocumentBatch(source);
    const product =
      source === 'postgres'
        ? 'PostgreSQL'
        : source === 'mssql'
          ? 'SQL Server'
          : source === 'mongodb'
            ? 'MongoDB'
            : source === 'couchbase'
              ? 'Couchbase'
              : migrationSource === 'mariadb'
                ? 'MariaDB'
                : 'MySQL';
    const secrets =
      source === 'postgres'
        ? connectionSecrets(pg)
        : source === 'mysql'
          ? mysqlConnectionSecrets(my)
          : source === 'mssql'
            ? mssqlConnectionSecrets(ms)
            : source === 'mongodb'
              ? mongoConnectionSecrets(mo)
              : couchbaseConnectionSecrets(cb);
    clearSourceSecrets();
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = secrets;
    batchStopRef.current = false;
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    setSourceFailure('');
    setLastRunFailed(false);
    setImportResult(null);
    setImportProjectId(null);
    setImportProjectName('');
    const initial = newBatch(databases, projectNames);
    setBatch(initial);
    setView('importing');
    log([
      { level: 'step', text: 'Plan' },
      {
        level: 'info',
        text: documents
          ? `${databases.length} ${product} ${noun}s, every collection of each in its proposed layout (not reviewed), into ${databases.length} new projects, one after the other`
          : `${databases.length} ${product} databases, every table of each, into ${databases.length} new projects, one after the other`,
      },
      ...databases.map((d, i): ConsoleEntry => ({ level: 'info', text: `${d} → new project "${projectNames[i]}"` })),
    ]);

    let projectId = '';
    const resultLinesOf = (p: ImportProgressData) =>
      source === 'postgres'
        ? postgresResultLines(p)
        : source === 'mysql'
          ? mysqlResultLines(p)
          : source === 'mssql'
            ? mssqlResultLines(p)
            : source === 'mongodb'
              ? mongoResultLines(p)
              : couchbaseResultLines(p);
    // MongoDB and Couchbase: the proposal each validate answered, approved for every collection, until its start.
    const proposals = new Map<string, Extract<DocumentBatchProposal, { ok: true }> & { version?: string }>();

    /** Validate one MongoDB database or Couchbase bucket and keep its default proposal; a reason when it needs a review. */
    const validateDocuments = async (database: string): Promise<{ tables: number; problem?: string }> => {
      const r =
        source === 'mongodb'
          ? await api.projects.validateMongo(mongoConnectionInput({ ...mo, database }), teamId)
          : await api.projects.validateCouchbase(couchbaseConnectionInput({ ...cb, bucket: database }), teamId);
      if (isDatabaseList(r)) throw new Error(`The server listed its ${noun}s instead of testing this one.`);
      const lines: ConsoleEntry[] = [
        {
          level: 'success',
          text: `Connected to ${database}: ${r.version}, ${r.collectionCount} collection${r.collectionCount === 1 ? '' : 's'}${r.sizeBytes != null ? `, ${formatBytes(r.sizeBytes)}` : ''}`,
        },
      ];
      if (r.writeWarning) lines.push({ level: 'warn', text: r.writeWarning });
      for (const w of r.warnings) lines.push({ level: 'warn', text: w });
      lines.push(...notMigratedLines(r.proposal.notMigrated));
      const picked = documentBatchProposal(r, noun);
      if (!picked.ok) {
        log([...lines, { level: 'error', text: picked.reason }]);
        return { tables: r.collections.length, problem: picked.reason };
      }
      log([...lines, { level: 'info', text: `Proposal approved without a review: all ${r.collections.length} collection${r.collections.length === 1 ? '' : 's'}` }]);
      proposals.set(database, { ...picked, version: r.version });
      return { tables: r.collections.length };
    };

    /** Start one MongoDB database or Couchbase bucket with its kept proposal, through the single pick's request builder. */
    const startDocuments = async (database: string, name: string) => {
      const picked = proposals.get(database);
      if (!picked) throw new Error(`The ${noun} was not tested before its start.`);
      log(
        source === 'mongodb'
          ? mongoPlanLines({
              display: mongoConnectionDisplay({ ...mo, database }),
              version: picked.version,
              targetName: name,
              proposal: picked.proposal,
              summary: picked.summary,
              trusted: mo.trustCertificate,
            })
          : couchbasePlanLines({
              display: couchbaseConnectionDisplay({ ...cb, bucket: database }),
              version: picked.version,
              targetName: name,
              proposal: picked.proposal,
              summary: picked.summary,
              trusted: cb.trustCertificate,
            }),
      );
      return source === 'mongodb'
        ? api.projects.importFromMongo(mongoImportBody({ ...mo, database }, { teamId, name, proposal: picked.proposal }))
        : api.projects.importFromCouchbase(couchbaseImportBody({ ...cb, bucket: database }, { teamId, name, proposal: picked.proposal }));
    };

    const final = await runMigrationBatch(initial, {
      noun,
      unitsNoun: documents ? 'collections' : 'tables',
      validate: async (database) => {
        log([
          { level: 'step', text: `${noun === 'bucket' ? 'Bucket' : 'Database'} ${database}` },
          { level: 'info', text: `Testing the connection to ${database}` },
        ]);
        if (documents) return validateDocuments(database);
        const r =
          source === 'postgres'
            ? await api.projects.validatePostgres(connectionInput({ ...pg, database }), teamId)
            : source === 'mysql'
              ? await api.projects.validateMysql(mysqlConnectionInput({ ...my, database }), teamId)
              : await api.projects.validateMssql(mssqlConnectionInput({ ...ms, database }), teamId);
        if (isDatabaseList(r)) throw new Error('The server listed its databases instead of testing this one.');
        log([{ level: 'success', text: `Connected to ${database}: ${r.tableCount} table${r.tableCount === 1 ? '' : 's'}` }]);
        return { tables: r.tableCount };
      },
      start: async (database, name) => {
        const opts = { teamId, name, schemaChoice: choice };
        const result = documents
          ? await startDocuments(database, name)
          : source === 'postgres'
            ? await api.projects.importFromPostgres(importBody({ ...pg, database }, opts))
            : source === 'mysql'
              ? await api.projects.importFromMysql(mysqlImportBody({ ...my, database }, opts))
              : await api.projects.importFromMssql(mssqlImportBody({ ...ms, database }, opts));
        projectId = result.project.id;
        log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
        startTracking(result.jobId, result.project.name, onCreated, Date.now(), result.project.id);
        setModalShowingImport(true);
        return { jobId: result.jobId, projectId: result.project.id, projectName: result.project.name };
      },
      follow: (jobId, _index, onPercent) =>
        new Promise<BatchJobEnd>((resolve) => {
          progressCursorRef.current = null;
          let settled = false;
          const end = (e: BatchJobEnd) => {
            if (settled) return;
            settled = true;
            batchFollowEndRef.current = null;
            eventSourceRef.current?.close();
            eventSourceRef.current = null;
            resolve(e);
          };
          batchFollowEndRef.current = end;
          eventSourceRef.current = api.projects.streamImportProgress(jobId, {
            onState: (state) => {
              const line = queueStateLine(state);
              if (line) log([line]);
            },
            onProgress: (data) => {
              onPercent(data.percent || 0);
              logProgress(data);
            },
            onCompleted: (data) => {
              const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
              const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
              if (projectId) {
                try {
                  saveProjectSupabaseImportLog(projectId, progress);
                } catch {}
              }
              log(resultLinesOf(progress));
              onCreated();
              // Document sources also count their "Not migrated" lines (documents a copy skipped), as a single pick warns.
              const leftOut = documents ? (progress.notMigrated ?? []).filter((e) => e.kind !== 'security rules' && e.count > 0).length : 0;
              end({ kind: 'completed', issues: progress.warnings.length + progress.database.failedTables.length + leftOut });
            },
            onFailed: (error) => {
              const message = redact(error);
              logProgress({ step: 'failed', detail: '', error: message });
              // A job that ends because the person stopped the run was cancelled, not failed.
              end(batchStopRef.current ? { kind: 'stopped' } : { kind: 'failed', error: message });
            },
            // A 4xx ends the stream for good (drops and 5xx reconnect): the run cannot see this job end, so it moves on.
            onError: (err: Error & { status?: number }) => {
              if (err.status && err.status >= 400 && err.status < 500) {
                end({ kind: 'failed', error: `The progress of this migration could not be followed (${err.status}). Open its project to check it.` });
              }
            },
          });
          // Stopped while the start was on its way: that job is cancelled too (its new project is deleted).
          if (batchStopRef.current) {
            void api.projects.cancelImport(jobId).catch(() => undefined);
            end({ kind: 'stopped' });
          }
        }),
      onChange: setBatch,
      stopped: () => batchStopRef.current,
      sleep: (ms) => interruptibleSleep(ms, () => batchStopRef.current),
      redact,
    });

    clearSourceSecrets();
    const c = batchCounts(final);
    log([
      { level: 'step', text: 'Summary' },
      {
        level: c.failed || c.cancelled ? 'warn' : 'success',
        text: `${c.done} of ${c.total} ${noun}s migrated${c.failed ? `, ${c.failed} failed` : ''}${c.cancelled ? `, ${c.cancelled} not run` : ''}`,
      },
    ]);
    if (c.failed || c.cancelled) toast.warning(`${c.done} of ${c.total} ${noun}s migrated. The list shows the rest.`, { duration: 8000 });
    else toast.success(`${c.total} ${noun}s migrated, each into its own project`);
    onCreated();
    setView('result');
  }

  /** Start a Firestore run: the approved proposal and the key file go to the shared import queue. */
  async function handleImportFirestore() {
    if (!firestoreSource || !keyFile || !keyText) return;
    const proposal = approvedProposal(firestoreSource.proposal, selectedUnits);
    const summary = summarizeProposal(firestoreSource.proposal, firestoreSource.collections, selectedUnits);
    const serviceAccount = keyText;
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = keyFileSecrets(serviceAccount, keyFile);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(firestorePlanLines({ projectId: keyFile.projectId, targetName: importName.trim(), proposal, summary }));
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromFirestore({
        serviceAccount,
        teamId: targetTeamId,
        name: importName.trim(),
        proposal,
      });
      // The job holds the key (sealed); this dialog no longer needs its copy.
      setKeyText('');
      if (keyInputRef.current) keyInputRef.current.value = '';

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(firestoreResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0 || dataNotMigrated(progress.notMigrated) > 0) {
            toast.warning('Migration finished; some documents or fields did not come across. See the console.', {
              duration: 8000,
            });
          } else {
            toast.success(`Project "${result.project.name}" migrated from Firestore`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /** Start a PostgreSQL run: the connection and the picked tables go to the shared import queue. */
  async function handleImportPostgres() {
    setSourceFailure('');
    if (!pgSource || pgProblem || !sourceTables || !selectionSummary) return;
    const form = pgForm;
    const tables = selectionForApi(sourceTables, selectedTables);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = connectionSecrets(form);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(
      postgresPlanLines({
        display: connectionDisplay(form),
        version: pgSource.version,
        targetName: importName.trim(),
        selection: selectionSummary,
        tableTotal: sourceTables.length,
        cuts,
        trusted: form.trustCertificate,
      }),
    );
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromPostgres(
        importBody(form, { teamId: targetTeamId, name: importName.trim(), tables, schemaChoice }),
      );
      // The job holds the connection (sealed); this dialog no longer needs its copy.
      setPgForm((f) => ({ ...f, connectionString: '', password: '' }));

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(postgresResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0) {
            toast.warning(
              `Migration finished with ${issues} message${issues === 1 ? '' : 's'}. See the console.`,
              { duration: 8000 },
            );
          } else {
            toast.success(`Project "${result.project.name}" migrated from PostgreSQL`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setSourceFailure(message);
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setSourceFailure(message);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /** Start a MySQL run: the connection and the picked tables go to the shared import queue. */
  async function handleImportMysql() {
    setSourceFailure('');
    if (!mysqlSource || mysqlProblem || !sourceTables || !selectionSummary) return;
    const form = mysqlForm;
    const tables = selectionForApi(sourceTables, selectedTables);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = mysqlConnectionSecrets(form);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(
      mysqlPlanLines({
        display: mysqlConnectionDisplay(form),
        version: mysqlSource.version,
        targetName: importName.trim(),
        selection: selectionSummary,
        tableTotal: sourceTables.length,
        cuts,
        trusted: form.trustCertificate,
      }),
    );
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromMysql(
        mysqlImportBody(form, { teamId: targetTeamId, name: importName.trim(), tables, schemaChoice }),
      );
      // The job holds the connection (sealed); this dialog no longer needs its copy.
      setMysqlForm((f) => ({ ...f, connectionString: '', password: '' }));

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(mysqlResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0) {
            toast.warning(
              `Migration finished with ${issues} message${issues === 1 ? '' : 's'}. See the console.`,
              { duration: 8000 },
            );
          } else {
            toast.success(`Project "${result.project.name}" migrated from MySQL`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setSourceFailure(message);
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setSourceFailure(message);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /** Start a SQL Server run: the connection and the picked tables go to the shared import queue. */
  async function handleImportMssql() {
    setSourceFailure('');
    if (!mssqlSource || mssqlProblem || !sourceTables || !selectionSummary) return;
    const form = mssqlForm;
    const tables = selectionForApi(sourceTables, selectedTables);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = mssqlConnectionSecrets(form);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(
      mssqlPlanLines({
        display: mssqlConnectionDisplay(form),
        version: mssqlSource.version,
        targetName: importName.trim(),
        selection: selectionSummary,
        tableTotal: sourceTables.length,
        cuts,
        trusted: form.trustCertificate,
      }),
    );
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromMssql(
        mssqlImportBody(form, { teamId: targetTeamId, name: importName.trim(), tables, schemaChoice }),
      );
      // The job holds the connection (sealed); this dialog no longer needs its copy.
      setMssqlForm((f) => ({ ...f, connectionString: '', password: '' }));

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(mssqlResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0) {
            toast.warning(
              `Migration finished with ${issues} message${issues === 1 ? '' : 's'}. See the console.`,
              { duration: 8000 },
            );
          } else {
            toast.success(`Project "${result.project.name}" migrated from SQL Server`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setSourceFailure(message);
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setSourceFailure(message);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /** Start a PocketBase run: the connection and the picked collections go to the shared import queue. */
  async function handleImportPocketbase() {
    setSourceFailure('');
    if (!pocketbaseSource || pocketbaseProblem || !sourceTables || !selectionSummary) return;
    const form = pocketbaseForm;
    const tables = selectionForApi(sourceTables, selectedTables);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = pocketbaseConnectionSecrets(form);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(
      pocketbasePlanLines({
        display: pocketbaseConnectionDisplay(form),
        version: pocketbaseSource.version,
        targetName: importName.trim(),
        selection: selectionSummary,
        tableTotal: sourceTables.length,
        cuts,
        trusted: form.trustCertificate,
      }),
    );
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromPocketbase(
        pocketbaseImportBody(form, { teamId: targetTeamId, name: importName.trim(), tables, schemaChoice }),
      );
      // The job holds the connection (sealed); this dialog no longer needs its copy.
      setPocketbaseForm((f) => ({ ...f, password: '', token: '' }));

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(pocketbaseResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0) {
            toast.warning(
              `Migration finished with ${issues} message${issues === 1 ? '' : 's'}. See the console.`,
              { duration: 8000 },
            );
          } else {
            toast.success(`Project "${result.project.name}" migrated from PocketBase`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setSourceFailure(message);
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setSourceFailure(message);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /** Start an Appwrite run: the connection and the picked collections go to the shared import queue. */
  async function handleImportAppwrite() {
    setSourceFailure('');
    if (!appwriteSource || appwriteProblem || !sourceTables || !selectionSummary) return;
    const form = appwriteForm;
    const tables = selectionForApi(sourceTables, selectedTables);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = appwriteConnectionSecrets(form);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(
      appwritePlanLines({
        display: appwriteConnectionDisplay(form),
        version: appwriteSource.version,
        targetName: importName.trim(),
        selection: selectionSummary,
        tableTotal: sourceTables.length,
        cuts,
        trusted: form.trustCertificate,
      }),
    );
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromAppwrite(
        appwriteImportBody(form, { teamId: targetTeamId, name: importName.trim(), tables, schemaChoice }),
      );
      // The job holds the connection (sealed); this dialog no longer needs its copy.
      setAppwriteForm((f) => ({ ...f, apiKey: '' }));

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(appwriteResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0) {
            toast.warning(
              `Migration finished with ${issues} message${issues === 1 ? '' : 's'}. See the console.`,
              { duration: 8000 },
            );
          } else {
            toast.success(`Project "${result.project.name}" migrated from Appwrite`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setSourceFailure(message);
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setSourceFailure(message);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /** Start a MongoDB run: the connection and the approved proposal go to the shared import queue. */
  async function handleImportMongo() {
    setSourceFailure('');
    if (!mongoSource || mongoProblem) return;
    const form = mongoForm;
    const proposal = approvedProposal(mongoSource.proposal, selectedUnits);
    const summary = summarizeProposal(mongoSource.proposal, mongoSource.collections, selectedUnits);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = mongoConnectionSecrets(form);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(
      mongoPlanLines({
        display: mongoConnectionDisplay(form),
        version: mongoSource.version,
        targetName: importName.trim(),
        proposal,
        summary,
        trusted: form.trustCertificate,
      }),
    );
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromMongo(
        mongoImportBody(form, { teamId: targetTeamId, name: importName.trim(), proposal }),
      );
      // The job holds the connection (sealed); this dialog no longer needs its copy.
      setMongoForm((f) => ({ ...f, connectionString: '' }));

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(mongoResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0 || dataNotMigrated(progress.notMigrated) > 0) {
            toast.warning('Migration finished; some documents, indexes or fields did not come across. See the console.', {
              duration: 8000,
            });
          } else {
            toast.success(`Project "${result.project.name}" migrated from MongoDB`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setSourceFailure(message);
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setSourceFailure(message);
      setLastRunFailed(true);
      setView('import');
    }
  }

  /** Start a Couchbase run: the connection and the approved proposal go to the shared import queue. */
  async function handleImportCouchbase() {
    setSourceFailure('');
    if (!couchbaseSource || couchbaseProblem) return;
    const form = couchbaseForm;
    const proposal = approvedProposal(couchbaseSource.proposal, selectedUnits);
    const summary = summarizeProposal(couchbaseSource.proposal, couchbaseSource.collections, selectedUnits);
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = false;
    // Kept only to redact this run's lines; emptied when it ends or the dialog closes.
    runSecretsRef.current = couchbaseConnectionSecrets(form);
    progressCursorRef.current = null;
    setLastRunFailed(false);
    setView('importing');
    log(
      couchbasePlanLines({
        display: couchbaseConnectionDisplay(form),
        version: couchbaseSource.version,
        targetName: importName.trim(),
        proposal,
        summary,
        trusted: form.trustCertificate,
      }),
    );
    log([{ level: 'step', text: 'Start' }, { level: 'info', text: 'Sending the migration request over TLS' }]);
    importStartRef.current = Date.now();
    updatePercentAndEta(0);

    try {
      const result = await api.projects.importFromCouchbase(
        couchbaseImportBody(form, { teamId: targetTeamId, name: importName.trim(), proposal }),
      );
      // The job holds the connection (sealed); this dialog no longer needs its copy.
      setCouchbaseForm((f) => ({ ...f, password: '' }));

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);
      log([{ level: 'success', text: `Job ${result.jobId} queued for the new project "${result.project.name}"` }]);
      startTracking(result.jobId, result.project.name, onCreated, importStartRef.current, result.project.id);
      if (!dismissedDuringImportRef.current) setModalShowingImport(true);
      if (dismissedDuringImportRef.current) return;

      const es = api.projects.streamImportProgress(result.jobId, {
        onState: (state) => {
          const line = queueStateLine(state);
          if (line) log([line]);
        },
        onProgress: (data) => {
          updatePercentAndEta(data.percent || 0);
          if (data.strategy) setImportStrategy(data.strategy);
          logProgress(data);
        },
        onCompleted: (data) => {
          const normalized = normalizeImportProgressData(data?.progress ?? data?.result ?? data);
          const progress = { ...normalized, warnings: normalized.warnings.map(redact) };
          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }
          log(couchbaseResultLines(progress));
          eventSourceRef.current = null;
          updatePercentAndEta(100);
          setImportResult(progress);
          clearSourceSecrets();
          setView('result');
          const issues = progress.warnings.length + progress.database.failedTables.length;
          if (issues > 0 || dataNotMigrated(progress.notMigrated) > 0) {
            toast.warning('Migration finished; some documents or fields did not come across. See the console.', {
              duration: 8000,
            });
          } else {
            toast.success(`Project "${result.project.name}" migrated from Couchbase`);
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          eventSourceRef.current = null;
          const message = redact(error);
          logProgress({ step: 'failed', detail: '', error: message });
          toast.error(`Migration failed: ${message}`);
          clearSourceSecrets();
          setSourceFailure(message);
          setLastRunFailed(true);
          setView('import');
        },
      });
      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      const message = redact(err?.message || 'The request was refused');
      log([{ level: 'error', text: `Could not start: ${message}` }]);
      toast.error(`Migration failed: ${message}`);
      setSourceFailure(message);
      setLastRunFailed(true);
      setView('import');
    }
  }

  async function handleCancelRun() {
    if (batchRunning) {
      if (
        !(await confirmDialog({
          title: 'Stop the migrations',
          description:
            'Stop now? The database being migrated is cancelled and its new project deleted. Databases already migrated keep their projects; the rest are not started.',
          confirmText: 'Yes, stop',
          cancelText: 'Keep running',
          destructive: true,
        }))
      )
        return;
      batchStopRef.current = true;
      const current = batch?.items.find((it) => it.status === 'running' && it.jobId);
      if (current?.jobId) {
        setCancelling(true);
        try {
          await api.projects.cancelImport(current.jobId);
        } catch {
          log([{ level: 'error', text: 'The cancel request failed; the running migration may go on' }]);
        } finally {
          setCancelling(false);
        }
      }
      // The run records the stop and shows what was migrated.
      batchFollowEndRef.current?.({ kind: 'stopped' });
      return;
    }
    if (
      !(await confirmDialog({
        title: reimportJobRef.current ? 'Cancel re-import' : 'Cancel migration',
        description: reimportJobRef.current
          ? 'Cancel the re-import? Your basefyio project will remain; partially copied data may be incomplete.'
          : 'Cancel the migration? The new project and everything copied into it will be deleted.',
        confirmText: 'Yes, cancel',
        cancelText: 'Keep running',
        destructive: true,
      }))
    )
      return;
    setCancelling(true);
    try {
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      await cancelImport();
      toast.success('Migration cancelled');
      resetState();
      onOpenChange(false);
    } catch {
      log([{ level: 'error', text: 'The cancel request failed; the migration may still be running' }]);
      toast.error('Failed to cancel the migration');
    } finally {
      setCancelling(false);
    }
  }

  async function handleImportExportZip(e: React.FormEvent) {
    e.preventDefault();
    if (!zipFile) {
      toast.error('Please select an export ZIP file.');
      return;
    }
    if (zipImportMode === 'override' && !zipExistingProjectId.trim()) {
      toast.error('Please select a project to override.');
      return;
    }
    if (zipImportMode === 'override' && zipConfirmName.trim() !== zipOverrideTargetName) {
      toast.error('Type the project name to confirm the override.');
      return;
    }

    if (zipImportMode === 'duplicate' && zipNameMode === 'new' && !zipNewName.trim()) {
      toast.error('Please enter a new project name.');
      return;
    }

    setZipImporting(true);
    try {
      const result = await api.projects.importFromExportZip({
        file: zipFile,
        teamId: targetTeamId,
        nameMode: zipNameMode,
        newProjectName: zipNameMode === 'new' ? zipNewName.trim() : undefined,
        existingProjectId:
          zipImportMode === 'override' ? zipExistingProjectId : undefined,
        confirmProjectName: zipImportMode === 'override' ? zipConfirmName.trim() : undefined,
      });

      if (result.warnings.length > 0) {
        toast.warning(
          `ZIP import completed with ${result.warnings.length} warning${result.warnings.length === 1 ? '' : 's'}: ${result.warnings[0]}`,
        );
      } else {
        toast.success(`Project "${result.project.name}" imported from ZIP.`);
      }
      resetState();
      onCreated();
      onOpenChange(false);
      router.push(`/dashboard/projects/${result.project.id}`);
    } catch (err: any) {
      toast.error(err.message || 'ZIP import failed');
    } finally {
      setZipImporting(false);
    }
  }

  useEffect(() => {
    if (!open || (view !== 'import' && view !== 'import-zip')) return;
    api.projects
      .list(targetTeamId)
      .then((items) => {
        setTeamProjects(items);
      })
      .catch(() => {
        setTeamProjects([]);
      });
  }, [open, view, targetTeamId]);

  function handleResultDone() {
    if (batch) {
      // A run over several databases: the projects page lists every new project.
      setModalShowingImport(false);
      resetState();
      onCreated();
      onOpenChange(false);
      router.push('/dashboard/projects');
      return;
    }
    const targetId = importProjectId || activeImport?.projectId || null;
    const result = importResult;

    if (targetId && result) {
      try {
        saveProjectSupabaseImportLog(targetId, result);
      } catch {
        // localStorage might be unavailable
      }
    }

    setModalShowingImport(false);
    resetState();
    onCreated();
    onOpenChange(false);

    if (targetId) {
      router.push(`/dashboard/projects/${targetId}`);
    } else {
      router.push('/dashboard/projects');
    }
  }

  // ── The migration screen ─────────────────────────────────────────────
  const migrationView = view === 'import' || view === 'importing' || view === 'result';
  const contentRef = useRef<HTMLDivElement>(null);
  // Every view starts at its top: the dialog element stays the same across views, so without this
  // the next view would open at the scroll position of the previous one (step 1 scrolled down to its
  // last option opened the migration screen half way down). A running migration keeps its position.
  useEffect(() => {
    if (view === 'importing' || view === 'result') return;
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [view]);
  const selectionSummary = useMemo(
    () => (sourceTables ? summarizeSelection(sourceTables, selectedTables, activeSchemaChoice) : null),
    [sourceTables, selectedTables, activeSchemaChoice],
  );
  // A key cut by the pick matters only while foreign keys are copied.
  const cuts = useMemo(
    () => (sourceTables && foreignKeysOn ? cutReferences(sourceTables, selectedTables) : []),
    [sourceTables, selectedTables, foreignKeysOn],
  );
  const cutsKey = cuts.map((c) => `${c.from}>${c.to}`).join('|');
  // A pick that cuts a foreign key is reported in the console once it settles, not on every click.
  useEffect(() => {
    if (view !== 'import' || !cutsKey) return;
    const timer = setTimeout(() => {
      log([
        ...cuts.slice(0, 5).map((c): ConsoleEntry => ({
          level: 'warn',
          text: `Foreign key ${c.from} → ${c.to} would be left out: ${c.to} is not selected. "Add referenced tables" keeps it.`,
        })),
        ...(cuts.length > 5
          ? [{ level: 'warn' as const, text: `${cuts.length - 5} more foreign key(s) point at tables that are not selected` }]
          : []),
      ]);
    }, 800);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutsKey, view]);

  const targetName = (reimportTarget?.projectName ?? importName).trim();
  // A run over several databases: two or more ticked in the list of PostgreSQL, MySQL/MariaDB, SQL Server, MongoDB or
  // Couchbase (buckets).
  const batchSource: BatchSource | null = reimportTarget
    ? null
    : isPostgres ? 'postgres' : isMysql ? 'mysql' : isMssql ? 'mssql' : isMongo ? 'mongodb' : isCouchbase ? 'couchbase' : null;
  const batchDbs = batchSource && view === 'import' ? batchDatabases(dbChoice, batchSource) : null;
  /** "database", or "bucket" for Couchbase: the word of every batch text. */
  const batchNoun = batchSource ? databaseNoun(batchSource) : 'database';
  const batchDocuments = !!batchSource && isDocumentBatch(batchSource);
  /** The name field is an optional prefix for a run over several: `<prefix>-<database>`, or the database name. */
  const batchPrefix = importNameManual ? importName.trim() : '';
  const batchNames = batchDbs ? batchProjectNames(batchPrefix, batchDbs.map((d) => d.name), teamProjects.map((p) => p.name)) : [];
  const firestoreSummary = useMemo(
    () =>
      firestoreSource ? summarizeProposal(firestoreSource.proposal, firestoreSource.collections, selectedUnits) : null,
    [firestoreSource, selectedUnits],
  );
  const firestoreBlocker = !keyFile
    ? 'Choose the service account key file.'
    : validating
      ? 'Validating the source…'
      : !firestoreSource
        ? 'Validate the source first.'
        : selectedUnits.size === 0
          ? 'Select at least one collection.'
          : !proposalApproved
            ? 'Approve the proposal first.'
            : targetName.length < 2
              ? 'Name the target project.'
              : '';
  const pgBlocker = pgProblem
    ? pgProblem
    : validating
      ? 'Testing the connection…'
      : awaitingDatabase(dbChoice, 'postgres')
        ? batchPickBlocker(choiceFor(dbChoice, 'postgres')!, batchPrefix)
        : !pgSource
          ? 'Test the connection first.'
          : selectedTables.size === 0
            ? 'Select at least one table.'
            : targetName.length < 2
              ? 'Name the target project.'
              : '';
  const mysqlBlocker = mysqlProblem
    ? mysqlProblem
    : validating
      ? 'Testing the connection…'
      : awaitingDatabase(dbChoice, 'mysql')
        ? batchPickBlocker(choiceFor(dbChoice, 'mysql')!, batchPrefix)
        : !mysqlSource
          ? 'Test the connection first.'
          : selectedTables.size === 0
            ? 'Select at least one table.'
            : targetName.length < 2
              ? 'Name the target project.'
              : '';
  const mssqlBlocker = mssqlProblem
    ? mssqlProblem
    : validating
      ? 'Testing the connection…'
      : awaitingDatabase(dbChoice, 'mssql')
        ? batchPickBlocker(choiceFor(dbChoice, 'mssql')!, batchPrefix)
        : !mssqlSource
          ? 'Test the connection first.'
          : selectedTables.size === 0
            ? 'Select at least one table.'
            : targetName.length < 2
              ? 'Name the target project.'
              : '';
  const pocketbaseBlocker = pocketbaseProblem
    ? pocketbaseProblem
    : validating
      ? 'Testing the connection…'
      : !pocketbaseSource
        ? 'Test the connection first.'
        : selectedTables.size === 0
          ? 'Select at least one collection.'
          : targetName.length < 2
            ? 'Name the target project.'
            : '';
  const appwriteBlocker = appwriteProblem
    ? appwriteProblem
    : validating
      ? 'Testing the connection…'
      : !appwriteSource
        ? 'Test the connection first.'
        : selectedTables.size === 0
          ? 'Select at least one collection.'
          : targetName.length < 2
            ? 'Name the target project.'
            : '';
  const mongoBlocker = mongoProblem
    ? mongoProblem
    : validating
      ? 'Testing the connection…'
      : awaitingDatabase(dbChoice, 'mongodb')
        ? batchPickBlocker(choiceFor(dbChoice, 'mongodb')!, batchPrefix)
        : !mongoSource
          ? 'Test the connection first.'
          : selectedUnits.size === 0
            ? 'Select at least one collection.'
            : !proposalApproved
              ? 'Approve the proposal first.'
              : targetName.length < 2
                ? 'Name the target project.'
                : '';
  const couchbaseBlocker = couchbaseProblem
    ? couchbaseProblem
    : validating
      ? 'Testing the connection…'
      : awaitingDatabase(dbChoice, 'couchbase')
        ? batchPickBlocker(choiceFor(dbChoice, 'couchbase')!, batchPrefix)
        : !couchbaseSource
          ? 'Test the connection first.'
          : selectedUnits.size === 0
            ? 'Select at least one collection.'
            : !proposalApproved
              ? 'Approve the proposal first.'
              : targetName.length < 2
                ? 'Name the target project.'
                : '';
  const couchbaseSummary = useMemo(
    () => (couchbaseSource ? summarizeProposal(couchbaseSource.proposal, couchbaseSource.collections, selectedUnits) : null),
    [couchbaseSource, selectedUnits],
  );
  const mongoSummary = useMemo(
    () => (mongoSource ? summarizeProposal(mongoSource.proposal, mongoSource.collections, selectedUnits) : null),
    [mongoSource, selectedUnits],
  );
  const startBlocker = migrationSource === 'firestore' ? firestoreBlocker : isPostgres ? pgBlocker : isMysql ? mysqlBlocker : isMssql ? mssqlBlocker : isPocketbase ? pocketbaseBlocker : isAppwrite ? appwriteBlocker : isMongo ? mongoBlocker : isCouchbase ? couchbaseBlocker :
    !supabaseUrl.trim() || urlInvalid || !serviceRoleKey.trim()
      ? 'Enter the source connection.'
      : validating
        ? 'Validating the source…'
        : !validated
          ? 'Validate the source first.'
          : sourceTables && sourceTables.length > 0 && selectedTables.size === 0
            ? 'Select at least one table.'
            : !reimportTarget && targetName.length < 2
              ? 'Name the target project.'
              : reimportMode === 'sync' && !databasePassword.trim()
                ? 'A sync needs the database password.'
                : '';
  const canStart = view === 'import' && !startBlocker;
  // The picked data: how much, how big, and about how long, shown before Start.
  const documentSummary = migrationSource === 'firestore' ? firestoreSummary : isMongo ? mongoSummary : isCouchbase ? couchbaseSummary : null;
  const batchSize = batchDbs ? batchEstimate(batchDbs) : null;
  // In place of the table pick while two or more databases are ticked: what the run creates, and the schema choice.
  const batchPlan = batchDbs ? (
    <>
      <MigrationBatchPlan databases={batchDbs} projectNames={batchNames} noun={batchNoun} documents={batchDocuments} />
      {!batchDocuments && (
        <MigrationSchemaOptions value={schemaChoice} onChange={setSchemaChoice} passwordGiven disabled={view !== 'import'} />
      )}
    </>
  ) : null;
  const pickedEstimate: { count: string; bytes: number | null; seconds: number | null } | null = batchDbs && batchSize
    ? {
        count: `${batchDbs.length} ${batchNoun}s`,
        bytes: batchSize.unknown === 0 && batchSize.bytes > 0 ? batchSize.bytes : null,
        seconds: batchSize.unknown === 0 && batchSize.seconds > 0 ? batchSize.seconds : null,
      }
    : documentSummary
    ? {
        count: `${documentSummary.collections} collection${documentSummary.collections === 1 ? '' : 's'}`,
        bytes: documentSummary.bytes,
        seconds: documentSummary.seconds,
      }
    : selectionSummary && selectionSummary.tables > 0
      ? {
          count: `${selectionSummary.tables} ${isPocketbase || isAppwrite ? 'collection' : 'table'}${selectionSummary.tables === 1 ? '' : 's'}`,
          bytes: selectionSummary.bytesUnknown === 0 && selectionSummary.bytes > 0 ? selectionSummary.bytes : null,
          seconds: estimateCopySeconds(selectionSummary),
        }
      : null;
  const stepsConnected =
    migrationSource === 'supabase' ? validated : !!(firestoreSource && migrationSource === 'firestore') || !!(pgSource && isPostgres) || !!(mysqlSource && isMysql) || !!(mssqlSource && isMssql) || !!(pocketbaseSource && isPocketbase) || !!(appwriteSource && isAppwrite) || !!(mongoSource && isMongo) || !!(couchbaseSource && isCouchbase);
  const stepsPicked = batchDbs ? true : documentSummary ? documentSummary.collections > 0 : sourceTables ? selectedTables.size > 0 : stepsConnected;
  const startLabel = batchDbs
    ? `Start ${batchDbs.length} migrations`
    : lastRunFailed
    ? 'Retry'
    : reimportMode === 'sync'
      ? 'Start sync'
      : reimportTarget
        ? 'Start re-import'
        : 'Start migration';
  const teamName = teams.find((t) => t.id === targetTeamId)?.name;
  const runNoun = reimportMode === 'sync' ? 'Sync' : reimportTarget ? 'Re-import' : 'Migration';
  const activeSourceIsDocument = MIGRATION_SOURCES.find((src) => src.id === migrationSource)?.kind === 'document';
  // Optional sources the server has not switched on are not offered; PostgreSQL then stays in the "soon" line.
  const shownSources = MIGRATION_SOURCES.filter((src) => src.id !== 'firestore' || firestoreShown).map((src) =>
    src.id === 'postgresql'
      ? { ...src, available: postgresShown }
      : src.id === 'mongodb'
        ? { ...src, available: mongoShown }
        : src.id === 'mysql' || src.id === 'mariadb'
          ? { ...src, available: mysqlShown }
          : src.id === 'mssql'
            ? { ...src, available: mssqlShown }
            : src.id === 'pocketbase'
              ? { ...src, available: pocketbaseShown }
              : src.id === 'appwrite'
                ? { ...src, available: appwriteShown }
            : src.id === 'couchbase'
              ? { ...src, available: couchbaseShown }
              : src,
  );
  // The proposal under review, for the document source on screen.
  const documentSource = migrationSource === 'firestore' ? firestoreSource : isMongo ? mongoSource : isCouchbase ? couchbaseSource : null;
  // "N tables, N indexes, N foreign keys": indexes are known from a direct listing, and keys only
  // come across over the direct connection.
  const createdSummary = selectionSummary
    ? [
        `${selectionSummary.tables} table${selectionSummary.tables === 1 ? '' : 's'}`,
        ...(selectionSummary.indexes != null ? [countOrSkipped(selectionSummary.indexes, 'index', 'indexes')] : []),
        ...(passwordGiven ? [countOrSkipped(selectionSummary.foreignKeys, 'foreign key', 'foreign keys')] : []),
      ].join(', ')
    : '';
  // The warning about foreign keys a pick would cut, with the button that keeps them; both relational sources use it.
  const cutNotice =
    validated && sourceTables && cuts.length > 0 ? (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
        <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          {cuts.length === 1
            ? '1 foreign key points at a table that is not selected and would be left out'
            : `${cuts.length} foreign keys point at tables that are not selected and would be left out`}
          {cuts.length <= 3 ? `: ${cuts.map((c) => `${c.from} → ${c.to}`).join(', ')}` : ''}.
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => setSelectedTables(withReferencedTables(sourceTables, selectedTables))}
        >
          Add referenced tables
        </Button>
      </div>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        ref={contentRef}
        // The import result carries a six-column reconciliation table; the other steps are forms.
        className={
          migrationView
            ? // The migration screen: source, target and console side by side; on the mig screen it fills the
              // viewport, and the dialog scrolls as a whole when the panes need more height than that.
              'flex flex-col gap-3 sm:max-w-7xl mig:h-[94dvh] mig:max-h-[1100px]'
            : view === 'db-type'
              ? // Step 1 pins its header and footer and scrolls only its body (create-project-type-step.tsx).
                'flex flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl'
              : view === 'create'
                ? 'max-h-[90dvh] overflow-y-auto sm:max-w-2xl'
                : 'sm:max-w-md'
        }
        // Focus the dialog itself on open, without scrolling: focusing the first control could scroll a
        // tall view (the migration screen on a short viewport) down before anyone has read its top.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const el = contentRef.current;
          if (!el) return;
          el.scrollTop = 0;
          el.focus({ preventScroll: true });
        }}
        hideClose={view === 'importing'}
        onInteractOutside={(e) => {
          if (view === 'importing') e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (view === 'importing') e.preventDefault();
        }}
      >
        {view === 'db-type' && (
          <DatabaseTypeStep
            databaseType={databaseType}
            onSelect={(type) => { setDatabaseType(type); setAdvisorTemplate(null); }}
            onAdvisor={() => setView('advisor')}
            onMigrate={() => setView('import')}
            onImportZip={() => setView('import-zip')}
            onCancel={() => handleOpenChange(false)}
            onContinue={() => setView('create')}
            importsDisabled={atProjectLimit && !reimportTarget}
            notice={
              atProjectLimit && planLimits ? (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-xs text-destructive"
                  data-testid="project-limit-reached-step1"
                >
                  {targetTeam?.name ?? 'This organization'} already has {teamProjectCount} of {planLimits.maxProjects}{' '}
                  projects on the {planLimits.displayName} plan, so a new project cannot be created. Upgrade the plan or delete a project to make room.
                  <div className="mt-2">
                    <Button asChild size="sm">
                      <Link href={billingPlansPath(targetTeam)}>Upgrade</Link>
                    </Button>
                  </div>
                </div>
              ) : null
            }
          />
        )}

        {view === 'advisor' && (
          <>
            <DialogHeader>
              <DialogTitle>Find the right database</DialogTitle>
              <DialogDescription>
                A few quick questions about what you&apos;re building — no technical jargon.
              </DialogDescription>
            </DialogHeader>
            <DatabaseAdvisor
              onBack={() => setView('db-type')}
              onPick={(model, meta) => {
                setDatabaseType(model);
                setAdvisorTemplate(meta);
                setView('create');
              }}
            />
          </>
        )}

        {view === 'create' && (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setView('db-type')}
                  className="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                  aria-label="Back"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <DialogTitle>Create a new project</DialogTitle>
              </div>
              <DialogDescription>
                Step 2 of 2 — Your project gets its own database and an authentication realm.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleCreate} className="space-y-5" data-testid="create-project-form">
              {advisorTemplate && (
                <div className="rounded-lg border bg-muted/40 p-3 text-xs" data-testid="advisor-template-note">
                  <p className="font-medium">Suggested starter: {advisorTemplate.templateName}</p>
                  {(databaseType ?? 'RELATIONAL') === 'RELATIONAL' ? (
                    <label className="mt-2 flex items-start gap-2 text-muted-foreground">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 rounded border-input"
                        checked={createStarter}
                        onChange={(e) => setCreateStarter(e.target.checked)}
                        data-testid="advisor-create-starter"
                      />
                      <span>
                        Create these tables with the project: {advisorTemplate.entities.join(', ')}. Each gets an
                        id, an owner and a creation time; change them freely later.
                      </span>
                    </label>
                  ) : (
                    <p className="mt-1 text-muted-foreground">
                      {advisorTemplate.entities.join(', ')}. The project is created empty; add these
                      collections once it is ready.
                    </p>
                  )}
                </div>
              )}
              {!reimportTarget && (
                <FormRow label={orgNoun.noun} htmlFor="project-org">
                  <Select value={targetTeamId} onValueChange={(v) => setTargetTeamId(v)}>
                    <SelectTrigger id="project-org" aria-label={orgNoun.noun}>
                      <SelectValue placeholder={`Choose ${orgNoun.on ? 'an organization' : 'a team'}`} />
                    </SelectTrigger>
                    <SelectContent>
                      {teams.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          <span className="flex items-center gap-2">
                            <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{t.name}</span>
                            {customerPlanLabel(t.plan, profile?.role === 'ROOT') && (
                              <Badge variant="secondary" className="text-xs">{customerPlanLabel(t.plan, profile?.role === 'ROOT')}</Badge>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    The project is created in this {orgNoun.lower} and its members get access.
                  </p>
                </FormRow>
              )}

              {atProjectLimit && planLimits && (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-xs text-destructive"
                  data-testid="project-limit-reached"
                >
                  {targetTeam?.name ?? 'This organization'} already has {teamProjectCount} of{' '}
                  {planLimits.maxProjects} projects on the {planLimits.displayName} plan, so a new project cannot be
                  created. Upgrade the plan or delete a project to make room.
                  <div className="mt-2">
                    <Button asChild size="sm">
                      <Link href={billingPlansPath(targetTeam)}>Upgrade</Link>
                    </Button>
                  </div>
                </div>
              )}

              {githubStatus?.oauthConfigured && (
                <FormRow label="GitHub" hint="Optional">
                  {githubStatus.connected && !githubStatus.expired ? (
                    <p className="flex h-10 items-center text-sm">
                      Connected as <span className="ml-1 font-medium">@{githubStatus.login}</span>
                    </p>
                  ) : (
                    <Button type="button" variant="outline" onClick={() => void connectGitHub()} disabled={githubConnecting}>
                      {githubConnecting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Connect GitHub
                    </Button>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Connect the {orgNoun.lower}&apos;s GitHub account to link a repository and preview branches to this project.
                  </p>
                </FormRow>
              )}

              <FormRow label="Project name" htmlFor="project-name">
                <Input
                  id="project-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="my-app"
                  required
                  minLength={2}
                  maxLength={64}
                />
                <p className="text-xs text-muted-foreground">
                  2–64 characters. The project URL identifier is generated from the name (lowercase letters, numbers and hyphens).
                </p>
              </FormRow>

              <FormRow label="Compute size" htmlFor="project-compute">
                <Select value={computeTier} onValueChange={(v) => setComputeTier(v as ComputeTierId)}>
                  <SelectTrigger id="project-compute" aria-label="Compute size">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {computeTierOptions.map((t) => (
                      <SelectItem key={t.id} value={t.id} disabled={!t.available || t.vcpu !== null}>
                        <span className="flex flex-wrap items-center gap-x-2">
                          <span>
                            {t.vcpu === null ? 'Shared compute' : `${t.label} · ${t.vcpu} vCPU · ${t.memoryGb} GB`}
                          </span>
                          {t.vcpu !== null ? (
                            <span className="text-xs text-muted-foreground">Coming soon</span>
                          ) : (
                            t.reason && <span className="text-xs text-muted-foreground">{t.reason}</span>
                          )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Shared compute: your database runs on a shared SQL database server. Dedicated sizes reserve CPU and
                  memory for this project alone; a size marked &ldquo;Coming soon&rdquo; cannot be chosen yet.
                </p>
              </FormRow>

              {targetTeam && (
                <ProjectPlanSummary
                  planDisplayName={customerPlanLabel(targetTeam.plan, profile?.role === 'ROOT')}
                  limits={planLimits}
                  compute={computeTierOptions.find((t) => t.id === computeTier) ?? null}
                />
              )}

              <FormRow label="Database password" htmlFor="project-db-password">
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <PasswordInput
                      id="project-db-password"
                      value={dbPassword}
                      onChange={(e) => setDbPassword(e.target.value)}
                      placeholder="Leave empty to generate one"
                      autoComplete="new-password"
                      maxLength={128}
                    />
                  </div>
                  <Button type="button" variant="outline" onClick={() => setDbPassword(generateDbPassword())}>
                    Generate
                  </Button>
                </div>
                {dbPassword.trim() === '' ? (
                  <p className="text-xs text-muted-foreground">
                    A strong password is generated if you leave this empty. You can reset it later in the
                    project&apos;s database settings.
                  </p>
                ) : passwordProblems(dbPassword.trim()).length === 0 ? (
                  <p className="text-xs text-success-text">Strong password. Store it somewhere safe.</p>
                ) : (
                  <p className="text-xs text-destructive">Needs {passwordProblems(dbPassword.trim()).join(', ')}.</p>
                )}
              </FormRow>

              <FormRow label="Region" htmlFor="project-region">
                <Select value="eu-central" onValueChange={() => {}}>
                  <SelectTrigger id="project-region" aria-label="Region">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {REGION_OPTIONS.map((r) => (
                      <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>
                    ))}
                    {COMING_SOON_REGIONS.map((r) => (
                      <SelectItem key={r} value={`soon-${r}`} disabled>
                        <span className="flex items-center gap-2">
                          <span>{r}</span>
                          <span className="text-xs text-muted-foreground">Coming soon</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormRow>

              {(databaseType ?? 'RELATIONAL') === 'RELATIONAL' && (
                <FormRow label="Data access" hint="You can change these later in the project settings.">
                  <DataAccessCheckboxes
                    idPrefix="create-data-access"
                    value={dataAccess}
                    onChange={(key, checked) => setDataAccess((d) => ({ ...d, [key]: checked }))}
                  />
                </FormRow>
              )}

              <details className="group rounded-md border">
                <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                  Advanced configuration
                  <span className="text-xs text-muted-foreground group-open:hidden">Show</span>
                  <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
                </summary>
                <div className="space-y-4 border-t px-3 py-3">
                  <FormRow label="Description" htmlFor="project-desc" hint="Optional">
                    <Input
                      id="project-desc"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="A short description"
                      maxLength={256}
                    />
                  </FormRow>
                  <FormRow label="Database type">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary" className="text-xs">
                        {databaseType === 'NOSQL' ? 'NoSQL · Document store' : 'Relational · PostgreSQL'}
                      </Badge>
                      <Button type="button" variant="link" className="h-auto p-0 text-xs" onClick={() => setView('db-type')}>
                        Change
                      </Button>
                    </div>
                  </FormRow>
                </div>
              </details>

              {freePlanMaxProjects !== null && (
                <div className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground" data-testid="free-plan-note">
                  <p className="mb-0.5 font-medium text-foreground">Need a free project?</p>
                  <p>
                    {orgNoun.on ? 'An organization' : 'A team'} on the Free plan can have up to {freePlanMaxProjects}{' '}
                    projects.{' '}
                    {orgNoun.on ? (
                      <a href="/dashboard/org/new" className="font-medium text-link underline-offset-2 hover:underline">
                        Create a free organization
                      </a>
                    ) : (
                      'Create a free team from the team menu at the top of the page'
                    )}{' '}
                    to use them.
                  </p>
                  {targetTeam?.plan?.name === 'free' && (
                    <p className="mt-1">
                      {targetTeam.name} has {targetTeam.projectCount} of {freePlanMaxProjects}.
                    </p>
                  )}
                </div>
              )}

              {loading && (
                <div
                  className="space-y-1 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground"
                  role="status"
                  aria-live="polite"
                  data-testid="create-project-progress"
                >
                  <p className="font-medium text-foreground">Creating your project…</p>
                  <p>
                    Your project gets its own PostgreSQL database, its own sign-in realm and API keys, and the starting
                    schema, all created on the server for you. That is why it can take a
                    while, and longer when the server is busy. Keep this window open: you are taken to the project when
                    it is ready, and it appears in your project list. Do not press Create again.
                  </p>
                </div>
              )}

              <DialogFooter className="gap-2">
                <Button type="button" variant="outline" onClick={() => setView('db-type')} disabled={loading}>
                  Back
                </Button>
                <Button
                  type="submit"
                  disabled={
                    loading ||
                    atProjectLimit ||
                    !name.trim() ||
                    (dbPassword.trim() !== '' && passwordProblems(dbPassword.trim()).length > 0)
                  }
                >
                  {loading ? 'Creating...' : 'Create project'}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}

        {migrationView && (
          <>
            {/* Room on the right for the close (or minimize) button, so a wrapped title never runs under it. */}
            <DialogHeader className={view === 'importing' ? 'pr-12' : 'pr-10'}>
              <div className="flex items-center gap-2">
                {view === 'import' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => (reimportTarget ? handleOpenChange(false) : setView('db-type'))}
                    aria-label={reimportTarget ? 'Close' : 'Back'}
                  >
                    <ArrowLeft />
                  </Button>
                )}
                {view === 'result' &&
                  ((batch ? batchCounts(batch).done < batch.items.length : importResultHasIssues) ? (
                    <AlertTriangle className="h-5 w-5 text-warning-text" aria-hidden />
                  ) : (
                    <CheckCircle2 className="h-5 w-5 text-success-text" aria-hidden />
                  ))}
                <DialogTitle>
                  {batch && view === 'result'
                    ? batchCounts(batch).done < batch.items.length
                      ? 'Migrations finished with failures'
                      : 'Migrations complete'
                    : batch && view === 'importing'
                      ? `Migrating ${batch.items.length} ${batchNoun}s`
                    : view === 'result'
                    ? importResultHasIssues
                      ? `${runNoun} finished with issues`
                      : `${runNoun} complete`
                    : view === 'importing'
                      ? reimportMode === 'sync'
                        ? 'Syncing from Supabase'
                        : reimportTarget
                          ? 'Re-importing from Supabase'
                          : 'Migration running'
                      : reimportMode === 'sync'
                        ? 'Sync changes from Supabase'
                        : reimportTarget
                          ? 'Re-import from Supabase'
                          : 'Migration from other databases'}
                </DialogTitle>
              </div>
              <DialogDescription>
                {batch && view === 'result' ? (
                  `${batchCounts(batch).done} of ${batch.items.length} ${batchNoun}s migrated, each into its own new project. The list links to them and says why any did not finish.`
                ) : batch && view === 'importing' ? (
                  `One ${batchNoun} at a time, each into its own new project. Every step is written to the console. Keep this window open until the last one ends.`
                ) : view === 'result' ? (
                  <>
                    Project &ldquo;{importProjectName}&rdquo;{' '}
                    {importResultHasIssues
                      ? 'is ready, but some steps reported errors or warnings. The console lists them.'
                      : 'is ready. The console has the full report.'}
                  </>
                ) : view === 'importing' ? (
                  'Every step is written to the console as it happens. You can minimize this and keep working.'
                ) : reimportMode === 'sync' && reimportTarget ? (
                  <>
                    Fetch what your Supabase project has gained since the last import into{' '}
                    <span className="font-medium text-foreground">{reimportTarget.projectName}</span>. Rows, files and
                    users already here are left untouched, so this takes minutes rather than hours.
                  </>
                ) : reimportTarget ? (
                  <>
                    Pull data again from your Supabase project into{' '}
                    <span className="font-medium text-foreground">{reimportTarget.projectName}</span>. Existing
                    imported tables are replaced when names match; auth and storage are synced again.
                  </>
                ) : (
                  'A migration connects directly to the server your data lives on. Pick the source and its tables, check the new project, then start. The source is only read, never changed.'
                )}
              </DialogDescription>
            </DialogHeader>
            {view === 'importing' && !batch && (
              <Button
                aria-label="Minimize"
                title="Minimize: the migration keeps running"
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => handleOpenChange(false)}
                className="absolute right-3 top-3 text-muted-foreground hover:text-foreground"
              >
                <Minus />
              </Button>
            )}

            <form onSubmit={handleImport} className="flex shrink-0 flex-col mig:flex-1 mig:shrink" aria-label="Migration">
              <MigrationPanes
                source={
                  <section aria-labelledby="mig-source-h" className="space-y-3 rounded-lg border bg-card p-3.5 !shadow-none">
                    <div className="space-y-0.5">
                      <h3 id="mig-source-h" className="text-sm font-semibold">Source</h3>
                    </div>
                    <fieldset disabled={view !== 'import'} className="min-w-0 space-y-3">
                      <fieldset className="min-w-0 space-y-1.5">
                        <MigrationSteps state={{ connected: stepsConnected, picked: stepsPicked, ready: view === 'import' && !startBlocker }} />
                        <legend className="mb-1.5 mt-2 text-sm font-medium">Source type</legend>
                        <Select
                          value={migrationSource}
                          onValueChange={(value) => {
                            const next = value as MigrationSourceId;

                                if (next === migrationSource) return;
                                dropSourceTest();
                                // The tested listing and the pick belong to one source; PostgreSQL has its own.
                                if (next === 'postgresql' || migrationSource === 'postgresql') invalidatePostgres();
                                if (next === 'mysql' || next === 'mariadb' || isMysql) invalidateMysql();
                                if (next === 'mssql' || isMssql) invalidateMssql();
                                if (next === 'pocketbase' || isPocketbase) invalidatePocketbase();
                                if (next === 'appwrite' || isAppwrite) invalidateAppwrite();
                                // The document sources share the collection pick and the approval.
                                if (next === 'mongodb' || migrationSource === 'mongodb') {
                                  invalidateMongo();
                                  invalidateFirestore();
                                }
                                if (next === 'couchbase' || migrationSource === 'couchbase') {
                                  invalidateCouchbase();
                                  invalidateFirestore();
                                }
                                                            setMigrationSource(next);
                          }}
                        >
                          <SelectTrigger id="migration-source" aria-label="Source type">
                            <SelectValue placeholder="Choose a source" />
                          </SelectTrigger>
                          <SelectContent>
                            {shownSources.filter((src) => src.available).map((src) => (
                              <SelectItem key={src.id} value={src.id} title={src.hint}>
                                <span className="flex items-center gap-2">
                                  <MigrationSourceMark id={src.id} />
                                  {src.name}
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {shownSources.some((src) => !src.available) && (
                          <p className="text-xs text-muted-foreground">
                            More sources soon:{' '}
                            {shownSources.filter((src) => !src.available).map((src) => src.name).join(', ')}.
                          </p>
                        )}
                      </fieldset>

                      {isPostgres ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            Copy a PostgreSQL database into a new basefyio project. The source is only read.
                          </p>

                          <fieldset className="min-w-0 space-y-1.5">
                            <legend className="mb-1.5 text-sm font-medium">Connect with</legend>
                            <div className="flex flex-wrap gap-2">
                              {(
                                [
                                  ['string', 'Connection string'],
                                  ['fields', 'Separate fields'],
                                ] as const
                              ).map(([mode, label]) => (
                                <label
                                  key={mode}
                                  className="flex cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-card px-3 py-1.5 text-sm"
                                >
                                  <input
                                    type="radio"
                                    name="pg-connection-mode"
                                    value={mode}
                                    className="h-3.5 w-3.5 shrink-0 accent-primary"
                                    checked={pgForm.mode === mode}
                                    onChange={() => updatePg({ mode, database: '' })}
                                  />
                                  {label}
                                </label>
                              ))}
                            </div>
                          </fieldset>

                          {pgForm.mode === 'string' ? (
                            <div className="space-y-2">
                              <Label htmlFor="pg-connection-string">Connection string</Label>
                              <PasswordInput
                                id="pg-connection-string"
                                value={pgForm.connectionString}
                                onChange={(e) => updatePg({ connectionString: e.target.value })}
                                placeholder="postgresql://user:password@host:5432/dbname"
                                required
                                // A secret being pasted, never a login for this site: keep password managers out.
                                name="postgres-connection-string"
                                autoComplete="new-password"
                                spellCheck={false}
                                autoCapitalize="none"
                                autoCorrect="off"
                                data-1p-ignore
                                data-lpignore="true"
                                aria-describedby="pg-connection-hint"
                              />
                              <p id="pg-connection-hint" className="text-xs text-muted-foreground">
                                Without a database name in it, Test connection lists the databases on the server to pick
                                one or several (one new project each). It carries the password, so it is masked, sent once over
                                TLS and not saved. Percent-encode special characters in the password.
                              </p>
                            </div>
                          ) : (
                            <>
                              <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
                                <div className="min-w-0 space-y-2">
                                  <Label htmlFor="pg-host">Host</Label>
                                  <Input
                                    id="pg-host"
                                    value={pgForm.host}
                                    onChange={(e) => updatePg({ host: e.target.value })}
                                    placeholder="db.example.com"
                                    required
                                    name="postgres-host"
                                    autoComplete="off"
                                    spellCheck={false}
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                  />
                                </div>
                                <div className="space-y-2">
                                  <Label htmlFor="pg-port">Port</Label>
                                  <Input
                                    id="pg-port"
                                    value={pgForm.port}
                                    onChange={(e) => updatePg({ port: e.target.value })}
                                    inputMode="numeric"
                                    name="postgres-port"
                                    autoComplete="off"
                                    aria-invalid={parsePort(pgForm.port) == null ? true : undefined}
                                    aria-describedby={parsePort(pgForm.port) == null ? 'pg-port-error' : undefined}
                                  />
                                </div>
                              </div>
                              {parsePort(pgForm.port) == null && (
                                <p id="pg-port-error" className="text-xs text-danger-text">
                                  The port must be a number from 1 to 65535.
                                </p>
                              )}
                              <div className="space-y-2">
                                <Label htmlFor="pg-database">
                                  Database <span className="font-normal text-muted-foreground">(optional)</span>
                                </Label>
                                <Input
                                  id="pg-database"
                                  value={pgForm.database}
                                  onChange={(e) => updatePg({ database: e.target.value })}
                                  placeholder="shop"
                                  name="postgres-database"
                                  autoComplete="off"
                                  spellCheck={false}
                                  autoCapitalize="none"
                                  autoCorrect="off"
                                  aria-describedby="pg-database-hint"
                                />
                                <p id="pg-database-hint" className="text-xs text-muted-foreground">
                                  {DATABASE_FIELD_HINT}
                                </p>
                              </div>
                              <div className="space-y-2">
                                <Label htmlFor="pg-user">User</Label>
                                <Input
                                  id="pg-user"
                                  value={pgForm.user}
                                  onChange={(e) => updatePg({ user: e.target.value })}
                                  placeholder="basefyio_reader"
                                  required
                                  name="postgres-user"
                                  autoComplete="off"
                                  spellCheck={false}
                                  autoCapitalize="none"
                                  autoCorrect="off"
                                  data-1p-ignore
                                  data-lpignore="true"
                                />
                              </div>
                              <div className="space-y-2">
                                <Label htmlFor="pg-password">Password</Label>
                                <PasswordInput
                                  id="pg-password"
                                  value={pgForm.password}
                                  onChange={(e) => updatePg({ password: e.target.value })}
                                  name="postgres-password"
                                  autoComplete="new-password"
                                  spellCheck={false}
                                  data-1p-ignore
                                  data-lpignore="true"
                                />
                              </div>
                            </>
                          )}

                          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs">
                            <input
                              type="checkbox"
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
                              checked={pgForm.trustCertificate}
                              onChange={(e) => {
                                updatePg({ trustCertificate: e.target.checked });
                                if (e.target.checked && !pgTrustLoggedRef.current) {
                                  pgTrustLoggedRef.current = true;
                                  log([
                                    {
                                      level: 'warn',
                                      text: "The server's certificate will not be checked for this connection. It stays encrypted, but the server's identity is not verified.",
                                    },
                                  ]);
                                }
                              }}
                            />
                            <span className="min-w-0">
                              <span className="font-medium text-foreground">Trust this certificate</span>
                              <span className="mt-0.5 block text-muted-foreground">
                                The connection stays encrypted but the server&apos;s certificate is not checked. Use this
                                only for a self-signed server you control.
                              </span>
                            </span>
                          </label>

                          <details className="text-xs text-muted-foreground">
                            <summary className="cursor-pointer select-none hover:text-foreground">
                              Server CA certificate (optional)
                            </summary>
                            <div className="mt-2 space-y-1.5">
                              <Label htmlFor="pg-ca" className="text-xs">CA certificate (PEM)</Label>
                              <Textarea
                                id="pg-ca"
                                value={pgForm.caCertificate}
                                onChange={(e) => updatePg({ caCertificate: e.target.value })}
                                rows={5}
                                maxLength={MAX_CA_BYTES}
                                placeholder="-----BEGIN CERTIFICATE-----"
                                name="postgres-ca-certificate"
                                spellCheck={false}
                                autoComplete="off"
                                className="text-xs"
                                aria-describedby="pg-ca-hint"
                              />
                              <p id="pg-ca-hint">
                                The certificate authority that signed the server&apos;s certificate, for example a cloud
                                provider&apos;s root. Up to 16 KB.
                              </p>
                            </div>
                          </details>

                          <details className="text-xs text-muted-foreground">
                            <summary className="cursor-pointer select-none hover:text-foreground">
                              Use a read-only user
                            </summary>
                            <div className="mt-1 space-y-1.5">
                              <p>
                                basefyio only reads the source. On PostgreSQL 14 or newer, create a user that can do
                                nothing else:
                              </p>
                              <pre className="overflow-x-auto rounded-md border bg-muted/40 px-2 py-1.5 text-foreground">
                                <code>{"CREATE ROLE basefyio_reader LOGIN PASSWORD '…';\nGRANT pg_read_all_data TO basefyio_reader;"}</code>
                              </pre>
                              <p>
                                On an older server, run <code>GRANT SELECT ON ALL TABLES IN SCHEMA public TO basefyio_reader;</code>{' '}
                                instead.
                              </p>
                              <p>The server must accept connections from basefyio&apos;s addresses.</p>
                            </div>
                          </details>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!pgProblem || validating}
                              title={pgProblem || undefined}
                              onClick={() => void handleValidatePostgres()}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : pgSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · test again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {pgProblem && !validating && <p className="text-xs text-muted-foreground">{pgProblem}</p>}
                          </div>

                          {connectFailureHint(sourceFailure) && (
                            <div
                              className="space-y-1 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs"
                              data-testid="postgres-connect-failure"
                            >
                              <p className="text-destructive">{sourceFailure}</p>
                              <p className="text-muted-foreground">{connectFailureHint(sourceFailure)}</p>
                            </div>
                          )}

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {choiceFor(dbChoice, 'postgres') && (
                            <MigrationDatabaseList
                              choice={choiceFor(dbChoice, 'postgres')!}
                              onPick={(name) => pickSourceDatabase('postgres', name)}
                              onChange={() => changeSourceDatabase('postgres')}
                              disabled={validating || view !== 'import'}
                              multi={multiPick('postgres')}
                            />
                          )}

                          {batchPlan}

                          {pgSource && (
                            <div className="space-y-2" aria-live="polite">
                              <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                                <p className="flex items-center gap-2">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    Connection successful. <strong>{pgSource.version}</strong>
                                    {pgSource.sizeBytes != null ? `, ${formatBytes(pgSource.sizeBytes)}` : ''},{' '}
                                    <strong>{pgSource.tableCount}</strong> table{pgSource.tableCount === 1 ? '' : 's'}.
                                  </span>
                                </p>
                              </div>
                              {pgSource.writeWarning && <SourceWarning>{pgSource.writeWarning}</SourceWarning>}
                              {!pgSource.tls.verified && (
                                <SourceWarning>
                                  The server&apos;s certificate was not verified. The connection is encrypted.
                                </SourceWarning>
                              )}
                              {pgSource.warnings.map((w, i) => (
                                <SourceWarning key={i}>{w}</SourceWarning>
                              ))}
                              {pgSource.tooLarge && pgSource.sizeBytes != null && pgSource.maxSourceBytes != null && (
                                <SourceWarning>
                                  The database is {formatBytes(pgSource.sizeBytes)}, above the limit of{' '}
                                  {formatBytes(pgSource.maxSourceBytes)}. Pick fewer tables: Start checks the picked
                                  tables against the limit.
                                </SourceWarning>
                              )}
                            </div>
                          )}

                          {pgSource && sourceTables && (
                            <MigrationTablePicker
                              tables={sourceTables}
                              selected={selectedTables}
                              onChange={setSelectedTables}
                              databaseName={pgSource.database}
                              disabled={view !== 'import'}
                              emptyText="This database has no tables in the public schema."
                            />
                          )}

                          {pgSource && cutNotice}

                          {pgSource && sourceTables && (
                            <MigrationSchemaOptions
                              value={schemaChoice}
                              onChange={setSchemaChoice}
                              passwordGiven
                              disabled={view !== 'import'}
                            />
                          )}
                        </>
                      ) : isMysql ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            {migrationSource === 'mariadb'
                              ? 'Copy a MariaDB database into a new basefyio project (MariaDB 10.3 or newer). The source is only read. phpMyAdmin is only a window onto the database server: use the server host, port and login it connects with, not the phpMyAdmin address.'
                              : 'Copy a MySQL database into a new basefyio project: MySQL 5.7 or newer, MariaDB 10.3 or newer, PlanetScale and other MySQL-compatible servers. The source is only read.'}
                          </p>

                          <MysqlConnectionForm
                            form={mysqlForm}
                            onChange={updateMysql}
                            onTrustChecked={() => {
                              if (mysqlTrustLoggedRef.current) return;
                              mysqlTrustLoggedRef.current = true;
                              log([
                                {
                                  level: 'warn',
                                  text: "The server's certificate will not be checked for this connection. It stays encrypted, but the server's identity is not verified.",
                                },
                              ]);
                            }}
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!mysqlProblem || validating}
                              title={mysqlProblem || undefined}
                              onClick={() => void handleValidateMysql()}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : mysqlSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · test again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {mysqlProblem && !validating && <p className="text-xs text-muted-foreground">{mysqlProblem}</p>}
                          </div>

                          {connectFailureHint(sourceFailure) && (
                            <div
                              className="space-y-1 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs"
                              data-testid="mysql-connect-failure"
                            >
                              <p className="text-destructive">{sourceFailure}</p>
                              <p className="text-muted-foreground">{connectFailureHint(sourceFailure)}</p>
                            </div>
                          )}

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {choiceFor(dbChoice, 'mysql') && (
                            <MigrationDatabaseList
                              choice={choiceFor(dbChoice, 'mysql')!}
                              onPick={(name) => pickSourceDatabase('mysql', name)}
                              onChange={() => changeSourceDatabase('mysql')}
                              disabled={validating || view !== 'import'}
                              multi={multiPick('mysql')}
                            />
                          )}

                          {batchPlan}

                          {mysqlSource && (
                            <div className="space-y-2" aria-live="polite">
                              <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                                <p className="flex items-center gap-2">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    Connection successful. <strong>{mysqlSource.version}</strong>
                                    {mysqlSource.sizeBytes != null ? `, ${formatBytes(mysqlSource.sizeBytes)}` : ''},{' '}
                                    <strong>{mysqlSource.tableCount}</strong> table{mysqlSource.tableCount === 1 ? '' : 's'}.
                                  </span>
                                </p>
                              </div>
                              {mysqlSource.writeWarning && <SourceWarning>{mysqlSource.writeWarning}</SourceWarning>}
                              {!mysqlSource.tls.verified && (
                                <SourceWarning>
                                  The server&apos;s certificate was not verified. The connection is encrypted.
                                </SourceWarning>
                              )}
                              {mysqlSource.warnings.map((w, i) => (
                                <SourceWarning key={i}>{w}</SourceWarning>
                              ))}
                              {mysqlSource.tooLarge && mysqlSource.sizeBytes != null && mysqlSource.maxSourceBytes != null && (
                                <SourceWarning>
                                  The database is {formatBytes(mysqlSource.sizeBytes)}, above the limit of{' '}
                                  {formatBytes(mysqlSource.maxSourceBytes)}. Pick fewer tables: Start checks the picked
                                  tables against the limit.
                                </SourceWarning>
                              )}
                            </div>
                          )}

                          {mysqlSource && sourceTables && (
                            <MigrationTablePicker
                              tables={sourceTables}
                              selected={selectedTables}
                              onChange={setSelectedTables}
                              databaseName={mysqlSource.database}
                              disabled={view !== 'import'}
                              emptyText="This database has no tables."
                            />
                          )}

                          {mysqlSource && cutNotice}

                          {mysqlSource && sourceTables && (
                            <MigrationSchemaOptions
                              value={schemaChoice}
                              onChange={setSchemaChoice}
                              passwordGiven
                              disabled={view !== 'import'}
                            />
                          )}
                        </>
                      ) : isMssql ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            Copy a SQL Server database into a new basefyio project: SQL Server 2016 or newer, Azure SQL
                            Database and Azure SQL Managed Instance. The source is only read; every table lands in the
                            public schema.
                          </p>

                          <MssqlConnectionForm
                            form={mssqlForm}
                            onChange={updateMssql}
                            onTrustChecked={() => {
                              if (mssqlTrustLoggedRef.current) return;
                              mssqlTrustLoggedRef.current = true;
                              log([
                                {
                                  level: 'warn',
                                  text: "The server's certificate will not be checked for this connection. It stays encrypted, but the server's identity is not verified.",
                                },
                              ]);
                            }}
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!mssqlProblem || validating}
                              title={mssqlProblem || undefined}
                              onClick={() => void handleValidateMssql()}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : mssqlSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · test again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {mssqlProblem && !validating && <p className="text-xs text-muted-foreground">{mssqlProblem}</p>}
                          </div>

                          {connectFailureHint(sourceFailure) && (
                            <div
                              className="space-y-1 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs"
                              data-testid="mssql-connect-failure"
                            >
                              <p className="text-destructive">{sourceFailure}</p>
                              <p className="text-muted-foreground">{connectFailureHint(sourceFailure)}</p>
                            </div>
                          )}

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {choiceFor(dbChoice, 'mssql') && (
                            <MigrationDatabaseList
                              choice={choiceFor(dbChoice, 'mssql')!}
                              onPick={(name) => pickSourceDatabase('mssql', name)}
                              onChange={() => changeSourceDatabase('mssql')}
                              disabled={validating || view !== 'import'}
                              multi={multiPick('mssql')}
                            />
                          )}

                          {batchPlan}

                          {mssqlSource && (
                            <div className="space-y-2" aria-live="polite">
                              <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                                <p className="flex items-center gap-2">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    Connection successful. <strong>{mssqlSource.version}</strong>
                                    {mssqlSource.sizeBytes != null ? `, ${formatBytes(mssqlSource.sizeBytes)}` : ''},{' '}
                                    <strong>{mssqlSource.tableCount}</strong> table{mssqlSource.tableCount === 1 ? '' : 's'}.
                                  </span>
                                </p>
                              </div>
                              {mssqlSource.writeWarning && <SourceWarning>{mssqlSource.writeWarning}</SourceWarning>}
                              {!mssqlSource.tls.verified && (
                                <SourceWarning>
                                  The server&apos;s certificate was not verified. The connection is encrypted.
                                </SourceWarning>
                              )}
                              {mssqlSource.warnings.map((w, i) => (
                                <SourceWarning key={i}>{w}</SourceWarning>
                              ))}
                              {mssqlSource.tooLarge && mssqlSource.sizeBytes != null && mssqlSource.maxSourceBytes != null && (
                                <SourceWarning>
                                  The database is {formatBytes(mssqlSource.sizeBytes)}, above the limit of{' '}
                                  {formatBytes(mssqlSource.maxSourceBytes)}. Pick fewer tables: Start checks the picked
                                  tables against the limit.
                                </SourceWarning>
                              )}
                            </div>
                          )}

                          {mssqlSource && sourceTables && (
                            <MigrationTablePicker
                              tables={sourceTables}
                              selected={selectedTables}
                              onChange={setSelectedTables}
                              databaseName={mssqlSource.database}
                              disabled={view !== 'import'}
                              emptyText="This database has no tables."
                            />
                          )}

                          {mssqlSource && cutNotice}

                          {mssqlSource && sourceTables && (
                            <MigrationSchemaOptions
                              value={schemaChoice}
                              onChange={setSchemaChoice}
                              passwordGiven
                              disabled={view !== 'import'}
                            />
                          )}
                        </>
                      ) : isPocketbase ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            Copy a PocketBase server into a new basefyio project. The source is only read; every base
                            and auth collection becomes a table in the public schema. Uploaded files, passwords and
                            superusers are not copied.
                          </p>

                          <PocketbaseConnectionForm
                            form={pocketbaseForm}
                            onChange={updatePocketbase}
                            onTrustChecked={() => {
                              if (pocketbaseTrustLoggedRef.current) return;
                              pocketbaseTrustLoggedRef.current = true;
                              log([
                                {
                                  level: 'warn',
                                  text: "The server's certificate will not be checked for this connection. It stays encrypted, but the server's identity is not verified.",
                                },
                              ]);
                            }}
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!pocketbaseProblem || validating}
                              title={pocketbaseProblem || undefined}
                              onClick={handleValidatePocketbase}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : pocketbaseSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · test again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {pocketbaseProblem && !validating && <p className="text-xs text-muted-foreground">{pocketbaseProblem}</p>}
                          </div>

                          {connectFailureHint(sourceFailure) && (
                            <div
                              className="space-y-1 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs"
                              data-testid="pocketbase-connect-failure"
                            >
                              <p className="text-destructive">{sourceFailure}</p>
                              <p className="text-muted-foreground">{connectFailureHint(sourceFailure)}</p>
                            </div>
                          )}

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {pocketbaseSource && (
                            <div className="space-y-2" aria-live="polite">
                              <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                                <p className="flex items-center gap-2">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    Connection successful. <strong>{pocketbaseSource.version}</strong>
                                    {pocketbaseSource.sizeBytes != null ? `, about ${formatBytes(pocketbaseSource.sizeBytes)} of records` : ''},{' '}
                                    <strong>{pocketbaseSource.tableCount}</strong> collection{pocketbaseSource.tableCount === 1 ? '' : 's'}.
                                  </span>
                                </p>
                              </div>
                              {pocketbaseSource.writeWarning && <SourceWarning>{pocketbaseSource.writeWarning}</SourceWarning>}
                              {!pocketbaseSource.tls.verified && (
                                <SourceWarning>
                                  The server&apos;s certificate was not verified. The connection is encrypted.
                                </SourceWarning>
                              )}
                              {pocketbaseSource.warnings.map((w, i) => (
                                <SourceWarning key={i}>{w}</SourceWarning>
                              ))}
                              {pocketbaseSource.tooLarge && pocketbaseSource.sizeBytes != null && pocketbaseSource.maxSourceBytes != null && (
                                <SourceWarning>
                                  The data is about {formatBytes(pocketbaseSource.sizeBytes)}, above the limit of{' '}
                                  {formatBytes(pocketbaseSource.maxSourceBytes)}. Pick fewer collections: Start checks the
                                  picked collections against the limit.
                                </SourceWarning>
                              )}
                            </div>
                          )}

                          {pocketbaseSource && sourceTables && (
                            <MigrationTablePicker
                              tables={sourceTables}
                              selected={selectedTables}
                              onChange={setSelectedTables}
                              databaseName={pocketbaseSource.database}
                              disabled={view !== 'import'}
                              emptyText="This server has no collections to copy."
                            />
                          )}

                          {pocketbaseSource && cutNotice}

                          {pocketbaseSource && sourceTables && (
                            <MigrationSchemaOptions
                              value={schemaChoice}
                              onChange={setSchemaChoice}
                              passwordGiven
                              disabled={view !== 'import'}
                            />
                          )}
                        </>
                      ) : isAppwrite ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            Copy the databases of an Appwrite project (Appwrite Cloud or self-hosted) into a new
                            basefyio project. The source is only read; every collection becomes a table in the public
                            schema. Users, storage and functions are not copied.
                          </p>

                          <AppwriteConnectionForm
                            form={appwriteForm}
                            onChange={updateAppwrite}
                            onTrustChecked={() => {
                              if (appwriteTrustLoggedRef.current) return;
                              appwriteTrustLoggedRef.current = true;
                              log([
                                {
                                  level: 'warn',
                                  text: "The server's certificate will not be checked for this connection. It stays encrypted, but the server's identity is not verified.",
                                },
                              ]);
                            }}
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!appwriteProblem || validating}
                              title={appwriteProblem || undefined}
                              onClick={() => void handleValidateAppwrite()}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : appwriteSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · test again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {appwriteProblem && !validating && <p className="text-xs text-muted-foreground">{appwriteProblem}</p>}
                          </div>

                          {connectFailureHint(sourceFailure) && (
                            <div
                              className="space-y-1 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs"
                              data-testid="appwrite-connect-failure"
                            >
                              <p className="text-destructive">{sourceFailure}</p>
                              <p className="text-muted-foreground">{connectFailureHint(sourceFailure)}</p>
                            </div>
                          )}

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {appwriteSource && (
                            <div className="space-y-2" aria-live="polite">
                              <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                                <p className="flex items-center gap-2">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    Connection successful. <strong>{appwriteSource.version}</strong>
                                    {appwriteSource.sizeBytes != null ? `, about ${formatBytes(appwriteSource.sizeBytes)} of documents` : ''},{' '}
                                    <strong>{appwriteSource.tableCount}</strong> collection{appwriteSource.tableCount === 1 ? '' : 's'}.
                                  </span>
                                </p>
                              </div>
                              {appwriteSource.writeWarning && <SourceWarning>{appwriteSource.writeWarning}</SourceWarning>}
                              {!appwriteSource.tls.verified && (
                                <SourceWarning>
                                  The server&apos;s certificate was not verified. The connection is encrypted.
                                </SourceWarning>
                              )}
                              {appwriteSource.warnings.map((w, i) => (
                                <SourceWarning key={i}>{w}</SourceWarning>
                              ))}
                              {appwriteSource.tooLarge && appwriteSource.sizeBytes != null && appwriteSource.maxSourceBytes != null && (
                                <SourceWarning>
                                  The data is about {formatBytes(appwriteSource.sizeBytes)}, above the limit of{' '}
                                  {formatBytes(appwriteSource.maxSourceBytes)}. Pick fewer collections: Start checks the
                                  picked collections against the limit.
                                </SourceWarning>
                              )}
                            </div>
                          )}

                          {choiceFor(dbChoice, 'appwrite') && (
                            <MigrationDatabaseList
                              choice={choiceFor(dbChoice, 'appwrite')!}
                              onPick={(name) => pickSourceDatabase('appwrite', name)}
                              onChange={() => changeSourceDatabase('appwrite')}
                              disabled={validating || view !== 'import'}
                            />
                          )}

                          {appwriteSource && sourceTables && (
                            <MigrationTablePicker
                              tables={sourceTables}
                              selected={selectedTables}
                              onChange={setSelectedTables}
                              databaseName={appwriteSource.database}
                              disabled={view !== 'import'}
                              emptyText="This project has no collections to copy."
                            />
                          )}

                          {appwriteSource && cutNotice}

                          {appwriteSource && sourceTables && (
                            <MigrationSchemaOptions
                              value={schemaChoice}
                              onChange={setSchemaChoice}
                              passwordGiven
                              disabled={view !== 'import'}
                            />
                          )}
                        </>
                      ) : isMongo ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            Copy a MongoDB database into a new basefyio project. The source is only read.
                          </p>

                          <div className="space-y-2">
                            <Label htmlFor="mongo-connection-string">Connection string</Label>
                            <PasswordInput
                              id="mongo-connection-string"
                              value={mongoForm.connectionString}
                              onChange={(e) => updateMongo({ connectionString: e.target.value })}
                              placeholder="mongodb+srv://user:password@cluster0.example.net/"
                              required
                              maxLength={4096}
                              // A secret being pasted, never a login for this site: keep password managers out.
                              name="mongodb-connection-string"
                              autoComplete="new-password"
                              spellCheck={false}
                              autoCapitalize="none"
                              autoCorrect="off"
                              data-1p-ignore
                              data-lpignore="true"
                              aria-describedby="mongo-connection-hint"
                            />
                            <p id="mongo-connection-hint" className="text-xs text-muted-foreground">
                              A mongodb:// or mongodb+srv:// string. It carries the password, so it is masked, sent once
                              over TLS and not saved. Percent-encode special characters in the password.
                            </p>
                          </div>

                          <div className="space-y-2">
                            <Label htmlFor="mongo-database">
                              Database <span className="font-normal text-muted-foreground">(optional)</span>
                            </Label>
                            <Input
                              id="mongo-database"
                              value={mongoForm.database}
                              onChange={(e) => updateMongo({ database: e.target.value })}
                              placeholder={mongoDatabase({ ...mongoForm, database: '' }) || 'shop'}
                              maxLength={64}
                              name="mongodb-database"
                              autoComplete="off"
                              spellCheck={false}
                              autoCapitalize="none"
                              aria-describedby="mongo-database-hint"
                            />
                            <p id="mongo-database-hint" className="text-xs text-muted-foreground">
                              {MONGO_DATABASE_FIELD_HINT}
                            </p>
                          </div>

                          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs">
                            <input
                              type="checkbox"
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
                              checked={mongoForm.trustCertificate}
                              onChange={(e) => {
                                updateMongo({ trustCertificate: e.target.checked });
                                if (e.target.checked) {
                                  log([
                                    {
                                      level: 'warn',
                                      text: "The server's certificate will not be checked for this connection. It stays encrypted, but the server's identity is not verified.",
                                    },
                                  ]);
                                }
                              }}
                            />
                            <span className="min-w-0">
                              <span className="font-medium text-foreground">Trust this certificate</span>
                              <span className="mt-0.5 block text-muted-foreground">
                                The connection stays encrypted but the server&apos;s certificate is not checked. Use this
                                only for a self-signed server you control.
                              </span>
                            </span>
                          </label>

                          <details className="text-xs text-muted-foreground">
                            <summary className="cursor-pointer select-none hover:text-foreground">
                              Server CA certificate (optional)
                            </summary>
                            <div className="mt-2 space-y-1.5">
                              <Label htmlFor="mongo-ca" className="text-xs">CA certificate (PEM)</Label>
                              <Textarea
                                id="mongo-ca"
                                value={mongoForm.caCertificate}
                                onChange={(e) => updateMongo({ caCertificate: e.target.value })}
                                rows={5}
                                maxLength={MAX_MONGO_CA_BYTES}
                                placeholder="-----BEGIN CERTIFICATE-----"
                                name="mongodb-ca-certificate"
                                spellCheck={false}
                                autoComplete="off"
                                className="text-xs"
                                aria-describedby="mongo-ca-hint"
                              />
                              <p id="mongo-ca-hint">
                                The certificate authority that signed the server&apos;s certificate. Up to 16 KB.
                              </p>
                            </div>
                          </details>

                          <details className="text-xs text-muted-foreground">
                            <summary className="cursor-pointer select-none hover:text-foreground">
                              Use a read-only user
                            </summary>
                            <div className="mt-1 space-y-1.5">
                              <p>basefyio only reads the source. Create a user with only the read role on this database:</p>
                              <pre className="overflow-x-auto rounded-md border bg-muted/40 px-2 py-1.5 text-foreground">
                                <code>{readOnlyUserCommand(mongoDatabase(mongoForm))}</code>
                              </pre>
                              <p>The server must accept connections from basefyio&apos;s addresses.</p>
                            </div>
                          </details>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!mongoProblem || validating}
                              title={mongoProblem || undefined}
                              onClick={() => void handleValidateMongo()}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : mongoSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · test again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {mongoProblem && !validating && <p className="text-xs text-muted-foreground">{mongoProblem}</p>}
                          </div>

                          {connectFailureHint(sourceFailure) && (
                            <div
                              className="space-y-1 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs"
                              data-testid="mongodb-connect-failure"
                            >
                              <p className="text-destructive">{sourceFailure}</p>
                              <p className="text-muted-foreground">{connectFailureHint(sourceFailure)}</p>
                            </div>
                          )}

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {choiceFor(dbChoice, 'mongodb') && (
                            <MigrationDatabaseList
                              choice={choiceFor(dbChoice, 'mongodb')!}
                              onPick={(name) => pickSourceDatabase('mongodb', name)}
                              onChange={() => changeSourceDatabase('mongodb')}
                              disabled={validating || view !== 'import'}
                              multi={multiPick('mongodb')}
                            />
                          )}

                          {batchPlan}

                          {mongoSource && (
                            <div className="space-y-2" aria-live="polite">
                              <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                                <p className="flex items-center gap-2">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    Connection successful. <strong>{mongoSource.version}</strong>
                                    {mongoSource.sizeBytes != null ? `, ${formatBytes(mongoSource.sizeBytes)}` : ''},{' '}
                                    <strong>{mongoSource.collectionCount}</strong> collection
                                    {mongoSource.collectionCount === 1 ? '' : 's'}.
                                  </span>
                                </p>
                              </div>
                              {mongoSource.writeWarning && <SourceWarning>{mongoSource.writeWarning}</SourceWarning>}
                              {!mongoSource.tls.verified && (
                                <SourceWarning>
                                  The server&apos;s certificate was not verified. The connection is encrypted.
                                </SourceWarning>
                              )}
                              {mongoSource.warnings.map((w, i) => (
                                <SourceWarning key={i}>{w}</SourceWarning>
                              ))}
                              {mongoSource.tooLarge && mongoSource.sizeBytes != null && mongoSource.maxSourceBytes != null && (
                                <SourceWarning>
                                  The database is {formatBytes(mongoSource.sizeBytes)}, above the limit of{' '}
                                  {formatBytes(mongoSource.maxSourceBytes)}. Pick fewer collections: Start checks the
                                  picked ones against the limit.
                                </SourceWarning>
                              )}
                            </div>
                          )}

                          {mongoSource && (
                            <MigrationTablePicker
                              tables={collectionsAsTables(mongoSource.collections)}
                              selected={selectedUnits}
                              onChange={(next) => {
                                setSelectedUnits(next);
                                // A different pick is a different proposal: approve it again.
                                setProposalApproved(false);
                              }}
                              databaseName={mongoSource.database}
                              disabled={view !== 'import'}
                              noun={{ one: 'collection', many: 'collections', title: 'Collections' }}
                              rowsNoun="documents"
                              emptyText="This database has no collections the user can read."
                            />
                          )}
                        </>
                      ) : isCouchbase ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            Copy a Couchbase bucket into a new basefyio project. The source is only read.
                          </p>

                          <CouchbaseConnectionForm
                            form={couchbaseForm}
                            onChange={updateCouchbase}
                            onTrustChecked={() => {
                              if (couchbaseTrustLoggedRef.current) return;
                              couchbaseTrustLoggedRef.current = true;
                              log([
                                {
                                  level: 'warn',
                                  text: "The cluster's certificate will not be checked for this connection. It stays encrypted, but the cluster's identity is not verified.",
                                },
                              ]);
                            }}
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!couchbaseProblem || validating}
                              title={couchbaseProblem || undefined}
                              onClick={() => void handleValidateCouchbase()}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : couchbaseSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · test again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {couchbaseProblem && !validating && <p className="text-xs text-muted-foreground">{couchbaseProblem}</p>}
                          </div>

                          {connectFailureHint(sourceFailure) && (
                            <div
                              className="space-y-1 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs"
                              data-testid="couchbase-connect-failure"
                            >
                              <p className="text-destructive">{sourceFailure}</p>
                              <p className="text-muted-foreground">{connectFailureHint(sourceFailure)}</p>
                            </div>
                          )}

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {choiceFor(dbChoice, 'couchbase') && (
                            <MigrationDatabaseList
                              choice={choiceFor(dbChoice, 'couchbase')!}
                              onPick={(name) => pickSourceDatabase('couchbase', name)}
                              onChange={() => changeSourceDatabase('couchbase')}
                              disabled={validating || view !== 'import'}
                              multi={multiPick('couchbase')}
                            />
                          )}

                          {batchPlan}

                          {couchbaseSource && (
                            <div className="space-y-2" aria-live="polite">
                              <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                                <p className="flex items-center gap-2">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    Connection successful. <strong>{couchbaseSource.version}</strong>
                                    {couchbaseSource.sizeBytes != null ? `, about ${formatBytes(couchbaseSource.sizeBytes)}` : ''},{' '}
                                    <strong>{couchbaseSource.collectionCount}</strong> readable collection
                                    {couchbaseSource.collectionCount === 1 ? '' : 's'}.
                                  </span>
                                </p>
                              </div>
                              {couchbaseSource.writeWarning && <SourceWarning>{couchbaseSource.writeWarning}</SourceWarning>}
                              {!couchbaseSource.tls.verified && (
                                <SourceWarning>
                                  The cluster&apos;s certificate was not verified. The connection is encrypted.
                                </SourceWarning>
                              )}
                              {couchbaseSource.warnings.map((w, i) => (
                                <SourceWarning key={i}>{w}</SourceWarning>
                              ))}
                            </div>
                          )}

                          {couchbaseSource && (
                            <MigrationTablePicker
                              tables={collectionsAsTables(couchbaseSource.collections)}
                              selected={selectedUnits}
                              onChange={(next) => {
                                setSelectedUnits(next);
                                // A different pick is a different proposal: approve it again.
                                setProposalApproved(false);
                              }}
                              databaseName={couchbaseSource.bucket}
                              disabled={view !== 'import'}
                              noun={{ one: 'collection', many: 'collections', title: 'Collections' }}
                              rowsNoun="documents"
                              emptyText="This bucket has no collection the user can read."
                            />
                          )}
                        </>
                      ) : migrationSource === 'firestore' ? (
                        <>
                          <div className="space-y-2">
                            <Label htmlFor="firestore-key">Service account key file (JSON)</Label>
                            <Input
                              ref={keyInputRef}
                              id="firestore-key"
                              type="file"
                              accept="application/json,.json"
                              aria-describedby="firestore-key-hint"
                              aria-invalid={keyError ? true : undefined}
                              aria-errormessage={keyError ? 'firestore-key-error' : undefined}
                              onChange={(e) => {
                                void handleKeyFile(e.target.files?.[0] ?? null);
                              }}
                            />
                            {keyError && (
                              <p id="firestore-key-error" className="text-xs text-danger-text">
                                {keyError}
                              </p>
                            )}
                            {keyFile && (
                              <p className="text-xs text-success-text">
                                Project <strong>{keyFile.projectId}</strong> · {keyFile.clientEmail}
                              </p>
                            )}
                            <p id="firestore-key-hint" className="text-xs text-muted-foreground">
                              Google Cloud console &rarr; IAM &amp; Admin &rarr; Service accounts &rarr; Keys &rarr; Add
                              key (JSON). Give the account the Cloud Datastore Viewer role so it can only read. The file
                              is read in this browser and sent once, when you validate and start; it is not saved.
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!keyFile || validating}
                              title={!keyFile ? 'Choose the key file to validate.' : undefined}
                              onClick={handleValidateFirestore}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : firestoreSource ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · validate again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {!keyFile && !validating && (
                              <p className="text-xs text-muted-foreground">Choose the key file to validate.</p>
                            )}
                          </div>

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {firestoreSource && (
                            <MigrationTablePicker
                              tables={collectionsAsTables(firestoreSource.collections)}
                              selected={selectedUnits}
                              onChange={(next) => {
                                setSelectedUnits(next);
                                // A different pick is a different proposal: approve it again.
                                setProposalApproved(false);
                              }}
                              databaseName={`${firestoreSource.sourceProjectId} (default)`}
                              disabled={view !== 'import'}
                              noun={{ one: 'collection', many: 'collections', title: 'Collections' }}
                              rowsNoun="documents"
                              emptyText="This Firestore database has no collections the service account can read."
                            />
                          )}
                        </>
                      ) : (
                        <>
                          <div className="space-y-1.5">
                            <Label htmlFor="supabase-url">Supabase project URL</Label>
                            <Input
                              id="supabase-url"
                              value={supabaseUrl}
                              onChange={(e) => {
                                setSupabaseUrl(e.target.value);
                                invalidateSource();
                                setImportNameManual(false);
                              }}
                              placeholder="https://xyzproject.supabase.co"
                              required
                              type="url"
                              autoComplete="off"
                              aria-invalid={urlInvalid}
                              aria-describedby={urlInvalid ? 'supabase-url-error' : undefined}
                            />
                            {urlInvalid && (
                              <p id="supabase-url-error" className="text-xs text-danger-text">
                                Enter the full project URL, for example https://xyzproject.supabase.co
                              </p>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                              <Label htmlFor="service-key">Service role key</Label>
                              <span id="service-key-hint" className="text-xs text-muted-foreground">
                                Supabase Dashboard &rarr; Settings &rarr; API &rarr; service_role key
                              </span>
                            </div>
                            <PasswordInput
                              id="service-key"
                              value={serviceRoleKey}
                              onChange={(e) => {
                                setServiceRoleKey(e.target.value);
                                invalidateSource();
                                setImportNameManual(false);
                              }}
                              placeholder="eyJhbGciOiJIUzI1NiIs..."
                              required
                              // These are secrets being pasted, never credentials for this
                              // site. Left to its heuristics, a password manager fills a
                              // saved value into the masked field and the import runs with
                              // a key nobody chose.
                              name="supabase-service-role"
                              autoComplete="new-password"
                              spellCheck={false}
                              data-1p-ignore
                              data-lpignore="true"
                              aria-describedby="service-key-hint"
                            />
                            {keyInfo && (
                              <p className={`text-xs ${keyInfo.ok ? 'text-success-text' : 'text-danger-text'}`}>
                                Detected: <strong>{keyInfo.role}</strong> key
                                {keyInfo.ref ? ` · project ${keyInfo.ref}` : ''}
                                {keyInfo.ref && urlRef && keyInfo.ref !== urlRef
                                  ? ' — this key belongs to a different project than the URL above'
                                  : ''}
                                {!keyInfo.ok ? ' — a public key cannot read tables protected by row-level security' : ''}
                              </p>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                              <Label htmlFor="db-password">
                                Database password {reimportMode === 'sync' ? '(required)' : '(recommended)'}
                              </Label>
                              <span id="db-password-hint" className="text-xs text-muted-foreground">
                                Supabase &rarr; Settings &rarr; Database
                              </span>
                            </div>
                            <PasswordInput
                              id="db-password"
                              value={databasePassword}
                              onChange={(e) => setDatabasePassword(e.target.value)}
                              placeholder="Opens the direct database connection"
                              name="supabase-db-password"
                              autoComplete="new-password"
                              spellCheck={false}
                              data-1p-ignore
                              data-lpignore="true"
                              aria-describedby="db-password-hint"
                            />
                            <details className="text-xs text-muted-foreground">
                              <summary className="cursor-pointer select-none hover:text-foreground">Lets basefyio connect to the database directly. What does it change?</summary>
                              <p className="mt-1">
                                With it, the schema comes across with its indexes, unique constraints and foreign keys,
                                tables behind row-level security are copied in full, and users keep their passwords. Without
                                it, tables are rebuilt from the API with their primary keys only and users need a password
                                reset.
                              </p>
                            </details>
                          </div>

                          {reimportMode === 'sync' && (
                            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs">
                              <input
                                type="checkbox"
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
                                checked={repairKeys}
                                onChange={(e) => setRepairKeys(e.target.checked)}
                              />
                              <span className="min-w-0">
                                <span className="font-medium text-foreground">Add missing primary keys before comparing</span>
                                <span className="mt-0.5 block text-muted-foreground">
                                  Tables imported without a key get the source&apos;s key first, where the rows here are
                                  unique on it. Each repaired table is locked briefly while its index builds.
                                </span>
                              </span>
                            </label>
                          )}

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!validateHint || validating}
                              title={validateHint || undefined}
                              onClick={handleValidateSupabase}
                            >
                              {validating ? (
                                <>
                                  <Loader2 className="animate-spin" aria-hidden />
                                  Checking…
                                </>
                              ) : validated ? (
                                <>
                                  <CheckCircle2 className="text-success-text" aria-hidden />
                                  Connected · validate again
                                </>
                              ) : (
                                'Test connection'
                              )}
                            </Button>
                            {validateHint && !validating && (
                              <p className="text-xs text-muted-foreground">{validateHint}</p>
                            )}
                          </div>

                          <div
                            role="note"
                            className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text"
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <p>{SOURCE_CREDENTIALS_STATEMENT}</p>
                          </div>

                          {validated && (
                            <div className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text">
                              <p className="flex items-center gap-2">
                                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                                <span>
                                  Connection successful. Found <strong>{tableCount}</strong> tables
                                  {sourceCatalog === 'direct' ? ' over the direct database connection.' : ' through the API.'}
                                </span>
                              </p>
                            </div>
                          )}

                          {validated && sourceTables && (
                            <MigrationTablePicker
                              tables={sourceTables}
                              selected={selectedTables}
                              onChange={setSelectedTables}
                              databaseName="postgres"
                              disabled={view !== 'import'}
                            />
                          )}

                          {cutNotice}

                          {validated && sourceTables && reimportMode !== 'sync' && (
                            <MigrationSchemaOptions
                              value={schemaChoice}
                              onChange={setSchemaChoice}
                              passwordGiven={passwordGiven}
                              disabled={view !== 'import'}
                            />
                          )}
                        </>
                      )}
                    </fieldset>
                  </section>
                }
                start={
                  <div className="flex flex-col items-center gap-1.5 rounded-lg border bg-md-surface-container-low p-3 text-center mig:border-0 mig:px-0 mig:py-3">
                    {view === 'import' && (
                      <Button
                        type="submit"
                        size="lg"
                        disabled={!canStart}
                        aria-describedby="mig-start-hint"
                        className="w-full mig:w-auto"
                      >
                        <Play aria-hidden />
                        {startLabel}
                      </Button>
                    )}
                    {view === 'importing' && (
                      <Button
                        type="button"
                        variant="destructive"
                        size="lg"
                        disabled={cancelling}
                        onClick={handleCancelRun}
                        aria-describedby="mig-start-hint"
                        className="w-full mig:w-auto"
                      >
                        {cancelling ? <Loader2 className="animate-spin" aria-hidden /> : <Square aria-hidden />}
                        {cancelling ? 'Cancelling…' : batch ? 'Stop' : 'Cancel'}
                      </Button>
                    )}
                    {view === 'result' && (
                      <Button type="button" size="lg" onClick={handleResultDone} className="w-full mig:w-auto">
                        <ExternalLink aria-hidden />
                        {batch ? 'Open projects' : 'Open project'}
                      </Button>
                    )}
                    <p id="mig-start-hint" className="text-xs text-muted-foreground mig:max-w-36">
                      {view === 'import'
                        ? startBlocker || 'Ready to start.'
                        : batch
                          ? batchProgressText(batch)
                          : view === 'importing'
                            ? `${importPercent}% done`
                            : 'Finished.'}
                    </p>
                    {view === 'import' && pickedEstimate && (
                      <p className="text-xs text-foreground mig:max-w-36" aria-live="polite">
                        {pickedEstimate.count}
                        {pickedEstimate.bytes != null ? `, ${formatBytes(pickedEstimate.bytes)}` : ''}
                        {pickedEstimate.seconds != null ? `, about ${formatDuration(pickedEstimate.seconds)}` : ''}
                      </p>
                    )}
                  </div>
                }
                target={
                  <section aria-labelledby="mig-target-h" className="space-y-4 rounded-lg border bg-card p-4 !shadow-none">
                    <div className="space-y-0.5">
                      <h3 id="mig-target-h" className="text-sm font-semibold">Target</h3>
                      <p className="text-xs text-muted-foreground">
                        {reimportTarget
                          ? 'The existing basefyio project the data goes into.'
                          : 'The new basefyio project the data goes into.'}
                      </p>
                    </div>
                    <fieldset disabled={view !== 'import'} className="min-w-0 space-y-3">
                      {reimportTarget ? (
                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                          <dt className="text-muted-foreground">Project</dt>
                          <dd className="truncate font-medium">{reimportTarget.projectName}</dd>
                          <dt className="text-muted-foreground">Mode</dt>
                          <dd>{reimportMode === 'sync' ? 'Sync: only what the source gained' : 'Full re-import'}</dd>
                        </dl>
                      ) : (
                        <>
                          {teamPicker}
                          <div className="space-y-2">
                            <Label htmlFor="import-name">
                              {batchDbs ? (
                                <>
                                  Project name prefix <span className="font-normal text-muted-foreground">(optional)</span>
                                </>
                              ) : (
                                'Project name'
                              )}
                            </Label>
                            <Input
                              id="import-name"
                              value={importName}
                              onChange={(e) => {
                                setImportName(e.target.value);
                                setImportNameManual(true);
                              }}
                              placeholder={batchDbs ? 'acme' : validated ? 'Filled in from the source' : 'my-project'}
                              required={!batchDbs}
                              minLength={2}
                              maxLength={64}
                              aria-describedby={batchDbs ? 'import-name-batch-hint' : undefined}
                            />
                            {batchDbs && (
                              <p id="import-name-batch-hint" className="text-xs text-muted-foreground">
                                Each {batchNoun} becomes its own project, named prefix-{batchNoun} (the {batchNoun} name
                                when the prefix is empty). The Source section lists every name.
                              </p>
                            )}
                          </div>
                          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                            <dt className="text-muted-foreground">Database</dt>
                            <dd>
                              {migrationSource === 'firestore'
                                ? 'Document collections, with realtime on'
                                : isMongo || isCouchbase
                                  ? 'Document collections, with realtime on'
                                  : 'Relational (PostgreSQL)'}
                            </dd>
                            <dt className="text-muted-foreground">Region</dt>
                            <dd>Default</dd>
                          </dl>
                        </>
                      )}
                    </fieldset>

                    {/* Document sources: the mapping proposal, reviewed and approved between validation and start. */}
                    {activeSourceIsDocument &&
                      (documentSource ? (
                        <MigrationProposalPanel
                          proposal={documentSource.proposal}
                          collections={documentSource.collections}
                          selected={selectedUnits}
                          approved={proposalApproved}
                          onApprove={() => {
                            setProposalApproved(true);
                            log([{ level: 'info', text: `Proposal approved: ${selectedUnits.size} collection${selectedUnits.size === 1 ? '' : 's'}` }]);
                          }}
                          disabled={view !== 'import'}
                        />
                      ) : (
                        <section aria-label="Proposal" className="rounded-md border px-3 py-2 text-sm">
                          <p className="font-medium">Proposal</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {batchDbs || batch
                              ? `Several ${batchNoun}s: each one's proposed layout is used for all its collections, without a review. Pick a ${batchNoun} on its own to review its proposal.`
                              : 'After validation, the proposed mapping of collections appears here for review. Start is enabled once you approve it.'}
                          </p>
                        </section>
                      ))}

                    {view === 'import' && migrationSource === 'firestore' && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with document collections
                          </li>
                          {firestoreSummary ? (
                            <li>
                              <span className="font-medium text-foreground">
                                {firestoreSummary.collections} collection{firestoreSummary.collections === 1 ? '' : 's'}
                              </span>
                              {firestoreSummary.documents != null
                                ? `, about ${firestoreSummary.documents.toLocaleString('en-US')} documents`
                                : ''}
                              . Each document keeps its Firestore id in <code>_firestoreId</code>; a subcollection
                              document has its parent&apos;s path in <code>_parent</code>.
                            </li>
                          ) : (
                            <li>Validate the source to see the collections that come across.</li>
                          )}
                          <li>Realtime is switched on for every migrated collection.</li>
                          <li>
                            Firestore security rules are not migrated. Add access policies to the new collections
                            before your app uses them.
                          </li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && isMongo && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with document collections
                          </li>
                          {mongoSummary ? (
                            <li>
                              <span className="font-medium text-foreground">
                                {mongoSummary.collections} collection{mongoSummary.collections === 1 ? '' : 's'}
                              </span>
                              {mongoSummary.documents != null
                                ? `, about ${mongoSummary.documents.toLocaleString('en-US')} documents`
                                : ''}
                              . Each document keeps its <code>_id</code>; an ObjectId becomes its hex text. Single and
                              compound indexes come across as collection indexes.
                            </li>
                          ) : (
                            <li>Test the connection to see the collections that come across.</li>
                          )}
                          {mongoSource && mongoSource.proposal.notMigrated.length > 0 && (
                            <li>
                              Not copied:{' '}
                              {[...new Set(mongoSource.proposal.notMigrated.map((e) => e.kind))].join(', ')}. The console
                              lists the reasons.
                            </li>
                          )}
                          <li>Realtime is switched on for every migrated collection.</li>
                          <li>
                            Database users and roles are not migrated. Add access policies to the new collections before
                            your app uses them.
                          </li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && isCouchbase && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with document collections
                          </li>
                          {couchbaseSummary ? (
                            <li>
                              <span className="font-medium text-foreground">
                                {couchbaseSummary.collections} collection{couchbaseSummary.collections === 1 ? '' : 's'}
                              </span>
                              {couchbaseSummary.documents != null
                                ? `, about ${couchbaseSummary.documents.toLocaleString('en-US')} documents`
                                : ''}
                              . Each document keeps its key as <code>_id</code>; numbers JSON cannot hold exactly are
                              kept as text.
                            </li>
                          ) : (
                            <li>Test the connection to see the collections that come across.</li>
                          )}
                          {couchbaseSource && couchbaseSource.proposal.notMigrated.length > 0 && (
                            <li>
                              Not copied:{' '}
                              {[...new Set(couchbaseSource.proposal.notMigrated.map((e) => e.kind))].join(', ')}. The
                              console lists the reasons.
                            </li>
                          )}
                          <li>Realtime is switched on for every migrated collection.</li>
                          <li>
                            Couchbase users, roles and indexes are not migrated. Add access policies and indexes to the
                            new collections before your app uses them.
                          </li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && isPostgres && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with a relational database (PostgreSQL)
                          </li>
                          {!pgSource || !selectionSummary ? (
                            <li>Test the connection to see the tables, indexes and foreign keys that come across.</li>
                          ) : (
                            <li>
                              <span className="font-medium text-foreground">{createdSummary}</span> will be created
                              {selectionSummary.rowsUnknown < selectionSummary.tables
                                ? `, about ${selectionSummary.rows.toLocaleString('en-US')} rows`
                                : ''}
                              .
                            </li>
                          )}
                          {pgSource && pgSource.notMigrated.length > 0 && (
                            <li>
                              Not copied:{' '}
                              {pgSource.notMigrated.map((e) => `${e.kind}${e.count > 0 ? ` (${e.count})` : ''}`).join(', ')}.
                              The console lists the reasons.
                            </li>
                          )}
                          <li>Users and files are not part of a PostgreSQL migration.</li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && isMysql && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with a relational database (PostgreSQL)
                          </li>
                          {!mysqlSource || !selectionSummary ? (
                            <li>Test the connection to see the tables, indexes and foreign keys that come across.</li>
                          ) : (
                            <li>
                              <span className="font-medium text-foreground">{createdSummary}</span> will be created
                              {selectionSummary.rowsUnknown < selectionSummary.tables
                                ? `, about ${selectionSummary.rows.toLocaleString('en-US')} rows`
                                : ''}
                              .
                            </li>
                          )}
                          <li>Column types follow the MySQL to PostgreSQL mapping; a type it does not know becomes text, with a warning.</li>
                          {mysqlSource && mysqlSource.notMigrated.length > 0 && (
                            <li>
                              Not copied:{' '}
                              {mysqlSource.notMigrated.map((e) => `${e.kind}${e.count > 0 ? ` (${e.count})` : ''}`).join(', ')}.
                              The console lists the reasons.
                            </li>
                          )}
                          <li>Users and files are not part of a MySQL migration.</li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && isMssql && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with a relational database (PostgreSQL)
                          </li>
                          {!mssqlSource || !selectionSummary ? (
                            <li>Test the connection to see the tables, indexes and foreign keys that come across.</li>
                          ) : (
                            <li>
                              <span className="font-medium text-foreground">{createdSummary}</span> will be created
                              {selectionSummary.rowsUnknown < selectionSummary.tables
                                ? `, about ${selectionSummary.rows.toLocaleString('en-US')} rows`
                                : ''}
                              .
                            </li>
                          )}
                          <li>Every table lands in the public schema; a name two schemas share becomes schema_table.</li>
                          <li>Column types follow the SQL Server to PostgreSQL mapping; a type it does not know becomes text, with a warning.</li>
                          {mssqlSource && mssqlSource.notMigrated.length > 0 && (
                            <li>
                              Not copied:{' '}
                              {mssqlSource.notMigrated.map((e) => `${e.kind}${e.count > 0 ? ` (${e.count})` : ''}`).join(', ')}.
                              The console lists the reasons.
                            </li>
                          )}
                          <li>Users, logins and files are not part of a SQL Server migration.</li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && isPocketbase && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with a relational database (PostgreSQL)
                          </li>
                          {!pocketbaseSource || !selectionSummary ? (
                            <li>Test the connection to see the collections, indexes and foreign keys that come across.</li>
                          ) : (
                            <li>
                              <span className="font-medium text-foreground">{createdSummary}</span> will be created
                              {selectionSummary.rowsUnknown < selectionSummary.tables
                                ? `, about ${selectionSummary.rows.toLocaleString('en-US')} records`
                                : ''}
                              .
                            </li>
                          )}
                          <li>Every collection becomes a table in the public schema; the record id is its text primary key.</li>
                          <li>Field types follow the PocketBase to PostgreSQL mapping; a single relation becomes a foreign key when its collection comes across too.</li>
                          {pocketbaseSource && pocketbaseSource.notMigrated.length > 0 && (
                            <li>
                              Not copied:{' '}
                              {pocketbaseSource.notMigrated.map((e) => `${e.kind}${e.count > 0 ? ` (${e.count})` : ''}`).join(', ')}.
                              The console lists the reasons.
                            </li>
                          )}
                          <li>Superusers, passwords and tokens, uploaded files (file fields keep the file names), view collections and API rules are not part of a PocketBase migration.</li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && isAppwrite && (
                      <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                        <p className="text-sm font-medium">What will be created</p>
                        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with a relational database (PostgreSQL)
                          </li>
                          {!appwriteSource || !selectionSummary ? (
                            <li>Test the connection to see the collections, indexes and foreign keys that come across.</li>
                          ) : (
                            <li>
                              <span className="font-medium text-foreground">{createdSummary}</span> will be created
                              {selectionSummary.rowsUnknown < selectionSummary.tables
                                ? `, about ${selectionSummary.rows.toLocaleString('en-US')} documents`
                                : ''}
                              .
                            </li>
                          )}
                          <li>Every collection becomes a table in the public schema; the document $id is its text primary key.</li>
                          <li>Attribute types follow the Appwrite to PostgreSQL mapping; a relationship to one document becomes a foreign key when its collection comes across too.</li>
                          {appwriteSource && appwriteSource.notMigrated.length > 0 && (
                            <li>
                              Not copied:{' '}
                              {appwriteSource.notMigrated.map((e) => `${e.kind}${e.count > 0 ? ` (${e.count})` : ''}`).join(', ')}.
                              The console lists the reasons.
                            </li>
                          )}
                          <li>Users, teams, storage buckets and files, functions, messaging and permissions are not part of an Appwrite migration.</li>
                        </ul>
                      </div>
                    )}

                    {view === 'import' && migrationSource !== 'firestore' && !isPostgres && !isMysql && !isMssql && !isPocketbase && !isAppwrite && !isMongo && !isCouchbase && (
                    <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs" aria-live="polite">
                      <p className="text-sm font-medium">{reimportTarget ? 'What this run does' : 'What will be created'}</p>
                      <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                        {!reimportTarget && (
                          <li>
                            Project <span className="font-medium text-foreground">{targetName || '(no name yet)'}</span>
                            {teamName ? ` in ${teamName}` : ''}, with a relational database (PostgreSQL)
                          </li>
                        )}
                        {!validated || !selectionSummary ? (
                          <li>Validate the source to see the tables, indexes and foreign keys that come across.</li>
                        ) : reimportMode === 'sync' ? (
                          <li>
                            Rows the source gained are added to {selectionSummary.tables} selected table
                            {selectionSummary.tables === 1 ? '' : 's'}; nothing here is dropped or rebuilt.
                          </li>
                        ) : (
                          <li>
                            <span className="font-medium text-foreground">{createdSummary}</span>{' '}
                            will be {reimportTarget ? 'copied again' : 'created'}
                            {selectionSummary.rowsUnknown < selectionSummary.tables
                              ? `, about ${selectionSummary.rows.toLocaleString('en-US')} rows`
                              : ''}
                            .
                            {!databasePassword.trim() &&
                              ' Without the database password only primary keys come across; indexes, unique constraints and foreign keys need the direct connection.'}
                            {databasePassword.trim() && sourceCatalog !== 'direct'
                              ? ' Indexes and constraints come across with the schema; validate with the password to count them.'
                              : ''}
                            {reimportTarget ? ' A project that already has tables keeps its own schema; only data is copied.' : ''}
                          </li>
                        )}
                        <li>
                          Auth users
                          {databasePassword.trim()
                            ? ', with their existing passwords'
                            : ' (they reset their password before the first sign-in)'}
                        </li>
                        <li>Storage buckets and files</li>
                      </ul>
                    </div>
                    )}

                    {reimportTarget && reimportMode !== 'sync' && (
                      <div className="rounded-md border border-success-border bg-success-subtle/80 px-3 py-2.5 text-xs text-success-text">
                        <p className="font-semibold">Fewer errors and warnings</p>
                        <ul className="mt-1.5 list-disc space-y-1 pl-4">
                          <li>Use the <strong>service_role</strong> key, not the anon key, so every table can be read.</li>
                          <li>
                            Use the same Supabase project as before for a true refresh; a different project replaces
                            data with that project&apos;s schema and rows.
                          </li>
                          <li>Large projects take several minutes; you can minimize this while it runs.</li>
                        </ul>
                      </div>
                    )}
                    {reimportMode === 'sync' && (
                      <div className="rounded-md border border-success-border bg-success-subtle/80 px-3 py-2.5 text-xs text-success-text">
                        <p className="font-semibold">What a sync does</p>
                        <ul className="mt-1.5 list-disc space-y-1 pl-4">
                          <li>
                            Each table&apos;s rows are compared and only rows the source has that this project does not
                            are copied across.
                          </li>
                          <li>
                            Rows are matched by <strong>primary key</strong>. A table without one is reported rather
                            than guessed at; tick <strong>Add missing primary keys</strong> on the left to key it first.
                          </li>
                          <li>Safe to run as often as you like: an insert that would duplicate a row is ignored.</li>
                        </ul>
                      </div>
                    )}
                  </section>
                }
                console={
                  <section aria-labelledby="mig-console-h" className="flex min-h-0 flex-1 flex-col">
                    <MigrationConsoleLog
                      lines={consoleLines}
                      onClear={() => setConsoleLines([])}
                      headingId="mig-console-h"
                      busy={view === 'importing'}
                      className="flex-1"
                    >
                      {batch && (view === 'importing' || view === 'result') && (
                        <MigrationBatchProgress state={batch} running={view === 'importing'} noun={batchNoun} />
                      )}
                      {!batch && (view === 'importing' || view === 'result') && (
                        <div className="space-y-1">
                          <div
                            role="progressbar"
                            aria-label="Migration progress"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={importPercent}
                            className="h-2 w-full overflow-hidden rounded-sm bg-muted"
                          >
                            <div
                              className="h-full bg-success transition-[width] duration-[800ms] ease-out"
                              style={{ width: `${importPercent}%` }}
                            />
                          </div>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            {view === 'importing' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                            <span className="tabular-nums">
                              {importPercent}%{importEta ? ` · ${importEta}` : ''}
                            </span>
                            {importStrategy && (
                              <Badge variant="info" icon={false} className="ml-auto">
                                {importStrategy}
                              </Badge>
                            )}
                          </div>
                        </div>
                      )}
                      {!batch && view === 'result' && importResult && (
                        <div className="max-h-56 space-y-2 overflow-y-auto">
                          {importResult.tables && importResult.tables.length > 0 && (
                            <div className="space-y-1.5">
                              <p className="text-xs font-medium text-muted-foreground">Row counts against the source</p>
                              <ImportReconciliationTable tables={importResult.tables} compact />
                            </div>
                          )}
                          {migrationSource === 'firestore' || isMongo || isCouchbase ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">
                              <Database className="mr-1 h-3 w-3" aria-hidden />
                              {importResult.database.tables} collections ·{' '}
                              {importResult.database.rows.toLocaleString('en-US')} documents
                            </Badge>
                            {dataNotMigrated(importResult.notMigrated) > 0 && (
                              <Badge variant="warning">
                                {dataNotMigrated(importResult.notMigrated).toLocaleString('en-US')} not migrated (see the
                                console)
                              </Badge>
                            )}
                          </div>
                          ) : isPostgres || isMysql || isMssql || isPocketbase || isAppwrite ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">
                              <Database className="mr-1 h-3 w-3" aria-hidden />
                              {importResult.database.tables} table{importResult.database.tables === 1 ? '' : 's'} ·{' '}
                              {importResult.database.rows.toLocaleString('en-US')} rows
                            </Badge>
                            {notMigratedTotal(importResult.notMigrated) > 0 && (
                              <Badge variant="warning">
                                {notMigratedTotal(importResult.notMigrated).toLocaleString('en-US')} not migrated (see
                                the console)
                              </Badge>
                            )}
                          </div>
                          ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">
                              <Database className="mr-1 h-3 w-3" aria-hidden />
                              {importResult.database.tables} tables
                            </Badge>
                            <Badge variant="secondary">
                              <Shield className="mr-1 h-3 w-3" aria-hidden />
                              {importResult.auth.users} users added
                              {importResult.auth.passwords ? ` · ${importResult.auth.passwords} passwords kept` : ''}
                            </Badge>
                            <Badge variant="secondary">
                              <HardDrive className="mr-1 h-3 w-3" aria-hidden />
                              {importResult.storage.objects} files
                            </Badge>
                          </div>
                          )}
                        </div>
                      )}
                    </MigrationConsoleLog>
                  </section>
                }
              />
            </form>
          </>
        )}

        {view === 'import-zip' && (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    reimportTarget ? handleOpenChange(false) : setView('db-type')
                  }
                  className="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                  aria-label={reimportTarget ? 'Close' : 'Back'}
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-2">
                  <HardDrive className="h-5 w-5 text-muted-foreground" />
                  <DialogTitle>{reimportTarget ? 'Re-import from ZIP' : 'Import from ZIP'}</DialogTitle>
                </div>
              </div>
              <DialogDescription>
                {reimportTarget
                  ? (
                    <>
                      Upload an exported ZIP to overwrite{' '}
                      <span className="font-medium text-foreground">{reimportTarget.projectName}</span>.
                    </>
                  )
                  : 'Upload an exported ZIP and choose whether to create a duplicate project or overwrite an existing one.'}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleImportExportZip} className="space-y-3 rounded-lg border p-3">
              <div className="space-y-1">
                <Label htmlFor="zip-file">Import Exported ZIP</Label>
                <Input
                  id="zip-file"
                  type="file"
                  accept=".zip,application/zip"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    if (file && !file.name.toLowerCase().endsWith('.zip')) {
                      toast.error('Choose a .zip file exported from basefyio.');
                      e.target.value = '';
                      setZipFile(null);
                      return;
                    }
                    setZipFile(file);
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  Select a ZIP downloaded from the project export page.
                </p>
              </div>

              {teamPicker}

              {!reimportTarget && (
              <div className="space-y-2">
                <p className="text-xs font-medium">Import target</p>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    className="h-4 w-4 accent-primary"
                    checked={zipImportMode === 'duplicate'}
                    onChange={() => setZipImportMode('duplicate')}
                  />
                  Create duplicate as a new project
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    className="h-4 w-4 accent-primary"
                    checked={zipImportMode === 'override'}
                    onChange={() => setZipImportMode('override')}
                  />
                  Override an existing project
                </label>
                {zipImportMode === 'override' && (
                  <FormSelect
                    value={zipExistingProjectId}
                    onChange={(e) => setZipExistingProjectId(e.target.value)}
                    className="h-9 w-full"
                    required
                    aria-label="Project to override"
>
                    {teamProjects.length === 0 ? (
                      <option value="">No projects found in this team</option>
                    ) : (
                      <option value="">Select the project to overwrite…</option>
                    )}
                    {teamProjects.length > 0 && (
                      teamProjects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))
                    )}
                  </FormSelect>
                )}
              </div>
              )}

              {zipImportMode === 'override' && zipOverrideTargetName && (
                <div className="space-y-2 rounded-md border border-destructive/40 p-3">
                  <p className="text-xs text-muted-foreground">
                    This replaces the data in{' '}
                    <span className="font-semibold text-foreground">{zipOverrideTargetName}</span>.
                    Type its name to confirm.
                  </p>
                  <Input
                    value={zipConfirmName}
                    onChange={(e) => setZipConfirmName(e.target.value)}
                    placeholder={zipOverrideTargetName}
                    aria-label="Type the project name to confirm"
                    autoComplete="off"
                  />
                </div>
              )}

              {!reimportTarget && zipImportMode === 'duplicate' && (
              <div className="space-y-2">
                <p className="text-xs font-medium">Project name confirmation</p>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    className="h-4 w-4 accent-primary"
                    checked={zipNameMode === 'existing'}
                    onChange={() => setZipNameMode('existing')}
                  />
                  Import with exported project name
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    className="h-4 w-4 accent-primary"
                    checked={zipNameMode === 'new'}
                    onChange={() => setZipNameMode('new')}
                  />
                  Import with a new project name
                </label>
                {zipNameMode === 'new' && (
                  <Input
                    value={zipNewName}
                    onChange={(e) => setZipNewName(e.target.value)}
                    placeholder="new-project-name"
                    minLength={2}
                    maxLength={64}
                    required
                  />
                )}
              </div>
              )}

              <Button
                type="submit"
                disabled={
                  !zipFile ||
                  zipImporting ||
                  (zipImportMode === 'override' && zipConfirmName.trim() !== zipOverrideTargetName)
                }
                className="w-full"
              >
                {zipImporting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Importing ZIP...
                  </>
                ) : (
                  reimportTarget ? 'Start re-import' : 'Import Export ZIP'
                )}
              </Button>
            </form>
          </>
        )}

      </DialogContent>
    </Dialog>
  );
}
