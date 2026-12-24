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
import { A3_TO_A2, countryName } from '@/lib/country-names';
import { formatChartDate, utcTimeWithLocal } from '@/lib/chart-dates';
import { StatCard } from '@/components/console/ui';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useDashboard } from '@/lib/dashboard-context';
import { api } from '@/lib/api';
import { isPlanDraftDirty, planChanges, planToDraft, priceInCents, type ByteUnit, type PlanChanges, type PlanDraft } from '@/lib/plan-draft';
import { planDraftProblem } from '@/lib/plan-draft-problem';
import { strongPassword } from '@/lib/strong-password';
import { auditFilterKey } from '@/lib/audit-log-filters';
import { getDisplayName } from '@/lib/display-name';
import { useTranslations } from 'next-intl';
import { SELECTABLE_ORGANIZATION_KINDS } from '@/components/organization-kind';
import { OrganizationKindBadge } from '@/components/organization-kind-badge';
import { Switch } from '@/components/ui/switch';
import type { FeatureFlags, FeatureFlagManagement, TextCodes } from '@/lib/types';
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
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { CopyableId } from '@/components/ui/copyable-id';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { RootAlertsPanel } from '@/components/root-alerts-on-demand';
import { QuickbooksTab } from '@/components/quickbooks-tab';
import { LaunchPricingCard } from '@/components/launch-pricing-card';
import { tabFromSearch, type AdminTab } from '@/lib/admin-tabs';
import { formatDate, formatDateTime, formatNumber, formatPercent, humanizeCode, uiLocale } from '@/lib/format';
import { formatPlanPrice } from '@/lib/billing-format';
import { formatUsd } from '@/lib/format-usd';
import { monthName } from '@/components/console/console-time';
import { errorText } from '@/lib/i18n/error-text';
import { FormSelect } from '@/components/ui/form-select';
import { known } from '@/lib/i18n/known-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

const ROLE_OPTIONS = ['USER', 'ADMIN', 'ROOT'] as const;
const BYTE_UNITS = ['MB', 'GB'] as const;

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

// The old ?tab=infraCosts link now lives at /console/costs; the page redirects there.
const LEGACY_COSTS_TAB = 'infraCosts';

// Granting these hands a role control over customer accounts, plans or billing, so it is confirmed.
const SENSITIVE_PERMISSIONS = new Set<string>(['canManageUsers', 'canManagePlans', 'canManageUserPackages']);

/** The metrics of the Analytics summary that have a text in the catalog (marketing-insights.service.ts asks for these). */
const GA_METRICS = ['sessions', 'activeUsers', 'screenPageViews', 'newUsers', 'bounceRate', 'averageSessionDuration', 'engagedSessions'] as const;

// The email reports: when they are sent and what they hold. The keys are those of the API and of the catalog.
const REPORT_SCHEDULES = ['daily', 'weekly', 'monthly', 'yearly'] as const;
const REPORT_CONTENTS = ['newUsers', 'newProjects', 'deletedProjects', 'newTeams', 'deletedTeams', 'searchConsole', 'analytics', 'stripe'] as const;

/** Search Console's country code in the language of the interface; countryName() alone is English. */
function countryLabel(code: string): string {
  const upper = code.trim().toUpperCase();
  const region = A3_TO_A2[upper] ?? (upper.length === 2 ? upper : null);
  try {
    return (region && new Intl.DisplayNames([uiLocale()], { type: 'region' }).of(region)) || countryName(code);
  } catch {
    return countryName(code);
  }
}

const ROLE_PERMISSION_COLUMNS = [
  'canAccessManagement',
  'canManageUsers',
  'canManageTeams',
  'canManagePlans',
  'canManageUserPackages',
  'canModerateFeedback',
  'canViewAuditLogs',
  'canViewRootAlerts',
] as const;

