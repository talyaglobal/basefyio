'use client';

import { browserStores, clearStoredQueryTabs } from '@/lib/query-storage';
import { customerPlanLabel } from '@/lib/plan-label';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BetaBadge } from '@/components/beta-badge';
import { Logo } from '@/components/ui/logo';
import { TypedLogo } from '@/components/ui/typed-logo';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import Cookies from 'js-cookie';
import { toast } from 'sonner';
import { clearTokens, stopProactiveRefresh, getRefreshToken, getIdToken } from '@/lib/auth';
import { api } from '@/lib/api';
import type { Project, ProjectListItem, Team, UserInfo } from '@/lib/types';
import { useViewTeam } from '@/app/dashboard/layout';
import { isBillingPath } from '@/lib/dashboard-nav';
import { useSidebarMode, DASHBOARD_SIDEBAR_KEY, PROJECT_SIDEBAR_KEY } from '@/lib/sidebar-mode';
import { showsAllOrganizations } from '@/lib/billing-summary';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConnectionStringsView } from '@/components/connection-strings';
import {
  Bell,
  Book,
  Bot,
  Box,
  ChevronDown,
  ChevronsUpDown,
  Code,
  Database,
  ExternalLink,
  FolderOpen,
  KeyRound,
  LayoutDashboard,
  Link2,
  List,
  Radio,
  Cloud,
  CreditCard,
  FileSpreadsheet,
  HardDrive,
  MessageSquareText,
  LogOut,
  MessageSquarePlus,
  Plus,
  Search,
  Server,
  Settings,
  Shield,
  Terminal,
  User,
  Users,
  Menu,
  X,
  GitBranch,
  Plug,
} from 'lucide-react';
import { FeedbackModal } from '@/components/feedback-modal';
import { ThemeToggle } from '@/components/theme-toggle';
import { NotificationsBell } from '@/components/notifications-bell';
import { RootAlertsIndicator } from '@/components/root-alerts-indicator';
import { ChangelogWidget } from '@/components/changelog-widget';
import { TourButton, TourMenuItem } from '@/components/tour/tour-button';
import type { UserProfile } from '@/lib/types';
import { useDashboard, useOrgNoun, orgPath } from '@/app/dashboard/layout';
import { OrganizationKindIcon } from '@/components/organization-kind';
import { useProject } from '@/contexts/project-context';
import { cn } from '@/lib/utils';
import { menuArrowKeys, useEscape } from '@/lib/keyboard';

interface HeaderProps {
  user: UserInfo;
  activeTeamId: string | null;
  onTeamChange: (teamId: string, opts?: { source?: 'user-switch' | 'route-sync' }) => void;
  refreshKey?: number;
  profile?: UserProfile | null;
}

