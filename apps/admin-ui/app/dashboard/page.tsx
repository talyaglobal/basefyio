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
} from 'recharts';
import { api } from '@/lib/api';
import type { ProjectListItem, TeamMember } from '@/lib/types';
import { useActiveTeam, useDashboard, useOrgNoun } from './layout';
import { Badge, StatusDot } from '@/components/ui/badge';
import { IconTile, SectionHeader } from '@/components/ui/icon-tile';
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
  Calendar,
  CheckCircle2,
  PauseCircle,
  X,
  type LucideIcon,
} from 'lucide-react';
import { format, startOfMonth, parseISO, isWithinInterval } from 'date-fns';
import { BRAND_BAR, buildMonthlyData, buildStatusData, monthTrend, projectsCreatedIn } from '@/lib/overview-charts';
import { PageHeader } from '@/components/ui/page-header';
import { RootAlertsPanel } from '@/components/root-alerts-panel';
import { cn, projectStatusBadgeClass, projectStatusLabel } from '@/lib/utils';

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
      className="flex w-full flex-col gap-3 rounded-md border bg-card p-4 text-left transition-colors hover:border-brand-border hover:bg-brand-subtle"
    >
      <div className="flex items-center gap-2.5">
        <IconTile icon={Icon} tone="brand" size="md" />
        <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="min-w-0">
        <p className="font-display text-title-lg tracking-normal tabular-nums text-foreground">{value}</p>
        {sub && <p className="mt-0.5 truncate text-caption font-normal text-muted-foreground">{sub}</p>}
      </div>
    </Link>
  );
}

