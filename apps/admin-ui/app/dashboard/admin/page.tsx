'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Copy,
  Download,
  Github,
  KeyRound,
  Loader2,
  Mail,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { countryName } from '@/lib/country-names';
import { formatChartDate, utcTimeWithLocal } from '@/lib/chart-dates';
import { StatCard } from '@/components/console/ui';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useDashboard } from '@/lib/dashboard-context';
import { api } from '@/lib/api';
import { auditFilterKey } from '@/lib/audit-log-filters';
import { getDisplayName } from '@/lib/display-name';
import { useTranslations } from 'next-intl';
import { SELECTABLE_ORGANIZATION_KINDS } from '@/components/organization-kind';
import { OrganizationKindBadge } from '@/components/organization-kind-badge';
import { Switch } from '@/components/ui/switch';
import type { FeatureFlags, FeatureFlagManagement } from '@/lib/types';
import type {
  AuditLogEntry,
  GscSearchPerformance,
  ManagementAnalyticsTrafficSummary,
  ManagementDistributionStats,
  ManagementPlan,
  ManagementSearchConsoleSummary,
  ManagementTeam,
  ManagementUser,
  ManagementUserPackage,
  ProjectDeletionReasonEntry,
  RolePermissionMatrix,
} from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton, TableSkeleton } from '@/components/ui/skeleton';
import { signInStateNotice } from '@/lib/management-users';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { CopyableId } from '@/components/ui/copyable-id';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { RootAlertsPanel } from '@/components/root-alerts-on-demand';
import { QuickbooksTab } from '@/components/quickbooks-tab';
import { LaunchPricingCard } from '@/components/launch-pricing-card';
import { tabFromSearch, type AdminTab } from '@/lib/admin-tabs';
import { formatDate, formatDateTime, humanizeCode } from '@/lib/format';
import { FormSelect } from '@/components/ui/form-select';

const ROLE_OPTIONS = ['USER', 'ADMIN', 'ROOT'] as const;
const BYTE_UNITS = ['MB', 'GB'] as const;
type ByteUnit = (typeof BYTE_UNITS)[number];

// "INDEXING_ALLOWED" -> "Indexing allowed"
function humanizeIssue(v: string): string {
  if (!/^[A-Z0-9_]+$/.test(v)) return v;
  const t = v.toLowerCase().replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
    </svg>
  );
}

type PlanDraft = {
  id: string;
  name: string;
  displayName: string;
  priceMonthlyDollars: string;
  maxProjects: string;
  maxStorageValue: string;
  maxStorageUnit: ByteUnit;
  maxDbValue: string;
  maxDbUnit: ByteUnit;
  maxTeamMembers: string;
  maxApiRequests: string;
  maxBandwidthValue: string;
  maxBandwidthUnit: ByteUnit;
  isPublic: boolean;
};

function toBigIntString(value: string, unit: ByteUnit): string | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  const multiplier = unit === 'GB' ? 1024 ** 3 : 1024 ** 2;
  return String(Math.round(n * multiplier));
}

function fromBytes(value: string | number | null): { amount: string; unit: ByteUnit } {
  if (value === null || value === undefined || value === '') return { amount: '', unit: 'GB' };
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return { amount: '', unit: 'GB' };
  const gb = 1024 ** 3;
  const mb = 1024 ** 2;
  if (n >= gb) return { amount: String(Math.round((n / gb) * 100) / 100), unit: 'GB' };
  return { amount: String(Math.round((n / mb) * 100) / 100), unit: 'MB' };
}

function planToDraft(p: ManagementPlan): PlanDraft {
  const storage = fromBytes(p.maxStorageBytes);
  const db = fromBytes(p.maxDbSizeBytes);
  const bandwidth = fromBytes(p.maxBandwidthBytes);
  return {
    id: p.id,
    name: p.name,
    displayName: p.displayName,
    priceMonthlyDollars: String((p.priceMonthly || 0) / 100),
    maxProjects: p.maxProjects === null ? '' : String(p.maxProjects),
    maxStorageValue: storage.amount,
    maxStorageUnit: storage.unit,
    maxDbValue: db.amount,
    maxDbUnit: db.unit,
    maxTeamMembers: p.maxTeamMembers === null ? '' : String(p.maxTeamMembers),
    maxApiRequests: p.maxApiRequests === null ? '' : String(p.maxApiRequests),
    maxBandwidthValue: bandwidth.amount,
    maxBandwidthUnit: bandwidth.unit,
    isPublic: p.isPublic,
  };
}

/** True when the draft differs from the plan as loaded; unedited rows are neither highlighted nor sent. */
function isPlanDraftDirty(p: ManagementPlan, draft: PlanDraft | undefined): boolean {
  if (!draft) return false;
  const base = planToDraft(p);
  return (Object.keys(base) as (keyof PlanDraft)[]).some((k) => base[k] !== draft[k]);
}

// The old ?tab=infraCosts link now lives at /console/costs; the page redirects there.
const LEGACY_COSTS_TAB = 'infraCosts';

// Granting these hands a role control over customer accounts, plans or billing, so it is confirmed.
const SENSITIVE_PERMISSIONS = new Set<string>(['canManageUsers', 'canManagePlans', 'canManageUserPackages']);

const ROLE_PERMISSION_COLUMNS = [
  ['canAccessManagement', 'Admin Access'],
  ['canManageUsers', 'Manage Users'],
  ['canManageTeams', 'Manage Organizations'],
  ['canManagePlans', 'Manage Plans'],
  ['canManageUserPackages', 'Manage User Packages'],
  ['canModerateFeedback', 'Moderate Feedback'],
  ['canViewAuditLogs', 'View Audit Logs'],
  ['canViewRootAlerts', 'View Root Alerts'],
] as const;