function projectToListItem(p: Project): ProjectListItem {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    status: p.status,
    folderId: null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export function Header({ user, activeTeamId, onTeamChange, refreshKey = 0, profile }: HeaderProps) {
  const router = useRouter();
  const pathname = usePathname();
  const activeTeamIdRef = useRef(activeTeamId);
  activeTeamIdRef.current = activeTeamId;
  const { viewTeamId, setViewTeamId } = useViewTeam();
  const headerRef = useRef<HTMLElement | null>(null);

  const { teams, inviteCount } = useDashboard();
  // "Organization" once the operator switched the organization pages on; "Team" until then.
  const { on: orgUi, noun, nouns, lower, lowers } = useOrgNoun();
  // Read the current project from context (populated by ProjectLayout) — no extra fetch needed
  const { project: contextProject } = useProject();
  const [teamProjects, setTeamProjects] = useState<ProjectListItem[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [projectsMenuOpen, setProjectsMenuOpen] = useState(false);
  const [docsMenuOpen, setDocsMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [newTeamOpen, setNewTeamOpen] = useState(false);

  // Open the feedback composer when arriving with ?feedback=compose (e.g. from
  // the marketing site's Feedback button, which routes here once signed in).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('feedback') === 'compose') {
      setFeedbackOpen(true);
      params.delete('feedback');
      const qs = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
  }, []);
  const [newTeamName, setNewTeamName] = useState('');
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [teamSearch, setTeamSearch] = useState('');
  const [projectSearch, setProjectSearch] = useState('');

  const anyMenuOpen = dropdownOpen || projectsMenuOpen || docsMenuOpen || userMenuOpen || mobileMenuOpen;
  useEscape(() => {
    setDropdownOpen(false);
    setProjectsMenuOpen(false);
    setDocsMenuOpen(false);
    setUserMenuOpen(false);
    setMobileMenuOpen(false);
  }, anyMenuOpen);

  useEffect(() => {
    const onGlobalPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-nav-dropdown-root="true"]')) return;
      setDropdownOpen(false);
      setProjectsMenuOpen(false);
      setDocsMenuOpen(false);
      setUserMenuOpen(false);
    };
    document.addEventListener('mousedown', onGlobalPointerDown);
    return () => {
      document.removeEventListener('mousedown', onGlobalPointerDown);
    };
  }, []);

  useEffect(() => {
    // When "All Teams" is selected, the project switcher must search across
    // every team's projects — not just the active team's.
    if (viewTeamId === 'all') {
      if (!teams.length) {
        setTeamProjects([]);
        return;
      }
      let cancelled = false;
      setProjectsLoading(true);
      api.projects.listAll()
        .catch(() => [])
        .then((all) => {
          if (cancelled) return;
          setTeamProjects(all.filter((p) => p.status === 'ACTIVE'));
        })
        .finally(() => {
          if (!cancelled) setProjectsLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    if (!activeTeamId) {
      setTeamProjects([]);
      return;
    }
    setProjectsLoading(true);
    api.projects
      .list(activeTeamId)
      .then((list) =>
        setTeamProjects(list.filter((p) => p.status === 'ACTIVE')),
      )
      .catch(() => setTeamProjects([]))
      .finally(() => setProjectsLoading(false));
  }, [activeTeamId, viewTeamId, teams, refreshKey]);

  const dashboardMode = useSidebarMode(DASHBOARD_SIDEBAR_KEY);
  const projectMode = useSidebarMode(PROJECT_SIDEBAR_KEY);
  const sidebarRail = (pathname.startsWith('/dashboard/projects/') ? projectMode : dashboardMode) !== 'open';
  const currentProjectIdFromPath = pathname.startsWith('/dashboard/projects/')
    ? pathname.slice('/dashboard/projects/'.length).split('/')[0] || null
    : null;

  // Derive routeProject from context — ProjectLayout already fetched it, no second request needed
  const routeProject = contextProject?.id === currentProjectIdFromPath ? contextProject : null;

  // Sync active team when the route project belongs to a different team
  useEffect(() => {
    if (!routeProject) return;
    // Opening a project picks its organization: the switcher names it everywhere from here on.
    if (viewTeamId === 'all') setViewTeamId(routeProject.teamId);
    if (routeProject.teamId === activeTeamIdRef.current) return;
    (async () => {
      try {
        await api.teams.setActive(routeProject.teamId);
        Cookies.set('basefyio_active_team', routeProject.teamId, { expires: 365 });
        onTeamChange(routeProject.teamId, { source: 'route-sync' });
      } catch {
        /* keep header label even if team switch fails */
      }
    })();
  }, [routeProject, onTeamChange, viewTeamId, setViewTeamId]);

  const activeTeam = teams.find((t) => t.id === activeTeamId);

  // On a project route, the switcher shows that project's team — even when the
  // user arrived from "All Teams" — without changing viewTeamId, so returning to
  // the projects list resumes the All Teams view.
  const routeTeam = routeProject
    ? teams.find((t) => t.id === routeProject.teamId) ?? null
    : null;
  const onProjectPath = !!currentProjectIdFromPath;
  const headerTeamLabel = routeTeam
    ? routeTeam.name
    : viewTeamId === 'all' && onProjectPath && activeTeam
      ? activeTeam.name
    : viewTeamId === 'all'
      ? `All ${nouns}`
      : activeTeam?.name || `Select ${lower}`;
  const headerOwnerTeam = routeTeam ?? (viewTeamId === 'all' ? null : activeTeam);

  const currentProjectInTeam = currentProjectIdFromPath
    ? teamProjects.find((p) => p.id === currentProjectIdFromPath)
    : null;

  const projectsMenuLabel =
    routeProject?.id === currentProjectIdFromPath
      ? routeProject.name
      : currentProjectInTeam
        ? currentProjectInTeam.name
        // Not "Projects": the navigation link beside it already has that name.
        : 'Select project';

  const menuProjects = useMemo(() => {
    const list = [...teamProjects];
    if (
      routeProject?.id === currentProjectIdFromPath &&
      !list.some((x) => x.id === routeProject.id)
    ) {
      list.unshift(projectToListItem(routeProject));
    }
    return list;
  }, [teamProjects, routeProject, currentProjectIdFromPath]);

  const filteredTeams = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    if (!q) return teams;
    return teams.filter((team) => team.name.toLowerCase().includes(q));
  }, [teams, teamSearch]);

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return menuProjects;
    return menuProjects.filter((project) => {
      const name = project.name.toLowerCase();
      const slug = project.slug.toLowerCase();
      return name.includes(q) || slug.includes(q);
    });
  }, [menuProjects, projectSearch]);

  // Keep the current section (e.g. /connect) when jumping to another project.
  function openProject(projectId: string) {
    const section = currentProjectIdFromPath
      ? pathname.slice(`/dashboard/projects/${currentProjectIdFromPath}`.length).split('/')[1]
      : undefined;
    setProjectsMenuOpen(false);
    router.push(`/dashboard/projects/${projectId}${section ? `/${section}` : ''}`);
  }

  async function switchTeam(teamId: string) {
    try {
      await api.teams.setActive(teamId);
      Cookies.set('basefyio_active_team', teamId, { expires: 365 });
      onTeamChange(teamId, { source: 'user-switch' });
      setDropdownOpen(false);
      setProjectsMenuOpen(false);
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  function viewAllOrganizations() {
    setViewTeamId('all');
    // One organization's billing address keeps showing that organization, so leave it.
    if (isBillingPath(pathname) && showsAllOrganizations('all', teams.length)) router.push('/dashboard/billing');
  }

  async function handleCreateTeam() {
    if (!newTeamName.trim()) return;
    setCreatingTeam(true);
    try {
      const team = await api.teams.create(newTeamName.trim());
      await api.teams.setActive(team.id);
      import('js-cookie').then(({ default: Cookies }) => {
        Cookies.set('basefyio_active_team', team.id, { expires: 365 });
      });
      onTeamChange(team.id, { source: 'user-switch' });
      setNewTeamName('');
      setNewTeamOpen(false);
      setDropdownOpen(false);
      toast.success(`Team "${team.name}" created`);
    } catch (err: any) {
      toast.error(err.message || 'Failed to create team');
    } finally {
      setCreatingTeam(false);
    }
  }

  async function handleLogout() {
    // Stop the proactive refresh timer FIRST to prevent it from
    // restoring tokens after we clear them (race condition).
    stopProactiveRefresh();

    const refreshToken = getRefreshToken();
    const idToken = getIdToken();

    // Clear local tokens and cookies before any async work so the UI
    // reflects the signed-out state immediately.
    clearStoredQueryTabs(browserStores());
    clearTokens();
    Cookies.remove('basefyio_active_team');

    // Revoke tokens server-side (fire-and-forget) then redirect to login.
    // We intentionally do NOT follow the Keycloak logout URL to avoid
    // showing Keycloak's "Do you want to log out?" confirmation page.
    // The proxy adds the HttpOnly cookie's refresh token and clears the cookie;
    // `refreshToken` is only set for a token still in script-readable storage.
    api.auth.logout(refreshToken, undefined, idToken).catch(() => {});

    window.location.href = '/login';
  }

  return (
    <header ref={headerRef} className="sticky top-0 z-50 shrink-0 bg-background border-b border-border">
      <div className="flex h-14 items-center gap-2 px-3 sm:px-4 md:px-5">
      {/* ── Left: logo / organization / project, as one breadcrumb ─────────── */}
      <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
        <Link href="/dashboard" aria-label="basefyio dashboard" className="flex shrink-0 items-center gap-2 rounded-sm px-1 py-1">
          {/* Mark where the header is tight, wordmark from lg up (never both: packages/ui/logo/README.md). */}
          {/* The mark also stands in for the wordmark while the sidebar is collapsed. */}
          <Logo variant="mark" height={26} title="" className={cn(NAVY_LOGO, sidebarRail ? '' : 'lg:hidden')} />
          {!sidebarRail && (
            <span className="hidden lg:inline-flex">
              <TypedLogo
                height={19}
                title=""
                className={NAVY_LOGO}
                trailing={<BetaBadge className="h-4 px-1" />}
              />
            </span>
          )}
        </Link>

        <nav aria-label="Organization and project" className="hidden min-w-0 items-center gap-1 md:flex">
        <CrumbSlash />
        {/* Organization switcher */}
        <div className="relative min-w-0" data-nav-dropdown-root="true">
          <button
            data-tour="shell-team-switcher"
            onClick={() => {
              setProjectsMenuOpen(false);
              setDocsMenuOpen(false);
              setUserMenuOpen(false);
              setDropdownOpen(!dropdownOpen);
              if (dropdownOpen) {
                setTeamSearch('');
              }
            }}
            aria-haspopup="menu"
            aria-expanded={dropdownOpen}
            className="flex h-control items-center gap-2 rounded-sm px-2 text-body-sm font-medium text-foreground transition-colors hover:bg-hover"
          >
            <span className="flex size-4 shrink-0 items-center justify-center text-brand-text" aria-hidden>
              {orgUi && headerOwnerTeam ? (
                <OrganizationKindIcon kind={headerOwnerTeam.kind} className="h-4 w-4" />
              ) : (
                <Users className="h-4 w-4" />
              )}
            </span>
            <span className="max-w-[120px] truncate lg:max-w-[170px]">
              {headerTeamLabel}
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>

          {dropdownOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setDropdownOpen(false)} />
              <div data-tour-block onKeyDown={menuArrowKeys} className="absolute left-0 top-full z-50 mt-1 w-72 rounded-lg border bg-card shadow-float animate-fade-in">
                <div className="border-b p-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                      type="text"
                      value={teamSearch}
                      onChange={(e) => setTeamSearch(e.target.value)}
                      autoFocus
                      placeholder={`Search ${lowers}...`}
                      className="h-8 w-full rounded-md border bg-background pl-7 pr-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                </div>
                <div className="p-1">
                  {/* All Teams option */}
                  <button
                    onClick={() => {
                      viewAllOrganizations();
                      setDropdownOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors ${
                      viewTeamId === 'all'
                        ? 'bg-selected text-primary font-medium'
                        : 'hover:bg-accent'
                    }`}
                  >
                    <div className="flex h-7 w-7 items-center justify-center text-brand-text shrink-0"><Users className="h-4 w-4" /></div>
                    <div className="min-w-0 text-left flex-1">
                      <p className="font-medium">All {nouns}</p>
                      <p className="text-xs text-muted-foreground">View all projects across {lowers}</p>
                    </div>
                  </button>
                  <div className="mx-2 my-1 border-t border-border" />
                  {filteredTeams.length === 0 ? (
                    <div className="px-3 py-4 text-center text-sm text-muted-foreground">
                      No {lowers} found.
                    </div>
                  ) : filteredTeams.map((team) => (
                    <button
                      key={team.id}
                      onClick={() => {
                        setViewTeamId(team.id);
                        switchTeam(team.id);
                      }}
                      className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors ${
                        viewTeamId === team.id
                          ? 'bg-selected text-primary font-medium'
                          : 'hover:bg-accent'
                      }`}
                    >
                      <div className="flex h-7 w-7 items-center justify-center text-brand-text text-xs font-semibold shrink-0">
                        {orgUi ? (
                          <OrganizationKindIcon kind={team.kind} className="h-4 w-4" />
                        ) : (
                          team.name.charAt(0).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0 text-left flex-1">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate font-medium">{team.name}</p>
                          {team.role === 'OWNER' && (
                            <span className="text-xs font-medium text-muted-foreground shrink-0 border border-border px-1 rounded-xs">Owner</span>
                          )}
                          {orgUi && customerPlanLabel(team.plan, profile?.role === 'ROOT') && (
                            <span className="text-xs font-medium text-brand-text shrink-0 border border-brand-border bg-brand-subtle px-1 rounded-xs">{customerPlanLabel(team.plan, profile?.role === 'ROOT')}</span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {team.memberCount} member{team.memberCount !== 1 ? 's' : ''} · {team.projectCount} project{team.projectCount !== 1 ? 's' : ''}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
                <div className="border-t p-1 space-y-0.5">
                  {orgUi ? (
                    <>
                      <button
                        onClick={() => { setDropdownOpen(false); router.push(orgPath(activeTeam)); }}
                        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent transition-colors"
                      >
                        <Users className="h-3.5 w-3.5" />
                        Organization overview
                      </button>
                      <button
                        onClick={() => { setDropdownOpen(false); router.push(orgPath(activeTeam, '/settings')); }}
                        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent transition-colors"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        Organization settings
                      </button>
                      <button
                        onClick={() => { setDropdownOpen(false); router.push('/dashboard/org/new'); }}
                        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent transition-colors text-muted-foreground"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Create organization
                      </button>
                    </>
                  ) : (
                  <button
                    onClick={() => { setDropdownOpen(false); router.push('/dashboard/team'); }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent transition-colors"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    Team Settings
                  </button>
                  )}
                  {orgUi ? null : newTeamOpen ? (
                    <div className="px-2 pb-1 pt-0.5 space-y-1.5">
                      <input
                        autoFocus
                        type="text"
                        placeholder="Team name..."
                        value={newTeamName}
                        onChange={(e) => setNewTeamName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleCreateTeam();
                          if (e.key === 'Escape') { setNewTeamOpen(false); setNewTeamName(''); }
                        }}
                        className="w-full rounded-md border bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                      <div className="flex gap-1.5">
                        <button
                          onClick={handleCreateTeam}
                          disabled={creatingTeam || !newTeamName.trim()}
                          className="flex-1 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors"
                        >
                          {creatingTeam ? 'Creating...' : 'Create'}
                        </button>
                        <button
                          onClick={() => { setNewTeamOpen(false); setNewTeamName(''); }}
                          className="rounded-md border px-2.5 py-1.5 text-xs hover:bg-accent transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={() => setNewTeamOpen(true)}
                      className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent transition-colors text-muted-foreground"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      New Team
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        <CrumbSlash />
        {/* Project switcher: the projects of the organization in scope (all of them under All Organizations). */}
        <div className="relative min-w-0" data-nav-dropdown-root="true">
          <button
            type="button"
            data-tour="shell-projects-switcher"
            onClick={() => {
              setDropdownOpen(false);
              setDocsMenuOpen(false);
              setUserMenuOpen(false);
              setProjectsMenuOpen(!projectsMenuOpen);
              if (projectsMenuOpen) {
                setProjectSearch('');
              }
            }}
            disabled={!activeTeamId && !routeProject && viewTeamId !== 'all'}
            aria-haspopup="menu"
            aria-expanded={projectsMenuOpen}
            className="flex h-control items-center gap-2 rounded-sm px-2 text-body-sm font-medium text-foreground transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-50"
          >
            <Box className={cn('h-4 w-4 shrink-0', routeProject ? 'text-brand-text' : 'text-muted-foreground')} aria-hidden />
            <span
              className={cn('max-w-[120px] truncate lg:max-w-[180px]', !routeProject && !currentProjectInTeam && 'text-muted-foreground')}
              title={projectsMenuLabel}
            >
              {projectsMenuLabel}
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>

          {projectsMenuOpen && (activeTeamId || routeProject || viewTeamId === 'all') && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setProjectsMenuOpen(false)}
              />
              <div data-tour-block onKeyDown={menuArrowKeys} className="absolute left-0 top-full z-50 mt-1 w-72 max-h-[min(24rem,calc(100vh-5rem))] overflow-hidden rounded-lg border bg-card shadow-float animate-fade-in flex flex-col">
                <div className="border-b px-3 py-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    {viewTeamId === 'all'
                      ? `Projects across all ${lowers}`
                      : `Projects in ${activeTeam?.name ?? lower}`}
                  </p>
                  <div className="relative mt-2">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                      type="text"
                      value={projectSearch}
                      onChange={(e) => setProjectSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && filteredProjects[0]) openProject(filteredProjects[0].id);
                      }}
                      autoFocus
                      placeholder="Search projects..."
                      className="h-8 w-full rounded-md border bg-background pl-7 pr-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-1">
                  {projectsLoading && filteredProjects.length === 0 ? (
                    <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                      Loading…
                    </div>
                  ) : filteredProjects.length === 0 ? (
                    <div className="px-3 py-4 text-center text-sm text-muted-foreground">
                      No projects found.
                    </div>
                  ) : (
                    filteredProjects.map((project) => (
                      <button
                        key={project.id}
                        type="button"
                        onClick={() => openProject(project.id)}
                        className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-left transition-colors ${
                          project.id === currentProjectIdFromPath
                            ? 'bg-selected font-medium text-primary'
                            : 'hover:bg-accent'
                        }`}
                      >
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center text-brand-text">
                          <Box className="h-4 w-4" aria-hidden />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium" title={project.name}>
                            {project.name}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {project.slug}
                          </p>
                        </div>
                      </button>
                    ))
                  )}
                </div>
                <div className="border-t p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setProjectsMenuOpen(false);
                      router.push('/dashboard/projects');
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <List className="h-3.5 w-3.5" />
                    All projects
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
        {routeProject && (
          <>
            <CrumbSlash />
            <Link
              href={`/dashboard/projects/${routeProject.id}/branches`}
              data-tour="shell-branch"
              title="Branches"
              className="flex h-control items-center gap-2 rounded-sm px-2 text-body-sm font-medium text-foreground transition-colors hover:bg-hover"
            >
              <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="max-w-[120px] truncate">{routeProject.previewBranch?.branchName ?? routeProject.branchName ?? 'main'}</span>
              {routeProject.previewBranch || routeProject.branchName ? (
                <Badge variant="info" icon={false} className="hidden lg:inline-flex">PREVIEW</Badge>
              ) : (
                <Badge variant="warning" icon={false} className="hidden lg:inline-flex">PRODUCTION</Badge>
              )}
              <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </Link>
            <Button
              variant="outline"
              size="sm"
              className="ml-2 hidden h-control-xs gap-1.5 px-3 text-xs md:inline-flex"
              data-tour="shell-connect"
              onClick={() => setConnectOpen(true)}
            >
              <Plug className="h-3.5 w-3.5" />
              Connect
            </Button>
          </>
        )}
        </nav>
      </div>

      {/* spacer pushes right section to end */}
      <div className="flex-1" />

      {/* ── Right: docs, feedback, helpers, account ─────────────────────────── */}
      <div className="flex shrink-0 items-center gap-1 md:gap-1.5">
        <button
          onClick={() => { setMobileMenuOpen(!mobileMenuOpen); }}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border bg-background text-foreground xl:hidden"
          aria-label="Open menu"
          data-tour="shell-menu"
        >
          <Menu className="h-4 w-4" />
        </button>

        {inviteCount > 0 && (
          <Button
            variant="outline"
            size="sm"
            className="relative hidden h-9 xl:inline-flex"
            onClick={() => router.push(orgUi ? orgPath(activeTeam, '/members') : '/dashboard/team')}
          >
            <Bell className="mr-1.5 h-3.5 w-3.5" />
            {inviteCount} invite{inviteCount > 1 ? 's' : ''}
          </Button>
        )}

        <Button
          variant="ghost"
          size="sm"
          className="hidden h-control-xs px-2 text-sm font-semibold hover:bg-transparent lg:inline-flex"
          data-tour="shell-feedback"
          onClick={() => { setFeedbackOpen(true); }}
        >
          <span className="feedback-shine">Feedback</span>
        </Button>

        <div className="hidden xl:block">
          <ChangelogWidget />
        </div>
        <TourButton />
        <ThemeToggle />
        {profile?.role === 'ROOT' && <RootAlertsIndicator />}
        <NotificationsBell />

        <span className="mx-1 hidden h-6 w-px bg-border sm:block" aria-hidden />

        <UserMenu
          user={user}
          profile={profile ?? null}
          open={userMenuOpen}
          onOpenChange={(next) => {
            setUserMenuOpen(next);
            if (next) {
                            setDropdownOpen(false);
              setProjectsMenuOpen(false);
              setDocsMenuOpen(false);
            }
          }}
          onLogout={handleLogout}
        />
      </div>

      </div>

      <FeedbackModal open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      {routeProject && (
        <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
          <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Connect to {routeProject.name}</DialogTitle>
            </DialogHeader>
            {connectOpen && <ConnectionStringsView projectId={routeProject.id} />}
          </DialogContent>
        </Dialog>
      )}
      {mobileMenuOpen && (
        <>
          <div className="fixed inset-0 z-40 xl:hidden" onClick={() => setMobileMenuOpen(false)} />
          <div data-tour-block className="absolute right-3 z-50 w-64 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-lg border bg-card p-2 shadow-float xl:hidden" style={{ top: 'var(--header-h, 3.5rem)', maxHeight: 'calc(100dvh - var(--header-h, 3.5rem) - 0.75rem)' }}>
            <button
              onClick={() => { setMobileMenuOpen(false); router.push('/dashboard'); }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            >
              <LayoutDashboard className="h-4 w-4" />
              Dashboard
            </button>
            <button
              onClick={() => { setMobileMenuOpen(false); router.push('/dashboard/projects'); }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            >
              <FolderOpen className="h-4 w-4" />
              Projects
            </button>
            <button
              onClick={() => { setMobileMenuOpen(false); router.push(orgUi ? orgPath(activeTeam, '/members') : '/dashboard/team'); }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            >
              <Users className="h-4 w-4" />
              {noun}
              {inviteCount > 0 && (
                <span className="ml-auto rounded-xs bg-muted px-1.5 text-xs font-medium text-muted-foreground">
                  {inviteCount} invite{inviteCount > 1 ? 's' : ''}
                </span>
              )}
            </button>
            <button
              onClick={() => { setMobileMenuOpen(false); router.push('/dashboard/account'); }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            >
              <Settings className="h-4 w-4" />
              Account
            </button>
            <button
              onClick={() => { setMobileMenuOpen(false); router.push('/dashboard/changelog'); }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            >
              <List className="h-4 w-4" />
              Changelog
            </button>
            {[
              { href: orgUi && activeTeam && !showsAllOrganizations(viewTeamId, teams.length) ? orgPath(activeTeam, '/billing') : '/dashboard/billing', label: 'Billing', Icon: CreditCard },
              { href: '/dashboard/account/api-tokens', label: 'API Tokens', Icon: KeyRound },
              { href: '/dashboard/account/mcp', label: 'MCP', Icon: Bot },
              { href: '/dashboard/blueprints', label: 'Sheet to App', Icon: FileSpreadsheet },
              { href: '/dashboard/feedbacks', label: 'Feedbacks', Icon: MessageSquareText },
            ].map(({ href, label, Icon }) => (
              <button
                key={href}
                onClick={() => { setMobileMenuOpen(false); router.push(href); }}
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
            <a
              href={docsBaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMobileMenuOpen(false)}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            >
              <Book className="h-4 w-4" />
              Docs
              <ExternalLink className="ml-auto h-3 w-3 text-muted-foreground/50" />
            </a>
            <TourMenuItem
              onSelect={() => setMobileMenuOpen(false)}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            />
            <button
              onClick={() => { setMobileMenuOpen(false); setFeedbackOpen(true); }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
            >
              <MessageSquarePlus className="h-4 w-4" />
              Feedback
            </button>
            <div className="my-1 border-t" />
            {/* The desktop team switcher is hidden below md; this is its mobile twin. */}
            <div className="px-3 py-1 text-xs text-muted-foreground">{noun}: {headerTeamLabel}</div>
            <div className="max-h-40 overflow-y-auto">
              {[{ id: 'all', name: `All ${nouns}` }, ...teams].map((t) => (
                <button
                  key={t.id}
                  onClick={() => {
                    setMobileMenuOpen(false);
                    if (t.id === 'all') viewAllOrganizations();
                    else { setViewTeamId(t.id); switchTeam(t.id); }
                  }}
                  className={cn(
                    'flex w-full items-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent',
                    viewTeamId === t.id && 'bg-selected font-medium text-primary',
                  )}
                >
                  <span className="truncate">{t.name}</span>
                </button>
              ))}
            </div>
            <div className="px-3 py-1 text-xs text-muted-foreground truncate">
              User:{' '}
              {user.email?.trim() || user.preferred_username?.trim() || user.sub || '—'}
            </div>
            <button
              onClick={() => { setMobileMenuOpen(false); handleLogout(); }}
              className="mt-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-destructive hover:bg-destructive/10"
            >
              <LogOut className="h-4 w-4" />
              Sign out
            </button>
          </div>
        </>
      )}
    </header>
  );
}

/** The thin slanted divider between the breadcrumb's logo, organization and project. */
function CrumbSlash() {
  return (
    <svg viewBox="0 0 12 24" className="h-6 w-3 shrink-0 text-border-strong" aria-hidden>
      <path d="M8.5 3.5 3.5 20.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" fill="none" />
    </svg>
  );
}

// The docs live on their own host; its /api/docs-nav lists the pages with absolute addresses.
const docsBaseUrl = process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.basefyio.com';
/** A docs page's address: the one the nav feed gives, else the path under the docs host (the feed's href keeps the /docs prefix as an id). */
function docsHref(item: DocsLink): string {
  if (item.url) return item.url;
  const path = item.href === '/docs' ? '/' : item.href.replace(/^\/docs/, '');
  return `${docsBaseUrl}${path}`;
}

// Map the docs nav's stable icon keys (from the website's /api/docs-nav) to icons.
const DOC_ICONS: Record<string, typeof Book> = {
  book: Book,
  database: Database,
  link: Link2,
  radio: Radio,
  key: KeyRound,
  harddrive: HardDrive,
  server: Server,
  code: Code,
  terminal: Terminal,
  shield: Shield,
  cloud: Cloud,
  bot: Bot,
};

interface DocsLink { label: string; href: string; icon: string; url?: string }

// Fallback list — used only if the live docs nav can't be fetched. The live
// list comes from the website's /api/docs-nav so the menu mirrors the docs
// sidebar automatically (add a page there → it appears here).
const FALLBACK_DOCS_LINKS: DocsLink[] = [
  { label: 'Overview', href: '/docs', icon: 'book' },
  { label: 'Data Engine', href: '/docs/data-engine', icon: 'database' },
  { label: 'Connect', href: '/docs/connect', icon: 'link' },
  { label: 'Realtime', href: '/docs/realtime', icon: 'radio' },
  { label: 'Authentication', href: '/docs/auth', icon: 'key' },
  { label: 'Storage', href: '/docs/storage', icon: 'harddrive' },
  { label: 'API Reference', href: '/docs/api', icon: 'server' },
  { label: 'SDK', href: '/docs/sdk', icon: 'code' },
  { label: 'CLI', href: '/docs/cli', icon: 'terminal' },
  { label: 'MCP Server', href: '/docs/mcp', icon: 'bot' },
  { label: 'Security & RLS', href: '/docs/security', icon: 'shield' },
  { label: 'Self-Hosting', href: '/docs/self-hosting', icon: 'cloud' },
];

/** The logo is always the navy brand color; the light ink in the dark theme. */
const NAVY_LOGO = 'text-logo';

function DocsMenu({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [docsLinks, setDocsLinks] = useState<DocsLink[]>(FALLBACK_DOCS_LINKS);

  // Fetch the canonical docs nav once so this menu stays in sync with the docs
  // sidebar. Falls back silently to the static list on any failure.
  useEffect(() => {
    let cancelled = false;
    fetch(`${docsBaseUrl}/api/docs-nav`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const items = data?.items;
        if (!cancelled && Array.isArray(items) && items.length) {
          setDocsLinks(
            items.filter((i: any) => i && typeof i.href === 'string' && typeof i.label === 'string'),
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="relative" data-nav-dropdown-root="true">
      <Button
        variant="ghost"
        size="sm"
        className="h-8 gap-1.5 text-muted-foreground hover:text-foreground"
        onClick={() => onOpenChange(!open)}
      >
        <Book className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Docs</span>
        <ChevronDown className="h-3 w-3" />
      </Button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => onOpenChange(false)} />
          <div data-tour-block onKeyDown={menuArrowKeys} className="absolute right-0 top-full z-50 mt-1 w-52 rounded-lg border bg-card shadow-float animate-fade-in">
            <div className="p-1">
              {docsLinks.map((item) => {
                const Icon = DOC_ICONS[item.icon] ?? Book;
                return (
                  <a
                    key={item.href}
                    href={docsHref(item)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => onOpenChange(false)}
                    className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm hover:bg-accent transition-colors"
                  >
                    <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                    {item.label}
                    <ExternalLink className="ml-auto h-3 w-3 text-muted-foreground/50" />
                  </a>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function UserMenu({
  user,
  profile,
  open,
  onOpenChange,
  onLogout,
}: {
  user: UserInfo;
  profile: UserProfile | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLogout: () => void;
}) {
  const router = useRouter();
  // The profile arrives after the shell; hold the name's place so it does not jump from the email to the full name.
  // Give up waiting after 2.5 s (profile request failed) and show the login label.
  const [profileWaitOver, setProfileWaitOver] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setProfileWaitOver(true), 2500);
    return () => clearTimeout(t);
  }, []);
  const profilePending = !profile && !profileWaitOver;

  const loginLabel =
    user.email?.trim() ||
    user.preferred_username?.trim() ||
    user.sub?.trim() ||
    'User';
  const firstName = profile?.firstName ?? '';
  const lastName = profile?.lastName ?? '';
  const displayName = [firstName, lastName].filter(Boolean).join(' ') || loginLabel;
  const initialsSource = firstName || loginLabel || user.sub || 'U';
  const initials = firstName && lastName
    ? `${firstName[0]}${lastName[0]}`.toUpperCase()
    : initialsSource.slice(0, 2).toUpperCase();
  const avatarUrl = profile?.avatarUrl;

  return (
    <div className="relative" data-nav-dropdown-root="true">
      <button
        data-tour="shell-user-menu"
        onClick={() => onOpenChange(!open)}
        aria-label={`Account menu: ${displayName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-accent"
      >
        {/* Avatar */}
        <div className="h-8 w-8 rounded-full overflow-hidden ring-1 ring-border shrink-0">
          {avatarUrl ? (
            <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="h-full w-full bg-brand-subtle flex items-center justify-center text-xs font-semibold text-brand-text">
              {initials}
            </div>
          )}
        </div>
        {profilePending ? (
          <span className="hidden h-4 w-24 rounded bg-muted lg:inline-block" aria-hidden />
        ) : (
          <span className="hidden max-w-[140px] truncate font-medium lg:inline">
            {displayName}
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => onOpenChange(false)} />
          <div data-tour-block onKeyDown={menuArrowKeys} className="absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border bg-card shadow-float animate-fade-in">
            <div className="border-b px-3 py-2.5 flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-full overflow-hidden ring-1 ring-border shrink-0">
                {avatarUrl ? (
                  <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="h-full w-full bg-brand-subtle flex items-center justify-center text-sm font-semibold text-brand-text">
                    {initials}
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{displayName}</p>
                <p className="text-xs text-muted-foreground truncate">{user.email}</p>
              </div>
            </div>
            <div className="p-1">
              <button
                onClick={() => { onOpenChange(false); router.push('/dashboard/account'); }}
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent transition-colors"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Account Settings
              </button>
            </div>
            <div className="border-t p-1">
              <button
                onClick={() => { onOpenChange(false); onLogout(); }}
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-destructive hover:bg-destructive/10 transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
