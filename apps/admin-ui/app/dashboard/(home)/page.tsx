'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import dynamic from 'next/dynamic';
import { api } from '@/lib/api';
import type { ProjectListItem, TeamMember } from '@/lib/types';
import { useDashboard, useOrgNoun } from '@/lib/dashboard-context';
import { Badge, StatusDot } from '@/components/ui/badge';
import { IconTile, SectionHeader } from '@/components/ui/icon-tile';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Hint } from '@/components/ui/hint';
import { CreateProjectDialog } from '@/components/create-project-dialog-lazy';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Database,
  FolderOpen,
  Plus,
  FileSpreadsheet,
  Search,
  TrendingUp,
  Users,
  Activity,
  Calendar,
  CheckCircle2,
  PauseCircle,
  X,
  type LucideIcon,
} from 'lucide-react';
import { startOfMonth, parseISO, isWithinInterval } from 'date-fns';
import { buildMonthlyData, buildStatusData, monthTrend, projectsCreatedIn } from '@/lib/overview-charts';
import { PageHeader } from '@/components/ui/page-header';
import { RootAlertsPanel } from '@/components/root-alerts-on-demand';
import { OverviewInsights } from '@/components/overview/overview-insights';
import { SectionFailed } from '@/components/overview/section-failed';
import { formatDate } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { knownProjectStatus, projectStatusText } from '@/lib/project-status';
import { cn, projectStatusBadgeClass } from '@/lib/utils';

// The chart library is about 100 KB: it loads beside the data, not before the page can start.
const loadCharts = () => import('@/components/overview-charts');
const chartSpace = () => <div className="h-[160px]" />;
const MonthlyProjectsChart = dynamic(() => loadCharts().then((m) => m.MonthlyProjectsChart), { ssr: false, loading: chartSpace });
const ProjectStatusChart = dynamic(() => loadCharts().then((m) => m.ProjectStatusChart), { ssr: false, loading: chartSpace });

// ── Stat Card ─────────────────────────────────────────────────
function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  href,
}: {
  icon: LucideIcon;
  label: string;
  value: string | number;
  sub?: string;
  href: string;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      className="flex w-full min-w-0 flex-col gap-1.5 rounded-md border bg-card p-4 text-left transition-colors hover:border-brand-border hover:bg-brand-subtle"
    >
      <div className="flex items-start gap-2">
        <IconTile icon={Icon} tone="brand" size="sm" className="mt-0.5" />
        <span className="min-w-0 flex-1 break-words text-body-sm font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="min-w-0">
        <p className="font-display text-title-lg tracking-normal tabular-nums text-foreground">{value}</p>
        {sub && <p className="mt-0.5 text-caption font-normal text-muted-foreground">{sub}</p>}
      </div>
    </Link>
  );
}