export default function ManagementPage() {
  const tKind = useTranslations('organizations.kind');
  const router = useRouter();
  const { profile } = useDashboard();
  const plansHydratedRef = useRef(false);
  const [users, setUsers] = useState<ManagementUser[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  /** Rows of the current page whose sign-in state Keycloak did not return in time (#383). */
  const [usersSignInUnavailable, setUsersSignInUnavailable] = useState(0);
  /** Only the latest users request may write the table (fast paging or typing). */
  const usersRequestRef = useRef(0);
  const [usersLoadFailed, setUsersLoadFailed] = useState(false);
  const [usersSearchInput, setUsersSearchInput] = useState('');
  const [exportingUsers, setExportingUsers] = useState(false);
  async function exportAuthUsers() {
    setExportingUsers(true);
    try {
      const { blob, filename, errors } = await api.console.authUsersCsv();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
      if (errors > 0) toast.warning(`${errors} project(s) could not be read and are missing from the file`);
    } catch (err: any) {
      toast.error(err?.message || 'Export failed');
    } finally {
      setExportingUsers(false);
    }
  }
  const [usersSearchQ, setUsersSearchQ] = useState('');
  const [teams, setTeams] = useState<ManagementTeam[]>([]);
  const [teamKindFilter, setTeamKindFilter] = useState<string>('all');
  const [teamSearch, setTeamSearch] = useState('');
  const [teamSort, setTeamSort] = useState<'newest' | 'name' | 'projects' | 'members'>('newest');
  const [featureFlags, setFeatureFlags] = useState<FeatureFlags | null>(null);
  const [savingFlag, setSavingFlag] = useState(false);
  const [flagUsers, setFlagUsers] = useState<FeatureFlagManagement['users'] | null>(null);
  const [plans, setPlans] = useState<ManagementPlan[]>([]);
  const [userPackages, setUserPackages] = useState<ManagementUserPackage[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditPage, setAuditPage] = useState(1);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditTotalPages, setAuditTotalPages] = useState(1);
  const [auditLoading, setAuditLoading] = useState(false);
  // A failed load says so and offers a retry, instead of "Loading…" forever (#304).
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditTotalExact, setAuditTotalExact] = useState(true);
  /** Days a text search was limited to because it had no start date (#6); null when the range was the user's own. */
  const [auditWindowDays, setAuditWindowDays] = useState<number | null>(null);
  const auditRequestRef = useRef(0);
  // Page 1 fixes a cut-off time; later pages reuse it so new log rows do not shift them.
  const auditAsOfRef = useRef<string | undefined>(undefined);
  const AUDIT_PAGE_SIZE = 50;
  const [projectDeletionReasons, setProjectDeletionReasons] = useState<ProjectDeletionReasonEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [tabLoading, setTabLoading] = useState(false);
  const [savingRoleUserId, setSavingRoleUserId] = useState<string | null>(null);
  const [savingActiveUserId, setSavingActiveUserId] = useState<string | null>(null);
  const [unlockingUserId, setUnlockingUserId] = useState<string | null>(null);
  const [deletingTeamId, setDeletingTeamId] = useState<string | null>(null);
  const [internalTeamId, setInternalTeamId] = useState<string | null>(null);
  const [savingPackageUserId, setSavingPackageUserId] = useState<string | null>(null);
  const [savingPlanName, setSavingPlanName] = useState<string | null>(null);
  const [rolePermissions, setRolePermissions] = useState<RolePermissionMatrix[]>([]);
  const [savingRoleMatrixRole, setSavingRoleMatrixRole] = useState<
    'USER' | 'ADMIN' | 'ROOT' | null
  >(null);
  const [planDrafts, setPlanDrafts] = useState<Record<string, PlanDraft>>({});
  const [savingAllPlans, setSavingAllPlans] = useState(false);
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [newPlan, setNewPlan] = useState({
    name: '',
    displayName: '',
    priceMonthlyDollars: '0',
  });
  const [passwordDialogUser, setPasswordDialogUser] = useState<ManagementUser | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditDateFrom, setAuditDateFrom] = useState('');
  const [auditDateTo, setAuditDateTo] = useState('');
  const [auditSeverityFilter, setAuditSeverityFilter] = useState<'ALL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('ALL');
  const [auditResultFilter, setAuditResultFilter] = useState<'ALL' | 'SUCCESS' | 'FAILED'>('ALL');
  const [auditActionPreview, setAuditActionPreview] = useState<{
    log: AuditLogEntry;
  } | null>(null);
  const [managementPermissions, setManagementPermissions] = useState<RolePermissionMatrix | null>(
    null,
  );
  const [gscData, setGscData] = useState<ManagementSearchConsoleSummary | null>(null);
  const [gaData, setGaData] = useState<ManagementAnalyticsTrafficSummary | null>(null);
  const [distData, setDistData] = useState<ManagementDistributionStats | null>(null);
  const [stripeData, setStripeData] = useState<any>(null);
  const [emailReportsConfig, setEmailReportsConfig] = useState<any>(null);
  // The tab lives in ?tab= so a reload, a back button or a shared link lands on the same tab.
  const [activeTab, setActiveTab] = useState<AdminTab>(() =>
    typeof window === 'undefined' ? 'users' : tabFromSearch(window.location.search),
  );
  const [loadedTabs, setLoadedTabs] = useState<Set<string>>(new Set());
  const [tabLoadError, setTabLoadError] = useState<string | null>(null);
  // Result of the last permission-matrix tick, shown beside the role for a few seconds.
  const [roleMatrixStatus, setRoleMatrixStatus] = useState<{ role: string; ok: boolean; message: string } | null>(null);
  const roleMatrixTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const redirectToCosts = useMemo(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === LEGACY_COSTS_TAB,
    [],
  );
  const [usersPage, setUsersPage] = useState(1);

  const isRoot = profile?.role === 'ROOT';
  const canAccessManagement = isRoot || !!managementPermissions?.canAccessManagement;
  const USERS_PAGE_SIZE = 20;

  const auditRangeInvalid = !!auditDateFrom && !!auditDateTo && auditDateFrom > auditDateTo;
  // Rows, total and page count are shown only for the filters they were read with: while a
  // filtered request is pending or after it failed, the previous rows must not pass for it.
  const auditCurrentKey = auditFilterKey({
    search: auditSearch,
    severity: auditSeverityFilter,
    success: auditResultFilter,
    dateFrom: auditDateFrom,
    dateTo: auditDateTo,
  });
  const [auditShownKey, setAuditShownKey] = useState<string | null>(null);
  const auditRowsCurrent = auditShownKey === auditCurrentKey && !auditError;
  const visibleAuditLogs = auditRowsCurrent ? auditLogs : [];

  const fetchAuditLogs = useCallback(async (pg: number) => {
    if (auditRangeInvalid) {
      setAuditLogs([]);
      setAuditTotal(0);
      setAuditTotalPages(1);
      setAuditPage(1);
      setAuditShownKey(null);
      return;
    }
    setAuditLoading(true);
    setAuditError(null);
    const requestId = ++auditRequestRef.current;
    const requestKey = auditFilterKey({
      search: auditSearch,
      severity: auditSeverityFilter,
      success: auditResultFilter,
      dateFrom: auditDateFrom,
      dateTo: auditDateTo,
    });
    try {
      const result = await api.observability.listAuditLogs({
        asOf: pg === 1 ? undefined : auditAsOfRef.current,
        page: pg,
        limit: AUDIT_PAGE_SIZE,
        search: auditSearch.trim() || undefined,
        severity: auditSeverityFilter,
        success: auditResultFilter,
        dateFrom: auditDateFrom || undefined,
        dateTo: auditDateTo || undefined,
      });
      if (requestId !== auditRequestRef.current) return; // a newer request owns the table
      setAuditLogs(result.data);
      setAuditTotal(result.total);
      setAuditTotalExact(result.totalExact !== false);
      setAuditWindowDays(result.defaultWindow?.days ?? null);
      setAuditTotalPages(result.totalPages);
      setAuditPage(result.page);
      setAuditShownKey(requestKey);
      auditAsOfRef.current = result.asOf;
    } catch (err: any) {
      if (requestId !== auditRequestRef.current) return;
      setAuditLogs([]);
      setAuditShownKey(null);
      setAuditError(err?.message || 'The audit log service could not be reached.');
    } finally {
      if (requestId === auditRequestRef.current) setAuditLoading(false);
    }
  }, [auditSearch, auditSeverityFilter, auditResultFilter, auditDateFrom, auditDateTo, auditRangeInvalid]);

  // Re-fetch when filters change (debounced for search)
  const auditSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (activeTab !== 'audit') return;
    if (auditSearchTimerRef.current) clearTimeout(auditSearchTimerRef.current);
    auditSearchTimerRef.current = setTimeout(() => {
      void fetchAuditLogs(1);
    }, auditSearch ? 400 : 0);
    return () => { if (auditSearchTimerRef.current) clearTimeout(auditSearchTimerRef.current); };
  }, [activeTab, fetchAuditLogs, auditSearch]);

  const usersTotalPages = Math.max(1, Math.ceil(usersTotal / USERS_PAGE_SIZE));

  const userById = useMemo(() => {
    return new Map(users.map((u) => [u.id, u] as const));
  }, [users]);

  const teamById = useMemo(() => {
    return new Map(teams.map((t) => [t.id, t] as const));
  }, [teams]);

  const visibleTeams = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    const rows = teams.filter(
      (t) =>
        (teamKindFilter === 'all' || (t.kind ?? (t.isPersonal ? 'PERSONAL' : 'COMPANY')) === teamKindFilter) &&
        (!q || [t.name, t.slug, t.publicId, t.owner?.email].some((v) => v?.toLowerCase().includes(q))),
    );
    const by = {
      newest: (a: ManagementTeam, b: ManagementTeam) => b.createdAt.localeCompare(a.createdAt),
      name: (a: ManagementTeam, b: ManagementTeam) => a.name.localeCompare(b.name),
      projects: (a: ManagementTeam, b: ManagementTeam) => b.projectCount - a.projectCount,
      members: (a: ManagementTeam, b: ManagementTeam) => b.memberCount - a.memberCount,
    }[teamSort];
    return rows.sort(by);
  }, [teams, teamKindFilter, teamSearch, teamSort]);

  const deletionReasonByProjectId = useMemo(() => {
    const map = new Map<string, ProjectDeletionReasonEntry>();
    for (const row of projectDeletionReasons) {
      if (!map.has(row.projectId)) map.set(row.projectId, row);
    }
    return map;
  }, [projectDeletionReasons]);

  function extractUrlEntity(url?: string) {
    if (!url) return { teamId: null as string | null, projectId: null as string | null };
    const cleaned = url.split('?')[0];
    const parts = cleaned.split('/').filter(Boolean);
    const teamsIdx = parts.indexOf('teams');
    const projectsIdx = parts.indexOf('projects');
    return {
      teamId: teamsIdx >= 0 && parts[teamsIdx + 1] ? parts[teamsIdx + 1] : null,
      projectId: projectsIdx >= 0 && parts[projectsIdx + 1] ? parts[projectsIdx + 1] : null,
    };
  }

  async function loadPermissions() {
    setLoading(true);
    try {
      const myPermissions = await api.auth.managementMyPermissions();
      setManagementPermissions(myPermissions);
    } catch (err: any) {
      toast.error(err.message || 'Failed to load management data');
    } finally {
      setLoading(false);
    }
  }

  async function loadTabData(tab: Exclude<AdminTab, 'users'>, force = false,
  ) {
    if (!managementPermissions && !isRoot) return;
    if (!force && loadedTabs.has(tab)) return;
    setTabLoading(true);
    setTabLoadError(null);
    try {
      if (tab === 'plans' && (managementPermissions?.canManagePlans || isRoot)) {
        const plansData = await api.billing.managementPlans();
        setPlans(plansData);
        setPlanDrafts(
          plansData.reduce<Record<string, PlanDraft>>((acc, p) => {
            acc[p.id] = planToDraft(p);
            return acc;
          }, {}),
        );
      } else if (tab === 'organizations' && (managementPermissions?.canManageTeams || isRoot)) {
        const teamsData = await api.auth.managementTeams();
        setTeams(teamsData);
        api.features.all().then(setFeatureFlags).catch(() => setFeatureFlags(null));
        api.features.management().then((m) => setFlagUsers(m.users)).catch(() => setFlagUsers(null));
      } else if (tab === 'audit' && (managementPermissions?.canViewAuditLogs || isRoot)) {
        // Initial load handled by the fetchAuditLogs effect
      } else if (tab === 'rootAlerts' && (managementPermissions?.canViewRootAlerts || isRoot)) {
        // Root alerts tab uses its own component-level fetch.
      } else if (tab === 'permissions' && isRoot) {
        const rolePermissionData = await api.auth.managementRolePermissions();
        setRolePermissions(rolePermissionData);
      } else if (tab === 'deletionReasons' && (managementPermissions?.canViewAuditLogs || isRoot)) {
        const deletionReasons = await api.projects.listDeletionReasons(200);
        setProjectDeletionReasons(deletionReasons);
      } else if (tab === 'searchConsole' && canAccessManagement) {
        try {
          const data = await api.auth.managementSearchConsole();
          setGscData(data);
        } catch (e: any) {
          setGscData({ configured: true, error: e.message || 'Failed to fetch Search Console data' } as any);
        }
      } else if (tab === 'analytics' && canAccessManagement) {
        try {
          const data = await api.auth.managementAnalyticsTraffic();
          setGaData(data);
        } catch (e: any) {
          setGaData({ configured: true, error: e.message || 'Failed to fetch Analytics data' } as any);
        }
        try {
          setDistData(await api.auth.managementDistribution());
        } catch (e: any) {
          setDistData({ error: e.message || 'Failed to fetch distribution data' } as any);
        }
      } else if (tab === 'stripe' && (managementPermissions?.canManagePlans || isRoot)) {
        try {
          const data = await api.billing.managementStripeOverview();
          setStripeData(data);
        } catch (e: any) {
          setStripeData({ configured: false, error: e.message || 'Failed to fetch Stripe data' });
        }
      } else if (tab === 'emailReports' && (managementPermissions?.canManagePlans || isRoot)) {
        try {
          const data = await api.billing.managementEmailReports();
          setEmailReportsConfig(data);
        } catch {
          setEmailReportsConfig({ schedule: {}, content: {} });
        }
      }
      setLoadedTabs((prev) => new Set(prev).add(tab));
    } catch (err: any) {
      setTabLoadError(err.message || 'Failed to load management data');
      toast.error(err.message || 'Failed to load management data');
    } finally {
      setTabLoading(false);
    }
  }

  const loadUsersTab = useCallback(
    async (force = false) => {
      if (!managementPermissions?.canManageUsers && !isRoot) return;
      if (force) plansHydratedRef.current = false;
      const requestId = ++usersRequestRef.current;
      setTabLoading(true);
      setTabLoadError(null);
      try {
        const res = await api.auth.managementUsers({
          page: usersPage,
          pageSize: USERS_PAGE_SIZE,
          q: usersSearchQ || undefined,
        });
        if (requestId !== usersRequestRef.current) return;
        setUsers(res.users);
        setUsersTotal(res.total);
        setUsersSignInUnavailable(res.signInStateUnavailable ?? 0);
        setUsersLoadFailed(false);

        const pageUserIds = res.users.map((u) => u.id);
        const shouldFetchPlans =
          (managementPermissions?.canManagePlans || isRoot) &&
          (force || !plansHydratedRef.current);

        const [plansData, packagesData] = await Promise.all([
          shouldFetchPlans ? api.billing.managementPlans() : Promise.resolve(null),
          managementPermissions?.canManageUserPackages || isRoot
            ? pageUserIds.length > 0
              ? api.billing.managementUserPackagesForUsers(pageUserIds)
              : Promise.resolve<ManagementUserPackage[]>([])
            : Promise.resolve<ManagementUserPackage[]>([]),
        ]);

        if (plansData) {
          plansHydratedRef.current = true;
          setPlans(plansData);
          setPlanDrafts(
            plansData.reduce<Record<string, PlanDraft>>((acc, p) => {
              acc[p.id] = planToDraft(p);
              return acc;
            }, {}),
          );
        }

        if (managementPermissions?.canManageUserPackages || isRoot) {
          setUserPackages((prev) => {
            const byId = new Map(prev.map((x) => [x.userId, x]));
            for (const p of packagesData) {
              byId.set(p.userId, p);
            }
            return Array.from(byId.values());
          });
        }

        setLoadedTabs((prev) => new Set(prev).add('users'));
      } catch (err: any) {
        if (requestId !== usersRequestRef.current) return;
        setUsersLoadFailed(true);
        toast.error(err.message || 'Failed to load management data');
      } finally {
        if (requestId === usersRequestRef.current) setTabLoading(false);
      }
    },
    [
      usersPage,
      usersSearchQ,
      managementPermissions?.canManageUsers,
      managementPermissions?.canManagePlans,
      managementPermissions?.canManageUserPackages,
      isRoot,
    ],
  );

  useEffect(() => {
    const t = window.setTimeout(() => setUsersSearchQ(usersSearchInput.trim()), 350);
    return () => window.clearTimeout(t);
  }, [usersSearchInput]);

  useEffect(() => {
    setUsersPage(1);
  }, [usersSearchQ]);

  function generatePassword() {
    const chars =
      'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*()-_=+';
    let out = '';
    for (let i = 0; i < 16; i += 1) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    setNewPassword(out);
  }

  async function handleResetPassword() {
    if (!passwordDialogUser) return;
    if (!newPassword.trim()) {
      toast.error('Please enter a password');
      return;
    }
    setSavingPassword(true);
    try {
      const result = await api.auth.resetManagementUserPassword(passwordDialogUser.id, {
        newPassword: newPassword.trim(),
        forceChangeOnFirstLogin: false,
      });
      toast.success(`Password reset for ${passwordDialogUser.email}`);
      if (result?.sessionsRevoked === false) {
        toast.warning('Their sessions could not be ended. Ask them to use Sign out of all devices on their account page.');
      }
      setPasswordDialogUser(null);
      setNewPassword('');
    } catch (err: any) {
      toast.error(err.message || 'Failed to reset password');
    } finally {
      setSavingPassword(false);
    }
  }

  useEffect(() => {
    if (profile === null) return;
    setLoadedTabs(new Set());
    plansHydratedRef.current = false;
    loadPermissions();
  }, [profile, router]);

  useEffect(() => {
    // Wait for the permission call: ROOT would otherwise start the users fetch once now and again
    // when the permissions arrive and change loadUsersTab.
    if (loading || (!managementPermissions && !isRoot)) return;
    if (activeTab === 'users') {
      if (managementPermissions?.canManageUsers || isRoot) {
        void loadUsersTab();
      }
      return;
    }
    void loadTabData(activeTab);
  }, [loading, activeTab, managementPermissions, isRoot, usersPage, usersSearchQ, loadUsersTab]);

  useEffect(() => {
    if (redirectToCosts) router.replace('/console/costs');
  }, [redirectToCosts, router]);

  useEffect(() => {
    if (redirectToCosts) return;
    const url = new URL(window.location.href);
    if (activeTab === 'users') url.searchParams.delete('tab');
    else url.searchParams.set('tab', activeTab);
    window.history.replaceState(null, '', url);
  }, [activeTab, redirectToCosts]);

  useEffect(() => {
    if (usersPage > usersTotalPages) setUsersPage(usersTotalPages);
  }, [usersPage, usersTotalPages]);

  const plansDirty = plans.some((p) => isPlanDraftDirty(p, planDrafts[p.id]));

  async function handleSavePlanChanges() {
    setSavingAllPlans(true);
    try {
      const originalById = plans.reduce<Record<string, ManagementPlan>>((acc, p) => {
        acc[p.id] = p;
        return acc;
      }, {});
      for (const draft of Object.values(planDrafts)) {
        const original = originalById[draft.id];
        if (!original || !isPlanDraftDirty(original, draft)) continue;
        const payload = {
          displayName: draft.displayName.trim(),
          priceMonthly: Math.round((Number(draft.priceMonthlyDollars || '0') || 0) * 100),
          maxProjects: draft.maxProjects.trim() === '' ? null : Number(draft.maxProjects),
          maxStorageBytes:
            draft.maxStorageValue.trim() === ''
              ? null
              : toBigIntString(draft.maxStorageValue, draft.maxStorageUnit),
          maxDbSizeBytes:
            draft.maxDbValue.trim() === ''
              ? null
              : toBigIntString(draft.maxDbValue, draft.maxDbUnit),
          maxTeamMembers:
            draft.maxTeamMembers.trim() === '' ? null : Number(draft.maxTeamMembers),
          maxApiRequests:
            draft.maxApiRequests.trim() === '' ? null : Number(draft.maxApiRequests),
          maxBandwidthBytes:
            draft.maxBandwidthValue.trim() === ''
              ? null
              : toBigIntString(draft.maxBandwidthValue, draft.maxBandwidthUnit),
          isPublic: draft.isPublic,
        };
        await api.billing.updateManagementPlan(original.name, payload);
      }
      toast.success('Plan changes saved');
      await loadTabData('plans', true);
    } catch (err: any) {
      toast.error(err.message || 'Failed to save plan changes');
    } finally {
      setSavingAllPlans(false);
    }
  }

  async function handleCreatePlan() {
    if (!newPlan.name.trim() || !newPlan.displayName.trim()) {
      toast.error('Plan name and display name are required');
      return;
    }
    setCreatingPlan(true);
    try {
      await api.billing.createManagementPlan({
        name: newPlan.name.trim().toLowerCase(),
        displayName: newPlan.displayName.trim(),
        priceMonthly: Math.round((Number(newPlan.priceMonthlyDollars || '0') || 0) * 100),
        isPublic: true,
      });
      toast.success('New plan created');
      setNewPlan({ name: '', displayName: '', priceMonthlyDollars: '0' });
      await loadTabData('plans', true);
    } catch (err: any) {
      toast.error(err.message || 'Failed to create plan');
    } finally {
      setCreatingPlan(false);
    }
  }

  // A global flag changes the dashboard for ALL users, so it is confirmed first (on and off alike).
  async function changeGlobalFlag(
    key: 'organizations_ui' | 'nav_v2' | 'guided_tours',
    label: string,
    next: boolean,
    doneMessage: string,
  ) {
    const ok = await confirmDialog({
      title: `${next ? 'Switch on' : 'Switch off'} ${label}?`,
      description: `This applies to ALL users of the dashboard within about 30 seconds, not just your account. You can switch it ${next ? 'off' : 'on'} again at any time.`,
      confirmText: next ? 'Switch on for everyone' : 'Switch off for everyone',
      destructive: !next,
    });
    if (!ok) return;
    setSavingFlag(true);
    try {
      const flags = await api.features.set(key, next);
      setFeatureFlags(flags);
      toast.success(doneMessage);
    } catch (err: any) {
      toast.error(err?.message || 'Could not change the flag');
    } finally {
      setSavingFlag(false);
    }
  }

  // First load of the active tab: show a skeleton instead of empty tables that read as "no data".
  // The users tab shows placeholder rows in its own table instead (#383).
  const showTabSkeleton = tabLoading && !loadedTabs.has(activeTab) && activeTab !== 'users';

  async function handleRefresh() {
    await loadPermissions();
    setLoadedTabs(new Set());
    plansHydratedRef.current = false;
    if (activeTab === 'users' && (managementPermissions?.canManageUsers || isRoot)) {
      await loadUsersTab(true);
    } else if (activeTab !== 'users') {
      await loadTabData(activeTab, true);
    }
  }

  if (profile === null || loading) {
    // In-panel placeholder: the sidebar and top bar stay clickable while the page loads.
    return (
      <div className="mx-auto max-w-6xl space-y-4" style={{ minHeight: '50vh' }}>
        <Skeleton className="h-7 w-48" />
        <TableSkeleton rows={6} columns={5} label="Loading…" />
      </div>
    );
  }

  if (!canAccessManagement) {
    return null;
  }

  return (
    <div className="relative mx-auto max-w-6xl space-y-6" style={{ minHeight: '50vh' }}>
      {tabLoading && loadedTabs.has(activeTab) && (
        <div className="pointer-events-none fixed right-6 top-20 z-30 flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Refreshing…
        </div>
      )}
      <div className="flex items-center justify-between">
        <div className="flex items-start gap-3">
          <Button variant="ghost" size="icon" className="mt-0.5 shrink-0" aria-label="Back to console overview" onClick={() => router.push('/console')}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="flex items-center gap-2 font-display text-title-lg tracking-normal">
              <ShieldCheck className="h-6 w-6 text-primary" />
              Users &amp; billing
            </h1>
            <p className="text-sm text-muted-foreground">
              Users, organizations, plans and payments, plus audit logs, alerts and traffic reports.
              What each role can open is set by ROOT. Infrastructure costs are in the console.
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          onClick={() => void handleRefresh()}
        >
          Refresh
        </Button>
      </div>

      <div role="tablist" aria-label="Admin sections" className="inline-flex flex-wrap rounded-lg border bg-muted p-1">
        {(managementPermissions?.canManageUsers || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'users'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'users'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('users')}
        >
          Users
        </button>
        )}
        {isRoot && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'permissions'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'permissions'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('permissions')}
        >
          Permissions
        </button>
        )}
        {(managementPermissions?.canManagePlans || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'plans'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'plans'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('plans')}
        >
          Pricing Plans
        </button>
        )}
        {(managementPermissions?.canManageTeams || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'organizations'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'organizations'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('organizations')}
        >
          Organizations
        </button>
        )}
        {(managementPermissions?.canViewAuditLogs || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'deletionReasons'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'deletionReasons'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('deletionReasons')}
        >
          Project Deletion Reasons
        </button>
        )}
        {(managementPermissions?.canViewRootAlerts || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'rootAlerts'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'rootAlerts'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('rootAlerts')}
        >
          Root Alerts
        </button>
        )}
        {(managementPermissions?.canViewAuditLogs || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'audit'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'audit'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('audit')}
        >
          Audit Logs
        </button>
        )}
        {canAccessManagement && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'searchConsole'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'searchConsole'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('searchConsole')}
        >
          Search Console
        </button>
        )}
        {canAccessManagement && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'analytics'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'analytics'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('analytics')}
        >
          Analytics
        </button>
        )}
        {(managementPermissions?.canManagePlans || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'stripe'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'stripe'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('stripe')}
        >
          Stripe
        </button>
        )}
        {isRoot && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'quickbooks'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'quickbooks'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('quickbooks')}
        >
          QuickBooks
        </button>
        )}
        {(managementPermissions?.canManagePlans || isRoot) && (
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'emailReports'}
          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
            activeTab === 'emailReports'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('emailReports')}
        >
          Email Reports
        </button>
        )}
      </div>

      {/* The tab's own skeleton: it sits in the content area, so the sidebar stays clickable. */}
      {showTabSkeleton && <TableSkeleton rows={6} columns={5} label="Loading…" />}
      {tabLoadError && !tabLoading && !loadedTabs.has(activeTab) && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
          <span>This section could not be loaded: {tabLoadError}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void handleRefresh()}>Retry</Button>
        </div>
      )}
      <div className={showTabSkeleton ? 'hidden' : 'space-y-6'}>
      {activeTab === 'searchConsole' && canAccessManagement && (
        <section className="space-y-4 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2">
            <Search className="h-5 w-5 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">Google Search Console</h2>
              <p className="text-sm text-muted-foreground">
                Sitemap warnings, URL inspection hints, and 28-day search performance.
              </p>
            </div>
          </div>
          {!gscData ? (
            null
          ) : gscData && !gscData.configured ? (
            <div className="rounded-lg border border-amber-800/40 bg-amber-950/20 p-4 text-sm text-amber-900 dark:text-amber-100">
              <p className="font-medium">Not configured</p>
              <p className="mt-2 text-muted-foreground">{gscData.message}</p>
              <p className="mt-3 text-xs text-muted-foreground">
                Set GOOGLE_MARKETING_SERVICE_ACCOUNT_JSON (or GOOGLE_MARKETING_SA_JSON_B64),
                GOOGLE_SEARCH_CONSOLE_SITE_URL (property URL or sc-domain:…), and optionally
                GOOGLE_SEARCH_CONSOLE_INSPECT_URL for domain properties.
              </p>
            </div>
          ) : gscData && gscData.configured && (gscData as any).error ? (
            <div className="rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
              <p className="font-medium">Failed to load Search Console data</p>
              <p className="mt-2 text-muted-foreground">{(gscData as any).error}</p>
            </div>
          ) : gscData && gscData.configured ? (() => {
            const sp = gscData.searchPerformance as GscSearchPerformance | null;
            return (
            <div className="space-y-6">
              <p className="text-xs text-muted-foreground">
                Property: <span className="font-mono text-foreground">{gscData.siteUrl}</span>
              </p>

              {/* Summary + URL inspection badges */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {sp && [
                  { label: 'Clicks', value: sp.totals.clicks.toLocaleString('en-US'), tone: 'default' as const },
                  { label: 'Impressions', value: sp.totals.impressions.toLocaleString('en-US'), tone: 'default' as const },
                  { label: 'Avg CTR', value: `${sp.totals.ctr}%`, tone: 'default' as const },
                  { label: 'Avg Position', value: String(sp.totals.avgPosition), tone: 'default' as const },
                ].map((c) => (
                  <StatCard key={c.label} compact label={c.label} value={c.value} tone={c.tone} />
                ))}
                {gscData.urlInspection &&
                  typeof gscData.urlInspection === 'object' &&
                  Array.isArray((gscData.urlInspection as { issues?: string[] }).issues) &&
                  (gscData.urlInspection as { issues: string[] }).issues.map((issue) => {
                    const isGood = /ALLOWED|SUCCESSFUL|INDEXING_ALLOWED/.test(issue);
                    return (
                      <StatCard
                        key={issue}
                        compact
                        label={issue.split(':')[0]?.trim()}
                        value={<span className="text-sm">{humanizeIssue(issue.split(':').slice(1).join(':').trim())}</span>}
                        tone={isGood ? 'good' : 'bad'}
                      />
                    );
                  })
                }
              </div>

              {/* Clicks & Impressions chart */}
              {sp && sp.byDate.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Search traffic (28 days)</h3>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={sp.byDate.map((row) => ({
                          label: formatChartDate(row.date),
                          clicks: row.clicks,
                          impressions: row.impressions,
                        }))}
                        margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                        <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} />
                        <Tooltip contentStyle={{ fontSize: 12 }} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area type="monotone" dataKey="clicks" name="Clicks" stroke="hsl(var(--primary))" fill="hsl(var(--primary))" fillOpacity={0.2} />
                        <Area type="monotone" dataKey="impressions" name="Impressions" stroke="hsl(210 76% 60%)" fill="hsl(210 76% 60%)" fillOpacity={0.08} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* CTR & Position chart */}
              {sp && sp.byDate.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">CTR & Average Position</h3>
                  <div className="h-56 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={sp.byDate.map((row) => ({
                          label: formatChartDate(row.date),
                          ctr: row.ctr,
                          position: row.position,
                        }))}
                        margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                        <YAxis yAxisId="ctr" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} unit="%" />
                        <YAxis yAxisId="pos" orientation="right" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} reversed />
                        <Tooltip contentStyle={{ fontSize: 12 }} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area yAxisId="ctr" type="monotone" dataKey="ctr" name="CTR (%)" stroke="hsl(142 76% 36%)" fill="hsl(142 76% 36%)" fillOpacity={0.12} />
                        <Area yAxisId="pos" type="monotone" dataKey="position" name="Avg Position" stroke="hsl(38 92% 50%)" fill="hsl(38 92% 50%)" fillOpacity={0.1} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Top Queries */}
              {sp && sp.topQueries?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Top Queries</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Query</th>
                          <th className="px-3 py-2 text-right">Clicks</th>
                          <th className="px-3 py-2 text-right">Impressions</th>
                          <th className="px-3 py-2 text-right">CTR</th>
                          <th className="px-3 py-2 text-right">Position</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sp.topQueries.map((q) => (
                          <tr key={q.query} className="border-b border-border/60 last:border-0">
                            <td className="max-w-[260px] truncate px-3 py-2">{q.query}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q.clicks}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q.impressions}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q.ctr}%</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q.position}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Top Pages */}
              {sp && sp.topPages?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Top Pages</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Page</th>
                          <th className="px-3 py-2 text-right">Clicks</th>
                          <th className="px-3 py-2 text-right">Impressions</th>
                          <th className="px-3 py-2 text-right">CTR</th>
                          <th className="px-3 py-2 text-right">Position</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sp.topPages.map((p) => (
                          <tr key={p.page} className="border-b border-border/60 last:border-0">
                            <td className="max-w-[320px] truncate px-3 py-2 font-mono text-xs">{p.page}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{p.clicks}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{p.impressions}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{p.ctr}%</td>
                            <td className="px-3 py-2 text-right tabular-nums">{p.position}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Device & Country side by side */}
              {sp && (sp.byDevice?.length > 0 || sp.byCountry?.length > 0) && (
                <div className="grid gap-6 md:grid-cols-2">
                  {sp.byDevice?.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-sm font-medium">Clicks by device</h3>
                      <div className="h-48 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={sp.byDevice} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                            <XAxis dataKey="device" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                            <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} />
                            <Tooltip contentStyle={{ fontSize: 12 }} />
                            <Bar dataKey="clicks" name="Clicks" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                  {sp.byCountry?.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-sm font-medium">Clicks by country</h3>
                      <div className="h-48 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={sp.byCountry.slice(0, 8).map((c) => ({ ...c, country: countryName(c.country) }))} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                            <XAxis dataKey="country" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                            <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} />
                            <Tooltip contentStyle={{ fontSize: 12 }} />
                            <Bar dataKey="clicks" name="Clicks" fill="hsl(210 76% 60%)" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Sitemaps */}
              <div>
                <h3 className="mb-2 text-sm font-medium">Sitemaps</h3>
                {gscData.sitemaps.some((s) => s.warnings > 0 || s.errors > 0) && (
                  <div className="mb-3 rounded-lg border border-red-800/40 bg-red-950/20 p-3">
                    <div className="flex items-center gap-2 text-sm font-medium text-red-700 dark:text-red-200">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      Sitemap issues
                    </div>
                    <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-red-700 dark:text-red-100/90">
                      {gscData.sitemaps.filter((s) => s.warnings > 0 || s.errors > 0).map((s) => (
                        <li key={s.path}>{s.path}: {s.errors} error(s), {s.warnings} warning(s)</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2">Path</th>
                        <th className="px-3 py-2">Warnings</th>
                        <th className="px-3 py-2">Errors</th>
                        <th className="px-3 py-2">Last downloaded</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gscData.sitemaps.length === 0 ? (
                        <tr><td colSpan={4} className="px-3 py-4 text-muted-foreground">No sitemaps submitted for this property.</td></tr>
                      ) : gscData.sitemaps.map((s) => (
                        <tr key={s.path} className="border-b border-border/60 last:border-0">
                          <td className="max-w-[280px] truncate px-3 py-2 font-mono text-xs">{s.path}</td>
                          <td className="px-3 py-2">{s.warnings}</td>
                          <td className="px-3 py-2">{s.errors}</td>
                          <td className="px-3 py-2 text-muted-foreground">{formatDateTime(s.lastDownloaded)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            );
          })() : null}
        </section>
      )}

      {activeTab === 'analytics' && canAccessManagement && (
        <section className="space-y-4 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">Google Analytics (GA4)</h2>
              <p className="text-sm text-muted-foreground">Sessions and page views for the last 28 days.</p>
            </div>
          </div>
          {!gaData ? (
            <p className="text-sm text-muted-foreground">Loading Analytics…</p>
          ) : gaData && !gaData.configured ? (
            <div className="rounded-lg border border-amber-800/40 bg-amber-950/20 p-4 text-sm text-amber-900 dark:text-amber-100">
              <p className="font-medium">Not configured</p>
              <p className="mt-2 text-muted-foreground">{gaData.message}</p>
              <p className="mt-3 text-xs text-muted-foreground">
                Grant the service account at least Viewer on the GA4 property, then set
                GOOGLE_ANALYTICS_PROPERTY_ID.
              </p>
            </div>
          ) : gaData && gaData.configured ? (() => {
            // GA4 days arrive as 20260924 or 2026-09-24; formatChartDate shows "Sep 24" like every other chart
            const fmtLabel = formatChartDate;
            const fmtMetric = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
            const fmtDuration = (s: number) => {
              const m = Math.floor(s / 60);
              const sec = Math.round(s % 60);
              return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
            };
            const fmtSummary = (k: string, v: number) => {
              if (k === 'bounceRate') return `${Math.round(v * 100)}%`;
              if (k === 'averageSessionDuration') return fmtDuration(v);
              return v.toLocaleString('en-US');
            };
            return (
            <div className="space-y-6">
              {gaData.error && (
                <div className="rounded-lg border border-red-800/40 bg-red-950/20 p-3 text-sm text-red-700 dark:text-red-200">
                  {gaData.error}
                </div>
              )}

              {!gaData.error && Object.keys(gaData.summary || {}).length === 0 && (
                <p className="rounded-lg border p-3 text-sm text-muted-foreground">
                  Google Analytics returned no data for the last 28 days for property {gaData.propertyId}. If the
                  site is receiving visits, check that this property is the one the site&apos;s measurement ID
                  (NEXT_PUBLIC_GA_MEASUREMENT_ID) belongs to.
                </p>
              )}

              {/* Summary cards */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {Object.entries(gaData.summary || {}).map(([k, v]) => (
                  <StatCard key={k} compact label={fmtMetric(k)} value={fmtSummary(k, Number(v))} />
                ))}
              </div>

              {/* Sessions & Page Views chart */}
              {(gaData.byDate || []).length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Sessions & Page Views</h3>
                  <div className="h-72 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={gaData.byDate.map((row) => ({
                          label: fmtLabel(String(row.date || '')),
                          sessions: Number(row.sessions ?? 0),
                          activeUsers: Number(row.activeUsers ?? 0),
                          screenPageViews: Number(row.screenPageViews ?? 0),
                        }))}
                        margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                        <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} />
                        <Tooltip contentStyle={{ fontSize: 12 }} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area type="monotone" dataKey="sessions" name="Sessions" stroke="hsl(var(--primary))" fill="hsl(var(--primary))" fillOpacity={0.15} />
                        <Area type="monotone" dataKey="activeUsers" name="Active Users" stroke="hsl(262 83% 58%)" fill="hsl(262 83% 58%)" fillOpacity={0.08} />
                        <Area type="monotone" dataKey="screenPageViews" name="Page Views" stroke="hsl(142 76% 36%)" fill="hsl(142 76% 36%)" fillOpacity={0.08} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Bounce Rate & Avg Session Duration chart */}
              {(gaData.byDate || []).length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Engagement</h3>
                  <div className="h-56 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={gaData.byDate.map((row) => ({
                          label: fmtLabel(String(row.date || '')),
                          bounceRate: Math.round(Number(row.bounceRate ?? 0) * 100),
                          avgDuration: Math.round(Number(row.averageSessionDuration ?? 0)),
                        }))}
                        margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                        <YAxis yAxisId="bounce" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} unit="%" />
                        <YAxis yAxisId="dur" orientation="right" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} unit="s" />
                        <Tooltip contentStyle={{ fontSize: 12 }} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area yAxisId="bounce" type="monotone" dataKey="bounceRate" name="Bounce Rate (%)" stroke="hsl(0 72% 51%)" fill="hsl(0 72% 51%)" fillOpacity={0.1} />
                        <Area yAxisId="dur" type="monotone" dataKey="avgDuration" name="Avg Duration (s)" stroke="hsl(38 92% 50%)" fill="hsl(38 92% 50%)" fillOpacity={0.1} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Top Pages */}
              {gaData.topPages && gaData.topPages.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Top Pages</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Page</th>
                          <th className="px-3 py-2 text-right">Views</th>
                          <th className="px-3 py-2 text-right">Users</th>
                          <th className="px-3 py-2 text-right">Avg Duration</th>
                        </tr>
                      </thead>
                      <tbody>
                        {gaData.topPages.map((p) => (
                          <tr key={String(p.dimension)} className="border-b border-border/60 last:border-0">
                            <td className="max-w-[320px] truncate px-3 py-2 font-mono text-xs">{String(p.dimension)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{Number(p.screenPageViews || 0).toLocaleString('en-US')}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{Number(p.activeUsers || 0).toLocaleString('en-US')}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{fmtDuration(Number(p.averageSessionDuration || 0))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Traffic Sources, Device, Country — grid */}
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {/* Traffic Sources */}
                {gaData.trafficSources && gaData.trafficSources.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Traffic Sources</h3>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gaData.trafficSources.slice(0, 8)} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} layout="vertical">
                          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                          <XAxis type="number" tick={{ fontSize: 10 }} className="text-muted-foreground" />
                          <YAxis type="category" dataKey="dimension" tick={{ fontSize: 10 }} className="text-muted-foreground" width={80} />
                          <Tooltip contentStyle={{ fontSize: 12 }} />
                          <Bar dataKey="sessions" name="Sessions" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {/* By Device */}
                {gaData.byDevice && gaData.byDevice.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Sessions by device</h3>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gaData.byDevice} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                          <XAxis dataKey="dimension" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                          <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} />
                          <Tooltip contentStyle={{ fontSize: 12 }} />
                          <Bar dataKey="sessions" name="Sessions" fill="hsl(262 83% 58%)" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {/* By Country */}
                {gaData.byCountry && gaData.byCountry.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Sessions by country</h3>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gaData.byCountry.slice(0, 8)} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                          <XAxis dataKey="dimension" tick={{ fontSize: 10 }} className="text-muted-foreground" />
                          <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} />
                          <Tooltip contentStyle={{ fontSize: 12 }} />
                          <Bar dataKey="sessions" name="Sessions" fill="hsl(210 76% 60%)" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}
              </div>
            </div>
            );
          })() : null}
        </section>
      )}

      {activeTab === 'analytics' && canAccessManagement && distData && (
        <section className="space-y-5 rounded-xl border bg-card p-4">
          <div>
            <h2 className="text-base font-semibold">Open-source distribution</h2>
            <p className="text-sm text-muted-foreground">
              GitHub repository traffic and npm downloads.
            </p>
          </div>

          {distData.error ? (
            <div className="rounded-lg border border-red-800/40 bg-red-950/20 p-3 text-sm text-red-700 dark:text-red-200">
              {distData.error}
            </div>
          ) : (
            <>
              {distData.github && (
                <div className="space-y-3">
                  <h3 className="text-sm font-medium">
                    GitHub · <span className="font-mono">{distData.github.repo}</span>
                  </h3>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {[
                      { label: 'Stars', value: distData.github.stars },
                      { label: 'Forks', value: distData.github.forks },
                      { label: 'Watchers', value: distData.github.watchers },
                      { label: 'Open issues', value: distData.github.openIssues },
                    ].map((s) => (
                      <div key={s.label} className="rounded-lg border p-3">
                        <div className="text-xl font-semibold">{(s.value ?? 0).toLocaleString('en-US')}</div>
                        <div className="text-xs text-muted-foreground">{s.label}</div>
                      </div>
                    ))}
                  </div>
                  {distData.github.cloneStatsAvailable ? (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-lg border p-3">
                        <div className="text-xl font-semibold">
                          {(distData.github.clones?.count ?? 0).toLocaleString('en-US')}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Clones (14d) · {distData.github.clones?.uniques ?? 0} unique
                        </div>
                      </div>
                      <div className="rounded-lg border p-3">
                        <div className="text-xl font-semibold">
                          {(distData.github.views?.count ?? 0).toLocaleString('en-US')}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Views (14d) · {distData.github.views?.uniques ?? 0} unique
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-lg border border-amber-800/40 bg-amber-950/20 p-3 text-xs text-amber-900 dark:text-amber-100">
                      {distData.github.clonesHint}
                    </p>
                  )}
                  {(distData.github.referrers?.length ?? 0) > 0 && (
                    <div className="rounded-lg border p-3">
                      <div className="mb-2 text-xs font-medium text-muted-foreground">
                        Top referrers (14d)
                      </div>
                      <div className="space-y-1">
                        {distData.github.referrers!.map((r) => (
                          <div key={r.referrer} className="flex justify-between text-sm">
                            <span className="truncate">{r.referrer}</span>
                            <span className="text-muted-foreground">
                              {r.count} ({r.uniques} uniq)
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {(distData.npm?.length ?? 0) > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-medium">npm downloads</h3>
                  {distData.npm!.map((p) => (
                    <div key={p.package} className="rounded-lg border p-3">
                      <div className="font-mono text-sm">{p.package}</div>
                      {p.error ? (
                        <div className="mt-1 text-xs text-muted-foreground">{p.error}</div>
                      ) : (
                        <div className="mt-2 grid grid-cols-3 gap-3">
                          {[
                            { label: 'Today', value: p.lastDay },
                            { label: 'Last 7 days', value: p.lastWeek },
                            { label: 'Last 30 days', value: p.lastMonth },
                          ].map((s) => (
                            <div key={s.label}>
                              <div className="text-lg font-semibold">
                                {(s.value ?? 0).toLocaleString('en-US')}
                              </div>
                              <div className="text-xs text-muted-foreground">{s.label}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {distData.note && (
                <p className="text-xs text-muted-foreground">ℹ️ {distData.note}</p>
              )}
            </>
          )}
        </section>
      )}

      {activeTab === 'quickbooks' && isRoot && (
        <section className="rounded-xl border bg-card p-4">
          <QuickbooksTab />
        </section>
      )}

      {activeTab === 'stripe' && (managementPermissions?.canManagePlans || isRoot) && (
        <section className="space-y-6 rounded-xl border bg-card p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-muted-foreground" />
              <div>
                <h2 className="text-base font-semibold">Stripe Overview</h2>
                <p className="text-sm text-muted-foreground">
                  Billed revenue, subscriptions, charges, and invoices for basefyio organizations only. MRR here is what Stripe bills; the Overview shows the plans' list price.
                  {stripeData?.summary?.otherProductSubscriptions > 0 && ` ${stripeData.summary.otherProductSubscriptions} subscriptions in this Stripe account belong to no basefyio organization and are left out.`}
                </p>
              </div>
            </div>

          </div>
          {!stripeData ? (
            null
          ) : stripeData?.error || (stripeData && !stripeData.configured) ? (
            <div className="rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
              <p className="font-medium">Stripe not available</p>
              <p className="mt-2 text-muted-foreground">{stripeData?.error || stripeData?.message || 'Stripe is not configured.'}</p>
            </div>
          ) : stripeData?.configured ? (() => {
            const s = stripeData.summary;
            const fmt = (cents: number) => `$${(cents / 100).toFixed(2)}`;
            return (
            <div className="space-y-6">
              {/* Summary cards */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {([
                  { label: 'Net Revenue', value: fmt(s.totalRevenue), tone: 'good' },
                  { label: 'Gross', value: fmt(s.totalGross), tone: 'default' },
                  { label: 'Stripe Fees', value: fmt(s.totalFees), tone: 'bad' },
                  { label: 'MRR', value: fmt(s.mrr), tone: 'default' },
                  { label: 'Active Subs', value: String(s.activeSubscriptions), tone: 'default' },
                  { label: 'Past Due', value: String(s.pastDueSubscriptions), tone: s.pastDueSubscriptions > 0 ? 'warn' : 'default' },
                  { label: 'Canceled', value: String(s.canceledSubscriptions), tone: 'default' },
                  { label: 'Customers', value: String(s.totalCustomers), tone: 'default' },
                ] as const).map((c) => (
                  <StatCard key={c.label} compact label={c.label} value={c.value} tone={c.tone} />
                ))}
              </div>

              {/* Monthly Revenue chart */}
              {stripeData.revenueByMonth?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Monthly Revenue</h3>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={stripeData.revenueByMonth} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="month" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                        <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={50} tickFormatter={(v: number) => `$${(v / 100).toFixed(0)}`} />
                        <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => fmt(Number(v))} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar dataKey="gross" name="Gross" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="net" name="Net" fill="hsl(142 76% 36%)" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="fees" name="Fees" fill="hsl(0 72% 51%)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Active Subscriptions */}
              {stripeData.activeSubscriptions?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Active Subscriptions ({stripeData.activeSubscriptions.length})</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Organization</th>
                          <th className="px-3 py-2">Customer</th>
                          <th className="px-3 py-2">Plan</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Period End</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stripeData.activeSubscriptions.map((sub: any) => (
                          <tr key={sub.id} className="border-b border-border/60 last:border-0">
                            <td className="px-3 py-2">{sub.teamName || '—'}</td>
                            <td className="px-3 py-2">
                              <div className="truncate max-w-[200px]">{sub.customerName || sub.customerEmail || '—'}</div>
                              {sub.customerName && sub.customerEmail && (
                                <div className="text-xs text-muted-foreground truncate max-w-[200px]">{sub.customerEmail}</div>
                              )}
                            </td>
                            <td className="px-3 py-2">{sub.planName || '—'}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{fmt(sub.amount)}/mo</td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                sub.status === 'active' ? 'bg-green-950/40 text-green-300' :
                                sub.status === 'past_due' ? 'bg-amber-950/40 text-amber-800 dark:text-amber-300' :
                                'bg-muted text-muted-foreground'
                              }`}>
                                {sub.status}
                              </span>
                              {sub.cancelAtPeriodEnd && <span className="ml-1 text-xs text-amber-400">canceling</span>}
                            </td>
                            <td className="px-3 py-2 text-xs text-muted-foreground">{sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd) : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Recent Charges */}
              {stripeData.recentCharges?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Recent Charges</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Date</th>
                          <th className="px-3 py-2">Customer</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stripeData.recentCharges.slice(0, 20).map((c: any) => (
                          <tr key={c.id} className="border-b border-border/60 last:border-0">
                            <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{formatDate(c.created)}</td>
                            <td className="px-3 py-2 truncate max-w-[180px]">{c.customerName || c.customerEmail || '—'}</td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              {fmt(c.amount)}
                              {c.refunded && <span className="ml-1 text-xs text-red-400">refunded {fmt(c.amountRefunded)}</span>}
                            </td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                c.status === 'succeeded' ? 'bg-green-950/40 text-green-300' :
                                c.status === 'failed' ? 'bg-red-950/40 text-red-700 dark:text-red-300' :
                                c.status === 'pending' ? 'bg-amber-950/40 text-amber-800 dark:text-amber-300' :
                                'bg-muted text-muted-foreground'
                              }`}>
                                {c.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-xs text-muted-foreground truncate max-w-[200px]">
                              {c.failureMessage || c.description || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Recent Invoices */}
              {stripeData.recentInvoices?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Recent Invoices</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Invoice</th>
                          <th className="px-3 py-2">Customer</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Date</th>
                          <th className="px-3 py-2">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stripeData.recentInvoices.slice(0, 20).map((inv: any) => (
                          <tr key={inv.id} className="border-b border-border/60 last:border-0">
                            <td className="px-3 py-2 font-mono text-xs">{inv.number || inv.id.slice(-8)}</td>
                            <td className="px-3 py-2 truncate max-w-[180px]">{inv.customerName || inv.customerEmail || '—'}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{fmt(inv.amount)}</td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                inv.status === 'paid' ? 'bg-green-950/40 text-green-300' :
                                inv.status === 'open' ? 'bg-amber-950/40 text-amber-800 dark:text-amber-300' :
                                inv.status === 'uncollectible' ? 'bg-red-950/40 text-red-700 dark:text-red-300' :
                                'bg-muted text-muted-foreground'
                              }`}>
                                {inv.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{inv.created ? formatDate(inv.created) : '—'}</td>
                            <td className="px-3 py-2">
                              <div className="flex gap-2">
                                {inv.hostedUrl && (
                                  <a href={inv.hostedUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline">View</a>
                                )}
                                {inv.pdf && (
                                  <a href={inv.pdf} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline">PDF</a>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
            );
          })() : null}
        </section>
      )}

      {activeTab === 'emailReports' && (managementPermissions?.canManagePlans || isRoot) && (
        <section className="space-y-6 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">Email Reports</h2>
              <p className="text-sm text-muted-foreground">Configure automated email summaries sent to support@talyasmart.com</p>
            </div>
          </div>

          {emailReportsConfig && (() => {
            const schedule = emailReportsConfig.schedule || {};
            const content = emailReportsConfig.content || {};

            const updateSchedule = async (key: string, val: boolean) => {
              const next = { ...emailReportsConfig, schedule: { ...schedule, [key]: val } };
              setEmailReportsConfig(next);
              try {
                await api.billing.updateManagementEmailReports({ schedule: { [key]: val } });
                toast.success(`${key.charAt(0).toUpperCase() + key.slice(1)} report ${val ? 'enabled' : 'disabled'}`);
              } catch {
                setEmailReportsConfig(emailReportsConfig);
                toast.error('Failed to update');
              }
            };

            const updateContent = async (key: string, val: boolean) => {
              const next = { ...emailReportsConfig, content: { ...content, [key]: val } };
              setEmailReportsConfig(next);
              try {
                await api.billing.updateManagementEmailReports({ content: { [key]: val } });
                toast.success('Report content saved');
              } catch {
                setEmailReportsConfig(emailReportsConfig);
                toast.error('Failed to update');
              }
            };

            // The server sends at 08:00 UTC; print that and the same moment in the browser's zone.
            const sendAt = utcTimeWithLocal(8);
            const scheduleItems = [
              { key: 'daily', label: 'Daily', desc: `Every day at ${sendAt}` },
              { key: 'weekly', label: 'Weekly', desc: `Every Friday at ${sendAt}` },
              { key: 'monthly', label: 'Monthly', desc: `Last day of every month at ${sendAt}` },
              { key: 'yearly', label: 'Yearly', desc: `December 31st at ${sendAt}` },
            ];

            const contentItems = [
              { key: 'newUsers', label: 'New Users', desc: 'User signups in the period' },
              { key: 'newProjects', label: 'New Projects', desc: 'Projects created in the period' },
              { key: 'deletedProjects', label: 'Deleted Projects', desc: 'Projects deleted in the period' },
              { key: 'newTeams', label: 'New Organizations', desc: 'Organizations created in the period' },
              { key: 'deletedTeams', label: 'Deleted Organizations', desc: 'Organizations deleted in the period' },
              { key: 'searchConsole', label: 'Search Console', desc: 'Google Search Console summary' },
              { key: 'analytics', label: 'Analytics', desc: 'Google Analytics (GA4) summary' },
              { key: 'stripe', label: 'Stripe', desc: 'Revenue, subscriptions, charges overview' },
            ];

            const anyScheduleOn = Object.values(schedule).some(Boolean);

            return (
              <div className="grid gap-6 lg:grid-cols-2">
                {/* Schedule */}
                <div>
                  <h3 className="mb-1 text-sm font-semibold">Schedule</h3>
                  <p className="mb-3 text-xs text-muted-foreground">Changes save as soon as you tick a box. Reports go to the address set in BILLING_SUMMARY_RECIPIENT on the server.</p>
                  <div className="space-y-2">
                    {scheduleItems.map((item) => (
                      <label
                        key={item.key}
                        className={`flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${
                          schedule[item.key] ? 'border-primary/40 bg-primary/5' : 'hover:bg-muted/50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={!!schedule[item.key]}
                          onChange={(e) => void updateSchedule(item.key, e.target.checked)}
                          className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium">{item.label}</div>
                          <div className="text-xs text-muted-foreground">{item.desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                  {!anyScheduleOn && (
                    <p className="mt-3 text-xs text-amber-500">No schedule enabled. Enable at least one to receive reports.</p>
                  )}
                </div>

                {/* Content */}
                <div>
                  <h3 className="mb-3 text-sm font-semibold">Report Content</h3>
                  <div className="space-y-2">
                    {contentItems.map((item) => (
                      <label
                        key={item.key}
                        className={`flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${
                          content[item.key] ? 'border-primary/40 bg-primary/5' : 'hover:bg-muted/50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={content[item.key] !== false}
                          onChange={(e) => void updateContent(item.key, e.target.checked)}
                          className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium">{item.label}</div>
                          <div className="text-xs text-muted-foreground">{item.desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {activeTab === 'rootAlerts' && (managementPermissions?.canViewRootAlerts || isRoot) && (
      <RootAlertsPanel title="Root Alerts (All)" />
      )}

      {activeTab === 'permissions' && isRoot && (
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div>
          <h2 className="text-base font-semibold">Role Permission Matrix</h2>
          <p className="text-sm text-muted-foreground">
            Root user can configure what USER and ADMIN can do. ROOT permissions stay fixed.
            Each change is saved the moment you tick the box.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">Role</th>
                {ROLE_PERMISSION_COLUMNS.map(([key, label]) => (
                  <th key={key} className="px-2 py-2 align-bottom font-medium">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rolePermissions.map((row) => {
                const isRootRow = row.role === 'ROOT';
                const isSaving = savingRoleMatrixRole === row.role;
                const togglePermission = async (
                  key: keyof Omit<RolePermissionMatrix, 'role'>,
                  nextValue: boolean,
                ) => {
                  if (isRootRow) return;
                  const label = ROLE_PERMISSION_COLUMNS.find(([k]) => k === key)?.[1] ?? key;
                  if (nextValue && SENSITIVE_PERMISSIONS.has(key)) {
                    const ok = await confirmDialog({
                      title: `Grant "${label}" to ${row.role}?`,
                      description: `Every ${row.role} account will be able to use "${label}" straight away. This affects customer accounts, plans and billing.`,
                      confirmText: 'Grant permission',
                    });
                    if (!ok) return;
                  }
                  const showStatus = (ok: boolean, message: string) => {
                    if (roleMatrixTimerRef.current) clearTimeout(roleMatrixTimerRef.current);
                    setRoleMatrixStatus({ role: row.role, ok, message });
                    roleMatrixTimerRef.current = setTimeout(() => setRoleMatrixStatus(null), 4000);
                  };
                  setSavingRoleMatrixRole(row.role);
                  try {
                    const updated = await api.auth.updateManagementRolePermissions(row.role, {
                      [key]: nextValue,
                    });
                    setRolePermissions((prev) =>
                      prev.map((x) => (x.role === row.role ? updated : x)),
                    );
                    showStatus(true, 'Saved');
                    toast.success(`${row.role} permissions updated`);
                  } catch (err: any) {
                    showStatus(false, err.message || 'Failed to update role permissions');
                    toast.error(err.message || 'Failed to update role permissions');
                  } finally {
                    setSavingRoleMatrixRole(null);
                  }
                };

                return (
                  <tr key={row.role} className="border-b last:border-0">
                    <td className="px-2 py-2 font-semibold">
                      {row.role}
                      <span role="status" aria-live="polite" className="ml-2 text-xs font-normal">
                        {isSaving ? (
                          <span className="text-muted-foreground">Saving…</span>
                        ) : roleMatrixStatus?.role === row.role ? (
                          <span className={roleMatrixStatus.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                            {roleMatrixStatus.message}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    {ROLE_PERMISSION_COLUMNS.map(([permissionKey, label]) => (
                      <td key={permissionKey} className="px-2 py-2">
                        <input
                          type="checkbox"
                          aria-label={`${row.role}: ${label}`}
                          checked={row[permissionKey]}
                          disabled={isRootRow || isSaving}
                          onChange={(e) => {
                            void togglePermission(permissionKey, e.target.checked);
                          }}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {activeTab === 'deletionReasons' && (managementPermissions?.canViewAuditLogs || isRoot) && (
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Project Deletion Reasons</h2>
          <p className="text-xs text-muted-foreground">
            Last {projectDeletionReasons.length} events. A deleted project stays in the trash for 24 hours and is then
            removed for good; both events are listed, and permanently deleted projects stay in this list.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">By</th>
                <th className="px-2 py-2">Organization</th>
                <th className="px-2 py-2">Project</th>
                <th className="px-2 py-2">Event</th>
                <th className="px-2 py-2">Reason</th>
                <th className="px-2 py-2">Details</th>
                <th className="px-2 py-2">Status</th>
                <th className="whitespace-nowrap px-2 py-2">Time</th>
              </tr>
            </thead>
            <tbody>
              {projectDeletionReasons.length === 0 && !loadedTabs.has('deletionReasons') ? (
                <tr>
                  <td className="px-2 py-5 text-center text-muted-foreground" colSpan={8}>Loading…</td>
                </tr>
              ) : projectDeletionReasons.length === 0 ? (
                <tr>
                  <td className="px-2 py-5 text-center text-muted-foreground" colSpan={8}>
                    No project deletion reason records yet.
                  </td>
                </tr>
              ) : (
                projectDeletionReasons.map((row) => (
                  <tr key={row.id} className="border-b last:border-0">
                    <td className="px-2 py-2">
                      <div className="font-medium" title={row.actorUserId || undefined}>
                        {row.actorName || (row.kind === 'permanent' && !row.actorUserId ? 'System (24 h purge)' : '-')}
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <div className="font-medium" title={row.teamId || undefined}>{row.teamName || '-'}</div>
                    </td>
                    <td className="max-w-[320px] px-2 py-2">
                      <p
                        className="truncate font-medium"
                        title={row.projectName || row.projectId}
                      >
                        {row.projectName || row.projectId}
                      </p>
                      <p className="font-mono text-[11px] text-muted-foreground" title={row.projectId}>
                        {row.projectId.slice(0, 8)}
                        {row.isPreviewBranch ? ' · preview branch' : ''}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2">
                      {row.kind === 'permanent'
                        ? 'Permanently deleted'
                        : row.kind === 'restored'
                          ? 'Restored'
                          : 'Moved to trash'}
                    </td>
                    <td className="px-2 py-2">
                      {row.reasonCode ? row.reasonLabel || row.reasonCode : (
                        <span className="text-muted-foreground">No reason given</span>
                      )}
                    </td>
                    <td
                      className="max-w-[360px] truncate px-2 py-2 text-muted-foreground"
                      title={row.details || ''}
                    >
                      {row.details || '-'}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-xs text-muted-foreground">
                      {row.projectStatus === 'DELETED'
                        ? 'In trash (24 h)'
                        : row.projectStatus
                          ? 'Restored'
                          : 'Permanently deleted'}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                      {formatDateTime(row.createdAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {activeTab === 'users' && (managementPermissions?.canManageUsers || isRoot) && (
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold">Users</h2>
          {isRoot && (
            <Button variant="outline" size="sm" onClick={exportAuthUsers} disabled={exportingUsers}>
              <Download className="mr-2 h-3.5 w-3.5" />
              {exportingUsers ? 'Exporting...' : 'Export project auth users (CSV)'}
            </Button>
          )}
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={usersSearchInput}
                onChange={(e) => setUsersSearchInput(e.target.value)}
                placeholder="Search by email or name…"
                className="h-9 pl-8"
                aria-label="Search users"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={usersPage <= 1 || tabLoading}
                onClick={() => setUsersPage((p) => Math.max(1, p - 1))}
              >
                Prev
              </Button>
              <span className="text-xs text-muted-foreground whitespace-nowrap">
                Page {usersPage.toLocaleString('en-US')} / {usersTotalPages.toLocaleString('en-US')}
                {usersTotal > 0 ? ` · ${usersTotal.toLocaleString('en-US')} total` : ''}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={usersPage >= usersTotalPages || tabLoading}
                onClick={() => setUsersPage((p) => Math.min(usersTotalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        </div>
        {signInStateNotice(usersSignInUnavailable) && !tabLoading && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {signInStateNotice(usersSignInUnavailable)}
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-sm" aria-busy={tabLoading}>
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">Name</th>
                <th className="px-2 py-2">Email</th>
                <th className="px-2 py-2">Sign In</th>
                <th className="px-2 py-2">Organizations</th>
                <th className="px-2 py-2">Package</th>
                <th className="px-2 py-2">Created</th>
                <th className="px-2 py-2">Role</th>
                <th className="px-2 py-2">Status</th>
                <th className="px-2 py-2">Password</th>
              </tr>
            </thead>
            <tbody className={tabLoading && users.length > 0 ? 'opacity-60' : undefined}>
              {users.length === 0 && !tabLoading && (loadedTabs.has('users') || usersLoadFailed) && (
                <tr>
                  <td className="px-2 py-6 text-center text-muted-foreground" colSpan={9}>
                    {usersLoadFailed
                      ? 'Users could not be loaded. Reload the page to try again.'
                      : usersSearchQ
                        ? `No users match “${usersSearchQ}”.`
                        : 'No users.'}
                  </td>
                </tr>
              )}
              {users.length === 0 &&
                !usersLoadFailed &&
                (tabLoading || !loadedTabs.has('users')) &&
                Array.from({ length: 8 }, (_, i) => (
                  <tr key={`skeleton-${i}`} className="h-11 border-b last:border-0" aria-hidden="true">
                    {Array.from({ length: 9 }, (_, c) => (
                      <td key={c} className="px-2 py-2">
                        <Skeleton className="h-3" style={{ width: c < 2 ? `${70 + ((i * 37 + c * 23) % 60)}px` : `${40 + ((i * 13 + c * 29) % 32)}px` }} />
                      </td>
                    ))}
                  </tr>
                ))}
              {users.map((u) => (
                <tr key={u.id} className="border-b last:border-0">
                  <td className="px-2 py-2 font-medium">
                    {u.firstName || u.lastName
                      ? `${u.firstName || ''} ${u.lastName || ''}`.trim()
                      : u.email.split('@')[0]}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">{u.email}</td>
                  <td className="px-2 py-2">
                    {u.signInStateUnavailable ? (
                      <span className="text-xs text-muted-foreground" title="Keycloak did not answer in time for this user.">
                        Unknown
                      </span>
                    ) : (
                    <div className="flex items-center gap-2">
                      {u.signOnMethod === 'google' ? (
                        <GoogleIcon className="h-4 w-4" />
                      ) : u.signOnMethod === 'github' ? (
                        <Github className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <KeyRound className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                      )}
                      <span className="text-xs text-muted-foreground">
                        {u.signOnMethod === 'google' ? 'Google' : u.signOnMethod === 'github' ? 'GitHub' : 'Password'}
                      </span>
                    </div>
                    )}
                  </td>
                  <td className="px-2 py-2">{u._count.teamMembers}</td>
                  <td className="px-2 py-2">
                    {(() => {
                      const p = userPackages.find((x) => x.userId === u.id);
                      if (!p) return 'N/A';
                      return (
                        <FormSelect aria-label={`Package for ${u.email}`}
                          value={p.planName || ''}
                          disabled={savingPackageUserId === u.id || !p.teamId}
                          onChange={async (e) => {
                            const nextPlanName = e.target.value;
                            if (!nextPlanName) return;
                            const nextDisplay = plans.find((x) => x.name === nextPlanName)?.displayName || nextPlanName;
                            if (!(await confirmDialog({
                              title: 'Change package',
                              description: `Move ${u.email} to the ${nextDisplay} package? Limits and billing change immediately.`,
                              confirmText: 'Change package',
                            }))) return;
                            setSavingPackageUserId(u.id);
                            try {
                              const updated = await api.billing.updateManagementUserPackage(u.id, nextPlanName);
                              setUserPackages((prev) =>
                                prev.map((x) =>
                                  x.userId === u.id
                                    ? {
                                        ...x,
                                        planName: updated.planName,
                                        planDisplayName: updated.planDisplayName,
                                        planPriceMonthly: updated.planPriceMonthly,
                                      }
                                    : x,
                                ),
                              );
                              toast.success(`${u.email} package updated`);
                            } catch (err: any) {
                              toast.error(err.message || 'Failed to update package');
                            } finally {
                              setSavingPackageUserId(null);
                            }
                          }}
                          className="text-xs font-medium"
>
                          <option value="" disabled>
                            Select package
                          </option>
                          {plans.map((plan) => (
                            <option key={plan.id} value={plan.name}>
                              {plan.displayName}
                            </option>
                          ))}
                        </FormSelect>
                      );
                    })()}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {formatDate(u.createdAt)}
                  </td>
                  <td className="px-2 py-2">
                    <FormSelect aria-label={`Role for ${u.email}`}
                      value={u.role}
                      disabled={savingRoleUserId === u.id}
                      onChange={async (e) => {
                        const nextRole = e.target.value as (typeof ROLE_OPTIONS)[number];
                        if (!(await confirmDialog({
                          title: 'Change role',
                          description: `Change ${u.email} from ${u.role} to ${nextRole}?`,
                          confirmText: 'Change role',
                          destructive: nextRole === 'ROOT',
                        }))) return;
                        setSavingRoleUserId(u.id);
                        try {
                          const updated = await api.auth.updateManagementUserRole(u.id, nextRole);
                          setUsers((prev) =>
                            prev.map((x) => (x.id === u.id ? { ...x, role: updated.role } : x)),
                          );
                          toast.success(`Role updated to ${updated.role}`);
                        } catch (err: any) {
                          toast.error(err.message || 'Failed to update role');
                        } finally {
                          setSavingRoleUserId(null);
                        }
                      }}
                      className="text-xs font-medium"
>
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </FormSelect>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs ${
                          u.signInStateUnavailable
                            ? 'bg-muted text-muted-foreground'
                            : u.isActive === false
                              ? 'bg-red-100 text-red-700'
                              : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {u.signInStateUnavailable ? 'Unknown' : u.isActive === false ? 'Inactive' : 'Active'}
                      </span>
                      {!u.signInStateUnavailable && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={savingActiveUserId === u.id}
                        onClick={async () => {
                          const next = !(u.isActive !== false);
                          if (!(await confirmDialog({
                            title: next ? 'Activate user' : 'Deactivate user',
                            description: next
                              ? `Let ${u.email} sign in again?`
                              : `Deactivate ${u.email}? They can no longer sign in.`,
                            confirmText: next ? 'Activate' : 'Deactivate',
                            destructive: !next,
                          }))) return;
                          setSavingActiveUserId(u.id);
                          try {
                            const updated = await api.auth.updateManagementUserActive(u.id, next);
                            setUsers((prev) =>
                              prev.map((x) =>
                                x.id === u.id ? { ...x, isActive: updated.isActive } : x,
                              ),
                            );
                            toast.success(
                              updated.isActive
                                ? `${u.email} activated`
                                : `${u.email} deactivated`,
                            );
                          } catch (err: any) {
                            toast.error(err.message || 'Failed to update user status');
                          } finally {
                            setSavingActiveUserId(null);
                          }
                        }}
                      >
                        {u.isActive === false ? 'Activate' : 'Deactivate'}
                      </Button>
                      )}
                      {u.lockedUntil && new Date(u.lockedUntil) > new Date() && (
                        <>
                          <span
                            className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-700 dark:bg-amber-900/40 dark:text-amber-400"
                            title={`Locked after too many failed logins until ${formatDateTime(u.lockedUntil)}`}
                          >
                            Locked
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={unlockingUserId === u.id}
                            onClick={async () => {
                              setUnlockingUserId(u.id);
                              try {
                                await api.auth.unlockManagementUser(u.id);
                                setUsers((prev) =>
                                  prev.map((x) =>
                                    x.id === u.id ? { ...x, lockedUntil: null } : x,
                                  ),
                                );
                                toast.success(`${u.email} unlocked`);
                              } catch (err: any) {
                                toast.error(err.message || 'Failed to unlock user');
                              } finally {
                                setUnlockingUserId(null);
                              }
                            }}
                          >
                            {unlockingUserId === u.id ? 'Unlocking…' : 'Unlock'}
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    {u.signOnMethod !== 'local' ? (
                      <span
                        className="inline-block cursor-not-allowed whitespace-nowrap rounded-md border border-muted px-3 py-1.5 text-xs text-muted-foreground"
                        title={`Password reset is disabled because this user signed up with ${u.signOnMethod}.`}
                      >
                        Reset Password
                      </span>
                    ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="whitespace-nowrap"
                      onClick={() => {
                        setPasswordDialogUser(u);
                        setNewPassword('');
                      }}
                    >
                      Reset Password
                    </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {activeTab === 'plans' && (managementPermissions?.canManagePlans || isRoot) && (
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold">Pricing Plans</h2>
            <p className="text-sm text-muted-foreground">
              Edit the rows, then press Save Changes. A limit left empty means unlimited.
            </p>
          </div>
          <Button onClick={handleSavePlanChanges} disabled={savingAllPlans || !!savingPlanName || !plansDirty}>
            {savingAllPlans ? 'Saving...' : plansDirty ? 'Save Changes' : 'No changes'}
          </Button>
        </div>
        <div className="grid gap-2 rounded-lg border p-3 md:grid-cols-4">
          <Input
            placeholder="plan-name (e.g. enterprise)"
            value={newPlan.name}
            onChange={(e) => setNewPlan((p) => ({ ...p, name: e.target.value }))}
          />
          <Input
            placeholder="Display name"
            value={newPlan.displayName}
            onChange={(e) => setNewPlan((p) => ({ ...p, displayName: e.target.value }))}
          />
          <Input
            type="number"
            placeholder="Monthly USD"
            value={newPlan.priceMonthlyDollars}
            onChange={(e) => setNewPlan((p) => ({ ...p, priceMonthlyDollars: e.target.value }))}
          />
          <Button onClick={handleCreatePlan} disabled={creatingPlan}>
            {creatingPlan ? 'Creating...' : 'Add New Plan'}
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1320px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">Plan Name</th>
                <th className="px-2 py-2">Price Monthly (USD)</th>
                <th className="px-2 py-2">Projects</th>
                <th className="px-2 py-2">Storage (MB/GB)</th>
                <th className="px-2 py-2">DB Size (MB/GB)</th>
                <th className="px-2 py-2">Organization Members</th>
                <th className="px-2 py-2">API Req / Mo</th>
                <th className="px-2 py-2">Bandwidth (MB/GB)</th>
                <th className="px-2 py-2">Public</th>
                <th className="px-2 py-2">Delete</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr
                  key={p.id}
                  className={`border-b last:border-0 ${isPlanDraftDirty(p, planDrafts[p.id]) ? 'bg-warning-subtle' : ''}`}
                >
                  {(() => {
                    const d = planDrafts[p.id] ?? planToDraft(p);
                    return (
                      <>
                  <td className="px-2 py-2">
                    <Input
                      value={d.displayName}
                      aria-label={`${p.displayName}: Display name`}
                      className="h-8 w-40"
                      onChange={(e) =>
                        setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, displayName: e.target.value } }))
                      }
                      disabled={savingPlanName === p.name}
                    />
                  </td>
                  <td className="px-2 py-2">
                    <Input
                      type="number"
                      value={d.priceMonthlyDollars}
                      aria-label={`${p.displayName}: Monthly price (USD)`}
                      className="h-8 w-24"
                      onChange={(e) =>
                        setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, priceMonthlyDollars: e.target.value } }))
                      }
                      disabled={savingPlanName === p.name}
                    />
                  </td>
                  <td className="px-2 py-2">
                    <Input
                      type="number"
                      value={d.maxProjects}
                      aria-label={`${p.displayName}: Projects`}
                      placeholder="Unlimited"
                      className="h-8 w-28"
                      onChange={(e) =>
                        setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxProjects: e.target.value } }))
                      }
                      disabled={savingPlanName === p.name}
                    />
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex gap-2">
                      <Input
                        type="number"
                        value={d.maxStorageValue}
                      aria-label={`${p.displayName}: Storage`}
                        placeholder="Unlimited"
                        className="h-8 w-28"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxStorageValue: e.target.value } }))
                        }
                      />
                      <FormSelect
                        value={d.maxStorageUnit}
                      aria-label={`${p.displayName}: Storage unit`}
                        className="h-8 text-xs"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxStorageUnit: e.target.value as ByteUnit } }))
                        }
>
                        {BYTE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                      </FormSelect>
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex gap-2">
                      <Input
                        type="number"
                        value={d.maxDbValue}
                      aria-label={`${p.displayName}: DB size`}
                        placeholder="Unlimited"
                        className="h-8 w-28"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxDbValue: e.target.value } }))
                        }
                      />
                      <FormSelect
                        value={d.maxDbUnit}
                      aria-label={`${p.displayName}: DB size unit`}
                        className="h-8 text-xs"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxDbUnit: e.target.value as ByteUnit } }))
                        }
>
                        {BYTE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                      </FormSelect>
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <Input
                      type="number"
                      value={d.maxTeamMembers}
                      aria-label={`${p.displayName}: Organization members`}
                      placeholder="Unlimited"
                      className="h-8 w-28"
                      onChange={(e) =>
                        setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxTeamMembers: e.target.value } }))
                      }
                      disabled={savingPlanName === p.name}
                    />
                  </td>
                  <td className="px-2 py-2">
                    <Input
                      type="number"
                      value={d.maxApiRequests}
                      aria-label={`${p.displayName}: API requests per month`}
                      placeholder="Unlimited"
                      className="h-8 w-28"
                      onChange={(e) =>
                        setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxApiRequests: e.target.value } }))
                      }
                      disabled={savingPlanName === p.name}
                    />
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex gap-2">
                      <Input
                        type="number"
                        value={d.maxBandwidthValue}
                      aria-label={`${p.displayName}: Bandwidth`}
                        placeholder="Unlimited"
                        className="h-8 w-28"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxBandwidthValue: e.target.value } }))
                        }
                      />
                      <FormSelect
                        value={d.maxBandwidthUnit}
                      aria-label={`${p.displayName}: Bandwidth unit`}
                        className="h-8 text-xs"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxBandwidthUnit: e.target.value as ByteUnit } }))
                        }
>
                        {BYTE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                      </FormSelect>
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <label className="inline-flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={d.isPublic}
                        aria-label={`${p.displayName}: Public`}
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, isPublic: e.target.checked } }))
                        }
                        disabled={savingPlanName === p.name}
                      />
                      {d.isPublic ? 'Yes' : 'No'}
                    </label>
                  </td>
                  <td className="px-2 py-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-red-600 hover:text-red-700"
                      disabled={p.name === 'free' || (p.subscriptionCount ?? 0) > 0}
                      title={
                        (p.subscriptionCount ?? 0) > 0
                          ? `${p.subscriptionCount} organization(s) are on this plan; move them to another plan first.`
                          : undefined
                      }
                      onClick={async () => {
                        if (p.name === 'free') return;
                        const ok = await confirmDialog({
                          title: 'Delete plan',
                          description: `Delete "${p.displayName}" plan? This cannot be undone.`,
                          confirmText: 'Delete plan',
                          destructive: true,
                        });
                        if (!ok) return;
                        try {
                          const res = await api.billing.deleteManagementPlan(p.name);
                          toast.success(`${res.deletedPlan} deleted.`);
                          await loadTabData('plans', true);
                        } catch (err: any) {
                          toast.error(err.message || 'Failed to delete plan');
                        }
                      }}
                    >
                      Delete
                    </Button>
                  </td>
                      </>
                    );
                  })()}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {activeTab === 'plans' && isRoot && <LaunchPricingCard />}

      {activeTab === 'organizations' && (managementPermissions?.canManageTeams || isRoot) && (
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Organizations</h2>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-56">
              <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={teamSearch}
                onChange={(e) => setTeamSearch(e.target.value)}
                placeholder="Search name, owner, id…"
                className="h-8 pl-8 text-xs"
                aria-label="Search organizations"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Sort
              <FormSelect
                value={teamSort}
                onChange={(e) => setTeamSort(e.target.value as typeof teamSort)}
                className="h-8 text-xs"
>
                <option value="newest">Newest</option>
                <option value="name">Name</option>
                <option value="projects">Most projects</option>
                <option value="members">Most members</option>
              </FormSelect>
            </label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Kind
              <FormSelect
                value={teamKindFilter}
                onChange={(e) => setTeamKindFilter(e.target.value)}
                className="h-8 text-xs"
>
                <option value="all">All</option>
                <option value="PERSONAL">Personal</option>
                {SELECTABLE_ORGANIZATION_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>{tKind(`${k.value}.label`)}</option>
                ))}
              </FormSelect>
            </label>
            {isRoot && (
              <label
                className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                title="Switches the organization pages, the creation wizard and the header switcher on for every dashboard user within 30 seconds. The API routes are always on."
              >
                <Switch aria-label="Organizations UI"
                  checked={!!featureFlags?.organizations_ui}
                  disabled={featureFlags === null || savingFlag}
                  onCheckedChange={(next) => void changeGlobalFlag('organizations_ui', 'Organization pages', next, next ? 'Organization pages switched on' : 'Organization pages switched off')}
                />
                Organization pages in the dashboard
              </label>
            )}
            {isRoot && (
              <label
                className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                title="Phase 1 of the simplification: one sidebar, grouped project menu, Connect button, ⌘K. On for everyone within 30 seconds; off brings the current navigation back."
              >
                <Switch aria-label="New navigation"
                  checked={!!featureFlags?.nav_v2}
                  disabled={featureFlags === null || savingFlag}
                  onCheckedChange={(next) => void changeGlobalFlag('nav_v2', 'New navigation', next, next ? 'New navigation switched on for everyone' : 'New navigation switched off')}
                />
                New navigation (nav_v2) for everyone
              </label>
            )}
            {isRoot && profile?.id && (
              <button
                type="button"
                className="rounded-md border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={flagUsers === null || savingFlag}
                title="Try the new navigation on this account only, ahead of everyone. Reload the dashboard afterwards."
                onClick={async () => {
                  if (!flagUsers) return;
                  const mine = flagUsers.nav_v2.includes(profile.id);
                  const next = mine ? flagUsers.nav_v2.filter((id) => id !== profile.id) : [...flagUsers.nav_v2, profile.id];
                  setSavingFlag(true);
                  try {
                    const users = await api.features.setUsers('nav_v2', next);
                    setFlagUsers(users);
                    toast.success(mine ? 'New navigation off for your account' : 'New navigation on for your account (reload the dashboard)');
                  } catch (err: any) {
                    toast.error(err?.message || 'Could not change the flag');
                  } finally {
                    setSavingFlag(false);
                  }
                }}
              >
                {flagUsers?.nav_v2.includes(profile.id) ? 'New navigation: on for me' : 'New navigation: try it on my account'}
                {flagUsers && flagUsers.nav_v2.length > 0 && <> ({flagUsers.nav_v2.length} enrolled)</>}
              </button>
            )}
            {isRoot && (
              <label
                className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                title="Automatic page tours, the header Tour button and the Account card. On for everyone within 30 seconds; off hides them again."
              >
                <Switch aria-label="Guided tours"
                  checked={!!featureFlags?.guided_tours}
                  disabled={featureFlags === null || savingFlag}
                  onCheckedChange={(next) => void changeGlobalFlag('guided_tours', 'Guided tours', next, next ? 'Guided tours switched on for everyone' : 'Guided tours switched off')}
                />
                Guided tours for everyone
              </label>
            )}
            {isRoot && profile?.id && (
              <button
                type="button"
                className="rounded-md border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={flagUsers === null || savingFlag}
                title="Try guided tours on this account only, ahead of everyone. Reload the dashboard afterwards."
                onClick={async () => {
                  if (!flagUsers) return;
                  const current = flagUsers.guided_tours ?? [];
                  const mine = current.includes(profile.id);
                  const next = mine ? current.filter((id) => id !== profile.id) : [...current, profile.id];
                  setSavingFlag(true);
                  try {
                    const users = await api.features.setUsers('guided_tours', next);
                    setFlagUsers(users);
                    toast.success(mine ? 'Guided tours off for your account' : 'Guided tours on for your account (reload the dashboard)');
                  } catch (err: any) {
                    toast.error(err?.message || 'Could not change the flag');
                  } finally {
                    setSavingFlag(false);
                  }
                }}
              >
                {flagUsers?.guided_tours?.includes(profile.id) ? 'Guided tours: on for me' : 'Guided tours: try it on my account'}
                {flagUsers && (flagUsers.guided_tours?.length ?? 0) > 0 && <> ({flagUsers.guided_tours.length} enrolled)</>}
              </button>
            )}
            {isRoot && profile?.id && (
              <button
                type="button"
                className="rounded-md border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={flagUsers === null || savingFlag}
                title="Try the new AI assistant panel on this account only, ahead of everyone. Reload the dashboard afterwards."
                onClick={async () => {
                  if (!flagUsers) return;
                  const current = flagUsers.ai_panel_v2 ?? [];
                  const mine = current.includes(profile.id);
                  const next = mine ? current.filter((id) => id !== profile.id) : [...current, profile.id];
                  setSavingFlag(true);
                  try {
                    const users = await api.features.setUsers('ai_panel_v2', next);
                    setFlagUsers(users);
                    toast.success(mine ? 'New AI panel off for your account' : 'New AI panel on for your account (reload the dashboard)');
                  } catch (err: any) {
                    toast.error(err?.message || 'Could not change the flag');
                  } finally {
                    setSavingFlag(false);
                  }
                }}
              >
                {flagUsers?.ai_panel_v2?.includes(profile.id) ? 'New AI panel: on for me' : 'New AI panel: try it on my account'}
                {flagUsers && (flagUsers.ai_panel_v2?.length ?? 0) > 0 && <> ({flagUsers.ai_panel_v2.length} enrolled)</>}
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">Organization</th>
                <th className="px-2 py-2">Kind</th>
                <th className="px-2 py-2">Plan</th>
                <th className="px-2 py-2">Owner</th>
                <th className="px-2 py-2">Members</th>
                <th className="px-2 py-2">Projects</th>
                <th className="px-2 py-2">Public id</th>
                <th className="px-2 py-2">Created</th>
                <th className="px-2 py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleTeams.length === 0 && loadedTabs.has('organizations') && (
                <tr>
                  <td className="px-2 py-6 text-center text-muted-foreground" colSpan={9}>
                    No organizations match.
                  </td>
                </tr>
              )}
              {visibleTeams.map((t) => (
                <tr key={t.id} className="border-b last:border-0">
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2 font-medium">
                      {t.name}
                      {t.isInternal && (
                        <Badge
                          variant="warning"
                          title="Internal organization: left out of the customer KPIs (MRR, paying organizations, customer counts, capacity profile)"
                          data-testid={`internal-badge-${t.id}`}
                        >
                          Internal
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">{t.slug}</div>
                  </td>
                  <td className="px-2 py-2"><OrganizationKindBadge kind={t.kind ?? (t.isPersonal ? 'PERSONAL' : 'COMPANY')} /></td>
                  <td className="px-2 py-2">{t.plan?.displayName ?? <span className="text-muted-foreground">—</span>}</td>
                  <td className="px-2 py-2">
                    {t.owner ? `${getDisplayName({ firstName: t.owner.firstName, lastName: t.owner.lastName, email: t.owner.email })} (${t.owner.email})` : 'N/A'}
                  </td>
                  <td className="px-2 py-2">{t.memberCount}</td>
                  <td className="px-2 py-2">
                    {t.projectCount}
                    {(t.projectsDeactivated ?? 0) > 0 && (
                      <span className="ml-1 text-xs text-muted-foreground" title="Active · Deactivated">
                        ({t.projectsAwake ?? 0} · {t.projectsDeactivated} deactivated)
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2 font-mono text-xs text-muted-foreground" title={t.organizationMigratedAt ? `Migrated ${formatDate(t.organizationMigratedAt)}` : 'Not migrated yet'}>
                    {t.publicId ?? '—'}
                    {!t.organizationMigratedAt && <span className="ml-1 text-amber-600">·</span>}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {formatDate(t.createdAt)}
                  </td>
                  <td className="px-2 py-2">
                    {isRoot && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="mr-2"
                        disabled={internalTeamId === t.id}
                        data-testid={`internal-toggle-${t.id}`}
                        onClick={async () => {
                          const next = !t.isInternal;
                          const ok = await confirmDialog({
                            title: next ? 'Mark organization as internal' : 'Mark organization as customer',
                            description: next
                              ? `Mark "${t.name}" as internal? It is removed from the customer KPIs: contracted MRR, paying organizations, customer counts and the capacity profile no longer include it (its projects and subscriptions too). It stays visible, counted on the "Internal (excluded from KPIs)" line, and nothing about its billing or its members changes.`
                              : `Mark "${t.name}" as a customer organization again? It is counted in the customer KPIs (contracted MRR, paying organizations, customer counts and the capacity profile) from now on.`,
                            confirmText: next ? 'Mark internal' : 'Mark as customer',
                          });
                          if (!ok) return;
                          setInternalTeamId(t.id);
                          try {
                            await api.console.setTeamInternal(t.id, next);
                            setTeams((prev) => prev.map((x) => (x.id === t.id ? { ...x, isInternal: next } : x)));
                            toast.success(next ? `"${t.name}" is now internal (excluded from customer KPIs)` : `"${t.name}" is now counted as a customer`);
                          } catch (err: any) {
                            toast.error(err?.message || 'Could not change the organization');
                          } finally {
                            setInternalTeamId(null);
                          }
                        }}
                      >
                        {internalTeamId === t.id ? 'Saving...' : t.isInternal ? 'Mark as customer' : 'Mark internal'}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-red-600 hover:text-red-700"
                      disabled={deletingTeamId === t.id || t.projectCount > 0}
                      title={
                        t.projectCount > 0
                          ? 'Delete projects first to remove this organization'
                          : undefined
                      }
                      onClick={async () => {
                        const ok = await confirmDialog({
                          title: 'Delete organization',
                          description: `Delete "${t.name}"? This action cannot be undone.`,
                          confirmText: 'Delete organization',
                          destructive: true,
                        });
                        if (!ok) return;
                        setDeletingTeamId(t.id);
                        try {
                          await api.auth.deleteManagementTeam(t.id);
                          setTeams((prev) => prev.filter((x) => x.id !== t.id));
                          toast.success(`Organization "${t.name}" deleted`);
                        } catch (err: any) {
                          toast.error(err.message || 'Failed to delete organization');
                        } finally {
                          setDeletingTeamId(null);
                        }
                      }}
                    >
                      {deletingTeamId === t.id ? 'Deleting...' : 'Delete'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {activeTab === 'audit' && (managementPermissions?.canViewAuditLogs || isRoot) && (
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Audit Logs</h2>
          <p className="text-xs text-muted-foreground">
            {auditRowsCurrent
              ? `${auditTotalExact ? '' : 'about '}${auditTotal.toLocaleString('en-US')} records · Page ${auditPage.toLocaleString('en-US')} of ${auditTotalExact ? auditTotalPages.toLocaleString('en-US') : `${auditTotalPages.toLocaleString('en-US')}+`}${auditLoading ? ' · loading…' : ''}`
              : auditLoading
                ? 'Loading…'
                : auditError
                  ? 'Not loaded'
                  : ''}
          </p>
        </div>
        {auditRowsCurrent && auditWindowDays !== null && (
          <p className="text-xs text-muted-foreground" data-testid="audit-search-window">
            Searching the last {auditWindowDays} days. Pick a start date to search further back.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Input
            value={auditSearch}
            onChange={(e) => setAuditSearch(e.target.value)}
            placeholder="Search action, actor, resource, trace id..."
            className="h-9 w-full max-w-sm"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              From
              <DateInput aria-label="From date" value={auditDateFrom} onChange={setAuditDateFrom} className="h-9" />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              To
              <DateInput aria-label="To date" value={auditDateTo} onChange={setAuditDateTo} className="h-9" />
            </label>
            <FormSelect aria-label="Severity filter"
              value={auditSeverityFilter}
              onChange={(e) =>
                setAuditSeverityFilter(
                  e.target.value as 'ALL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
                )
              }
              className="h-9"
>
              <option value="ALL">Severity: All</option>
              <option value="LOW">Severity: Low</option>
              <option value="MEDIUM">Severity: Medium</option>
              <option value="HIGH">Severity: High</option>
              <option value="CRITICAL">Severity: Critical</option>
            </FormSelect>
            <FormSelect aria-label="Result filter"
              value={auditResultFilter}
              onChange={(e) =>
                setAuditResultFilter(e.target.value as 'ALL' | 'SUCCESS' | 'FAILED')
              }
              className="h-9"
>
              <option value="ALL">Result: All</option>
              <option value="SUCCESS">Result: Success</option>
              <option value="FAILED">Result: Failed</option>
            </FormSelect>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setAuditSearch('');
                setAuditDateFrom('');
                setAuditDateTo('');
                setAuditSeverityFilter('ALL');
                setAuditResultFilter('ALL');
                setAuditPage(1);
              }}
            >
              Clear Filters
            </Button>
          </div>
        </div>
        <div className="max-h-[70vh] overflow-y-auto overflow-x-auto rounded-md border">
          <table className="w-full min-w-[1220px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2" title="Shown in your browser's time zone">
                  Time{' '}
                  <span className="font-normal">
                    ({(() => {
                      try {
                        return Intl.DateTimeFormat().resolvedOptions().timeZone;
                      } catch {
                        return 'local time';
                      }
                    })()})
                  </span>
                </th>
                <th className="px-2 py-2">Severity</th>
                <th className="px-2 py-2">Result</th>
                <th className="px-2 py-2">Action</th>
                <th className="px-2 py-2">Actor</th>
                <th className="px-2 py-2">Resource</th>
                <th className="px-2 py-2">Trace ID</th>
              </tr>
            </thead>
            <tbody>
              {auditError && !auditLoading ? (
                <tr>
                  <td className="px-2 py-6 text-center" colSpan={7} role="alert">
                    <p className="text-sm text-destructive">Audit logs could not be loaded: {auditError}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => void fetchAuditLogs(auditPage)}
                    >
                      Retry
                    </Button>
                  </td>
                </tr>
              ) : visibleAuditLogs.length === 0 ? (
                <tr>
                  <td className="px-2 py-6 text-center text-muted-foreground" colSpan={7}>
                    {auditRangeInvalid
                      ? 'The "From" date is after the "To" date.'
                      : auditLoading || auditShownKey === null
                        ? 'Loading…'
                        : 'No matching audit records.'}
                  </td>
                </tr>
              ) : (
                visibleAuditLogs.map((log) => (
                  <tr key={log.id} className="border-b last:border-0">
                    <td className="px-2 py-2 text-muted-foreground">
                      {formatDateTime(log.createdAt)}
                    </td>
                    <td className="px-2 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs ${
                          log.severity === 'CRITICAL'
                            ? 'bg-red-100 text-red-700'
                            : log.severity === 'HIGH'
                              ? 'bg-orange-100 text-orange-700'
                              : log.severity === 'MEDIUM'
                                ? 'bg-amber-100 text-amber-700'
                                : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {log.severity}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs ${
                          log.success ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {log.success ? 'SUCCESS' : 'FAILED'}
                      </span>
                    </td>
                    <td className="max-w-[280px] px-2 py-2">
                      <button
                        type="button"
                        className="w-full truncate text-left font-medium hover:underline"
                        title={`${log.action} — click for details`}
                        onClick={() => setAuditActionPreview({ log })}
                      >
                        {humanizeCode(log.action)}
                      </button>
                    </td>
                    <td className="max-w-[220px] px-2 py-2">
                      {log.actorDisplayName ? (
                        <div className="truncate text-xs" title={log.actorDisplayName}>
                          {log.actorDisplayName}
                        </div>
                      ) : (
                        <CopyableId value={log.actorUserId} label="Actor ID" />
                      )}
                    </td>
                    <td className="max-w-[240px] px-2 py-2">
                      {log.resourceDisplayName ? (
                        <div className="truncate text-xs text-muted-foreground" title={log.resourceDisplayName}>
                          {log.resourceDisplayName}
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                          {log.resourceType}
                          {log.resourceId ? (
                            <>
                              :<CopyableId value={log.resourceId} label="Resource ID" />
                            </>
                          ) : null}
                        </div>
                      )}
                    </td>
                    <td className="max-w-[260px] truncate px-2 py-2">
                      <CopyableId value={log.traceId} label="Trace ID" />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {auditTotalPages > 1 && (
          <div className="flex items-center justify-between pt-2">
            <p className="text-xs text-muted-foreground">
              Showing {(((auditPage - 1) * AUDIT_PAGE_SIZE) + 1).toLocaleString('en-US')}–{Math.min(auditPage * AUDIT_PAGE_SIZE, auditTotal).toLocaleString('en-US')} of {auditTotal.toLocaleString('en-US')}
            </p>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage <= 1 || auditLoading}
                onClick={() => fetchAuditLogs(1)}
              >
                First
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage <= 1 || auditLoading}
                onClick={() => fetchAuditLogs(auditPage - 1)}
              >
                Prev
              </Button>
              <span className="px-2 text-sm">
                {auditPage.toLocaleString('en-US')} / {auditTotalPages.toLocaleString('en-US')}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage >= auditTotalPages || auditLoading}
                onClick={() => fetchAuditLogs(auditPage + 1)}
              >
                Next
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage >= auditTotalPages || auditLoading}
                onClick={() => fetchAuditLogs(auditTotalPages)}
              >
                Last
              </Button>
            </div>
          </div>
        )}
      </section>
      )}

      </div>

      <Dialog
        open={!!auditActionPreview}
        onOpenChange={(open) => {
          if (!open) setAuditActionPreview(null);
        }}
      >
        <DialogContent aria-describedby={undefined} className="max-w-lg">
          <DialogTitle>Audit Action</DialogTitle>
          <div className="space-y-3">
            {(() => {
              const log = auditActionPreview?.log;
              if (!log) return null;
              const actor = userById.get(log.actorUserId);
              const metadata = (log.metadataJson || {}) as Record<string, unknown>;
              // rows written before the fix hold the string "JsonNull" for an absent value
              const nested =
                metadata.metadata && typeof metadata.metadata === 'object'
                  ? (metadata.metadata as Record<string, unknown>)
                  : undefined;
              const method = typeof metadata.method === 'string' ? metadata.method : null;
              const url = typeof metadata.url === 'string' ? metadata.url : null;
              const statusCode =
                typeof metadata.statusCode === 'number'
                  ? metadata.statusCode
                  : typeof metadata.statusCode === 'string'
                    ? Number(metadata.statusCode)
                    : null;
              const latencyMs =
                typeof metadata.latencyMs === 'number'
                  ? metadata.latencyMs
                  : typeof metadata.latencyMs === 'string'
                    ? Number(metadata.latencyMs)
                    : null;

              const fromUrl = extractUrlEntity(url || undefined);
              const teamId =
                (typeof nested?.teamId === 'string' ? nested.teamId : null) || fromUrl.teamId;
              const projectId =
                (typeof nested?.projectId === 'string' ? nested.projectId : null) || fromUrl.projectId;
              const teamName = teamId ? teamById.get(teamId)?.name : null;
              const projectName = projectId
                ? deletionReasonByProjectId.get(projectId)?.projectName || null
                : null;

              return (
                <>
                  <div className="rounded-md border bg-muted/30 p-3">
                    <p className="break-all text-sm font-semibold" title={log.action}>{humanizeCode(log.action)}</p>
                  </div>

                  <div className="grid gap-2 text-sm">
                    <p>
                      <span className="font-medium">Who:</span>{' '}
                      {log.actorDisplayName ||
                        (actor
                          ? `${getDisplayName({ firstName: actor.firstName, lastName: actor.lastName, email: actor.email })}${actor.email ? ` (${actor.email})` : ''}`
                          : log.actorUserId)}
                    </p>
                    <p><span className="font-medium">When:</span> {formatDateTime(log.createdAt)}</p>
                    <p><span className="font-medium">Organization:</span> {teamName || '-'} {teamId ? `(${teamId})` : ''}</p>
                    <p><span className="font-medium">Project:</span> {projectName || '-'} {projectId ? `(${projectId})` : ''}</p>
                    <p>
                      <span className="font-medium">Resource:</span>{' '}
                      {log.resourceDisplayName ||
                        `${log.resourceType}${log.resourceId ? `:${log.resourceId}` : ''}`}
                    </p>
                    <p><span className="font-medium">Trace:</span> <span className="font-mono text-xs">{log.traceId}</span></p>
                    {(method || url) && (
                      <p><span className="font-medium">HTTP:</span> {method} {url} {statusCode ? `(${statusCode})` : ''}</p>
                    )}
                    <p><span className="font-medium">Latency:</span> {Number.isFinite(latencyMs as number) ? `${latencyMs} ms` : '-'}</p>
                  </div>

                  {nested && (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">Extra Metadata</p>
                      <pre className="max-h-48 overflow-auto rounded-md border bg-muted/20 p-2 text-xs">
                        {JSON.stringify(nested, null, 2)}
                      </pre>
                    </div>
                  )}
                </>
              );
            })()}
            <div className="rounded-md border bg-muted/10 p-2">
              <p className="text-xs text-muted-foreground">
                Log ID: {auditActionPreview?.log.id}
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!passwordDialogUser}
        onOpenChange={(open) => {
          if (!open) {
            setPasswordDialogUser(null);
            setNewPassword('');
          }
        }}
      >
        <DialogContent aria-describedby={undefined} className="max-w-md">
          <DialogTitle>Reset User Password</DialogTitle>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {passwordDialogUser?.email}
            </p>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Input
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Enter new password"
                  className="pr-10"
                />
                <button
                  type="button"
                  aria-label="Copy password"
                  title="Copy password"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={async () => {
                    if (!newPassword) {
                      toast.error('No password to copy');
                      return;
                    }
                    try {
                      await navigator.clipboard.writeText(newPassword);
                      toast.success('Password copied');
                    } catch {
                      toast.error('Could not copy password');
                    }
                  }}
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
              <Button type="button" variant="outline" onClick={generatePassword}>
                Generate Password
              </Button>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => {
                  setPasswordDialogUser(null);
                  setNewPassword('');
                }}
              >
                Cancel
              </Button>
              <Button onClick={handleResetPassword} disabled={savingPassword}>
                {savingPassword ? 'Saving...' : 'Reset Password'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
