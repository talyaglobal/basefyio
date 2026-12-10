'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
} from 'recharts';
import { api } from '@/lib/api';
import type { ProjectListItem, TeamMember } from '@/lib/types';
import { useActiveTeam, useDashboard, useOrgNoun } from './layout';
import { Badge } from '@/components/ui/badge';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Hint } from '@/components/ui/hint';
import { CreateProjectDialog } from '@/components/create-project-dialog';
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
  UserCog,
  Calendar,
  CheckCircle2,
  PauseCircle,
  X,
} from 'lucide-react';
import { format, subMonths, startOfMonth, endOfMonth, parseISO, isWithinInterval } from 'date-fns';
import { RootAlertsPanel } from '@/components/root-alerts-panel';
import { cn, projectStatusBadgeClass, projectStatusLabel } from '@/lib/utils';

// ── Helpers ──────────────────────────────────────────────────
function buildMonthlyData(projects: ProjectListItem[], months = 6) {
  return Array.from({ length: months }, (_, i) => {
    const d = subMonths(new Date(), months - 1 - i);
    const start = startOfMonth(d);
    const end = endOfMonth(d);
    const count = projects.filter((p) => {
      const created = parseISO(p.createdAt);
      return isWithinInterval(created, { start, end });
    }).length;
    return { month: format(d, 'MMM'), count };
  });
}

function buildStatusData(
  projects: ProjectListItem[],
  deactivatedCount: number,
  deletedCount: number,
) {
  const active = projects.filter((p) => p.status === 'ACTIVE').length;
  const paused = projects.filter((p) => p.status === 'PAUSED').length;
  // Paused projects are in the main list (and in Total Projects). Legacy frozen
  // rows are only in the separately fetched deactivated count; show the surplus
  // as its own slice so Active + Deactivated + Frozen never exceeds the total
  // the cards and the Projects page show.
  const frozen = Math.max(0, deactivatedCount - paused);
  return [
    { name: 'Active', value: active, color: '#14b8a6', query: 'status=ACTIVE' },
    { name: 'Deactivated', value: paused, color: '#f59e0b', query: 'view=deactivated' },
    { name: 'Frozen (legacy)', value: frozen, color: '#a78bfa', query: 'view=deactivated' },
    { name: 'Deleted', value: deletedCount, color: '#ef4444', query: 'view=trash' },
  ].filter((d) => d.value > 0);
}

// ── Stat Card ─────────────────────────────────────────────────
const STAT_COLORS = [
  'from-blue-500/20 to-blue-600/10 border-blue-500/20',
  'from-emerald-500/20 to-emerald-600/10 border-emerald-500/20',
  'from-violet-500/20 to-violet-600/10 border-violet-500/20',
  'from-amber-500/20 to-amber-600/10 border-amber-500/20',
  'from-rose-500/20 to-rose-600/10 border-rose-500/20',
  'from-cyan-500/20 to-cyan-600/10 border-cyan-500/20',
  'from-indigo-500/20 to-indigo-600/10 border-indigo-500/20',
] as const;

function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  colorIndex = 0,
  href,
}: {
  icon: React.ElementType;
  label: string;
  value: string | number;
  sub?: string;
  colorIndex?: number;
  href: string;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={`block w-full text-left rounded-xl border bg-gradient-to-br ${STAT_COLORS[colorIndex % STAT_COLORS.length]} p-5 backdrop-blur-sm transition-all hover:shadow-md hover:-translate-y-0.5 active:scale-[0.98]`}
    >
      {/* Icon + Label row */}
      <div className="flex items-center gap-2.5 mb-3">
        <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
        <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground leading-tight">{label}</span>
        <ArrowRight className="h-3.5 w-3.5 text-muted-foreground/40 ml-auto shrink-0" />
      </div>
      {/* Value */}
      <p className="text-3xl font-bold tabular-nums tracking-tight">{value}</p>
      {sub && <p className="text-xs text-muted-foreground mt-1">{sub}</p>}
    </Link>
  );
}