export default function ManagementPage() {
  const tKind = useTranslations('organizations.kind');
  const tPage = useTranslations('consoleAdmin');
  const tUsers = useTranslations('consoleAdminUsers');
  const tPlans = useTranslations('consoleAdminPlans');
  const tOrgs = useTranslations('consoleAdminOrganizations');
  const tAudit = useTranslations('consoleAdminAudit');
  const tPerms = useTranslations('consoleAdminPermissions');
  const tTraffic = useTranslations('consoleAdminTraffic');
  const tStripe = useTranslations('consoleAdminStripe');
  const tReports = useTranslations('consoleAdminReports');
  const tErrors = useTranslations('errors');
  const tTrash = useTranslations('trash');
  // The two loaders below are effect dependencies: with a translator in their lists a change of language
  // would load again, so they read the texts from here.
  const loadText = useRef({ tErrors, tPage, tAudit });
  loadText.current = { tErrors, tPage, tAudit };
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
      if (errors > 0) toast.warning(tUsers('export.partial', { count: errors }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tUsers('export.failed') }));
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
  const serverTexts = useServerTexts(Boolean(gscData || gaData || distData || stripeData));
  /** What the API says about a source that is not set up or did not answer. */
  const insight = (english: string | undefined, answer: { textCodes?: TextCodes }) => (english ? serverTexts.line(english, answer.textCodes) : '');
  /** Why a project was deleted: a reason of the delete dialog, or one the API gives itself. */
  const deletionReason = (code: string, english: string) => known(tTrash, 'reasons', code, known(tAudit, 'deletions.reason', code, english));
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
      setAuditError(errorText(err, loadText.current.tErrors, { fallback: loadText.current.tAudit('logs.unreachable') }));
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
      toast.error(errorText(err, tErrors, { fallback: tPage('loadFailed') }));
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
          setGscData({ configured: true, error: errorText(e, tErrors, { fallback: tTraffic('searchConsole.fetchFailed') }) } as any);
        }
      } else if (tab === 'analytics' && canAccessManagement) {
        try {
          const data = await api.auth.managementAnalyticsTraffic();
          setGaData(data);
        } catch (e: any) {
          setGaData({ configured: true, error: errorText(e, tErrors, { fallback: tTraffic('analytics.fetchFailed') }) } as any);
        }
        try {
          setDistData(await api.auth.managementDistribution());
        } catch (e: any) {
          setDistData({ error: errorText(e, tErrors, { fallback: tTraffic('distribution.fetchFailed') }) } as any);
        }
      } else if (tab === 'stripe' && (managementPermissions?.canManagePlans || isRoot)) {
        try {
          const data = await api.billing.managementStripeOverview();
          setStripeData(data);
        } catch (e: any) {
          setStripeData({ configured: false, error: errorText(e, tErrors, { fallback: tStripe('fetchFailed') }) });
        }
      } else if (tab === 'emailReports' && (managementPermissions?.canManagePlans || isRoot)) {
        // A failed read goes to the tab's error line: an empty form would show every report as switched off.
        setEmailReportsConfig(await api.billing.managementEmailReports());
      }
      setLoadedTabs((prev) => new Set(prev).add(tab));
    } catch (err: any) {
      setTabLoadError(errorText(err, tErrors, { fallback: tPage('loadFailed') }));
      toast.error(errorText(err, tErrors, { fallback: tPage('loadFailed') }));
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
        toast.error(errorText(err, loadText.current.tErrors, { fallback: loadText.current.tPage('loadFailed') }));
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
    setNewPassword(strongPassword(16, '!@#$%^&*()-_=+'));
  }

  async function handleResetPassword() {
    if (!passwordDialogUser) return;
    if (!newPassword.trim()) {
      toast.error(tUsers('password.required'));
      return;
    }
    setSavingPassword(true);
    try {
      const result = await api.auth.resetManagementUserPassword(passwordDialogUser.id, {
        newPassword: newPassword.trim(),
        forceChangeOnFirstLogin: false,
      });
      toast.success(tUsers('password.done', { email: passwordDialogUser.email }));
      if (result?.sessionsRevoked === false) {
        toast.warning(tUsers('password.sessionsKept'));
      }
      setPasswordDialogUser(null);
      setNewPassword('');
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tUsers('password.failed') }));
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
    // Every row is read before the first one is sent: a typing mistake must not save half of the edits.
    const updates: { name: string; changes: PlanChanges }[] = [];
    for (const plan of plans) {
      const draft = planDrafts[plan.id];
      if (!draft || !isPlanDraftDirty(plan, draft)) continue;
      const read = planChanges(plan, draft);
      if ('error' in read) {
        const problem = planDraftProblem(plan, draft);
        toast.error(problem ? tPlans(`problem.${problem}`, { plan: plan.displayName || plan.name }) : read.error);
        return;
      }
      if (Object.keys(read.changes).length > 0) updates.push({ name: plan.name, changes: read.changes });
    }
    setSavingAllPlans(true);
    try {
      for (const u of updates) await api.billing.updateManagementPlan(u.name, u.changes);
      toast.success(tPlans('saved'));
      await loadTabData('plans', true);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tPlans('saveFailed') }));
    } finally {
      setSavingAllPlans(false);
    }
  }

  async function handleCreatePlan() {
    if (!newPlan.name.trim() || !newPlan.displayName.trim()) {
      toast.error(tPlans('new.incomplete'));
      return;
    }
    const priceMonthly = priceInCents(newPlan.priceMonthlyDollars);
    if (priceMonthly === null) {
      toast.error(tPlans('new.priceMissing'));
      return;
    }
    setCreatingPlan(true);
    try {
      await api.billing.createManagementPlan({
        name: newPlan.name.trim().toLowerCase(),
        displayName: newPlan.displayName.trim(),
        priceMonthly,
        isPublic: true,
      });
      toast.success(tPlans('new.created'));
      setNewPlan({ name: '', displayName: '', priceMonthlyDollars: '0' });
      await loadTabData('plans', true);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tPlans('new.failed') }));
    } finally {
      setCreatingPlan(false);
    }
  }

  // A global flag changes the dashboard for ALL users, so it is confirmed first (on and off alike).
  async function changeGlobalFlag(
    key: 'organizations_ui' | 'nav_v2' | 'guided_tours',
    next: boolean,
  ) {
    const ok = await confirmDialog({
      title: tOrgs(next ? `flags.${key}.onTitle` : `flags.${key}.offTitle`),
      description: tOrgs(next ? 'flags.onDescription' : 'flags.offDescription'),
      confirmText: tOrgs(next ? 'flags.onConfirm' : 'flags.offConfirm'),
      destructive: !next,
    });
    if (!ok) return;
    setSavingFlag(true);
    try {
      const flags = await api.features.set(key, next);
      setFeatureFlags(flags);
      toast.success(tOrgs(next ? `flags.${key}.onDone` : `flags.${key}.offDone`));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tOrgs('flags.failed') }));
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
        <TableSkeleton rows={6} columns={5} label={tPage('loading')} />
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
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {tPage('refreshing')}
        </div>
      )}
      <div className="flex items-center justify-between gap-3 max-md:flex-wrap">
        <div className="flex items-start gap-3">
          <Button variant="ghost" size="icon" className="mt-0.5 shrink-0" aria-label={tPage('back')} onClick={() => router.push('/console')}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="flex items-center gap-2 font-display text-title-lg tracking-normal">
              <ShieldCheck className="h-6 w-6 shrink-0 text-primary" />
              {tPage('title')}
            </h1>
            <p className="text-sm text-muted-foreground">
              {tPage('intro')}
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          onClick={() => void handleRefresh()}
        >
          {tPage('refresh')}
        </Button>
      </div>

      <div role="tablist" aria-label={tPage('tabs.label')} className="inline-flex flex-wrap rounded-lg border bg-muted p-1">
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
          {tPage('tabs.users')}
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
          {tPage('tabs.permissions')}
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
          {tPage('tabs.plans')}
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
          {tPage('tabs.organizations')}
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
          {tPage('tabs.deletionReasons')}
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
          {tPage('tabs.rootAlerts')}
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
          {tPage('tabs.audit')}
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
          {tPage('tabs.searchConsole')}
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
          {tPage('tabs.analytics')}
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
          {tPage('tabs.stripe')}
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
          {tPage('tabs.quickbooks')}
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
          {tPage('tabs.emailReports')}
        </button>
        )}
      </div>

      {/* The tab's own skeleton: it sits in the content area, so the sidebar stays clickable. */}
      {showTabSkeleton && <TableSkeleton rows={6} columns={5} label={tPage('loading')} />}
      {tabLoadError && !tabLoading && !loadedTabs.has(activeTab) && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
          <span>{tPage('sectionFailed', { reason: tabLoadError })}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void handleRefresh()}>{tPage('retry')}</Button>
        </div>
      )}
      <div className={showTabSkeleton ? 'hidden' : 'space-y-6'}>
      {activeTab === 'searchConsole' && canAccessManagement && (
        <section className="space-y-4 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2">
            <Search className="h-5 w-5 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">{tTraffic('searchConsole.title')}</h2>
              <p className="text-sm text-muted-foreground">
                {tTraffic('searchConsole.intro')}
              </p>
            </div>
          </div>
          {!gscData ? (
            null
          ) : gscData && !gscData.configured ? (
            <div className="rounded-lg border border-amber-800/40 bg-amber-950/20 p-4 text-sm text-amber-900 dark:text-amber-100">
              <p className="font-medium">{tTraffic('notConfigured')}</p>
              <p className="mt-2 text-muted-foreground">{insight(gscData.message, gscData)}</p>
              <p className="mt-3 text-xs text-muted-foreground">
                {tTraffic('searchConsole.setup', {
                  accountVariable: 'GOOGLE_MARKETING_SERVICE_ACCOUNT_JSON',
                  encodedVariable: 'GOOGLE_MARKETING_SA_JSON_B64',
                  siteVariable: 'GOOGLE_SEARCH_CONSOLE_SITE_URL',
                  domainPrefix: 'sc-domain:…',
                  inspectVariable: 'GOOGLE_SEARCH_CONSOLE_INSPECT_URL',
                })}
              </p>
            </div>
          ) : gscData && gscData.configured && (gscData as any).error ? (
            <div className="rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
              <p className="font-medium">{tTraffic('searchConsole.failed')}</p>
              <p className="mt-2 text-muted-foreground">{insight((gscData as any).error, gscData)}</p>
            </div>
          ) : gscData && gscData.configured ? (() => {
            const sp = gscData.searchPerformance as GscSearchPerformance | null;
            return (
            <div className="space-y-6">
              <p className="text-xs text-muted-foreground">
                {tTraffic.rich('searchConsole.property', {
                  siteUrl: gscData.siteUrl,
                  url: (words) => <span className="font-mono text-foreground">{words}</span>,
                })}
              </p>

              {/* Summary + URL inspection badges */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {sp && [
                  { id: 'clicks', label: tTraffic('searchConsole.clicks'), value: sp.totals.clicks.toLocaleString(uiLocale()), tone: 'default' as const },
                  { id: 'impressions', label: tTraffic('searchConsole.impressions'), value: sp.totals.impressions.toLocaleString(uiLocale()), tone: 'default' as const },
                  { id: 'avgCtr', label: tTraffic('searchConsole.avgCtr'), value: formatPercent(sp.totals.ctr), tone: 'default' as const },
                  { id: 'avgPosition', label: tTraffic('searchConsole.avgPosition'), value: formatNumber(sp.totals.avgPosition), tone: 'default' as const },
                ].map((c) => (
                  <StatCard key={c.id} compact label={c.label} value={c.value} tone={c.tone} />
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
                  <h3 className="mb-2 text-sm font-medium">{tTraffic('searchConsole.traffic')}</h3>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={sp.byDate.map((row) => ({
                          label: formatChartDate(row.date, uiLocale()),
                          clicks: row.clicks,
                          impressions: row.impressions,
                        }))}
                        margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                        <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} tickFormatter={formatNumber} />
                        <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area type="monotone" dataKey="clicks" name={tTraffic('searchConsole.clicks')} stroke="hsl(var(--primary))" fill="hsl(var(--primary))" fillOpacity={0.2} />
                        <Area type="monotone" dataKey="impressions" name={tTraffic('searchConsole.impressions')} stroke="hsl(210 76% 60%)" fill="hsl(210 76% 60%)" fillOpacity={0.08} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* CTR & Position chart */}
              {sp && sp.byDate.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">{tTraffic('searchConsole.ctrAndPosition')}</h3>
                  <div className="h-56 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={sp.byDate.map((row) => ({
                          label: formatChartDate(row.date, uiLocale()),
                          ctr: row.ctr,
                          position: row.position,
                        }))}
                        margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                        <YAxis yAxisId="ctr" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} tickFormatter={(v: number) => formatPercent(v)} />
                        <YAxis yAxisId="pos" orientation="right" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} reversed tickFormatter={formatNumber} />
                        <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area yAxisId="ctr" type="monotone" dataKey="ctr" name={tTraffic('searchConsole.ctrPercent')} stroke="hsl(142 76% 36%)" fill="hsl(142 76% 36%)" fillOpacity={0.12} />
                        <Area yAxisId="pos" type="monotone" dataKey="position" name={tTraffic('searchConsole.avgPosition')} stroke="hsl(38 92% 50%)" fill="hsl(38 92% 50%)" fillOpacity={0.1} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Top Queries */}
              {sp && sp.topQueries?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">{tTraffic('searchConsole.topQueries')}</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">{tTraffic('searchConsole.query')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.clicks')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.impressions')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.ctr')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.position')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sp.topQueries.map((q) => (
                          <tr key={q.query} className="border-b border-border/60 last:border-0">
                            <td className="max-w-[260px] truncate px-3 py-2">{q.query}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q.clicks}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{q.impressions}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatPercent(q.ctr)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatNumber(q.position)}</td>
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
                  <h3 className="mb-2 text-sm font-medium">{tTraffic('topPages')}</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">{tTraffic('page')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.clicks')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.impressions')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.ctr')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('searchConsole.position')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sp.topPages.map((p) => (
                          <tr key={p.page} className="border-b border-border/60 last:border-0">
                            <td className="max-w-[320px] truncate px-3 py-2 font-mono text-xs">{p.page}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{p.clicks}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{p.impressions}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatPercent(p.ctr)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatNumber(p.position)}</td>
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
                      <h3 className="mb-2 text-sm font-medium">{tTraffic('searchConsole.byDevice')}</h3>
                      <div className="h-48 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={sp.byDevice} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                            <XAxis dataKey="device" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                            <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} tickFormatter={formatNumber} />
                            <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                            <Bar dataKey="clicks" name={tTraffic('searchConsole.clicks')} fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                  {sp.byCountry?.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-sm font-medium">{tTraffic('searchConsole.byCountry')}</h3>
                      <div className="h-48 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={sp.byCountry.slice(0, 8).map((c) => ({ ...c, country: countryLabel(c.country) }))} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                            <XAxis dataKey="country" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                            <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} tickFormatter={formatNumber} />
                            <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                            <Bar dataKey="clicks" name={tTraffic('searchConsole.clicks')} fill="hsl(210 76% 60%)" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Sitemaps */}
              <div>
                <h3 className="mb-2 text-sm font-medium">{tTraffic('searchConsole.sitemaps')}</h3>
                {gscData.sitemaps.some((s) => s.warnings > 0 || s.errors > 0) && (
                  <div className="mb-3 rounded-lg border border-red-800/40 bg-red-950/20 p-3">
                    <div className="flex items-center gap-2 text-sm font-medium text-red-700 dark:text-red-200">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      {tTraffic('searchConsole.sitemapIssues')}
                    </div>
                    <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-red-700 dark:text-red-100/90">
                      {gscData.sitemaps.filter((s) => s.warnings > 0 || s.errors > 0).map((s) => (
                        <li key={s.path}>{tTraffic('searchConsole.sitemapProblem', { path: s.path, errors: s.errors, warnings: s.warnings })}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2">{tTraffic('searchConsole.path')}</th>
                        <th className="px-3 py-2">{tTraffic('searchConsole.warnings')}</th>
                        <th className="px-3 py-2">{tTraffic('searchConsole.errors')}</th>
                        <th className="px-3 py-2">{tTraffic('searchConsole.lastDownloaded')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gscData.sitemaps.length === 0 ? (
                        <tr><td colSpan={4} className="px-3 py-4 text-muted-foreground">{tTraffic('searchConsole.noSitemaps')}</td></tr>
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
            <BarChart3 className="h-5 w-5 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">{tTraffic('analytics.title')}</h2>
              <p className="text-sm text-muted-foreground">{tTraffic('analytics.intro')}</p>
            </div>
          </div>
          {!gaData ? (
            <p className="text-sm text-muted-foreground">{tTraffic('analytics.loading')}</p>
          ) : gaData && !gaData.configured ? (
            <div className="rounded-lg border border-amber-800/40 bg-amber-950/20 p-4 text-sm text-amber-900 dark:text-amber-100">
              <p className="font-medium">{tTraffic('notConfigured')}</p>
              <p className="mt-2 text-muted-foreground">{insight(gaData.message, gaData)}</p>
              <p className="mt-3 text-xs text-muted-foreground">
                {tTraffic('analytics.setup', { variable: 'GOOGLE_ANALYTICS_PROPERTY_ID' })}
              </p>
            </div>
          ) : gaData && gaData.configured ? (() => {
            // GA4 days arrive as 20260924 or 2026-09-24; formatChartDate shows "Sep 24" like every other chart
            const fmtLabel = (day: string) => formatChartDate(day, uiLocale());
            const fmtMetric = (k: string) => {
              const metric = GA_METRICS.find((m) => m === k);
              // A metric without a text of its own: "eventCount" -> "Event Count"
              return metric ? tTraffic(`analytics.metric.${metric}`) : k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
            };
            const fmtDuration = (s: number) => {
              const m = Math.floor(s / 60);
              const sec = Math.round(s % 60);
              return m > 0 ? tTraffic('analytics.minutes', { minutes: m, seconds: sec }) : tTraffic('analytics.seconds', { seconds: sec });
            };
            const fmtSummary = (k: string, v: number) => {
              if (k === 'bounceRate') return formatPercent(v * 100, 0);
              if (k === 'averageSessionDuration') return fmtDuration(v);
              return v.toLocaleString(uiLocale());
            };
            return (
            <div className="space-y-6">
              {gaData.error && (
                <div className="rounded-lg border border-red-800/40 bg-red-950/20 p-3 text-sm text-red-700 dark:text-red-200">
                  {insight(gaData.error, gaData)}
                </div>
              )}

              {!gaData.error && Object.keys(gaData.summary || {}).length === 0 && (
                <p className="rounded-lg border p-3 text-sm text-muted-foreground">
                  {tTraffic('analytics.noData', { propertyId: gaData.propertyId, variable: 'NEXT_PUBLIC_GA_MEASUREMENT_ID' })}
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
                  <h3 className="mb-2 text-sm font-medium">{tTraffic('analytics.sessionsAndViews')}</h3>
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
                        <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} tickFormatter={formatNumber} />
                        <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area type="monotone" dataKey="sessions" name={tTraffic('analytics.metric.sessions')} stroke="hsl(var(--primary))" fill="hsl(var(--primary))" fillOpacity={0.15} />
                        <Area type="monotone" dataKey="activeUsers" name={tTraffic('analytics.metric.activeUsers')} stroke="hsl(262 83% 58%)" fill="hsl(262 83% 58%)" fillOpacity={0.08} />
                        <Area type="monotone" dataKey="screenPageViews" name={tTraffic('analytics.pageViews')} stroke="hsl(142 76% 36%)" fill="hsl(142 76% 36%)" fillOpacity={0.08} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Bounce Rate & Avg Session Duration chart */}
              {(gaData.byDate || []).length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">{tTraffic('analytics.engagement')}</h3>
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
                        <YAxis yAxisId="bounce" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} tickFormatter={(v: number) => formatPercent(v)} />
                        <YAxis yAxisId="dur" orientation="right" tick={{ fontSize: 11 }} className="text-muted-foreground" width={44} unit="s" />
                        <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Area yAxisId="bounce" type="monotone" dataKey="bounceRate" name={tTraffic('analytics.bounceRatePercent')} stroke="hsl(0 72% 51%)" fill="hsl(0 72% 51%)" fillOpacity={0.1} />
                        <Area yAxisId="dur" type="monotone" dataKey="avgDuration" name={tTraffic('analytics.avgDurationSeconds')} stroke="hsl(38 92% 50%)" fill="hsl(38 92% 50%)" fillOpacity={0.1} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Top Pages */}
              {gaData.topPages && gaData.topPages.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">{tTraffic('topPages')}</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">{tTraffic('page')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('analytics.views')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('analytics.users')}</th>
                          <th className="px-3 py-2 text-right">{tTraffic('analytics.avgDuration')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {gaData.topPages.map((p) => (
                          <tr key={String(p.dimension)} className="border-b border-border/60 last:border-0">
                            <td className="max-w-[320px] truncate px-3 py-2 font-mono text-xs">{String(p.dimension)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{Number(p.screenPageViews || 0).toLocaleString(uiLocale())}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{Number(p.activeUsers || 0).toLocaleString(uiLocale())}</td>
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
                    <h3 className="mb-2 text-sm font-medium">{tTraffic('analytics.sources')}</h3>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gaData.trafficSources.slice(0, 8)} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} layout="vertical">
                          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                          <XAxis type="number" tick={{ fontSize: 10 }} className="text-muted-foreground" tickFormatter={formatNumber} />
                          <YAxis type="category" dataKey="dimension" tick={{ fontSize: 10 }} className="text-muted-foreground" width={80} />
                          <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                          <Bar dataKey="sessions" name={tTraffic('analytics.metric.sessions')} fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {/* By Device */}
                {gaData.byDevice && gaData.byDevice.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-sm font-medium">{tTraffic('analytics.byDevice')}</h3>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gaData.byDevice} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                          <XAxis dataKey="dimension" tick={{ fontSize: 11 }} className="text-muted-foreground" />
                          <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} tickFormatter={formatNumber} />
                          <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                          <Bar dataKey="sessions" name={tTraffic('analytics.metric.sessions')} fill="hsl(262 83% 58%)" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {/* By Country */}
                {gaData.byCountry && gaData.byCountry.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-sm font-medium">{tTraffic('analytics.byCountry')}</h3>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gaData.byCountry.slice(0, 8)} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                          <XAxis dataKey="dimension" tick={{ fontSize: 10 }} className="text-muted-foreground" />
                          <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={40} tickFormatter={formatNumber} />
                          <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => formatNumber(Number(v))} />
                          <Bar dataKey="sessions" name={tTraffic('analytics.metric.sessions')} fill="hsl(210 76% 60%)" radius={[4, 4, 0, 0]} />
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
            <h2 className="text-base font-semibold">{tTraffic('distribution.title')}</h2>
            <p className="text-sm text-muted-foreground">
              {tTraffic('distribution.intro')}
            </p>
          </div>

          {distData.error ? (
            <div className="rounded-lg border border-red-800/40 bg-red-950/20 p-3 text-sm text-red-700 dark:text-red-200">
              {insight(distData.error, distData)}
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
                      { id: 'stars', label: tTraffic('distribution.stars'), value: distData.github.stars },
                      { id: 'forks', label: tTraffic('distribution.forks'), value: distData.github.forks },
                      { id: 'watchers', label: tTraffic('distribution.watchers'), value: distData.github.watchers },
                      { id: 'openIssues', label: tTraffic('distribution.openIssues'), value: distData.github.openIssues },
                    ].map((s) => (
                      <div key={s.id} className="rounded-lg border p-3">
                        <div className="text-xl font-semibold">{(s.value ?? 0).toLocaleString(uiLocale())}</div>
                        <div className="text-xs text-muted-foreground">{s.label}</div>
                      </div>
                    ))}
                  </div>
                  {distData.github.cloneStatsAvailable ? (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-lg border p-3">
                        <div className="text-xl font-semibold">
                          {(distData.github.clones?.count ?? 0).toLocaleString(uiLocale())}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {tTraffic('distribution.clones', { count: distData.github.clones?.uniques ?? 0 })}
                        </div>
                      </div>
                      <div className="rounded-lg border p-3">
                        <div className="text-xl font-semibold">
                          {(distData.github.views?.count ?? 0).toLocaleString(uiLocale())}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {tTraffic('distribution.views', { count: distData.github.views?.uniques ?? 0 })}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-lg border border-amber-800/40 bg-amber-950/20 p-3 text-xs text-amber-900 dark:text-amber-100">
                      {insight(distData.github.clonesHint, distData)}
                    </p>
                  )}
                  {(distData.github.referrers?.length ?? 0) > 0 && (
                    <div className="rounded-lg border p-3">
                      <div className="mb-2 text-xs font-medium text-muted-foreground">
                        {tTraffic('distribution.referrers')}
                      </div>
                      <div className="space-y-1">
                        {distData.github.referrers!.map((r) => (
                          <div key={r.referrer} className="flex justify-between text-sm">
                            <span className="truncate">{r.referrer}</span>
                            <span className="text-muted-foreground">
                              {tTraffic('distribution.referrer', { total: r.count, unique: r.uniques })}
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
                  <h3 className="text-sm font-medium">{tTraffic('distribution.npm')}</h3>
                  {distData.npm!.map((p) => (
                    <div key={p.package} className="rounded-lg border p-3">
                      <div className="font-mono text-sm">{p.package}</div>
                      {p.error ? (
                        <div className="mt-1 text-xs text-muted-foreground">{p.error}</div>
                      ) : (
                        <div className="mt-2 grid grid-cols-3 gap-3">
                          {[
                            { id: 'today', label: tTraffic('distribution.today'), value: p.lastDay },
                            { id: 'week', label: tTraffic('distribution.week'), value: p.lastWeek },
                            { id: 'month', label: tTraffic('distribution.month'), value: p.lastMonth },
                          ].map((s) => (
                            <div key={s.id}>
                              <div className="text-lg font-semibold">
                                {(s.value ?? 0).toLocaleString(uiLocale())}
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
                <p className="text-xs text-muted-foreground">ℹ️ {insight(distData.note, distData)}</p>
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
              <BarChart3 className="h-5 w-5 shrink-0 text-muted-foreground" />
              <div>
                <h2 className="text-base font-semibold">{tStripe('title')}</h2>
                <p className="text-sm text-muted-foreground">
                  {tStripe('intro')}
                  {stripeData?.summary?.otherProductSubscriptions > 0 && ` ${tStripe('otherProducts', { count: stripeData.summary.otherProductSubscriptions })}`}
                </p>
              </div>
            </div>

          </div>
          {!stripeData ? (
            null
          ) : stripeData?.error || (stripeData && !stripeData.configured) ? (
            <div className="rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
              <p className="font-medium">{tStripe('unavailable')}</p>
              <p className="mt-2 text-muted-foreground">{insight(stripeData?.error || stripeData?.message, stripeData) || tStripe('notConfigured')}</p>
            </div>
          ) : stripeData?.configured ? (() => {
            const s = stripeData.summary;
            const fmt = (cents: number) => formatUsd(cents / 100);
            return (
            <div className="space-y-6">
              {/* Summary cards */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {([
                  { id: 'net', label: tStripe('summary.net'), value: fmt(s.totalRevenue), tone: 'good' },
                  { id: 'gross', label: tStripe('summary.gross'), value: fmt(s.totalGross), tone: 'default' },
                  { id: 'fees', label: tStripe('summary.fees'), value: fmt(s.totalFees), tone: 'bad' },
                  { id: 'mrr', label: tStripe('summary.mrr'), value: fmt(s.mrr), tone: 'default' },
                  { id: 'active', label: tStripe('summary.active'), value: formatNumber(s.activeSubscriptions), tone: 'default' },
                  { id: 'pastDue', label: tStripe('summary.pastDue'), value: formatNumber(s.pastDueSubscriptions), tone: s.pastDueSubscriptions > 0 ? 'warn' : 'default' },
                  { id: 'canceled', label: tStripe('summary.canceled'), value: formatNumber(s.canceledSubscriptions), tone: 'default' },
                  { id: 'customers', label: tStripe('summary.customers'), value: formatNumber(s.totalCustomers), tone: 'default' },
                ] as const).map((c) => (
                  <StatCard key={c.id} compact label={c.label} value={c.value} tone={c.tone} />
                ))}
              </div>

              {/* Monthly Revenue chart */}
              {stripeData.revenueByMonth?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">{tStripe('chart.title')}</h3>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={stripeData.revenueByMonth} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="month" tick={{ fontSize: 11 }} className="text-muted-foreground" tickFormatter={monthName} />
                        <YAxis tick={{ fontSize: 11 }} className="text-muted-foreground" width={60} tickFormatter={(v: number) => formatPlanPrice(Math.round(v / 100) * 100)} />
                        <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => fmt(Number(v))} labelFormatter={(m) => monthName(String(m))} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar dataKey="gross" name={tStripe('chart.gross')} fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="net" name={tStripe('chart.net')} fill="hsl(142 76% 36%)" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="fees" name={tStripe('chart.fees')} fill="hsl(0 72% 51%)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Active Subscriptions */}
              {stripeData.activeSubscriptions?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">{tStripe('subscriptions.title', { count: stripeData.activeSubscriptions.length })}</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">{tStripe('column.organization')}</th>
                          <th className="px-3 py-2">{tStripe('column.customer')}</th>
                          <th className="px-3 py-2">{tStripe('column.plan')}</th>
                          <th className="px-3 py-2 text-right">{tStripe('column.amount')}</th>
                          <th className="px-3 py-2">{tStripe('column.status')}</th>
                          <th className="px-3 py-2">{tStripe('column.periodEnd')}</th>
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
                            <td className="px-3 py-2 text-right tabular-nums">{tStripe('subscriptions.perMonth', { amount: fmt(sub.amount) })}</td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                sub.status === 'active' ? 'bg-green-950/40 text-green-300' :
                                sub.status === 'past_due' ? 'bg-amber-950/40 text-amber-800 dark:text-amber-300' :
                                'bg-muted text-muted-foreground'
                              }`}>
                                {sub.status}
                              </span>
                              {sub.cancelAtPeriodEnd && <span className="ml-1 text-xs text-amber-400">{tStripe('subscriptions.canceling')}</span>}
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
                  <h3 className="mb-2 text-sm font-medium">{tStripe('charges.title')}</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">{tStripe('column.date')}</th>
                          <th className="px-3 py-2">{tStripe('column.customer')}</th>
                          <th className="px-3 py-2 text-right">{tStripe('column.amount')}</th>
                          <th className="px-3 py-2">{tStripe('column.status')}</th>
                          <th className="px-3 py-2">{tStripe('column.description')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stripeData.recentCharges.slice(0, 20).map((c: any) => (
                          <tr key={c.id} className="border-b border-border/60 last:border-0">
                            <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{formatDate(c.created)}</td>
                            <td className="px-3 py-2 truncate max-w-[180px]">{c.customerName || c.customerEmail || '—'}</td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              {fmt(c.amount)}
                              {c.refunded && <span className="ml-1 text-xs text-red-400">{tStripe('charges.refunded', { amount: fmt(c.amountRefunded) })}</span>}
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
                  <h3 className="mb-2 text-sm font-medium">{tStripe('invoices.title')}</h3>
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">{tStripe('column.invoice')}</th>
                          <th className="px-3 py-2">{tStripe('column.customer')}</th>
                          <th className="px-3 py-2 text-right">{tStripe('column.amount')}</th>
                          <th className="px-3 py-2">{tStripe('column.status')}</th>
                          <th className="px-3 py-2">{tStripe('column.date')}</th>
                          <th className="px-3 py-2">{tStripe('column.actions')}</th>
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
                                  <a href={inv.hostedUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline">{tStripe('invoices.view')}</a>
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
            <Mail className="h-5 w-5 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">{tReports('title')}</h2>
              <p className="text-sm text-muted-foreground">{tReports('intro', { email: 'support@basefyio.com' })}</p>
            </div>
          </div>

          {emailReportsConfig && (() => {
            const schedule = emailReportsConfig.schedule || {};
            const content = emailReportsConfig.content || {};

            const updateSchedule = async (key: (typeof REPORT_SCHEDULES)[number], val: boolean) => {
              const before = schedule[key];
              setEmailReportsConfig((c: any) => ({ ...c, schedule: { ...c?.schedule, [key]: val } }));
              try {
                await api.billing.updateManagementEmailReports({ schedule: { [key]: val } });
                toast.success(tReports(val ? `schedule.${key}.enabled` : `schedule.${key}.disabled`));
              } catch {
                // Only this box goes back: another one may have been saved meanwhile.
                setEmailReportsConfig((c: any) => ({ ...c, schedule: { ...c?.schedule, [key]: before } }));
                toast.error(tReports('updateFailed'));
              }
            };

            const updateContent = async (key: string, val: boolean) => {
              const before = content[key];
              setEmailReportsConfig((c: any) => ({ ...c, content: { ...c?.content, [key]: val } }));
              try {
                await api.billing.updateManagementEmailReports({ content: { [key]: val } });
                toast.success(tReports('content.saved'));
              } catch {
                // Only this box goes back: another one may have been saved meanwhile.
                setEmailReportsConfig((c: any) => ({ ...c, content: { ...c?.content, [key]: before } }));
                toast.error(tReports('updateFailed'));
              }
            };

            // The server sends at 08:00 UTC; print that and the same moment in the browser's zone.
            const sendAt = utcTimeWithLocal(8, undefined, uiLocale());
            const anyScheduleOn = Object.values(schedule).some(Boolean);

            return (
              <div className="grid gap-6 lg:grid-cols-2">
                {/* Schedule */}
                <div>
                  <h3 className="mb-1 text-sm font-semibold">{tReports('schedule.title')}</h3>
                  <p className="mb-3 text-xs text-muted-foreground">{tReports('schedule.hint', { variable: 'BILLING_SUMMARY_RECIPIENT' })}</p>
                  <div className="space-y-2">
                    {REPORT_SCHEDULES.map((item) => (
                      <label
                        key={item}
                        className={`flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${
                          schedule[item] ? 'border-primary/40 bg-primary/5' : 'hover:bg-muted/50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={!!schedule[item]}
                          onChange={(e) => void updateSchedule(item, e.target.checked)}
                          className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium">{tReports(`schedule.${item}.label`)}</div>
                          <div className="text-xs text-muted-foreground">{tReports(`schedule.${item}.description`, { time: sendAt })}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                  {!anyScheduleOn && (
                    <p className="mt-3 text-xs text-amber-500">{tReports('schedule.none')}</p>
                  )}
                </div>

                {/* Content */}
                <div>
                  <h3 className="mb-3 text-sm font-semibold">{tReports('content.title')}</h3>
                  <div className="space-y-2">
                    {REPORT_CONTENTS.map((item) => (
                      <label
                        key={item}
                        className={`flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${
                          content[item] !== false ? 'border-primary/40 bg-primary/5' : 'hover:bg-muted/50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={content[item] !== false}
                          onChange={(e) => void updateContent(item, e.target.checked)}
                          className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium">{tReports(`content.${item}.label`)}</div>
                          <div className="text-xs text-muted-foreground">{tReports(`content.${item}.description`)}</div>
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
      <RootAlertsPanel title={tPage('rootAlertsAll')} />
      )}

      {activeTab === 'permissions' && isRoot && (
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div>
          <h2 className="text-base font-semibold">{tPerms('title')}</h2>
          <p className="text-sm text-muted-foreground">
            {tPerms('intro')}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">{tPerms('role')}</th>
                {ROLE_PERMISSION_COLUMNS.map((key) => (
                  <th key={key} className="px-2 py-2 align-bottom font-medium">{tPerms(`column.${key}`)}</th>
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
                  const label = tPerms(`column.${key}`);
                  if (nextValue && SENSITIVE_PERMISSIONS.has(key)) {
                    const ok = await confirmDialog({
                      title: tPerms('grant.title', { permission: label, role: row.role }),
                      description: tPerms('grant.description', { permission: label, role: row.role }),
                      confirmText: tPerms('grant.confirm'),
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
                    showStatus(true, tPerms('saved'));
                    toast.success(tPerms('updated', { role: row.role }));
                  } catch (err: any) {
                    showStatus(false, errorText(err, tErrors, { fallback: tPerms('failed') }));
                    toast.error(errorText(err, tErrors, { fallback: tPerms('failed') }));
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
                          <span className="text-muted-foreground">{tPerms('saving')}</span>
                        ) : roleMatrixStatus?.role === row.role ? (
                          <span className={roleMatrixStatus.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                            {roleMatrixStatus.message}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    {ROLE_PERMISSION_COLUMNS.map((permissionKey) => (
                      <td key={permissionKey} className="px-2 py-2">
                        <input
                          type="checkbox"
                          aria-label={tPerms('checkbox', { role: row.role, permission: tPerms(`column.${permissionKey}`) })}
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
        <div className="flex items-center justify-between gap-x-4 gap-y-2 max-md:flex-wrap">
          <h2 className="text-base font-semibold">{tAudit('deletions.title')}</h2>
          <p className="text-xs text-muted-foreground">
            {tAudit('deletions.intro', { count: projectDeletionReasons.length })}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">{tAudit('deletions.column.by')}</th>
                <th className="px-2 py-2">{tAudit('deletions.column.organization')}</th>
                <th className="px-2 py-2">{tAudit('deletions.column.project')}</th>
                <th className="px-2 py-2">{tAudit('deletions.column.event')}</th>
                <th className="px-2 py-2">{tAudit('deletions.column.reason')}</th>
                <th className="px-2 py-2">{tAudit('deletions.column.details')}</th>
                <th className="px-2 py-2">{tAudit('deletions.column.status')}</th>
                <th className="whitespace-nowrap px-2 py-2">{tAudit('deletions.column.time')}</th>
              </tr>
            </thead>
            <tbody>
              {projectDeletionReasons.length === 0 && !loadedTabs.has('deletionReasons') ? (
                <tr>
                  <td className="px-2 py-5 text-center text-muted-foreground" colSpan={8}>{tPage('loading')}</td>
                </tr>
              ) : projectDeletionReasons.length === 0 ? (
                <tr>
                  <td className="px-2 py-5 text-center text-muted-foreground" colSpan={8}>
                    {tAudit('deletions.empty')}
                  </td>
                </tr>
              ) : (
                projectDeletionReasons.map((row) => (
                  <tr key={row.id} className="border-b last:border-0">
                    <td className="px-2 py-2">
                      <div className="font-medium" title={row.actorUserId || undefined}>
                        {row.actorName || (row.kind === 'permanent' && !row.actorUserId ? tAudit('deletions.system') : '-')}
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
                        {row.isPreviewBranch ? ` · ${tAudit('deletions.previewBranch')}` : ''}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2">
                      {row.kind === 'permanent'
                        ? tAudit('deletions.event.permanent')
                        : row.kind === 'restored'
                          ? tAudit('deletions.event.restored')
                          : tAudit('deletions.event.trashed')}
                    </td>
                    <td className="px-2 py-2">
                      {row.reasonCode ? deletionReason(row.reasonCode, row.reasonLabel || row.reasonCode) : (
                        <span className="text-muted-foreground">{tAudit('deletions.noReason')}</span>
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
                        ? tAudit('deletions.status.trashed')
                        : row.projectStatus
                          ? tAudit('deletions.status.restored')
                          : tAudit('deletions.status.permanent')}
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
          <h2 className="text-base font-semibold">{tUsers('title')}</h2>
          {isRoot && (
            <Button variant="outline" size="sm" onClick={exportAuthUsers} disabled={exportingUsers}>
              <Download className="mr-2 h-3.5 w-3.5" />
              {tUsers(exportingUsers ? 'export.busy' : 'export.button')}
            </Button>
          )}
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={usersSearchInput}
                onChange={(e) => setUsersSearchInput(e.target.value)}
                placeholder={tUsers('search')}
                className="h-9 pl-8"
                aria-label={tUsers('searchLabel')}
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={usersPage <= 1 || tabLoading}
                onClick={() => setUsersPage((p) => Math.max(1, p - 1))}
              >
                {tPage('previous')}
              </Button>
              <span className="text-xs text-muted-foreground whitespace-nowrap">
                {tUsers(usersTotal > 0 ? 'pagerTotal' : 'pager', { page: usersPage, pages: usersTotalPages, total: usersTotal })}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={usersPage >= usersTotalPages || tabLoading}
                onClick={() => setUsersPage((p) => Math.min(usersTotalPages, p + 1))}
              >
                {tPage('next')}
              </Button>
            </div>
          </div>
        </div>
        {usersSignInUnavailable > 0 && !tabLoading && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {tUsers('signInUnavailable', { count: usersSignInUnavailable })}
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-sm" aria-busy={tabLoading}>
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">{tUsers('column.name')}</th>
                <th className="px-2 py-2">{tUsers('column.email')}</th>
                <th className="px-2 py-2">{tUsers('column.signIn')}</th>
                <th className="px-2 py-2">{tUsers('column.organizations')}</th>
                <th className="px-2 py-2">{tUsers('column.package')}</th>
                <th className="px-2 py-2">{tUsers('column.created')}</th>
                <th className="px-2 py-2">{tUsers('column.role')}</th>
                <th className="px-2 py-2">{tUsers('column.status')}</th>
                <th className="px-2 py-2">{tUsers('column.password')}</th>
              </tr>
            </thead>
            <tbody className={tabLoading && users.length > 0 ? 'opacity-60' : undefined}>
              {users.length === 0 && !tabLoading && (loadedTabs.has('users') || usersLoadFailed) && (
                <tr>
                  <td className="px-2 py-6 text-center text-muted-foreground" colSpan={9}>
                    {usersLoadFailed
                      ? tUsers('loadFailed')
                      : usersSearchQ
                        ? tUsers('noMatch', { search: usersSearchQ })
                        : tUsers('empty')}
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
                      <span className="text-xs text-muted-foreground" title={tUsers('signIn.unknownHint')}>
                        {tUsers('signIn.unknown')}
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
                        {u.signOnMethod === 'google' ? 'Google' : u.signOnMethod === 'github' ? 'GitHub' : tUsers('signIn.password')}
                      </span>
                    </div>
                    )}
                  </td>
                  <td className="px-2 py-2">{u._count.teamMembers}</td>
                  <td className="px-2 py-2">
                    {(() => {
                      const p = userPackages.find((x) => x.userId === u.id);
                      if (!p) return tPage('notAvailable');
                      return (
                        <FormSelect aria-label={tUsers('package.label', { email: u.email })}
                          value={p.planName || ''}
                          disabled={savingPackageUserId === u.id || !p.teamId}
                          onChange={async (e) => {
                            const nextPlanName = e.target.value;
                            if (!nextPlanName) return;
                            const nextDisplay = plans.find((x) => x.name === nextPlanName)?.displayName || nextPlanName;
                            if (!(await confirmDialog({
                              title: tUsers('package.confirmTitle'),
                              description: tUsers('package.confirmDescription', { email: u.email, plan: nextDisplay }),
                              confirmText: tUsers('package.confirm'),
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
                              toast.success(tUsers('package.updated', { email: u.email }));
                            } catch (err: any) {
                              toast.error(errorText(err, tErrors, { fallback: tUsers('package.failed') }));
                            } finally {
                              setSavingPackageUserId(null);
                            }
                          }}
                          className="text-xs font-medium"
>
                          <option value="" disabled>
                            {tUsers('package.select')}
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
                  <td className="px-2 py-2 whitespace-nowrap text-muted-foreground">
                    {formatDate(u.createdAt)}
                  </td>
                  <td className="px-2 py-2">
                    <FormSelect aria-label={tUsers('role.label', { email: u.email })}
                      value={u.role}
                      disabled={savingRoleUserId === u.id}
                      onChange={async (e) => {
                        const nextRole = e.target.value as (typeof ROLE_OPTIONS)[number];
                        if (!(await confirmDialog({
                          title: tUsers('role.confirmTitle'),
                          description: tUsers('role.confirmDescription', { email: u.email, from: u.role, to: nextRole }),
                          confirmText: tUsers('role.confirm'),
                          destructive: nextRole === 'ROOT',
                        }))) return;
                        setSavingRoleUserId(u.id);
                        try {
                          const updated = await api.auth.updateManagementUserRole(u.id, nextRole);
                          setUsers((prev) =>
                            prev.map((x) => (x.id === u.id ? { ...x, role: updated.role } : x)),
                          );
                          toast.success(tUsers('role.updated', { role: updated.role }));
                        } catch (err: any) {
                          toast.error(errorText(err, tErrors, { fallback: tUsers('role.failed') }));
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
                        {u.signInStateUnavailable ? tUsers('status.unknown') : u.isActive === false ? tUsers('status.inactive') : tUsers('status.active')}
                      </span>
                      {!u.signInStateUnavailable && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={savingActiveUserId === u.id}
                        onClick={async () => {
                          const next = !(u.isActive !== false);
                          if (!(await confirmDialog({
                            title: tUsers(next ? 'status.activateTitle' : 'status.deactivateTitle'),
                            description: next
                              ? tUsers('status.activateDescription', { email: u.email })
                              : tUsers('status.deactivateDescription', { email: u.email }),
                            confirmText: next ? tUsers('status.activate') : tUsers('status.deactivate'),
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
                                ? tUsers('status.activated', { email: u.email })
                                : tUsers('status.deactivated', { email: u.email }),
                            );
                          } catch (err: any) {
                            toast.error(errorText(err, tErrors, { fallback: tUsers('status.failed') }));
                          } finally {
                            setSavingActiveUserId(null);
                          }
                        }}
                      >
                        {u.isActive === false ? tUsers('status.activate') : tUsers('status.deactivate')}
                      </Button>
                      )}
                      {u.lockedUntil && new Date(u.lockedUntil) > new Date() && (
                        <>
                          <span
                            className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-700 dark:bg-amber-900/40 dark:text-amber-400"
                            title={tUsers('lock.hint', { time: formatDateTime(u.lockedUntil) })}
                          >
                            {tUsers('lock.locked')}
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
                                toast.success(tUsers('lock.unlocked', { email: u.email }));
                              } catch (err: any) {
                                toast.error(errorText(err, tErrors, { fallback: tUsers('lock.failed') }));
                              } finally {
                                setUnlockingUserId(null);
                              }
                            }}
                          >
                            {unlockingUserId === u.id ? tUsers('lock.unlocking') : tUsers('lock.unlock')}
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    {u.signOnMethod !== 'local' ? (
                      <span
                        className="inline-block cursor-not-allowed whitespace-nowrap rounded-md border border-muted px-3 py-1.5 text-xs text-muted-foreground"
                        title={u.signOnMethod ? tUsers('password.external', { provider: u.signOnMethod }) : tUsers('password.unknownSignIn')}
                      >
                        {tUsers('password.reset')}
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
                      {tUsers('password.reset')}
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
        <div className="flex items-center justify-between gap-x-4 gap-y-2 max-md:flex-wrap">
          <div>
            <h2 className="text-base font-semibold">{tPlans('title')}</h2>
            <p className="text-sm text-muted-foreground">
              {tPlans('intro')}
            </p>
          </div>
          <Button onClick={handleSavePlanChanges} disabled={savingAllPlans || !!savingPlanName || !plansDirty}>
            {savingAllPlans ? tPage('saving') : plansDirty ? tPlans('save') : tPlans('noChanges')}
          </Button>
        </div>
        <div className="grid gap-2 rounded-lg border p-3 md:grid-cols-4">
          <Input
            placeholder={tPlans('new.name')}
            value={newPlan.name}
            onChange={(e) => setNewPlan((p) => ({ ...p, name: e.target.value }))}
          />
          <Input
            placeholder={tPlans('new.displayName')}
            value={newPlan.displayName}
            onChange={(e) => setNewPlan((p) => ({ ...p, displayName: e.target.value }))}
          />
          <Input
            type="number"
            placeholder={tPlans('new.price')}
            value={newPlan.priceMonthlyDollars}
            onChange={(e) => setNewPlan((p) => ({ ...p, priceMonthlyDollars: e.target.value }))}
          />
          <Button onClick={handleCreatePlan} disabled={creatingPlan}>
            {creatingPlan ? tPlans('new.creating') : tPlans('new.add')}
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1320px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">{tPlans('column.name')}</th>
                <th className="px-2 py-2">{tPlans('column.price')}</th>
                <th className="px-2 py-2">{tPlans('column.projects')}</th>
                <th className="px-2 py-2">{tPlans('column.storage')}</th>
                <th className="px-2 py-2">{tPlans('column.database')}</th>
                <th className="px-2 py-2">{tPlans('column.members')}</th>
                <th className="px-2 py-2">{tPlans('column.apiRequests')}</th>
                <th className="px-2 py-2">{tPlans('column.bandwidth')}</th>
                <th className="px-2 py-2">{tPlans('column.public')}</th>
                <th className="px-2 py-2">{tPlans('column.delete')}</th>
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
                      aria-label={tPlans('field.displayName', { plan: p.displayName })}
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
                      aria-label={tPlans('field.price', { plan: p.displayName })}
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
                      aria-label={tPlans('field.projects', { plan: p.displayName })}
                      placeholder={tPlans('unlimited')}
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
                      aria-label={tPlans('field.storage', { plan: p.displayName })}
                        placeholder={tPlans('unlimited')}
                        className="h-8 w-28"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxStorageValue: e.target.value } }))
                        }
                      />
                      <FormSelect
                        value={d.maxStorageUnit}
                      aria-label={tPlans('field.storageUnit', { plan: p.displayName })}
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
                      aria-label={tPlans('field.database', { plan: p.displayName })}
                        placeholder={tPlans('unlimited')}
                        className="h-8 w-28"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxDbValue: e.target.value } }))
                        }
                      />
                      <FormSelect
                        value={d.maxDbUnit}
                      aria-label={tPlans('field.databaseUnit', { plan: p.displayName })}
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
                      aria-label={tPlans('field.members', { plan: p.displayName })}
                      placeholder={tPlans('unlimited')}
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
                      aria-label={tPlans('field.apiRequests', { plan: p.displayName })}
                      placeholder={tPlans('unlimited')}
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
                      aria-label={tPlans('field.bandwidth', { plan: p.displayName })}
                        placeholder={tPlans('unlimited')}
                        className="h-8 w-28"
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, maxBandwidthValue: e.target.value } }))
                        }
                      />
                      <FormSelect
                        value={d.maxBandwidthUnit}
                      aria-label={tPlans('field.bandwidthUnit', { plan: p.displayName })}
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
                        aria-label={tPlans('field.public', { plan: p.displayName })}
                        onChange={(e) =>
                          setPlanDrafts((prev) => ({ ...prev, [p.id]: { ...d, isPublic: e.target.checked } }))
                        }
                        disabled={savingPlanName === p.name}
                      />
                      {d.isPublic ? tPlans('public.yes') : tPlans('public.no')}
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
                          ? tPlans('delete.inUse', { count: p.subscriptionCount ?? 0 })
                          : undefined
                      }
                      onClick={async () => {
                        if (p.name === 'free') return;
                        const ok = await confirmDialog({
                          title: tPlans('delete.title'),
                          description: tPlans('delete.description', { plan: p.displayName }),
                          confirmText: tPlans('delete.confirm'),
                          destructive: true,
                        });
                        if (!ok) return;
                        try {
                          const res = await api.billing.deleteManagementPlan(p.name);
                          toast.success(tPlans('delete.done', { plan: res.deletedPlan }));
                          await loadTabData('plans', true);
                        } catch (err: any) {
                          toast.error(errorText(err, tErrors, { fallback: tPlans('delete.failed') }));
                        }
                      }}
                    >
                      {tPlans('delete.button')}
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
          <h2 className="text-base font-semibold">{tOrgs('title')}</h2>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-56">
              <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={teamSearch}
                onChange={(e) => setTeamSearch(e.target.value)}
                placeholder={tOrgs('search')}
                className="h-8 pl-8 text-xs"
                aria-label={tOrgs('searchLabel')}
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              {tOrgs('sort.label')}
              <FormSelect
                value={teamSort}
                onChange={(e) => setTeamSort(e.target.value as typeof teamSort)}
                className="h-8 text-xs"
>
                <option value="newest">{tOrgs('sort.newest')}</option>
                <option value="name">{tOrgs('sort.name')}</option>
                <option value="projects">{tOrgs('sort.projects')}</option>
                <option value="members">{tOrgs('sort.members')}</option>
              </FormSelect>
            </label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              {tOrgs('kind.label')}
              <FormSelect
                value={teamKindFilter}
                onChange={(e) => setTeamKindFilter(e.target.value)}
                className="h-8 text-xs"
>
                <option value="all">{tOrgs('kind.all')}</option>
                <option value="PERSONAL">{tKind('PERSONAL.label')}</option>
                {SELECTABLE_ORGANIZATION_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>{tKind(`${k.value}.label`)}</option>
                ))}
              </FormSelect>
            </label>
            {isRoot && (
              <label
                className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                title={tOrgs('flags.organizations_ui.hint')}
              >
                <Switch aria-label={tOrgs('flags.organizations_ui.switch')}
                  checked={!!featureFlags?.organizations_ui}
                  disabled={featureFlags === null || savingFlag}
                  onCheckedChange={(next) => void changeGlobalFlag('organizations_ui', next)}
                />
                {tOrgs('flags.organizations_ui.label')}
              </label>
            )}
            {isRoot && (
              <label
                className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                title={tOrgs('flags.nav_v2.hint')}
              >
                <Switch aria-label={tOrgs('flags.nav_v2.switch')}
                  checked={!!featureFlags?.nav_v2}
                  disabled={featureFlags === null || savingFlag}
                  onCheckedChange={(next) => void changeGlobalFlag('nav_v2', next)}
                />
                {tOrgs('flags.nav_v2.label')}
              </label>
            )}
            {isRoot && profile?.id && (
              <button
                type="button"
                className="rounded-md border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={flagUsers === null || savingFlag}
                title={tOrgs('mine.nav_v2.hint')}
                onClick={async () => {
                  if (!flagUsers) return;
                  const mine = flagUsers.nav_v2.includes(profile.id);
                  const next = mine ? flagUsers.nav_v2.filter((id) => id !== profile.id) : [...flagUsers.nav_v2, profile.id];
                  setSavingFlag(true);
                  try {
                    const users = await api.features.setUsers('nav_v2', next);
                    setFlagUsers(users);
                    toast.success(tOrgs(mine ? 'mine.nav_v2.offDone' : 'mine.nav_v2.onDone'));
                  } catch (err: any) {
                    toast.error(errorText(err, tErrors, { fallback: tOrgs('flags.failed') }));
                  } finally {
                    setSavingFlag(false);
                  }
                }}
              >
                {flagUsers?.nav_v2.includes(profile.id) ? tOrgs('mine.nav_v2.on') : tOrgs('mine.nav_v2.try')}
                {flagUsers && flagUsers.nav_v2.length > 0 && <> {tOrgs('mine.enrolled', { count: flagUsers.nav_v2.length })}</>}
              </button>
            )}
            {isRoot && (
              <label
                className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                title={tOrgs('flags.guided_tours.hint')}
              >
                <Switch aria-label={tOrgs('flags.guided_tours.switch')}
                  checked={!!featureFlags?.guided_tours}
                  disabled={featureFlags === null || savingFlag}
                  onCheckedChange={(next) => void changeGlobalFlag('guided_tours', next)}
                />
                {tOrgs('flags.guided_tours.label')}
              </label>
            )}
            {isRoot && profile?.id && (
              <button
                type="button"
                className="rounded-md border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={flagUsers === null || savingFlag}
                title={tOrgs('mine.guided_tours.hint')}
                onClick={async () => {
                  if (!flagUsers) return;
                  const current = flagUsers.guided_tours ?? [];
                  const mine = current.includes(profile.id);
                  const next = mine ? current.filter((id) => id !== profile.id) : [...current, profile.id];
                  setSavingFlag(true);
                  try {
                    const users = await api.features.setUsers('guided_tours', next);
                    setFlagUsers(users);
                    toast.success(tOrgs(mine ? 'mine.guided_tours.offDone' : 'mine.guided_tours.onDone'));
                  } catch (err: any) {
                    toast.error(errorText(err, tErrors, { fallback: tOrgs('flags.failed') }));
                  } finally {
                    setSavingFlag(false);
                  }
                }}
              >
                {flagUsers?.guided_tours?.includes(profile.id) ? tOrgs('mine.guided_tours.on') : tOrgs('mine.guided_tours.try')}
                {flagUsers && (flagUsers.guided_tours?.length ?? 0) > 0 && <> {tOrgs('mine.enrolled', { count: flagUsers.guided_tours.length })}</>}
              </button>
            )}
            {isRoot && profile?.id && (
              <button
                type="button"
                className="rounded-md border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={flagUsers === null || savingFlag}
                title={tOrgs('mine.ai_panel_v2.hint')}
                onClick={async () => {
                  if (!flagUsers) return;
                  const current = flagUsers.ai_panel_v2 ?? [];
                  const mine = current.includes(profile.id);
                  const next = mine ? current.filter((id) => id !== profile.id) : [...current, profile.id];
                  setSavingFlag(true);
                  try {
                    const users = await api.features.setUsers('ai_panel_v2', next);
                    setFlagUsers(users);
                    toast.success(tOrgs(mine ? 'mine.ai_panel_v2.offDone' : 'mine.ai_panel_v2.onDone'));
                  } catch (err: any) {
                    toast.error(errorText(err, tErrors, { fallback: tOrgs('flags.failed') }));
                  } finally {
                    setSavingFlag(false);
                  }
                }}
              >
                {flagUsers?.ai_panel_v2?.includes(profile.id) ? tOrgs('mine.ai_panel_v2.on') : tOrgs('mine.ai_panel_v2.try')}
                {flagUsers && (flagUsers.ai_panel_v2?.length ?? 0) > 0 && <> {tOrgs('mine.enrolled', { count: flagUsers.ai_panel_v2.length })}</>}
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2">{tOrgs('column.organization')}</th>
                <th className="px-2 py-2">{tOrgs('column.kind')}</th>
                <th className="px-2 py-2">{tOrgs('column.plan')}</th>
                <th className="px-2 py-2">{tOrgs('column.owner')}</th>
                <th className="px-2 py-2">{tOrgs('column.members')}</th>
                <th className="px-2 py-2">{tOrgs('column.projects')}</th>
                <th className="px-2 py-2">{tOrgs('column.publicId')}</th>
                <th className="px-2 py-2">{tOrgs('column.created')}</th>
                <th className="px-2 py-2">{tOrgs('column.action')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleTeams.length === 0 && loadedTabs.has('organizations') && (
                <tr>
                  <td className="px-2 py-6 text-center text-muted-foreground" colSpan={9}>
                    {tOrgs('noMatch')}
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
                          title={tOrgs('internal.badgeHint')}
                          data-testid={`internal-badge-${t.id}`}
                        >
                          {tOrgs('internal.badge')}
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">{t.slug}</div>
                  </td>
                  <td className="px-2 py-2"><OrganizationKindBadge kind={t.kind ?? (t.isPersonal ? 'PERSONAL' : 'COMPANY')} /></td>
                  <td className="px-2 py-2">{t.plan?.displayName ?? <span className="text-muted-foreground">—</span>}</td>
                  <td className="px-2 py-2">
                    {t.owner ? `${getDisplayName({ firstName: t.owner.firstName, lastName: t.owner.lastName, email: t.owner.email })} (${t.owner.email})` : tPage('notAvailable')}
                  </td>
                  <td className="px-2 py-2">{t.memberCount}</td>
                  <td className="px-2 py-2">
                    {t.projectCount}
                    {(t.projectsDeactivated ?? 0) > 0 && (
                      <span className="ml-1 text-xs text-muted-foreground" title={tOrgs('projects.hint')}>
                        {tOrgs('projects.counts', { active: t.projectsAwake ?? 0, deactivated: t.projectsDeactivated ?? 0 })}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2 font-mono text-xs text-muted-foreground" title={t.organizationMigratedAt ? tOrgs('migrated', { date: formatDate(t.organizationMigratedAt) }) : tOrgs('notMigrated')}>
                    {t.publicId ?? '—'}
                    {!t.organizationMigratedAt && <span className="ml-1 text-amber-600">·</span>}
                  </td>
                  <td className="px-2 py-2 whitespace-nowrap text-muted-foreground">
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
                            title: tOrgs(next ? 'internal.markTitle' : 'internal.unmarkTitle'),
                            description: next
                              ? tOrgs('internal.markDescription', { name: t.name })
                              : tOrgs('internal.unmarkDescription', { name: t.name }),
                            confirmText: tOrgs(next ? 'internal.markConfirm' : 'internal.unmarkConfirm'),
                          });
                          if (!ok) return;
                          setInternalTeamId(t.id);
                          try {
                            await api.console.setTeamInternal(t.id, next);
                            setTeams((prev) => prev.map((x) => (x.id === t.id ? { ...x, isInternal: next } : x)));
                            toast.success(tOrgs(next ? 'internal.marked' : 'internal.unmarked', { name: t.name }));
                          } catch (err: any) {
                            toast.error(errorText(err, tErrors, { fallback: tOrgs('internal.failed') }));
                          } finally {
                            setInternalTeamId(null);
                          }
                        }}
                      >
                        {internalTeamId === t.id ? tPage('saving') : t.isInternal ? tOrgs('internal.unmark') : tOrgs('internal.mark')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-red-600 hover:text-red-700"
                      disabled={deletingTeamId === t.id || t.projectCount > 0}
                      title={
                        t.projectCount > 0
                          ? tOrgs('delete.hasProjects')
                          : undefined
                      }
                      onClick={async () => {
                        const ok = await confirmDialog({
                          title: tOrgs('delete.title'),
                          description: tOrgs('delete.description', { name: t.name }),
                          confirmText: tOrgs('delete.confirm'),
                          destructive: true,
                        });
                        if (!ok) return;
                        setDeletingTeamId(t.id);
                        try {
                          await api.auth.deleteManagementTeam(t.id);
                          setTeams((prev) => prev.filter((x) => x.id !== t.id));
                          toast.success(tOrgs('delete.done', { name: t.name }));
                        } catch (err: any) {
                          toast.error(errorText(err, tErrors, { fallback: tOrgs('delete.failed') }));
                        } finally {
                          setDeletingTeamId(null);
                        }
                      }}
                    >
                      {deletingTeamId === t.id ? tOrgs('delete.busy') : tOrgs('delete.button')}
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
        <div className="flex items-center justify-between gap-x-4 gap-y-2 max-md:flex-wrap">
          <h2 className="text-base font-semibold">{tAudit('logs.title')}</h2>
          <p className="text-xs text-muted-foreground">
            {auditRowsCurrent
              ? tAudit(auditTotalExact ? 'logs.summary' : 'logs.summaryAbout', {
                  count: auditTotal,
                  page: auditPage,
                  pages: auditTotalPages,
                  loading: auditLoading ? 'yes' : 'no',
                })
              : auditLoading
                ? tPage('loading')
                : auditError
                  ? tAudit('logs.notLoaded')
                  : ''}
          </p>
        </div>
        {auditRowsCurrent && auditWindowDays !== null && (
          <p className="text-xs text-muted-foreground" data-testid="audit-search-window">
            {tAudit('logs.window', { count: auditWindowDays })}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Input
            value={auditSearch}
            onChange={(e) => setAuditSearch(e.target.value)}
            placeholder={tAudit('logs.search')}
            className="h-9 w-full max-w-sm"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {tAudit('logs.from')}
              <DateInput aria-label={tAudit('logs.fromDate')} value={auditDateFrom} onChange={setAuditDateFrom} className="h-9" />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {tAudit('logs.to')}
              <DateInput aria-label={tAudit('logs.toDate')} value={auditDateTo} onChange={setAuditDateTo} className="h-9" />
            </label>
            <FormSelect aria-label={tAudit('logs.severityFilter')}
              value={auditSeverityFilter}
              onChange={(e) =>
                setAuditSeverityFilter(
                  e.target.value as 'ALL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
                )
              }
              className="h-9"
>
              <option value="ALL">{tAudit('logs.severity.ALL')}</option>
              <option value="LOW">{tAudit('logs.severity.LOW')}</option>
              <option value="MEDIUM">{tAudit('logs.severity.MEDIUM')}</option>
              <option value="HIGH">{tAudit('logs.severity.HIGH')}</option>
              <option value="CRITICAL">{tAudit('logs.severity.CRITICAL')}</option>
            </FormSelect>
            <FormSelect aria-label={tAudit('logs.resultFilter')}
              value={auditResultFilter}
              onChange={(e) =>
                setAuditResultFilter(e.target.value as 'ALL' | 'SUCCESS' | 'FAILED')
              }
              className="h-9"
>
              <option value="ALL">{tAudit('logs.result.ALL')}</option>
              <option value="SUCCESS">{tAudit('logs.result.SUCCESS')}</option>
              <option value="FAILED">{tAudit('logs.result.FAILED')}</option>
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
              {tAudit('logs.clear')}
            </Button>
          </div>
        </div>
        <div className="max-h-[70vh] overflow-y-auto overflow-x-auto rounded-md border">
          <table className="w-full min-w-[1220px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-2 py-2" title={tAudit('logs.timeZoneHint')}>
                  {tAudit.rich('logs.column.time', {
                    timeZone: (() => {
                      try {
                        return Intl.DateTimeFormat().resolvedOptions().timeZone;
                      } catch {
                        return tAudit('logs.localTime');
                      }
                    })(),
                    zone: (words) => <span className="font-normal">{words}</span>,
                  })}
                </th>
                <th className="px-2 py-2">{tAudit('logs.column.severity')}</th>
                <th className="px-2 py-2">{tAudit('logs.column.result')}</th>
                <th className="px-2 py-2">{tAudit('logs.column.action')}</th>
                <th className="px-2 py-2">{tAudit('logs.column.actor')}</th>
                <th className="px-2 py-2">{tAudit('logs.column.resource')}</th>
                <th className="px-2 py-2">{tAudit('logs.column.trace')}</th>
              </tr>
            </thead>
            <tbody>
              {auditError && !auditLoading ? (
                <tr>
                  <td className="px-2 py-6 text-center" colSpan={7} role="alert">
                    <p className="text-sm text-destructive">{tAudit('logs.failed', { reason: auditError })}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => void fetchAuditLogs(auditPage)}
                    >
                      {tPage('retry')}
                    </Button>
                  </td>
                </tr>
              ) : visibleAuditLogs.length === 0 ? (
                <tr>
                  <td className="px-2 py-6 text-center text-muted-foreground" colSpan={7}>
                    {auditRangeInvalid
                      ? tAudit('logs.rangeInvalid')
                      : auditLoading || auditShownKey === null
                        ? tPage('loading')
                        : tAudit('logs.empty')}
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
                        {log.success ? tAudit('logs.success') : tAudit('logs.failure')}
                      </span>
                    </td>
                    <td className="max-w-[280px] px-2 py-2">
                      <button
                        type="button"
                        className="w-full truncate text-left font-medium hover:underline"
                        title={tAudit('logs.openDetails', { action: log.action })}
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
                        <CopyableId value={log.actorUserId} label={tAudit('logs.actorId')} />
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
                              :<CopyableId value={log.resourceId} label={tAudit('logs.resourceId')} />
                            </>
                          ) : null}
                        </div>
                      )}
                    </td>
                    <td className="max-w-[260px] truncate px-2 py-2">
                      <CopyableId value={log.traceId} label={tAudit('logs.traceId')} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {auditTotalPages > 1 && (
          <div className="flex items-center justify-between gap-2 pt-2 max-md:flex-wrap">
            <p className="text-xs text-muted-foreground">
              {tAudit('logs.range', {
                from: (auditPage - 1) * AUDIT_PAGE_SIZE + 1,
                to: Math.min(auditPage * AUDIT_PAGE_SIZE, auditTotal),
                total: auditTotal,
              })}
            </p>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage <= 1 || auditLoading}
                onClick={() => fetchAuditLogs(1)}
              >
                {tPage('first')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage <= 1 || auditLoading}
                onClick={() => fetchAuditLogs(auditPage - 1)}
              >
                {tPage('previous')}
              </Button>
              <span className="px-2 text-sm">
                {auditPage.toLocaleString(uiLocale())} / {auditTotalPages.toLocaleString(uiLocale())}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage >= auditTotalPages || auditLoading}
                onClick={() => fetchAuditLogs(auditPage + 1)}
              >
                {tPage('next')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={auditPage >= auditTotalPages || auditLoading}
                onClick={() => fetchAuditLogs(auditTotalPages)}
              >
                {tPage('last')}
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
          <DialogTitle>{tAudit('entry.title')}</DialogTitle>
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
                      <span className="font-medium">{tAudit('entry.who')}</span>{' '}
                      {log.actorDisplayName ||
                        (actor
                          ? `${getDisplayName({ firstName: actor.firstName, lastName: actor.lastName, email: actor.email })}${actor.email ? ` (${actor.email})` : ''}`
                          : log.actorUserId)}
                    </p>
                    <p><span className="font-medium">{tAudit('entry.when')}</span> {formatDateTime(log.createdAt)}</p>
                    <p><span className="font-medium">{tAudit('entry.organization')}</span> {teamName || '-'} {teamId ? `(${teamId})` : ''}</p>
                    <p><span className="font-medium">{tAudit('entry.project')}</span> {projectName || '-'} {projectId ? `(${projectId})` : ''}</p>
                    <p>
                      <span className="font-medium">{tAudit('entry.resource')}</span>{' '}
                      {log.resourceDisplayName ||
                        `${log.resourceType}${log.resourceId ? `:${log.resourceId}` : ''}`}
                    </p>
                    <p><span className="font-medium">{tAudit('entry.trace')}</span> <span className="font-mono text-xs">{log.traceId}</span></p>
                    {(method || url) && (
                      <p><span className="font-medium">{tAudit('entry.http')}</span> {method} {url} {statusCode ? `(${statusCode})` : ''}</p>
                    )}
                    <p><span className="font-medium">{tAudit('entry.latency')}</span> {Number.isFinite(latencyMs as number) ? `${latencyMs} ms` : '-'}</p>
                  </div>

                  {nested && (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">{tAudit('entry.metadata')}</p>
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
                {tAudit('entry.logId', { id: auditActionPreview?.log.id ?? '' })}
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
          <DialogTitle>{tUsers('password.title')}</DialogTitle>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {passwordDialogUser?.email}
            </p>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Input
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={tUsers('password.placeholder')}
                  className="pr-10"
                />
                <button
                  type="button"
                  aria-label={tUsers('password.copy')}
                  title={tUsers('password.copy')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={async () => {
                    if (!newPassword) {
                      toast.error(tUsers('password.nothingToCopy'));
                      return;
                    }
                    try {
                      await navigator.clipboard.writeText(newPassword);
                      toast.success(tUsers('password.copied'));
                    } catch {
                      toast.error(tUsers('password.copyFailed'));
                    }
                  }}
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
              <Button type="button" variant="outline" onClick={generatePassword}>
                {tUsers('password.generate')}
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
                {tPage('cancel')}
              </Button>
              <Button onClick={handleResetPassword} disabled={savingPassword}>
                {savingPassword ? tPage('saving') : tUsers('password.reset')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
