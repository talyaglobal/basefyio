'use client';

import { customerPlanLabel } from '@/lib/plan-label';
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { api, type EventStreamHandle } from '@/lib/api';
import { useImportProgress } from '@/lib/import-progress-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Separator } from '@/components/ui/separator';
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
  FileJson,
  Shield,
  HardDrive,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Minus,
  Table2,
  HelpCircle,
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
} from '@/lib/types';
import { billingPlansPath, useDashboard, useOrgNoun } from '@/app/dashboard/layout';
import { saveProjectSupabaseImportLog } from '@/lib/import-log-storage';
import { DatabaseAdvisor } from '@/components/database-advisor';
import { ImportReconciliationTable } from '@/components/import-reconciliation-table';
import { ProjectPlanSummary } from '@/components/project-plan-summary';
import { projectLimitReached, resolvePlanLimits, type PlanLimits } from '@/lib/plan-resources';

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

/** Sources that connect directly to another server; Supabase works today, these follow. */
const MIGRATION_SOURCES_SOON: { name: string; hint: string }[] = [
  { name: 'PostgreSQL', hint: 'Host, port and credentials of another PostgreSQL server' },
  { name: 'MongoDB', hint: 'Connection string of a MongoDB deployment' },
  { name: 'MySQL', hint: 'Host, port and credentials of a MySQL server' },
  { name: 'Firebase', hint: 'Service account of a Firebase project: Firestore and users' },
];

type DialogView = 'db-type' | 'advisor' | 'create' | 'migrate' | 'import' | 'import-zip' | 'importing' | 'result';

type ProjectDatabaseType = 'RELATIONAL' | 'NOSQL';