// Same box model as StatCard (same padding, gaps and text line heights), so the grid keeps its height on load.
function StatCardSkeleton() {
  return (
    <div className="flex w-full flex-col gap-3 rounded-md border bg-card p-4">
      <div className="flex items-center gap-2.5">
        <IconTile icon={Database} tone="brand" size="md" />
        <span className="text-body-sm font-medium">&nbsp;</span>
      </div>
      <div className="min-w-0">
        <p className="font-display text-title-lg">&nbsp;</p>
        <p className="mt-0.5 text-caption font-normal">&nbsp;</p>
      </div>
    </div>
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
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const selectedBar = monthlyData.find((m) => m.key === selectedMonth) ?? null;
  const createdInMonth = selectedBar ? projectsCreatedIn(projects, selectedBar.key) : [];
  const toggleMonth = (key: string) => setSelectedMonth((cur) => (cur === key ? null : key));
  const totalThisMonth = monthlyData[monthlyData.length - 1].count;
  const totalLastMonth = monthlyData[monthlyData.length - 2].count;
  const ownerCount = members.filter((m) => m.role === 'OWNER').length;

  const statusData = buildStatusData(projects, deactivatedCount, deletedCount);

  // Static, so the loading state renders the same header and nothing below it moves when data arrives.
  const header = (
    <PageHeader
      title="Overview"
      description={<>Your team&apos;s activity at a glance.</>}
      actions={
        <>
          <Hint text="Turn an Excel or CSV file into database tables for a project">
            <Button asChild variant="outline">
              <Link prefetch={false} href="/dashboard/blueprints" data-tour="overview-sheet-to-app">
                <FileSpreadsheet className="mr-2 h-4 w-4" />
                Sheet to App
              </Link>
            </Button>
          </Hint>
          <Button onClick={() => setDialogOpen(true)} data-tour="overview-new-project">
            <Plus className="mr-2 h-4 w-4" />
            New Project
          </Button>
        </>
      }
    />
  );

  if (loading) {
    return (
      <div className="space-y-6">
        {header}
        {/* Holds the ROOT alerts slot of the loaded page, so React reuses each node for its own counterpart. */}
        {null}
        {/* The team selector and search row of the real page. */}
        <div className="flex items-center gap-3" aria-hidden="true">
          <div className="h-12 w-40 shrink-0 rounded-md bg-card" />
          <div className="h-12 min-w-0 flex-1 rounded-md bg-card" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
          {[1, 2, 3, 4].map((i) => (
            <StatCardSkeleton key={i} />
          ))}
        </div>
        <div className="basefyio-grid-row-hover grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2 h-64 rounded-md border bg-card" />
          <div className="h-64 rounded-md border bg-card" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}

      {profile?.role === 'ROOT' && <RootAlertsPanel showRead={false} title="ROOT Alerts (Unread)" />}

      {/* Team selector + search */}
      <div className="flex items-center gap-3">
        {/* Team selector */}
        <div className="relative shrink-0" data-team-selector="true">
          <button
            type="button"
            onClick={() => setTeamDropdownOpen((prev) => !prev)}
            data-tour="overview-scope"
            className="flex h-12 items-center gap-2 rounded-md border border-input bg-card px-4 text-sm font-medium transition-colors hover:bg-accent"
          >
            <Users className="h-4 w-4 text-muted-foreground" />
            <span className="max-w-[160px] truncate">{viewLabel}</span>
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
          {teamDropdownOpen && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-64 max-h-72 overflow-y-auto rounded-md border bg-card p-1 shadow-float">
              {/* All Teams option */}
              <button
                type="button"
                onClick={() => { changeViewTeam('all'); setTeamDropdownOpen(false); }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm transition-colors',
                  viewTeamId === 'all' ? 'bg-selected text-primary font-medium' : 'hover:bg-accent',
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
                    viewTeamId === t.id ? 'bg-selected text-primary font-medium' : 'hover:bg-accent',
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
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        {showSearchDropdown && (
          <div className="absolute left-0 top-full z-30 mt-2 w-full max-h-[min(60vh,24rem)] overflow-y-auto rounded-md border border-border bg-card shadow-float">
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

      {/* Stat Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-tour="overview-stats">
        <StatCard
          icon={Database}
          label="Total Projects"
          value={projects.length}
          sub={statusBreakdown}
          href="/dashboard/projects"
        />
        <StatCard
          icon={CheckCircle2}
          label="Active Projects"
          value={activeCount}
          sub={projects.length > 0 ? `${Math.round((activeCount / projects.length) * 100)}% of total` : undefined}
          href="/dashboard/projects?status=ACTIVE"
        />
        <StatCard
          icon={Users}
          label="Team Members"
          value={members.length}
          sub={`${ownerCount} ${ownerCount === 1 ? 'owner' : 'owners'} · active team`}
          href="/dashboard/team"
        />
        <StatCard
          icon={Calendar}
          label="This month"
          value={thisMonth}
          sub={monthTrend(totalThisMonth, totalLastMonth)}
          href="/dashboard/projects?filter=this-month"
        />
      </div>

      {/* Charts Row */}
      <div className="grid gap-4 lg:grid-cols-3">
        {/* Monthly bar chart: one cobalt series, 4px top radius, no fill gradient. */}
        <div className="lg:col-span-2 rounded-md border bg-card p-5">
          <SectionHeader className="mb-4" icon={TrendingUp} tone="brand" title="Project Creation" description="Last 6 months" />
          <ResponsiveContainer width="100%" height={200}>
            <BarChart
              data={monthlyData}
              margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
              className="cursor-pointer"
              // The whole column answers, not only the bar: a short bar has little to aim at.
              onClick={(state: any) => {
                const bar = monthlyData[Number(state?.activeIndex)];
                if (bar) toggleMonth(bar.key);
              }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
              <XAxis dataKey="month" tick={{ fontSize: 12 }} tickLine={false} className="text-muted-foreground" />
              <YAxis tick={{ fontSize: 12 }} allowDecimals={false} tickLine={false} axisLine={false} className="text-muted-foreground" />
              <Tooltip
                contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }}
                labelStyle={{ color: 'hsl(var(--foreground))', fontWeight: 600 }}
                itemStyle={{ color: 'hsl(var(--foreground))' }}
                cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }}
              />
              <Bar
                dataKey="count"
                name="Projects"
                fill={BRAND_BAR}
                radius={[4, 4, 0, 0]}
                maxBarSize={40}
              >
                {monthlyData.map((m) => (
                  <Cell key={m.key} fill={BRAND_BAR} fillOpacity={selectedMonth && selectedMonth !== m.key ? 0.35 : 1} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          {/* Keyboard and screen-reader route to the same list the bars open. */}
          <div className="sr-only">
            {monthlyData.map((m) => (
              <Button key={m.key} variant="ghost" size="sm" aria-pressed={selectedMonth === m.key} onClick={() => toggleMonth(m.key)}>
                {m.label}: {m.count} {m.count === 1 ? 'project' : 'projects'}
              </Button>
            ))}
          </div>
          {selectedBar && (
            <div className="mt-4 border-t pt-4" aria-live="polite">
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="text-sm font-medium">
                  Created in {selectedBar.label}
                  <span className="ml-2 text-muted-foreground">{createdInMonth.length}</span>
                </p>
                <Button variant="ghost" size="sm" onClick={() => setSelectedMonth(null)}>
                  Clear
                </Button>
              </div>
              {createdInMonth.length === 0 ? (
                <p className="py-2 text-sm text-muted-foreground">No projects were created in {selectedBar.label}.</p>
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
                          {format(parseISO(p.createdAt), 'MMM d, yyyy')}
                        </span>
                        <Badge variant="secondary" className={cn('shrink-0 text-xs', projectStatusBadgeClass(p.status))}>
                          <StatusDot />
                          {projectStatusLabel(p.status).toUpperCase()}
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
        <div className="rounded-md border bg-card p-5">
          <SectionHeader className="mb-4" icon={Activity} tone="brand" title="By Status" description="Current distribution" />
          {statusData.length === 0 ? (
            <div className="flex h-[200px] items-center justify-center text-sm text-muted-foreground">
              No projects yet
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <BarChart
                data={statusData}
                margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
                className="cursor-pointer"
                onClick={(state: any) => {
                  const bar = statusData[Number(state?.activeIndex)];
                  if (bar) router.push(`/dashboard/projects?${bar.query}`);
                }}
              >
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
                  maxBarSize={56}
                  minPointSize={4}
                  name="Projects"
                  radius={[4, 4, 0, 0]}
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
                <span className="h-2.5 w-2.5 rounded-xs" style={{ background: s.color }} />
                {s.name} ({s.value})
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Recent Projects (full width) */}
      <div>
        <div className="rounded-md border bg-card p-5" data-tour="overview-recent">
          <SectionHeader
            className="mb-4"
            icon={FolderOpen}
            tone="brand"
            title="Recent Projects"
            description="Last updated"
            action={
              <Button
                variant="ghost"
                size="sm"
                className="text-xs text-link"
                onClick={() => router.push('/dashboard/projects')}
              >
                View all
                <ArrowRight className="ml-1 h-3 w-3" />
              </Button>
            }
          />

          {recentProjects.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-3 rounded-md border border-dashed border-brand-border bg-subtle">
              <IconTile icon={FolderOpen} tone="brand" size="lg" />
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
                  className="flex w-full items-center gap-3 rounded-sm px-3 py-2.5 text-left transition-colors hover:bg-brand-subtle group"
                >
                  <IconTile icon={Database} tone="brand" size="md" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{p.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Updated {format(parseISO(p.updatedAt), 'MMM d, yyyy')}
                    </p>
                  </div>
                  <Badge
                    variant="secondary"
                    className={cn('shrink-0 text-xs h-5', projectStatusBadgeClass(p.status))}
                  >
                    <StatusDot />
                    {projectStatusLabel(p.status).toUpperCase()}
                  </Badge>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                </Link>
              ))}
            </div>
          )}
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