// ── Main ─────────────────────────────────────────────────────
export default function DashboardPage() {
  const router = useRouter();
  const { activeTeamId, setActiveTeamId, viewTeamId, setViewTeamId, refreshKey, refreshTeams } = useDashboard();
  const { profile, teams } = useDashboard();

  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [teamDropdownOpen, setTeamDropdownOpen] = useState(false);

  const viewTeam = viewTeamId === 'all' ? null : teams.find((t) => t.id === viewTeamId);
  // Same words as the header's menu: teams are called organizations when that is switched on.
  const { nouns, lower, lowers } = useOrgNoun();
  const viewLabel = viewTeamId === 'all' ? `All ${nouns}` : (viewTeam?.name ?? `Select ${lower}`);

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

  useEffect(() => {
    if (!teams.length) return;
    setLoading(true);

    if (viewTeamId === 'all') {
      // One request for the projects of every team
      api.projects.listAll()
        .then((all) => {
          setProjects(all);
          // Same scope as the Team page: the active team's members only.
          return api.teams.listMembers(activeTeamId || teams[0].id).catch(() => [] as TeamMember[]);
        })
        .then((m) => setMembers(m))
        .catch((err) => toast.error(err.message))
        .finally(() => setLoading(false));
    } else {
      Promise.all([
        api.projects.list(viewTeamId),
        api.teams.listMembers(viewTeamId),
      ])
        .then(([p, m]) => {
          setProjects(p);
          setMembers(m);
        })
        .catch((err) => {
          const msg = err?.message || '';
          if (msg.includes('Not a member') || msg.includes('Forbidden')) {
            // User's active team is stale — switch to first available team
            const fallback = teams.find((t) => t.id !== viewTeamId) ?? teams[0];
            if (fallback) {
              toast.warning('Switched to a different team — previous team was inaccessible.');
              setViewTeamId(fallback.id);
              setActiveTeamId(fallback.id);
              void api.teams.setActive(fallback.id).catch(() => {});
            } else {
              toast.error(msg);
            }
          } else {
            toast.error(msg);
          }
        })
        .finally(() => setLoading(false));
    }
  }, [viewTeamId, activeTeamId, teams, refreshKey]);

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
    void api.projects.listAll()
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
    const others = [...counts].map(([st, n]) => `${n} ${st.toLowerCase().replace(/_/g, ' ')}`);
    return [`${activeCount} active`, ...others].join(' · ');
  })();
  const thisMonth = projects.filter((p) => {
    const start = startOfMonth(new Date());
    return isWithinInterval(parseISO(p.createdAt), { start, end: new Date() });
  }).length;
  const recentProjects = [...projects]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 5);

  const monthlyData = buildMonthlyData(projects, 6);
  const totalThisMonth = monthlyData[monthlyData.length - 1].count;
  const totalLastMonth = monthlyData[monthlyData.length - 2].count;
  const ownerCount = members.filter((m) => m.role === 'OWNER').length;

  const statusData = buildStatusData(projects, deactivatedCount, deletedCount);

  if (loading) {
    return (
      <div className="space-y-6">
        {/* Same height as the real header (title + subtitle + buttons) so the page does not jump when data arrives. */}
        <div className="flex h-[52px] items-center justify-between" aria-hidden="true">
          <div className="space-y-2">
            <div className="h-7 w-32 animate-pulse rounded bg-card" />
            <div className="h-4 w-56 animate-pulse rounded bg-card" />
          </div>
          <div className="h-10 w-40 animate-pulse rounded-md bg-card" />
        </div>
        {/* The team selector row of the real page (h-12). */}
        <div className="h-12 w-48 animate-pulse rounded-xl bg-card" aria-hidden="true" />
        <div className="basefyio-grid-row-hover grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border bg-card" />
          ))}
        </div>
        <div className="basefyio-grid-row-hover grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2 h-64 animate-pulse rounded-xl border bg-card" />
          <div className="h-64 animate-pulse rounded-xl border bg-card" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {profile?.role === 'ROOT' && <RootAlertsPanel showRead={false} title="ROOT Alerts (Unread)" />}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Overview</h1>
          <p className="text-sm text-muted-foreground">
            Your team&apos;s activity at a glance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Hint text="Turn an Excel or CSV file into database tables for a project">
            <Button asChild className="border-0 bg-[#217346] text-white hover:bg-[#1a5c38] focus-visible:ring-2 focus-visible:ring-[#217346] focus-visible:ring-offset-2 focus-visible:ring-offset-background dark:bg-[#217346] dark:hover:bg-[#2a8c57]">
              <Link prefetch={false} href="/dashboard/blueprints" data-tour="overview-sheet-to-app">
                <FileSpreadsheet className="mr-2 h-4 w-4" />
                Sheet to App
              </Link>
            </Button>
          </Hint>
          <Button onClick={() => setDialogOpen(true)} data-tour="overview-new-project" className="bg-brand-gradient text-white border-0 hover:opacity-90">
            <Plus className="mr-2 h-4 w-4" />
            New Project
          </Button>
        </div>
      </div>

      {/* Team selector + search */}
      <div className="flex items-center gap-3">
        {/* Team selector */}
        <div className="relative shrink-0" data-team-selector="true">
          <button
            type="button"
            onClick={() => setTeamDropdownOpen((prev) => !prev)}
            data-tour="overview-scope"
            className="flex h-12 items-center gap-2 rounded-xl border border-input bg-card px-4 text-sm font-medium shadow-sm transition-colors hover:bg-accent"
          >
            <Users className="h-4 w-4 text-muted-foreground" />
            <span className="max-w-[160px] truncate">{viewLabel}</span>
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
          {teamDropdownOpen && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-64 max-h-72 overflow-y-auto rounded-xl border bg-card p-1 shadow-lg">
              {/* All Teams option */}
              <button
                type="button"
                onClick={() => { changeViewTeam('all'); setTeamDropdownOpen(false); }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm transition-colors',
                  viewTeamId === 'all' ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-accent',
                )}
              >
                <span>All {nouns}</span>
                {viewTeamId === 'all' && <Check className="ml-auto h-3.5 w-3.5 shrink-0" />}
              </button>
              <div className="mx-2 my-1 border-t border-border" />
              {sortedTeams.length === 0 ? (
                <p className="px-3 py-4 text-center text-sm text-muted-foreground">No {lowers} found.</p>
              ) : sortedTeams.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => { changeViewTeam(t.id); setTeamDropdownOpen(false); }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm transition-colors',
                    viewTeamId === t.id ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-accent',
                  )}
                >
                  <span className="truncate">{t.name}</span>
                  {viewTeamId === t.id && <Check className="ml-auto h-3.5 w-3.5 shrink-0" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Search */}
        <div className="relative min-w-0 flex-1" data-dashboard-search="true" data-tour="overview-search">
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
            placeholder="Search projects across all your teams..."
            autoComplete="off"
            autoCorrect="off"
            className={cn(
              'h-12 w-full rounded-xl border border-input bg-card pl-12 pr-12 text-sm shadow-sm',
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
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        {showSearchDropdown && (
          <div className="absolute left-0 top-full z-30 mt-2 w-full max-h-[min(60vh,24rem)] overflow-y-auto rounded-xl border border-border bg-card shadow-lg">
            {allTeamsLoading && allTeamsProjects.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">Loading projects…</p>
            ) : searchResults.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {searchQuery.trim() ? 'No projects match that name.' : 'No projects in your teams yet.'}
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
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-gradient text-sm font-bold text-white shadow-sm">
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

      {/* Stat Cards */}
      <div className="basefyio-grid-row-hover grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-tour="overview-stats">
        <StatCard
          icon={Database}
          label="Total Projects"
          value={projects.length}
          sub={statusBreakdown}
          colorIndex={0}
          href="/dashboard/projects"
        />
        <StatCard
          icon={CheckCircle2}
          label="Active Projects"
          value={activeCount}
          sub={projects.length > 0 ? `${Math.round((activeCount / projects.length) * 100)}% of total` : undefined}
          colorIndex={1}
          href="/dashboard/projects?status=ACTIVE"
        />
        <StatCard
          icon={Users}
          label="Team Members"
          value={members.length}
          sub={`${ownerCount} ${ownerCount === 1 ? 'owner' : 'owners'} · active team`}
          colorIndex={2}
          href="/dashboard/team"
        />
        <StatCard
          icon={Calendar}
          label="Created This Month"
          value={thisMonth}
          sub={
            totalThisMonth > totalLastMonth
              ? '↑ more than last month'
              : totalThisMonth < totalLastMonth
                ? '↓ less than last month'
                : totalLastMonth > 0
                  ? 'Same as last month'
                  : 'No projects last month'
          }
          colorIndex={3}
          href="/dashboard/projects?filter=this-month"
        />
      </div>

      {/* Charts Row */}
      <div className="basefyio-grid-row-hover grid gap-4 lg:grid-cols-3">
        {/* Monthly Area Chart */}
        <div className="lg:col-span-2 rounded-xl border bg-card p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-semibold">Project Creation</h2>
              <p className="text-xs text-muted-foreground">Last 6 months</p>
            </div>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </div>
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart data={monthlyData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
              <XAxis dataKey="month" tick={{ fontSize: 12 }} className="text-muted-foreground" />
              <YAxis tick={{ fontSize: 12 }} allowDecimals={false} className="text-muted-foreground" />
              <Tooltip
                contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }}
                labelStyle={{ color: 'hsl(var(--foreground))', fontWeight: 600 }}
                itemStyle={{ color: 'hsl(var(--primary))' }}
              />
              <Area
                type="monotone"
                dataKey="count"
                name="Projects"
                stroke="hsl(var(--primary))"
                strokeWidth={2}
                fill="url(#areaGrad)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Status Bar Chart */}
        <div className="rounded-xl border bg-card p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-semibold">By Status</h2>
              <p className="text-xs text-muted-foreground">Current distribution</p>
            </div>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </div>
          {statusData.length === 0 ? (
            <div className="flex h-[200px] items-center justify-center text-sm text-muted-foreground">
              No projects yet
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={statusData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }}
                  labelStyle={{ color: 'hsl(var(--foreground))', fontWeight: 600 }}
                  itemStyle={{ color: 'hsl(var(--foreground))' }}
                  cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }}
                />
                <Bar
                  dataKey="value"
                  name="Projects"
                  radius={[4, 4, 0, 0]}
                  className="cursor-pointer"
                  onClick={(d: any) => {
                    const q = d?.payload?.query;
                    if (q) router.push(`/dashboard/projects?${q}`);
                  }}
                >
                  {statusData.map((entry, i) => (
                    <Cell key={i} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
          {/* Legend — click to open that status filtered in Projects */}
          <div className="mt-3 flex flex-wrap gap-3">
            {statusData.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => router.push(`/dashboard/projects?${s.query}`)}
                className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                title={`View ${s.name} projects`}
              >
                <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                {s.name} ({s.value})
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Recent Projects + Quick Actions Row */}
      <div className="basefyio-grid-row-hover grid gap-4 lg:grid-cols-3">
        {/* Recent Projects */}
        <div className="lg:col-span-2 rounded-xl border bg-card p-5" data-tour="overview-recent">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-semibold">Recent Projects</h2>
              <p className="text-xs text-muted-foreground">Last updated</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="text-xs"
              onClick={() => router.push('/dashboard/projects')}
            >
              View all
              <ArrowRight className="ml-1 h-3 w-3" />
            </Button>
          </div>

          {recentProjects.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-3 rounded-lg border border-dashed">
              <FolderOpen className="h-8 w-8 text-muted-foreground/50" />
              <p className="text-sm text-muted-foreground">No projects yet</p>
              <Button size="sm" onClick={() => setDialogOpen(true)} data-tour="overview-create-first">
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                Create first project
              </Button>
            </div>
          ) : (
            <div className="space-y-1">
              {recentProjects.map((p) => (
                <Link prefetch={false}
                  key={p.id}
                  href={`/dashboard/projects/${p.id}`}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-accent group"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-gradient shadow-sm">
                    <Database className="h-4 w-4 text-white" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{p.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Updated {format(parseISO(p.updatedAt), 'MMM d, yyyy')}
                    </p>
                  </div>
                  <Badge
                    variant="secondary"
                    className={cn('shrink-0 text-[10px] h-5', projectStatusBadgeClass(p.status))}
                  >
                    {projectStatusLabel(p.status).toUpperCase()}
                  </Badge>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Quick Actions */}
        <div className="rounded-xl border bg-card p-5 space-y-4" data-tour="overview-quick-actions">
          <div>
            <h2 className="font-semibold">Quick Actions</h2>
            <p className="text-xs text-muted-foreground">Common tasks</p>
          </div>

          <div className="space-y-2">
            <button
              onClick={() => setDialogOpen(true)}
              className="flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm font-medium transition-colors hover:bg-accent"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-gradient text-white shadow-sm">
                <Plus className="h-4 w-4" />
              </div>
              New Project
            </button>

            <Link prefetch={false}
              href="/dashboard/projects"
              className="flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm font-medium transition-colors hover:bg-accent"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted">
                <FolderOpen className="h-4 w-4 text-muted-foreground" />
              </div>
              All Projects
              <ArrowRight className="ml-auto h-4 w-4 text-muted-foreground" />
            </Link>

            <Link prefetch={false}
              href="/dashboard/team"
              className="flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm font-medium transition-colors hover:bg-accent"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted">
                <Users className="h-4 w-4 text-muted-foreground" />
              </div>
              Team Settings
              <ArrowRight className="ml-auto h-4 w-4 text-muted-foreground" />
            </Link>

            <Link prefetch={false}
              href="/dashboard/account"
              className="flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm font-medium transition-colors hover:bg-accent"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted">
                <UserCog className="h-4 w-4 text-muted-foreground" />
              </div>
              Account Settings
              <ArrowRight className="ml-auto h-4 w-4 text-muted-foreground" />
            </Link>
          </div>
        </div>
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