interface ImportStep {
  key: string;
  label: string;
  icon: React.ReactNode;
  status: 'pending' | 'active' | 'done' | 'error';
  detail?: string;
}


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
      <select
        id="project-team"
        value={targetTeamId}
        onChange={(e) => { setTargetTeamId(e.target.value); setZipExistingProjectId(''); setZipConfirmName(''); }}
        className="h-9 w-full rounded-md border bg-background px-2 text-sm"
      >
        {teams.map((t) => (
          <option key={t.id} value={t.id}>{t.name}</option>
        ))}
      </select>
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
  const [importName, setImportName] = useState('');
  const [importNameManual, setImportNameManual] = useState(false);
  const [validating, setValidating] = useState(false);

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
  const [importSteps, setImportSteps] = useState<ImportStep[]>([]);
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

  useEffect(() => {
    if (!open || !reimportTarget) return;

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

  // Sync import steps from the global context when modal is reopened (no local SSE)
  useEffect(() => {
    if (view !== 'importing' || !activeImport) return;
    if (eventSourceRef.current) return; // local SSE is active, skip

    if (activeImport.status === 'completed' && activeImport.result) {
      setImportResult(normalizeImportProgressData(activeImport.result));
      setImportProjectName(activeImport.projectName);
      if (activeImport.projectId) setImportProjectId(activeImport.projectId);
      setView('result');
      return;
    }

    if (activeImport.status !== 'running') return;

    const stepMap: Record<string, number> = { database: 1, auth: 2, storage: 3 };
    const currentStepIdx = stepMap[activeImport.step] ?? 0;

    setImportSteps([
      { key: 'connect', label: 'Connected to Supabase', icon: <Loader2 className="h-4 w-4" />, status: 'done' },
      { key: 'database', label: 'Importing Database', icon: <Database className="h-4 w-4" />, status: currentStepIdx > 1 ? 'done' : currentStepIdx === 1 ? 'active' : 'pending', detail: currentStepIdx === 1 ? activeImport.detail : undefined },
      { key: 'auth', label: 'Importing Auth Users', icon: <Shield className="h-4 w-4" />, status: currentStepIdx > 2 ? 'done' : currentStepIdx === 2 ? 'active' : 'pending', detail: currentStepIdx === 2 ? activeImport.detail : undefined },
      { key: 'storage', label: 'Importing Storage', icon: <HardDrive className="h-4 w-4" />, status: currentStepIdx === 3 ? 'active' : 'pending', detail: currentStepIdx === 3 ? activeImport.detail : undefined },
    ]);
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
    setValidating(false);
    setValidated(false);
    setTableCount(0);
    setImportSteps([]);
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
    setValidating(true);
    setValidated(false);
    try {
      const result = await api.projects.validateSupabase(
        supabaseUrl.replace(/\/+$/, ''),
        serviceRoleKey,
      );
      setValidated(true);
      setTableCount(result.tableCount);
      if (!importNameManual && result.projectName) {
        setImportName(result.projectName);
      }
      toast.success(`Connected! Found ${result.tableCount} tables.`);
    } catch (err: any) {
      toast.error(err.message || 'Connection failed');
      setValidated(false);
    } finally {
      setValidating(false);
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
      (!reimportTarget && importName.trim() !== '') ||
      zipFile !== null ||
      zipNewName.trim() !== ''
    );
  }

  async function handleOpenChange(isOpen: boolean) {
    if (!isOpen) {
      if (view === 'importing') {
        dismissedDuringImportRef.current = true;
        eventSourceRef.current?.close();
        eventSourceRef.current = null;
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
              const existing = (await api.projects.list(targetTeamId)).find((p) => p.name === name);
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

  function updateStepFromSSE(data: ImportJobProgressEvent) {
    updatePercentAndEta(data.percent || 0);
    if (data.strategy) setImportStrategy(data.strategy);

    setImportSteps((prev) => {
      const steps = [...prev];
      if (data.step === 'completed') {
        return steps.map((step) => ({
          ...step,
          status: 'done',
          detail: step.detail,
        }));
      }
      if (data.step === 'failed') {
        const activeIdx = steps.findIndex(
          (step) => step.status === 'active' || step.status === 'pending',
        );
        if (activeIdx >= 0) {
          steps[activeIdx] = {
            ...steps[activeIdx],
            status: 'error',
            detail: data.error || data.detail,
          };
        }
        return steps;
      }
      const stepMap: Record<string, number> = {
        database: 1,
        auth: 2,
        storage: 3,
      };

      const idx = stepMap[data.step];
      if (idx === undefined) return steps;

      // Mark previous steps as done
      for (let i = 0; i < idx; i++) {
        if (steps[i] && steps[i].status !== 'done') {
          steps[i] = { ...steps[i], status: 'done' };
        }
      }

      // Update current step
      if (steps[idx]) {
        steps[idx] = {
          ...steps[idx],
          status: 'active',
          detail: data.detail,
        };
      }

      // Mark connect step as done once any other step starts
      if (steps[0] && steps[0].status !== 'done') {
        steps[0] = { ...steps[0], status: 'done', label: 'Connected to Supabase' };
      }

      return steps;
    });
  }

  async function handleImport(e: React.FormEvent) {
    e.preventDefault();
    dismissedDuringImportRef.current = false;
    reimportJobRef.current = !!reimportTarget;
    setView('importing');

    const steps: ImportStep[] = [
      { key: 'connect', label: 'Connecting to Supabase', icon: <Loader2 className="h-4 w-4" />, status: 'active' },
      { key: 'database', label: 'Importing Database', icon: <Database className="h-4 w-4" />, status: 'pending' },
      { key: 'auth', label: 'Importing Auth Users', icon: <Shield className="h-4 w-4" />, status: 'pending' },
      { key: 'storage', label: 'Importing Storage', icon: <HardDrive className="h-4 w-4" />, status: 'pending' },
    ];
    setImportSteps(steps);
    importStartRef.current = Date.now();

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
      });

      setImportProjectName(result.project.name);
      setImportProjectId(result.project.id);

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
          if (state === 'waiting' || state === 'delayed') {
            setImportSteps((prev) => {
              const s = [...prev];
              if (s[0] && s[0].status === 'active') {
                s[0] = { ...s[0], detail: 'Queued, waiting for worker...' };
              }
              return s;
            });
          } else if (state === 'active') {
            setImportSteps((prev) => {
              const s = [...prev];
              if (s[0] && s[0].status === 'active') {
                s[0] = { ...s[0], detail: 'Worker picked up job...' };
              }
              return s;
            });
          }
        },
        onProgress: (data) => {
          updateStepFromSSE(data);
        },
        onCompleted: (data) => {
          const rawProgress = data?.progress ?? data?.result ?? data;
          const progress = normalizeImportProgressData(rawProgress);

          if (result.project.id) {
            try {
              saveProjectSupabaseImportLog(result.project.id, progress);
            } catch {}
          }

          setImportSteps((prev) => {
            const s = [...prev];
            s[0] = { ...s[0], status: 'done', label: 'Connected to Supabase' };
            s[1] = { ...s[1], status: 'done', detail: `${progress.database.tables} tables, ${progress.database.rows} rows` };
            s[2] = { ...s[2], status: 'done', detail: `${progress.auth.users} users` };
            s[3] = { ...s[3], status: 'done', detail: `${progress.storage.buckets} buckets, ${progress.storage.objects} objects` };
            return s;
          });
          updatePercentAndEta(100);
          setImportResult(progress);
          setView('result');
          const hasIssues =
            progress.warnings.length > 0 ||
            progress.database.failedTables.length > 0 ||
            progress.auth.skipped > 0;
          const listed = progress.warnings.length;
          if (hasIssues) {
            toast.warning(
              listed > 0
                ? `Import finished with ${listed} message${listed === 1 ? '' : 's'}. See the list in the dialog.`
                : 'Import finished with some issues. See the dialog for details.',
              { duration: 8000 },
            );
          } else {
            toast.success(
              reimportTarget
                ? `Re-import completed for "${result.project.name}"`
                : `Project "${result.project.name}" imported from Supabase`,
            );
          }
          onCreated();
        },
        onFailed: (error) => {
          stopEtaAnimation();
          setImportEta('');
          importPercentRef.current = 0;
          setImportSteps((prev) => {
            const s = [...prev];
            const activeIdx = s.findIndex((st) => st.status === 'active' || st.status === 'pending');
            if (activeIdx >= 0) {
              s[activeIdx] = { ...s[activeIdx], status: 'error', detail: error };
            }
            return s;
          });
          toast.error(`Import failed: ${error}`);
          setView('import');
        },
      });

      eventSourceRef.current = es;
    } catch (err: any) {
      stopEtaAnimation();
      setImportEta('');
      importPercentRef.current = 0;
      setImportSteps((prev) => {
        const s = [...prev];
        s[0] = { ...s[0], status: 'error', detail: err.message };
        return s;
      });
      toast.error(`Import failed: ${err.message}`);
      setView('import');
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

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        // The import result carries a six-column reconciliation table; the other steps are forms.
        className={
          view === 'result'
            ? 'sm:max-w-2xl'
            : view === 'create'
              ? 'max-h-[90dvh] overflow-y-auto sm:max-w-2xl'
              : 'sm:max-w-md'
        }
        hideClose={view === 'importing'}
        onInteractOutside={(e) => {
          if (view === 'importing') e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (view === 'importing') e.preventDefault();
        }}
      >
        {view === 'db-type' && (
          <>
            <DialogHeader>
              <DialogTitle>Create a new project</DialogTitle>
              <DialogDescription>
                Step 1 of 2 — Choose how your project stores data. This
                determines which database is provisioned for it.
              </DialogDescription>
            </DialogHeader>

            {atProjectLimit && planLimits && (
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
            )}

            <div className="space-y-3" role="radiogroup" aria-label="Database type">
              <button
                type="button"
                role="radio"
                aria-checked={databaseType === 'RELATIONAL'}
                onClick={() => { setDatabaseType('RELATIONAL'); setAdvisorTemplate(null); }}
                className={`w-full rounded-lg border-2 p-3.5 text-left transition-colors ${
                  databaseType === 'RELATIONAL'
                    ? 'border-primary bg-selected'
                    : 'border-border hover:border-primary/40 hover:bg-muted/50'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-info-subtle text-info-text">
                    <Table2 className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">Relational</span>
                      <Badge variant="secondary" className="text-xs">
                        PostgreSQL
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Structured tables with SQL, joins, constraints, and
                      row-level security. Best for transactional apps with a
                      well-defined schema.
                    </p>
                    <div className="mt-2 overflow-hidden rounded-md border bg-background/60 text-xs">
                      <div className="grid grid-cols-3 border-b bg-muted/60 font-mono font-medium text-muted-foreground">
                        <span className="px-2 py-1">id</span>
                        <span className="px-2 py-1">name</span>
                        <span className="px-2 py-1">email</span>
                      </div>
                      <div className="grid grid-cols-3 font-mono">
                        <span className="px-2 py-1">1</span>
                        <span className="px-2 py-1">Ada</span>
                        <span className="truncate px-2 py-1">ada@x.com</span>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Example — a <span className="font-medium">row</span> in a{' '}
                      <code className="font-mono">users</code> table
                    </p>
                  </div>
                </div>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={databaseType === 'NOSQL'}
                onClick={() => { setDatabaseType('NOSQL'); setAdvisorTemplate(null); }}
                className={`w-full rounded-lg border-2 p-3.5 text-left transition-colors ${
                  databaseType === 'NOSQL'
                    ? 'border-primary bg-selected'
                    : 'border-border hover:border-primary/40 hover:bg-muted/50'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-info-subtle text-info-text">
                    <FileJson className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">NoSQL</span>
                      <Badge variant="secondary" className="text-xs">
                        Document store
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Schema-flexible collections of JSON documents. Best for
                      evolving data models and document-centric apps.
                    </p>
                    <pre className="mt-2 overflow-x-auto rounded-md border bg-background/60 px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground">{`{
  "id": "usr_1",
  "name": "Ada",
  "tags": ["admin", "beta"]
}`}</pre>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Example — a <span className="font-medium">document</span> in a{' '}
                      <code className="font-mono">users</code> collection
                    </p>
                  </div>
                </div>
              </button>
            </div>

            {/* Guided advisor for developers unsure which model to pick */}
            <button
              type="button"
              onClick={() => setView('advisor')}
              className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-sm border border-input bg-background px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-hover"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              Not sure which to pick? Answer a few questions — basefyio will recommend
            </button>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!databaseType}
                onClick={() => setView('create')}
              >
                Continue
              </Button>
            </DialogFooter>

            <div className="relative my-2">
              <Separator />
              <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-background px-2 text-xs text-muted-foreground">
                or
              </span>
            </div>

            <button
              type="button"
              onClick={() => setView('migrate')}
              className="w-full flex items-center justify-center gap-2.5 rounded-lg border-2 border-dashed border-success-border bg-success-subtle px-4 py-3 text-sm font-medium text-success-text transition-colors hover:border-success-border hover:bg-success-subtle"
            >
              <Database className="h-5 w-5" />
              Migration from other databases
            </button>
            <button
              type="button"
              onClick={() => setView('import-zip')}
              className="mt-2 w-full flex items-center justify-center gap-2.5 rounded-lg border-2 border-dashed border-info-border bg-info-subtle px-4 py-3 text-sm font-medium text-info-text transition-colors hover:border-border-strong hover:bg-hover"
            >
              <HardDrive className="h-5 w-5" />
              Import from ZIP
            </button>
          </>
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

        {view === 'migrate' && (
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
                <DialogTitle>Migration from other databases</DialogTitle>
              </div>
              <DialogDescription>
                Connect directly to the server your data lives on. basefyio copies the schema and the data into a new
                project and leaves the source untouched. Choose where you are migrating from.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setView('import')}
                className="flex w-full items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left transition-colors hover:border-border-strong hover:bg-hover"
              >
                <SupabaseLogo className="h-6 w-6 shrink-0" />
                <span className="flex-1">
                  <span className="block text-sm font-medium">Supabase</span>
                  <span className="block text-xs text-muted-foreground">Project URL and service key: tables, users and storage</span>
                </span>
              </button>
              {MIGRATION_SOURCES_SOON.map((src) => (
                <div
                  key={src.name}
                  aria-disabled="true"
                  className="flex w-full items-center gap-3 rounded-lg border border-dashed border-border px-4 py-3 opacity-60"
                >
                  <Database className="h-6 w-6 shrink-0 text-muted-foreground" />
                  <span className="flex-1">
                    <span className="block text-sm font-medium">{src.name}</span>
                    <span className="block text-xs text-muted-foreground">{src.hint}</span>
                  </span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Coming soon</span>
                </div>
              ))}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setView('db-type')}>
                Back
              </Button>
            </DialogFooter>
          </>
        )}

        {view === 'import' && (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    reimportTarget ? handleOpenChange(false) : setView('migrate')
                  }
                  className="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                  aria-label={reimportTarget ? 'Close' : 'Back'}
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-2">
                  <SupabaseLogo className="h-5 w-5" />
                  <DialogTitle>
                    {reimportMode === 'sync'
                      ? 'Sync changes from Supabase'
                      : reimportTarget
                        ? 'Re-import from Supabase'
                        : 'Import from Supabase'}
                  </DialogTitle>
                </div>
              </div>
              <DialogDescription>
                {reimportMode === 'sync' && reimportTarget ? (
                  <>
                    Fetch what your Supabase project has gained since the last
                    import into{' '}
                    <span className="font-medium text-foreground">
                      {reimportTarget.projectName}
                    </span>
                    . Rows, files and users already here are left untouched, so
                    this takes minutes rather than hours. The database password
                    is required — rows are matched by primary key.
                  </>
                ) : reimportTarget ? (
                  <>
                    Pull data again from your Supabase project into{' '}
                    <span className="font-medium text-foreground">
                      {reimportTarget.projectName}
                    </span>
                    . Existing imported tables in basefyio are replaced when
                    names match; auth and storage are synced again.
                  </>
                ) : (
                  <>
                    Clone a Supabase project including database, auth users, and
                    storage files.
                  </>
                )}
              </DialogDescription>
            </DialogHeader>

            {reimportTarget && (
              <div className="rounded-lg border border-success-border bg-success-subtle/80 px-3 py-2.5 text-xs text-success-text">
                <p className="font-semibold text-success-text">
                  {reimportMode === 'sync'
                    ? 'What a sync does'
                    : 'Fewer errors and warnings'}
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-success-text">
                  {reimportMode === 'sync' ? (
                    <>
                      <li>
                        Nothing here is dropped or rebuilt. Each table&apos;s row counts are
                        compared, and only rows the source has that this project does not
                        are copied across.
                      </li>
                      <li>
                        The <strong>Database password</strong> (Settings → Database) is
                        required: rows are matched by primary key over a direct Postgres
                        connection.
                      </li>
                      <li>
                        Rows are matched by <strong>primary key</strong>. A table without
                        one is reported rather than guessed at; tick{' '}
                        <strong>Add missing primary keys</strong> below to key it from the
                        source first.
                      </li>
                      <li>
                        Safe to run as often as you like: an insert that would duplicate an
                        existing row is ignored.
                      </li>
                    </>
                  ) : (
                    <>
                      <li>
                        Use the <strong>service_role</strong> key (Supabase → Settings → API),
                        not the anon key, so the importer can read all tables.
                      </li>
                      <li>
                        If some tables still show 0 rows or permission errors, add the{' '}
                        <strong>Database password</strong> (Settings → Database) so basefyio
                        can copy data over a direct Postgres connection. It also carries your
                        users&apos; passwords over, so they keep signing in as before.
                      </li>
                      <li>
                        Match the <strong>Supabase project URL</strong> to the same source you
                        used before if you want a true refresh; a different project will
                        replace data with that project&apos;s schema and rows.
                      </li>
                      <li>
                        Large projects take several minutes; keep this window open or use the
                        progress toast if you minimize.
                      </li>
                    </>
                  )}
                </ul>
              </div>
            )}

            <form onSubmit={handleImport} className="space-y-4">
              {teamPicker}
              <div className="space-y-2">
                <Label htmlFor="supabase-url">Supabase Project URL</Label>
                <Input
                  id="supabase-url"
                  value={supabaseUrl}
                  onChange={(e) => {
                    setSupabaseUrl(e.target.value);
                    setValidated(false);
                    setImportNameManual(false);
                  }}
                  placeholder="https://xyzproject.supabase.co"
                  required
                  type="url"
                  aria-invalid={urlInvalid}
                  aria-describedby={urlInvalid ? 'supabase-url-error' : undefined}
                />
                {urlInvalid && (
                  <p id="supabase-url-error" className="text-xs text-danger-text">
                    Enter the full project URL, for example https://xyzproject.supabase.co
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="service-key">Service Role Key</Label>
                <PasswordInput
                  id="service-key"
                  value={serviceRoleKey}
                  onChange={(e) => {
                    setServiceRoleKey(e.target.value);
                    setValidated(false);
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
                />
                {keyInfo && (
                  <p
                    className={`text-xs ${
                      keyInfo.ok
                        ? 'text-success-text'
                        : 'text-danger-text'
                    }`}
                  >
                    Detected: <strong>{keyInfo.role}</strong> key
                    {keyInfo.ref ? ` · project ${keyInfo.ref}` : ''}
                    {keyInfo.ref && urlRef && keyInfo.ref !== urlRef
                      ? ' — this key belongs to a different project than the URL above'
                      : ''}
                    {!keyInfo.ok
                      ? ' — a public key cannot read tables protected by row-level security'
                      : ''}
                  </p>
                )}
                <div className="flex items-center justify-between">
                  <p className="text-xs text-muted-foreground">
                    Found in Supabase Dashboard &rarr; Settings &rarr; API &rarr; service_role key
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!!validateHint || validating}
                    title={validateHint || undefined}
                    onClick={handleValidateSupabase}
                    className="h-7 text-xs shrink-0"
                  >
                    {validating ? (
                      <><Loader2 className="h-3 w-3 mr-1 animate-spin" />Checking...</>
                    ) : validated ? (
                      <><CheckCircle2 className="h-3 w-3 mr-1 text-success-text" />Connected</>
                    ) : (
                      'Validate'
                    )}
                  </Button>
                </div>
                {validateHint && !validating && (
                  <p className="text-xs text-muted-foreground">{validateHint}</p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="db-password">
                  Database password {reimportMode === 'sync' ? '(required)' : '(optional)'}
                </Label>
                <PasswordInput
                  id="db-password"
                  value={databasePassword}
                  onChange={(e) => setDatabasePassword(e.target.value)}
                  placeholder="Recommended: carries passwords and protected rows"
                  name="supabase-db-password"
                  autoComplete="new-password"
                  spellCheck={false}
                  data-1p-ignore
                  data-lpignore="true"
                />
                <p className="text-xs text-muted-foreground">
                  Supabase &rarr; Settings &rarr; Database. With it, your users keep signing in with the passwords they
                  already have, and tables behind row-level security are copied in full over a direct Postgres
                  connection. Without it, users and data still come across, but users need a password reset before
                  they can sign in.
                </p>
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
                    <span className="font-medium text-foreground">
                      Add missing primary keys before comparing
                    </span>
                    <span className="mt-0.5 block text-muted-foreground">
                      Tables imported without a key get the source&apos;s key first, where the
                      rows here are unique on it. Each repaired table is locked briefly while its
                      index builds.
                    </span>
                  </span>
                </label>
              )}

              {validated && (
                <div className="rounded-lg bg-success-subtle border border-success-border p-3">
                  <div className="flex items-center gap-2 text-xs text-success-text">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>Connection successful. Found <strong>{tableCount}</strong> tables.</span>
                  </div>
                </div>
              )}

              {!reimportTarget && (
                <div className="space-y-2">
                  <Label htmlFor="import-name">Project Name</Label>
                  <Input
                    id="import-name"
                    value={importName}
                    onChange={(e) => {
                      setImportName(e.target.value);
                      setImportNameManual(true);
                    }}
                    placeholder={validated ? 'Auto-filled from Supabase' : 'my-supabase-project'}
                    required
                    minLength={2}
                    maxLength={64}
                  />
                </div>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    reimportTarget ? handleOpenChange(false) : setView('migrate')
                  }
                >
                  {reimportTarget ? 'Cancel' : 'Back'}
                </Button>
                <Button
                  type="submit"
                  disabled={
                    !supabaseUrl.trim() ||
                    urlInvalid ||
                    !serviceRoleKey.trim() ||
                    !(reimportTarget?.projectName ?? importName).trim()
                  }
                  className="bg-success hover:bg-success/90 text-success-foreground"
                >
                  <SupabaseLogo className="h-4 w-4 mr-2 brightness-[10]" />
                  {reimportMode === 'sync'
                    ? 'Start sync'
                    : reimportTarget
                      ? 'Start re-import'
                      : 'Start Import'}
                </Button>
              </DialogFooter>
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
                  <select
                    value={zipExistingProjectId}
                    onChange={(e) => setZipExistingProjectId(e.target.value)}
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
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
                  </select>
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

        {view === 'importing' && (
          <>
            <DialogHeader className="pr-16">
              <div className="flex items-center gap-2">
                <SupabaseLogo className="h-5 w-5" />
                <DialogTitle>
                  {reimportTarget
                    ? 'Re-importing from Supabase'
                    : 'Importing from Supabase'}
                </DialogTitle>
              </div>
              <DialogDescription>
                {reimportTarget
                  ? 'Updating your existing basefyio project from Supabase. You can minimize this and continue working.'
                  : 'Please wait while your project is being imported. You can minimize this and continue working.'}
              </DialogDescription>
            </DialogHeader>
            <Button aria-label="Close"
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => handleOpenChange(false)}
              className="absolute top-3 right-4 h-7 w-7 p-0 flex items-center justify-center text-muted-foreground hover:text-foreground"
            >
              <Minus className="h-3.5 w-3.5" />
            </Button>

            <div className="space-y-3 py-4">
              {importSteps.map((step) => (
                <div key={step.key} className="flex items-start gap-3">
                  <div className="mt-0.5">
                    {step.status === 'active' && (
                      <Loader2 className="h-5 w-5 text-muted-foreground animate-spin" />
                    )}
                    {step.status === 'done' && (
                      <CheckCircle2 className="h-5 w-5 text-success-text" />
                    )}
                    {step.status === 'error' && (
                      <AlertTriangle className="h-5 w-5 text-danger-text" />
                    )}
                    {step.status === 'pending' && (
                      <div className="h-5 w-5 rounded-full border-2 border-muted" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm font-medium ${
                      step.status === 'active' ? 'text-foreground' :
                      step.status === 'done' ? 'text-success-text' :
                      step.status === 'error' ? 'text-danger-text' :
                      'text-muted-foreground'
                    }`}>
                      {step.label}
                    </p>
                    {step.detail && (
                      <p className="text-xs text-muted-foreground mt-0.5">{step.detail}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Progress bar */}
            <div className="w-full bg-muted rounded-full h-2 overflow-hidden">
              <div
                className="h-full bg-success rounded-full transition-[width] duration-[800ms] ease-out"
                style={{ width: `${importPercent}%` }}
              />
            </div>

              <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 rounded-full bg-info-subtle px-3 py-2 text-xs text-info-text min-w-0 flex-1 mr-2">
                <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                <span className="font-medium tabular-nums truncate transition-opacity duration-500 ease-out">
                  {importEta || importSteps.find((s) => s.status === 'active')?.detail || 'This may take a few minutes'}
                </span>
                {importStrategy && (
                  <span
                    key={importStrategy}
                    className="ml-auto shrink-0 rounded bg-info-subtle px-1.5 py-0.5 text-xs font-semibold text-info-text animate-in fade-in slide-in-from-right-1 duration-500"
                  >
                    {importStrategy}
                  </span>
                )}
              </div>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={cancelling}
                onClick={async () => {
                  if (
                    !(await confirmDialog({
                      title: reimportJobRef.current ? 'Cancel re-import' : 'Cancel import',
                      description: reimportJobRef.current
                        ? 'Cancel re-import? Your basefyio project will remain; partially imported data may be incomplete.'
                        : 'Cancel import? The project and all imported data will be deleted.',
                      confirmText: 'Yes, cancel',
                      cancelText: 'Keep importing',
                      destructive: true,
                    }))
                  )
                    return;
                  setCancelling(true);
                  try {
                    eventSourceRef.current?.close();
                    eventSourceRef.current = null;
                    await cancelImport();
                    toast.success('Import cancelled');
                    resetState();
                    onOpenChange(false);
                  } catch {
                    toast.error('Failed to cancel import');
                  } finally {
                    setCancelling(false);
                  }
                }}
                className="h-8 text-xs"
              >
                {cancelling ? 'Cancelling...' : 'Cancel Import'}
              </Button>
            </div>
          </>
        )}

        {view === 'result' && importResult && (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                {importResultHasIssues ? (
                  <AlertTriangle className="h-5 w-5 text-warning-text" />
                ) : (
                  <CheckCircle2 className="h-5 w-5 text-success-text" />
                )}
                <DialogTitle>
                  {importResultHasIssues
                    ? 'Import finished with issues'
                    : 'Import Complete'}
                </DialogTitle>
              </div>
              <DialogDescription>
                {importResultHasIssues ? (
                  <>
                    Project &ldquo;{importProjectName}&rdquo; was imported, but some
                    steps reported errors or warnings. Review the list below.
                  </>
                ) : (
                  <>
                    Project &ldquo;{importProjectName}&rdquo; has been imported
                    successfully.
                  </>
                )}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-2">
              {importSteps.map((step) => (
                <div key={step.key} className="flex items-start gap-3">
                  <CheckCircle2 className="h-5 w-5 text-success-text mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium">{step.label}</p>
                    {step.detail && (
                      <p className="text-xs text-muted-foreground mt-0.5">{step.detail}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {(() => {
              const w = importResult.warnings;
              const failed = importResult.database.failedTables;
              const skippedAuth = importResult.auth.skipped;
              const showPanel =
                w.length > 0 || failed.length > 0 || skippedAuth > 0;
              if (!showPanel) return null;
              const heading =
                w.length > 0
                  ? `Errors & warnings (${w.length})`
                  : 'Import issues (summary only)';
              return (
                <div className="rounded-lg border border-warning-border bg-warning-subtle p-3">
                  <p className="mb-2 text-xs font-medium text-warning-text">
                    {heading}
                  </p>
                  {w.length === 0 && skippedAuth > 0 && (
                    <p className="mb-2 text-xs text-warning-text">
                      Auth: {skippedAuth} user(s) were not imported.
                    </p>
                  )}
                  {w.length === 0 && failed.length > 0 && (
                    <p className="mb-2 text-xs text-warning-text">
                      Database: {failed.length} table(s) could not be imported:{' '}
                      {failed.join(', ')}
                    </p>
                  )}
                  {w.length > 0 && (
                    <ul
                      className="max-h-48 space-y-1.5 overflow-y-auto pr-1 text-xs text-warning-text"
                      aria-label="Import issues"
                    >
                      {w.map((line, i) => (
                        <li
                          key={i}
                          className="flex gap-2 border-b border-warning-border pb-1.5 last:border-0"
                        >
                          <span className="shrink-0 font-mono text-xs text-warning-text">
                            {i + 1}.
                          </span>
                          <span className="min-w-0 break-words">{line}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })()}

            {importResult.tables && importResult.tables.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">
                  Row counts against the source
                </p>
                <ImportReconciliationTable tables={importResult.tables} compact />
              </div>
            )}

            <div className="flex items-center justify-center gap-2 flex-wrap">
              <Badge variant="secondary">
                <Database className="h-3 w-3 mr-1" />
                {importResult.database.tables} tables
              </Badge>
              <Badge variant="secondary">
                <Shield className="h-3 w-3 mr-1" />
                {importResult.auth.users} users added
                {importResult.auth.passwords ? ` · ${importResult.auth.passwords} passwords kept` : ''}
              </Badge>
              <Badge variant="secondary">
                <HardDrive className="h-3 w-3 mr-1" />
                {importResult.storage.objects} files
              </Badge>
            </div>

            <DialogFooter>
              <Button onClick={handleResultDone} className="w-full">
                Open project
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
