'use client';

import { ProjectProvisioningView } from '@/components/project-provisioning-view';
import { showsSetupView } from '@/lib/project-provisioning';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import Cookies from 'js-cookie';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import type { Project } from '@/lib/types';
import { NAV_ACTIVE_MARKER } from '@/lib/nav-style';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ProjectProvider } from '@/contexts/project-context';
import { useDashboard } from '@/app/dashboard/layout';
import { NotFoundView } from '@/components/not-found-view';
import { DbTlsNotice } from '@/components/db-tls-notice';
import { ProjectPausedNotice } from '@/components/project-paused-notice';
import { filterNavByFunctions } from '@/lib/functions';
import { useFunctionsCapability } from '@/components/functions/use-functions-capability';
import { ContextHelpPanel } from '@/components/context-help-panel';
import { useTourActive } from '@/components/tour/tour-provider';
import { subscribebasefyioRealtime, isRealtimePhase1Enabled } from '@/lib/basefyio-realtime';
import type { RealtimeEventEnvelope } from '@/lib/realtime-types';
import {
  Book,
  BrainCircuit,
  Wrench,
  Copy,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Globe,
  Key,
  Lightbulb,
  Menu,
  Link2,
  Plug,
  Radio,
  Workflow,
  Zap,
  Settings,
  Shield,
  ScrollText,
  Table2,
  Terminal,
} from 'lucide-react';

const SIDEBAR_MODE_KEY = 'basefyio_project_sidebar_mode';
const SIDEBAR_WIDTH_KEY = 'basefyio_project_sidebar_width';
const SIDEBAR_COLLAPSED_PX = 52;
const SIDEBAR_MIN_PX = 200;
const SIDEBAR_MAX_PX = 440;

type SidebarMode = 'auto' | 'open';

function readStoredMode(): SidebarMode {
  if (typeof window === 'undefined') return 'open';
  const m = localStorage.getItem(SIDEBAR_MODE_KEY);
  return m === 'auto' || m === 'open' ? m : 'open';
}

function readStoredWidth(): number {
  if (typeof window === 'undefined') return 224;
  const w = localStorage.getItem(SIDEBAR_WIDTH_KEY);
  const n = w ? parseInt(w, 10) : 224;
  if (!Number.isFinite(n)) return 224;
  return Math.min(SIDEBAR_MAX_PX, Math.max(SIDEBAR_MIN_PX, n));
}