// ── Main ─────────────────────────────────────────────────────
export default function DashboardPage() {
  const t = useTranslations('home');
  const tErrors = useTranslations('errors');
  const tState = useTranslations('common.projectState');
  // Read by the effect that loads the lists: as dependencies they would load them again after a change of language.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const router = useRouter();
  const { activeTeamId, setActiveTeamId, viewTeamId, setViewTeamId, refreshKey, refreshTeams } = useDashboard();
  const { profile, teams } = useDashboard();

  useEffect(() => { void loadCharts().catch(() => {}); }, []);

  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [loading, setLoading] = useState(true);
  // The list did not load: that is not an account without projects.
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [teamDropdownOpen, setTeamDropdownOpen] = useState(false);

  const viewTeam = viewTeamId === 'all' ? null : teams.find((t) => t.id === viewTeamId);
  // Same words as the header's menu: teams are called organizations when that is switched on.
  const { org } = useOrgNoun();
  const viewLabel = viewTeamId === 'all' ? t('scope.all', { org }) : (viewTeam?.name ?? t('scope.select', { org }));

  function changeViewTeam(id: string) {
    setViewTeamId(id);
    if (id !== 'all') {
      void switchTeam(id);
    }
  }
  const sortedTeams = useMemo(() => [...teams].sort((a, b) => a.name.localeCompare(b.name)), [teams]);

  // Close team dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-team-selector="true"]')) return;
      setTeamDropdownOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  async function switchTeam(teamId: string) {
    try {
      await api.teams.setActive(teamId);
      const Cookies = (await import('js-cookie')).default;
      Cookies.set('basefyio_active_team', teamId, { expires: 365, path: '/' });
      setActiveTeamId(teamId);
      setTeamDropdownOpen(false);
    } catch { /* silent */ }
  }

  // ── Project search (all teams) ──
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [allTeamsProjects, setAllTeamsProjects] = useState<(ProjectListItem & { teamId: string; teamName: string })[]>([]);
  const [allTeamsLoading, setAllTeamsLoading] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Deactivated + deleted projects are excluded from the main list; fetch their
  // counts separately so the By Status chart can show (and link to) them.
  const [deactivatedCount, setDeactivatedCount] = useState(0);
  const [deletedCount, setDeletedCount] = useState(0);

  // The scope whose projects are on screen: a reload of the same scope keeps them, another scope starts empty.
  const shownScope = useRef<string | null>(null);

  useEffect(() => {
    if (!teams.length) return;
    let cancelled = false;
    if (shownScope.current !== viewTeamId) {
      shownScope.current = null;
      setLoading(true);
      setProjects([]);
      setProjectsFailed(false);
      setMembers(null);
    }
    const all = viewTeamId === 'all';

    const fail = (err: any) => {
      if (cancelled) return;
      const msg = err?.message || '';
      if (!all && (msg.includes('Not a member') || msg.includes('Forbidden'))) {
        // User's active team is stale — switch to first available team
        const fallback = teams.find((t) => t.id !== viewTeamId) ?? teams[0];
        if (fallback && fallback.id !== viewTeamId) {
          cancelled = true; // the other request of this load fails the same way
          toast.warning(text.current.t('teamSwitched'));
          setViewTeamId(fallback.id);
          setActiveTeamId(fallback.id);
          void api.teams.setActive(fallback.id).catch(() => {});
          return;
        }
      }
      toast.error(errorText(err, text.current.tErrors));
    };

    // Side by side, each shown as it arrives: the projects do not wait for the members.
    (all ? api.projects.listAll({ sizes: false }) : api.projects.list(viewTeamId, { sizes: false }))
      .then((list) => {
        if (cancelled) return;
        setProjects(list);
        setProjectsFailed(false);
        shownScope.current = viewTeamId;
      })
      .catch((err) => {
        if (!cancelled && shownScope.current !== viewTeamId) setProjectsFailed(true);
        fail(err);
      })
      .finally(() => { if (!cancelled) setLoading(false); });

    // "All": same scope as the Team page, the active team's members only.
    api.teams.listMembers(all ? activeTeamId || teams[0].id : viewTeamId)
      .then((m) => { if (!cancelled) setMembers(m); })
      .catch((err) => {
        if (all) { if (!cancelled) setMembers([]); } else fail(err);
      });

    return () => { cancelled = true; };
  }, [viewTeamId, activeTeamId, teams, refreshKey, attempt]);

  // Deactivated + deleted counts for the By Status chart, scoped like the list.
  useEffect(() => {
    if (!teams.length) { setDeactivatedCount(0); setDeletedCount(0); return; }
    const scope = viewTeamId === 'all' ? '' : viewTeamId;
    api.projects.listDeactivated(scope).then((l) => setDeactivatedCount(l.length)).catch(() => setDeactivatedCount(0));
    api.projects.listDeleted(scope).then((l) => setDeletedCount(l.length)).catch(() => setDeletedCount(0));
  }, [viewTeamId, activeTeamId, teams, refreshKey]);

  // Load all team projects for search
  useEffect(() => {
    if (!teams.length) { setAllTeamsProjects([]); return; }
    let cancelled = false;
    setAllTeamsLoading(true);
    void api.projects.listAll({ sizes: false })
      .then((list) => list.filter((p) => p.status === 'ACTIVE').map((p) => ({ ...p, teamId: p.teamId ?? '', teamName: p.teamName ?? '' })))
      .catch(() => [] as (ProjectListItem & { teamId: string; teamName: string })[])
      .then((rows) => {
        if (!cancelled) setAllTeamsProjects(rows);
      }).finally(() => { if (!cancelled) setAllTeamsLoading(false); });
    return () => { cancelled = true; };
  }, [teams]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...allTeamsProjects].sort((a, b) => {
      const au = a.updatedAt || a.createdAt || '';
      const bu = b.updatedAt || b.createdAt || '';
      return au < bu ? 1 : au > bu ? -1 : a.name.localeCompare(b.name);
    });
    if (!q) return sorted.slice(0, 12);
    return sorted.filter((p) => p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q));
  }, [allTeamsProjects, searchQuery]);

  const showSearchDropdown = searchFocused || searchQuery.trim().length > 0;

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-dashboard-search="true"]')) return;
      setSearchFocused(false);
      setSearchQuery('');
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Derived stats
  const activeCount = projects.filter((p) => p.status === 'ACTIVE').length;
  const statusBreakdown = (() => {
    const counts = new Map<string, number>();
    for (const p of projects) {
      if (p.status !== 'ACTIVE') counts.set(p.status, (counts.get(p.status) ?? 0) + 1);
    }
    const others = [...counts].map(([st, count]) => {
      const known = knownProjectStatus(st);
      return known ? t(`stats.byStatus.${known}`, { count }) : `${count} ${st.toLowerCase().replace(/_/g, ' ')}`;
    });
    return [t('stats.byStatus.ACTIVE', { count: activeCount }), ...others].join(' · ');
  })();
  const thisMonth = projects.filter((p) => {
    const start = startOfMonth(new Date());
    return isWithinInterval(parseISO(p.createdAt), { start, end: new Date() });
  }).length;
  const recentProjects = [...projects]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 5);

  const monthlyData = buildMonthlyData(projects, 6);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const selectedBar = monthlyData.find((m) => m.key === selectedMonth) ?? null;
  const createdInMonth = selectedBar ? projectsCreatedIn(projects, selectedBar.key) : [];
  const toggleMonth = (key: string) => setSelectedMonth((cur) => (cur === key ? null : key));
  const totalThisMonth = monthlyData[monthlyData.length - 1].count;
  const totalLastMonth = monthlyData[monthlyData.length - 2].count;
  const ownerCount = (members ?? []).filter((m) => m.role === 'OWNER').length;

  const statusData = buildStatusData(projects, deactivatedCount, deletedCount).map((s) => ({ ...s, name: t(`status.name.${s.status}`) }));

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <>
            <Hint text={t('sheetToAppHint')}>
              <Button asChild variant="outline">
                <Link prefetch={false} href="/dashboard/blueprints" data-tour="overview-sheet-to-app">
                  <FileSpreadsheet className="mr-2 h-4 w-4" />
                  {t('sheetToApp')}
                </Link>
              </Button>
            </Hint>
            <Button onClick={() => setDialogOpen(true)} data-tour="overview-new-project">
              <Plus className="mr-2 h-4 w-4" />
              {t('newProject')}
            </Button>
          </>
        }
      />

      {profile?.role === 'ROOT' && <RootAlertsPanel showRead={false} />}

      {/* Team selector + search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        {/* Team selector */}
        <div className="relative min-w-0 shrink-0" data-team-selector="true">
          <button
            type="button"
            onClick={() => setTeamDropdownOpen((prev) => !prev)}
            data-tour="overview-scope"
            className="flex h-12 w-full items-center gap-2 rounded-md border border-input bg-card px-4 text-sm font-medium transition-colors hover:bg-accent"
          >
            <Users className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="truncate sm:max-w-40">{viewLabel}</span>
            <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
          {teamDropdownOpen && (
            <div className="absolute left-0 top-full z-40 mt-1.5 max-h-72 w-full sm:w-64 overflow-y-auto rounded-md border bg-card p-1 shadow-float">
              {/* All Teams option */}
              <button
                type="button"
                onClick={() => { changeViewTeam('all'); setTeamDropdownOpen(false); }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm transition-colors',
                  viewTeamId === 'all' ? 'bg-selected text-primary font-medium' : 'hover:bg-accent',
                )}
              >
                <span>{t('scope.all', { org })}</span>
                {viewTeamId === 'all' && <Check className="ml-auto h-3.5 w-3.5 shrink-0" />}
              </button>
              <div className="mx-2 my-1 border-t border-border" />
              {sortedTeams.length === 0 ? (
                <p className="px-3 py-4 text-center text-sm text-muted-foreground">{t('scope.none', { org })}</p>
              ) : sortedTeams.map((team) => (
                <button
                  key={team.id}
                  type="button"
                  onClick={() => { changeViewTeam(team.id); setTeamDropdownOpen(false); }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm transition-colors',
                    viewTeamId === team.id ? 'bg-selected text-primary font-medium' : 'hover:bg-accent',
                  )}
                >
                  <span className="truncate">{team.name}</span>
                  {viewTeamId === team.id && <Check className="ml-auto h-3.5 w-3.5 shrink-0" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Search */}
        <div className="relative min-w-0 flex-1 sm:min-w-[16rem]" data-dashboard-search="true" data-tour="overview-search">
          <Search
            className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              setSearchQuery('');
              setSearchFocused(false);
              e.currentTarget.blur();
            }}
            onChange={(e) => setSearchQuery(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => { setTimeout(() => setSearchFocused(false), 150); }}
            placeholder={t('search.placeholder')}
            autoComplete="off"
            autoCorrect="off"
            className={cn(
              'h-12 w-full rounded-md border border-input bg-card pl-12 pr-12 text-sm',
              'placeholder:text-muted-foreground/70',
              'focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30',
              'transition-shadow duration-150',
              // our own clear button replaces the browser one
              '[&::-webkit-search-cancel-button]:hidden',
            )}
          />
          {searchQuery && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setSearchQuery('')}
              className="absolute right-4 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={t('search.clear')}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        {showSearchDropdown && (
          <div className="absolute left-0 top-full z-30 mt-2 w-full max-h-[min(60vh,24rem)] overflow-y-auto rounded-md border border-border bg-card shadow-float">
            {allTeamsLoading && allTeamsProjects.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">{t('search.loading')}</p>
            ) : searchResults.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {searchQuery.trim() ? t('search.noMatch') : t('search.none')}
              </p>
            ) : (
              <ul className="p-1">
                {searchResults.map((project) => (
                  <li key={project.id}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setSearchQuery('');
                        setSearchFocused(false);
                        router.push(`/dashboard/projects/${project.id}`);
                      }}
                      className="flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left text-sm transition-colors hover:bg-accent"
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border bg-muted text-sm font-semibold text-foreground">
                        {project.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{project.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{project.teamName}</p>
                      </div>
                      <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        </div>
      </div>

      <div className="space-y-4">
      {/* Cards and charts ask the column how wide it is, not the window: the guide panel takes a third of a laptop. */}
      <div className="[container-type:inline-size]">
        {loading ? (
          // Only the parts that need the project list; the header, the scope and the search above work already.
          <div className="grid grid-cols-2 gap-4 wide:grid-cols-4" role="status" aria-label={t('loading')} data-tour-block>
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-[106px] rounded-md border bg-card" />
            ))}
          </div>
        ) : projectsFailed ? (
          <div className="rounded-md border bg-card px-5 py-4">
            <SectionFailed text={t('listFailed')} onRetry={() => setAttempt((n) => n + 1)} />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 wide:grid-cols-4" data-tour="overview-stats">
            <StatCard
              icon={Database}
              label={t('stats.total')}
              value={projects.length}
              sub={statusBreakdown}
              href="/dashboard/projects"
            />
            <StatCard
              icon={CheckCircle2}
              label={t('stats.active')}
              value={activeCount}
              sub={projects.length > 0 ? t('stats.activeShare', { percent: Math.round((activeCount / projects.length) * 100) }) : undefined}
              href="/dashboard/projects?status=ACTIVE"
            />
            <StatCard
              icon={Users}
              label={t('stats.members')}
              value={members ? members.length : '…'}
              sub={members ? t('stats.owners', { count: ownerCount }) : t('stats.activeTeam')}
              href="/dashboard/team"
            />
            <StatCard
              icon={Calendar}
              label={t('stats.thisMonth')}
              value={thisMonth}
              sub={t(`stats.trend.${monthTrend(totalThisMonth, totalLastMonth)}`)}
              href="/dashboard/projects?filter=this-month"
            />
          </div>
        )}
      </div>

      {/* Usage, limits, problems and changes. An account without projects has none of it: its page says how to start. */}
      {teams.length > 0 && (loading || projectsFailed || projects.length > 0) && <OverviewInsights scope={viewTeamId} refreshKey={refreshKey} />}

      {loading ? (
        <div className="[container-type:inline-size]">
          <div className="grid gap-4 wider:grid-cols-3">
            {[1, 2, 3].map((i) => <div key={i} className="h-[290px] rounded-md border bg-card" />)}
          </div>
        </div>
      ) : projectsFailed ? null : (
      <div className="[container-type:inline-size]">
      <div className="grid gap-4 wide:grid-cols-2 wider:grid-cols-3">
        {/* First here for its place in the row; on a new account it holds the way to start. */}
        <div className={cn('min-w-0 rounded-md border bg-card p-5 wide:col-span-2', recentProjects.length === 0 ? 'order-last wider:col-span-3' : 'wider:col-span-1')} data-tour="overview-recent">
          <SectionHeader
            className="mb-4"
            icon={FolderOpen}
            tone="brand"
            title={t('recent.title')}
            description={t('recent.description')}
            action={
              <Button
                variant="ghost"
                size="sm"
                className="text-xs text-link"
                onClick={() => router.push('/dashboard/projects')}
              >
                {t('recent.viewAll')}
                <ArrowRight className="ml-1 h-3 w-3" />
              </Button>
            }
          />

          {recentProjects.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-3 rounded-md border border-dashed border-brand-border bg-subtle">
              <IconTile icon={FolderOpen} tone="brand" size="lg" />
              <p className="text-sm text-muted-foreground">{t('recent.none')}</p>
              <Button size="sm" onClick={() => setDialogOpen(true)} data-tour="overview-create-first">
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                {t('recent.createFirst')}
              </Button>
            </div>
          ) : (
            <div className="space-y-1">
              {recentProjects.map((p) => (
                <Link prefetch={false}
                  key={p.id}
                  href={`/dashboard/projects/${p.id}`}
                  className="flex w-full items-center gap-3 rounded-sm px-3 py-2.5 text-left transition-colors hover:bg-brand-subtle"
                >
                  <IconTile icon={Database} tone="brand" size="md" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{p.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {t('recent.updated', { date: formatDate(p.updatedAt) })}
                    </p>
                  </div>
                  <Badge
                    variant="secondary"
                    className={cn('shrink-0 text-xs h-5', projectStatusBadgeClass(p.status))}
                  >
                    <StatusDot />
                    {projectStatusText(p.status, tState)}
                  </Badge>
                </Link>
              ))}
            </div>
          )}
        </div>
        {/* Monthly bar chart: one cobalt series, 4px top radius, no fill gradient. */}
        <div className={cn('min-w-0 rounded-md border bg-card p-5', recentProjects.length === 0 && 'wider:col-span-2')}>
          <SectionHeader className="mb-4" icon={TrendingUp} tone="brand" title={t('creation.title')} description={t('creation.description')} />
          <MonthlyProjectsChart data={monthlyData} selectedMonth={selectedMonth} onSelect={toggleMonth} />
          {/* Keyboard and screen-reader route to the same list the bars open. */}
          <div className="sr-only">
            {monthlyData.map((m) => (
              <Button key={m.key} variant="ghost" size="sm" aria-pressed={selectedMonth === m.key} onClick={() => toggleMonth(m.key)}>
                {t('creation.month', { month: m.label, count: m.count })}
              </Button>
            ))}
          </div>
          {selectedBar && (
            <div className="mt-4 border-t pt-4" aria-live="polite">
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="text-sm font-medium">
                  {t('creation.createdIn', { month: selectedBar.label })}
                  <span className="ml-2 text-muted-foreground">{createdInMonth.length}</span>
                </p>
                <Button variant="ghost" size="sm" onClick={() => setSelectedMonth(null)}>
                  {t('creation.clear')}
                </Button>
              </div>
              {createdInMonth.length === 0 ? (
                <p className="py-2 text-sm text-muted-foreground">{t('creation.none', { month: selectedBar.label })}</p>
              ) : (
                <ul className="max-h-64 divide-y overflow-y-auto">
                  {createdInMonth.map((p) => (
                    <li key={p.id}>
                      <Link
                        prefetch={false}
                        href={`/dashboard/projects/${p.id}`}
                        className="flex items-center gap-3 rounded-sm px-2 py-2 transition-colors hover:bg-accent"
                      >
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{p.name}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                          {formatDate(p.createdAt)}
                        </span>
                        <Badge variant="secondary" className={cn('shrink-0 text-xs', projectStatusBadgeClass(p.status))}>
                          <StatusDot />
                          {projectStatusText(p.status, tState)}
                        </Badge>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Status Bar Chart */}
        <div className="min-w-0 rounded-md border bg-card p-5">
          <SectionHeader className="mb-4" icon={Activity} tone="brand" title={t('status.title')} description={t('status.description')} />
          {statusData.length === 0 ? (
            <div className="flex h-[160px] items-center justify-center text-sm text-muted-foreground">
              {t('status.none')}
            </div>
          ) : (
            <ProjectStatusChart data={statusData} onSelect={(query) => router.push(`/dashboard/projects?${query}`)} />
          )}
          {/* Legend — click to open that status filtered in Projects */}
          <div className="mt-3 flex flex-wrap gap-3">
            {statusData.map((s) => (
              <button
                key={s.status}
                type="button"
                onClick={() => router.push(`/dashboard/projects?${s.query}`)}
                className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                title={t(`status.view.${s.status}`)}
              >
                <span className="h-2.5 w-2.5 rounded-xs" style={{ background: s.color }} />
                {s.name} ({s.value})
              </button>
            ))}
          </div>
        </div>
      </div>
      </div>
      )}
      </div>

      {activeTeamId && (
        <CreateProjectDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onCreated={() => {
            // Reload every list on the page under the current view (#348): the overview, the
            // counts and the sidebar all read refreshKey.
            refreshTeams();
          }}
          teamId={activeTeamId}
        />
      )}
    </div>
  );
}