/** iOS-style segmented control for sidebar Auto / Open */
function SidebarModeIosSegmented({
  mode,
  onModeChange,
  layout,
}: {
  mode: SidebarMode;
  onModeChange: (m: SidebarMode) => void;
  layout: 'horizontal' | 'vertical';
}) {
  const segment = (m: SidebarMode, label: string) => (
    <button
      key={m}
      type="button"
      role="radio"
      aria-checked={mode === m}
      title={
        m === 'auto'
          ? 'Auto — narrow rail; expands on hover'
          : 'Open — sidebar stays expanded; drag right edge to resize'
      }
      onClick={() => onModeChange(m)}
      className={cn(
        'font-semibold transition-colors duration-200 ease-out',
        layout === 'horizontal'
          ? 'flex-1 rounded-sm py-1.5 text-sm leading-none'
          : 'w-full rounded-sm py-1.5 text-xs leading-tight',
        mode === m
          ? 'border border-border bg-background text-foreground'
          : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
    </button>
  );

  return (
    <div
      className={cn(
        'rounded-md border bg-muted p-[3px]',
        layout === 'horizontal' ? 'flex w-full flex-row gap-[3px]' : 'flex w-full flex-col gap-[3px]',
      )}
      role="radiogroup"
      aria-label="Sidebar mode"
    >
      {segment('auto', 'Auto')}
      {segment('open', 'Open')}
    </div>
  );
}

// tourAnchor is `project-shell-nav-${href.slice(1) || 'overview'}`, written out so scripts/check-tours.js can see it.
const baseNavItems = [
  { label: 'Overview', href: '', tourAnchor: 'project-shell-nav-overview', icon: Database },
  // Tables, collections, and Data Engine entities live in one unified editor.
  { label: 'Data', href: '/tables', tourAnchor: 'project-shell-nav-tables', icon: Table2 },
  { label: 'SQL Editor', href: '/sql', tourAnchor: 'project-shell-nav-sql', icon: Terminal },
  { label: 'Database', href: '/database', tourAnchor: 'project-shell-nav-database', icon: Wrench },
  { label: 'Advisors', href: '/advisors', tourAnchor: 'project-shell-nav-advisors', icon: Lightbulb },
  { label: 'Storage', href: '/storage', tourAnchor: 'project-shell-nav-storage', icon: FolderOpen },
  { label: 'Auth', href: '/auth', tourAnchor: 'project-shell-nav-auth', icon: Shield },
  { label: 'REST API', href: '/api-explorer', tourAnchor: 'project-shell-nav-api-explorer', icon: Globe },
  { label: 'Realtime', href: '/realtime', tourAnchor: 'project-shell-nav-realtime', icon: Radio },
  { label: 'Connection', href: '/connect', tourAnchor: 'project-shell-nav-connect', icon: Link2 },
  { label: 'Backup & Export', href: '/backup', tourAnchor: 'project-shell-nav-backup', icon: Download },
  { label: 'Branches', href: '/branches', tourAnchor: 'project-shell-nav-branches', icon: GitBranch },
  { label: 'Integrations', href: '/integrations', tourAnchor: 'project-shell-nav-integrations', icon: Plug },
  { label: 'Flows', href: '/flows', tourAnchor: 'project-shell-nav-flows', icon: Workflow },
  { label: 'Functions', href: '/functions', tourAnchor: 'project-shell-nav-functions', icon: Zap },
  { label: 'AI / Embeddings', href: '/embeddings', tourAnchor: 'project-shell-nav-embeddings', icon: BrainCircuit },
  { label: 'Settings', href: '/settings', tourAnchor: 'project-shell-nav-settings', icon: Settings },
];

export default function ProjectLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const [project, setProject] = useState<Project | null>(null);
  const [projectLoading, setProjectLoading] = useState(true);
  // missing: 404/403 (gone or no access); error: anything else, worth a retry
  const [loadFailure, setLoadFailure] = useState<'missing' | 'error' | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const { activeTeamId, setActiveTeamId } = useDashboard();
  // Functions shows in the menu only where the server says it is open for this project.
  const functionsCapability = useFunctionsCapability(id);
  const navItems = useMemo(
    () => filterNavByFunctions(baseNavItems, functionsCapability),
    [functionsCapability],
  );

  // The navbar's team selector must always reflect the OPEN project's team —
  // landing on a cross-team project (deep link, recent list) previously left
  // the previous team selected.
  useEffect(() => {
    const teamId = (project as { teamId?: string } | null)?.teamId;
    if (teamId && teamId !== activeTeamId) {
      setActiveTeamId(teamId);
      void api.teams.setActive(teamId).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(project as { teamId?: string } | null)?.teamId]);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>(readStoredMode);
  const [sidebarWidth, setSidebarWidth] = useState(readStoredWidth);
  const [autoExpanded, setAutoExpanded] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  // Below md the project menu is a drawer, closed until the menu button opens it.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  useEffect(() => setMobileNavOpen(false), [pathname]);
  const autoLeaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // While the project tour runs, hold the sidebar expanded: in Auto mode hovering would
  // otherwise swap the rail and the expanded list and replace the highlighted elements.
  const tourHold = useTourActive('project-shell');

  const recoverProjectWithTeamSwitch = useCallback(
    async (projectId: string): Promise<Project | null> => {
      try {
        const teams = await api.teams.list();
        for (const team of teams) {
          try {
            await api.teams.setActive(team.id);
            Cookies.set('basefyio_active_team', team.id, { expires: 365, path: '/' });
            const loaded = await api.projects.get(projectId);
            return loaded;
          } catch {
            // Try next team.
          }
        }
      } catch {
        // teams.list() failed
      }
      return null;
    },
    [],
  );

  useEffect(() => {
    localStorage.setItem(SIDEBAR_MODE_KEY, sidebarMode);
  }, [sidebarMode]);

  useEffect(() => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
  }, [sidebarWidth]);

  const clearAutoLeaveTimer = useCallback(() => {
    if (autoLeaveTimer.current) {
      clearTimeout(autoLeaveTimer.current);
      autoLeaveTimer.current = null;
    }
  }, []);

  const handleAsideEnter = useCallback(() => {
    if (sidebarMode !== 'auto') return;
    clearAutoLeaveTimer();
    setAutoExpanded(true);
  }, [sidebarMode, clearAutoLeaveTimer]);

  const handleAsideLeave = useCallback(() => {
    if (sidebarMode !== 'auto') return;
    clearAutoLeaveTimer();
    autoLeaveTimer.current = setTimeout(() => {
      setAutoExpanded(false);
      autoLeaveTimer.current = null;
    }, 220);
  }, [sidebarMode, clearAutoLeaveTimer]);

  useEffect(() => () => clearAutoLeaveTimer(), [clearAutoLeaveTimer]);

  const sidebarExpanded =
    sidebarMode === 'open' || (sidebarMode === 'auto' && autoExpanded) || tourHold;
  const showExpanded = sidebarExpanded || mobileNavOpen;
  const asideWidthPx = showExpanded ? sidebarWidth : SIDEBAR_COLLAPSED_PX;

  const startResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!sidebarExpanded) return;
      setIsResizing(true);
      const startX = e.clientX;
      const startW = sidebarWidth;
      const onMove = (ev: MouseEvent) => {
        const next = Math.min(
          SIDEBAR_MAX_PX,
          Math.max(SIDEBAR_MIN_PX, startW + ev.clientX - startX),
        );
        setSidebarWidth(next);
      };
      const onUp = () => {
        setIsResizing(false);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    },
    [sidebarExpanded, sidebarWidth],
  );

  const refreshProject = useCallback(async () => {
    if (!id) return;
    try {
      const proj = await api.projects.get(id);
      setProject(proj);
    } catch (err) {
      // 404: the project is gone, usually because this tab just moved it to trash and
      // already said so. There is nothing to refresh and nothing to report.
      if ((err as { status?: number }).status === 404) return;
      toast.error('Failed to refresh project');
    }
  }, [id]);

  // Realtime: subscribe to project channel for live updates
  useEffect(() => {
    if (!id || projectLoading || !project) return;
    if (!isRealtimePhase1Enabled()) return;
    const unsubscribe = subscribebasefyioRealtime(`project:${id}`, (event: RealtimeEventEnvelope) => {
      if (event.entityType !== 'project') return;
      // No own-actor skip: only the acting tab already reflects the change —
      // the same user's other tabs still need the refetch, and refreshProject
      // is an idempotent GET so the acting tab reloading too is harmless.
      if (event.action === 'deleted' && event.entityId === id) {
        toast.error('This project has been deleted');
        router.push('/dashboard/projects');
        return;
      }
      refreshProject();
    });
    return () => { unsubscribe?.(); };
  }, [id, projectLoading, project, refreshProject, router]);

  // A deactivated project answers nothing until someone activates it. Opening
  // it is the moment to ask — never to decide: "not now" keeps it deactivated
  // for this browser session, and the status badge on the overview offers the
  // same choice whenever they are ready.
  const offerWake = useCallback(
    async (name: string, byMember = false) => {
      const key = `basefyio_sleep_prompt:${id}`;
      try {
        if (sessionStorage.getItem(key)) return;
      } catch {
        // storage unavailable: ask every time
      }
      const yes = await confirmDialog({
        title: 'This project is deactivated',
        description: byMember
          ? `A team member deactivated "${name}". Its API, sign-in, storage and realtime answer nothing until it is activated. Nothing was deleted. Do you want to activate it now?`
          : `"${name}" had no requests for a while, so it was deactivated. Nothing was deleted. Do you want to activate it now?`,
        confirmText: 'Yes, activate it',
        cancelText: 'No, not now',
      });
      if (!yes) {
        try {
          sessionStorage.setItem(key, '1');
        } catch {
          // ignore
        }
        return;
      }
      try {
        const res = await api.projects.reactivate(id);
        await refreshProject();
        toast.success(res?.message || 'Project is active again');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to activate the project');
      }
    },
    [id, refreshProject],
  );

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setProjectLoading(true);
    setLoadFailure(null);

    (async () => {
      try {
        const proj = await api.projects.get(id);
        if (!cancelled) setProject(proj);
        if (!cancelled && proj.status === 'PAUSED') void offerWake(proj.name, !!proj.deactivatedAt);
      } catch (err) {
        console.error('[ProjectLayout] Failed to load project:', id, err);
        try {
          const recovered = await recoverProjectWithTeamSwitch(id);
          if (!cancelled && recovered) {
            setProject(recovered);
            return;
          }
        } catch (recErr) {
          console.error('[ProjectLayout] Recovery also failed:', recErr);
        }
        const status = (err as { status?: number }).status;
        if (!cancelled) setLoadFailure(status === 404 || status === 403 ? 'missing' : 'error');
      } finally {
        if (!cancelled) setProjectLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [id, loadAttempt, recoverProjectWithTeamSwitch, offerWake]);

  if (projectLoading) {
    return (
      <ProjectProvider project={null} loading={true}>
        <div className="flex h-64 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      </ProjectProvider>
    );
  }

  if (!project) {
    return (
      <ProjectProvider project={null} loading={false}>
        <div className="flex min-h-64 items-center justify-center">
          <NotFoundView
            code={null}
            title={loadFailure === 'error' ? 'Could not load the project' : 'Project not found'}
            description={
              loadFailure === 'error'
                ? 'Something went wrong while loading this project. Try again in a moment.'
                : 'This project does not exist, or you do not have access to it.'
            }
            actions={[{ label: 'All projects', href: '/dashboard/projects', icon: 'projects' }]}
            showBack={false}
            onRetry={loadFailure === 'error' ? () => setLoadAttempt((n) => n + 1) : undefined}
          />
        </div>
      </ProjectProvider>
    );
  }

  // Async create (#331): until the project is ready its pages have nothing to show (their
  // API routes answer 409), so the setup view takes the whole page and swaps itself out
  // for the normal view the moment the project is ACTIVE.
  if (showsSetupView(project.status)) {
    return (
      <ProjectProvider project={project} loading={false} refreshProject={refreshProject}>
        <ProjectProvisioningView project={project} onReady={(ready) => setProject(ready)} />
      </ProjectProvider>
    );
  }

  const basePath = `/dashboard/projects/${id}`;
  // NOSQL projects surface the JS Query editor on /sql, so the nav label adapts.
  const navLabel = (item: (typeof baseNavItems)[number]) =>
    item.href === '/sql' && project?.databaseType === 'NOSQL' ? 'Query' : item.label;
  const isLogsRoute = pathname.startsWith(`${basePath}/logs`);
  const isFullHeightRoute = pathname.startsWith(`${basePath}/tables`) || pathname.startsWith(`${basePath}/sql`);

  return (
    <ProjectProvider project={project} loading={false} refreshProject={refreshProject}>
      <div
      className={cn(
        'absolute inset-0 flex min-w-0 overflow-hidden',
        isResizing && 'select-none',
      )}
    >
      {mobileNavOpen && (
        <div className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setMobileNavOpen(false)} aria-hidden />
      )}
      <aside
        aria-label="Project"
        className={cn(
          'h-full shrink-0 md:w-[var(--aside-w)]',
          'border-r bg-card flex flex-col overflow-hidden',
          'transition-[width] duration-200 ease-out motion-reduce:transition-none',
          'max-md:fixed max-md:bottom-0 max-md:left-0 max-md:top-[var(--header-h,3.5rem)] max-md:z-40 max-md:h-auto max-md:w-64 max-md:max-w-[85vw] max-md:shadow-float',
          !mobileNavOpen && 'max-md:hidden',
        )}
        style={{ '--aside-w': `${asideWidthPx}px` } as React.CSSProperties}
        onMouseEnter={handleAsideEnter}
        onMouseLeave={handleAsideLeave}
      >
        {showExpanded ? (
          <>
            <div className="border-b p-4">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-brand-border bg-brand-subtle">
                  <Database className="h-4 w-4 text-brand-text" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{project.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{project.slug}</p>
                </div>
              </div>
            </div>

            <nav aria-label="Project sections" data-tour="project-shell-nav" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
              {navItems.map((item) => {
                const href = `${basePath}${item.href}`;
                const active =
                  item.href === ''
                    ? pathname === basePath
                    : pathname.startsWith(href);

                return (
                  <Link prefetch={false}
                    key={item.label}
                    href={href}
                    data-tour={item.tourAnchor}
                    className={cn(
                      'relative flex items-center gap-2.5 rounded-sm px-3 py-2 text-sm font-medium transition-colors',
                      active
                        ? cn('bg-brand-subtle text-brand-text', NAV_ACTIVE_MARKER)
                        : 'text-muted-foreground hover:bg-hover hover:text-foreground',
                    )}
                  >
                    <item.icon className="h-4 w-4 shrink-0" />
                    {navLabel(item)}
                  </Link>
                );
              })}
            </nav>

            <div className="mx-2 mt-2 rounded-md border bg-muted/30 p-3" data-tour="project-shell-api-keys">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Key className="h-3 w-3 shrink-0" />
                  API Keys
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
                  title="Copy anon key"
                  aria-label="Copy anon key"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(project.anonKey);
                      toast.success('Anon key copied');
                    } catch {
                      toast.error('Could not copy to clipboard');
                    }
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
              <p
                className="mt-1.5 truncate font-mono text-xs text-muted-foreground"
                title={project.anonKey}
              >
                anon: {project.anonKey}
              </p>
            </div>

            <div className="mx-2 mt-2 space-y-0.5">
              <Link prefetch={false}
                href={`${basePath}/logs`}
                data-tour="project-shell-nav-logs"
                className={cn(
                  'relative flex items-center gap-2 rounded-sm px-3 py-2 text-sm font-medium transition-colors',
                  pathname.startsWith(`${basePath}/logs`)
                    ? cn('bg-brand-subtle text-brand-text', NAV_ACTIVE_MARKER)
                    : 'text-muted-foreground hover:bg-hover hover:text-foreground',
                )}
              >
                <ScrollText className="h-4 w-4 shrink-0" />
                Project logs
              </Link>
              <a
                href={`${process.env.NEXT_PUBLIC_DOCS_URL || 'https://basefyio.com'}/docs`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
              >
                <Book className="h-4 w-4 shrink-0" />
                Documentation
                <ExternalLink className="ml-auto h-3 w-3 opacity-50" />
              </a>
            </div>

            <div className="mx-2 mt-3 mb-2 flex items-center gap-2.5">
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                Sidebar
              </span>
              <div className="min-w-0 flex-1">
                <SidebarModeIosSegmented
                  mode={sidebarMode}
                  layout="horizontal"
                  onModeChange={(m) => {
                    setSidebarMode(m);
                    if (m === 'auto') setAutoExpanded(false);
                  }}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col items-center gap-2 border-b py-3">
              <div
                className="flex h-8 w-8 items-center justify-center rounded-md border border-brand-border bg-brand-subtle"
                title={project.name}
              >
                <Database className="h-4 w-4 text-brand-text" />
              </div>
            </div>
            <nav aria-label="Project sections" data-tour="project-shell-nav" className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto py-2">
              {navItems.map((item) => {
                const href = `${basePath}${item.href}`;
                const active =
                  item.href === ''
                    ? pathname === basePath
                    : pathname.startsWith(href);

                return (
                  <Link prefetch={false}
                    key={item.label}
                    href={href}
                    data-tour={item.tourAnchor}
                    title={navLabel(item)}
                    className={cn(
                      'flex h-9 w-9 items-center justify-center rounded-md transition-colors',
                      active
                        ? 'bg-brand-subtle text-brand-text'
                        : 'text-muted-foreground hover:bg-hover hover:text-foreground',
                    )}
                  >
                    <item.icon className="h-4 w-4" />
                  </Link>
                );
              })}
            </nav>
            <div className="mt-auto flex w-full flex-col items-center gap-2 border-t px-1.5 py-2">
              <Link prefetch={false}
                href={`${basePath}/logs`}
                data-tour="project-shell-nav-logs"
                title="Project logs"
                className={cn(
                  'flex h-9 w-9 items-center justify-center rounded-md transition-colors',
                  pathname.startsWith(`${basePath}/logs`)
                    ? 'bg-brand-subtle text-brand-text'
                    : 'text-muted-foreground hover:bg-hover hover:text-foreground',
                )}
              >
                <ScrollText className="h-4 w-4" />
              </Link>
              <a
                href={`${process.env.NEXT_PUBLIC_DOCS_URL || 'https://basefyio.com'}/docs`}
                target="_blank"
                rel="noopener noreferrer"
                title="Documentation"
                className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <Book className="h-4 w-4" />
              </a>
              <span
                className="text-center text-xs font-medium leading-tight text-muted-foreground"
                title="Sidebar auto — hover to expand"
              >
                Auto
              </span>
            </div>
          </>
        )}

        {/* Resize handle (chat-style) — only when expanded */}
        {sidebarExpanded && (
          <button
            type="button"
            aria-label="Resize sidebar"
            onMouseDown={startResize}
            className={cn(
              'absolute right-0 top-0 z-20 h-full w-2 -translate-x-1/2 cursor-col-resize border-0 bg-transparent p-0 max-md:hidden',
              'hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
            )}
          />
        )}
      </aside>

      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b bg-card px-3 py-2 md:hidden">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1.5"
          aria-label="Open project menu"
          aria-expanded={mobileNavOpen}
          onClick={() => setMobileNavOpen(true)}
        >
          <Menu className="h-4 w-4" />
          Menu
        </Button>
        <span className="min-w-0 truncate text-sm font-medium">{project.name}</span>
      </div>
      <ProjectPausedNotice project={project} onActivated={refreshProject} />
      <DbTlsNotice project={project} />
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div
          className={cn(
            'h-full min-h-0 min-w-0 flex-1 p-3 md:p-6',
            (isLogsRoute || isFullHeightRoute) ? 'flex flex-col overflow-hidden' : 'overflow-y-auto',
          )}
        >
          {/* Every project page gets a level-one heading (#155); pages that show their own title keep it. */}
          <h1 className="sr-only">
            {(navItems.find((item) => (item.href === '' ? pathname === basePath : pathname.startsWith(`${basePath}${item.href}`)))?.label ?? 'Project')}
            {' · '}
            {project.name}
          </h1>
          {children}
        </div>
        <ContextHelpPanel />
      </div>
      </div>
    </div>
    </ProjectProvider>
  );
}
