'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { ProjectProvisioningView } from '@/components/project-provisioning-view';
import { showsSetupView } from '@/lib/project-provisioning';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { SidebarControl } from '@/components/sidebar-control';
import { writeSidebarMode, PROJECT_SIDEBAR_KEY } from '@/lib/sidebar-mode';
import Cookies from 'js-cookie';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import type { Project } from '@/lib/types';
import { NAV_ACTIVE_MARKER } from '@/lib/nav-style';
import { errorText } from '@/lib/i18n/error-text';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ProjectProvider } from '@/contexts/project-context';
import { setTabProjectName } from '@/lib/tab-title';
import { setOpenProject } from '@/lib/open-project';
import { BranchCrumb, ConnectButton } from '@/components/project-crumbs';
import { useDashboard } from '@/lib/dashboard-context';
import { ContentLoader } from '@/components/ui/content-loader';
import { NotFoundView } from '@/components/not-found-view';
import { DbTlsNotice } from '@/components/db-tls-notice';
import { ProjectPausedNotice } from '@/components/project-paused-notice';
import { filterNavByFunctions } from '@/lib/functions';
import { useFunctionsCapability } from '@/components/functions/use-functions-capability';
import { ContextHelpPanel } from '@/components/context-help-panel';
import { useTourActive } from '@/components/tour/tour-provider';
import { movedToTrashHere } from '@/lib/moved-to-trash';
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
import { readPreference, savePreference } from '@/lib/preferences';

const SIDEBAR_MODE_KEY = 'basefyio_project_sidebar_mode';
const SIDEBAR_WIDTH_KEY = 'basefyio_project_sidebar_width';
const SIDEBAR_COLLAPSED_PX = 52;
const SIDEBAR_MIN_PX = 200;
const SIDEBAR_MAX_PX = 440;

type SidebarMode = 'auto' | 'open' | 'collapsed';

function readStoredMode(): SidebarMode {
  if (typeof window === 'undefined') return 'open';
  const m = readPreference(SIDEBAR_MODE_KEY);
  return m === 'auto' || m === 'open' || m === 'collapsed' ? m : 'open';
}

function readStoredWidth(): number {
  if (typeof window === 'undefined') return 224;
  const w = readPreference(SIDEBAR_WIDTH_KEY);
  const n = w ? parseInt(w, 10) : 224;
  if (!Number.isFinite(n)) return 224;
  return Math.min(SIDEBAR_MAX_PX, Math.max(SIDEBAR_MIN_PX, n));
}

// tourAnchor is `project-shell-nav-${href.slice(1) || 'overview'}`, written out so scripts/check-tours.js can see it.
// `label` is a message of `projectShell.nav`.
const baseNavItems = [
  { label: 'overview', href: '', tourAnchor: 'project-shell-nav-overview', icon: Database },
  // Tables, collections, and Data Engine entities live in one unified editor.
  { label: 'data', href: '/tables', tourAnchor: 'project-shell-nav-tables', icon: Table2 },
  { label: 'sqlEditor', href: '/sql', tourAnchor: 'project-shell-nav-sql', icon: Terminal },
  { label: 'database', href: '/database', tourAnchor: 'project-shell-nav-database', icon: Wrench },
  { label: 'advisors', href: '/advisors', tourAnchor: 'project-shell-nav-advisors', icon: Lightbulb },
  { label: 'storage', href: '/storage', tourAnchor: 'project-shell-nav-storage', icon: FolderOpen },
  { label: 'auth', href: '/auth', tourAnchor: 'project-shell-nav-auth', icon: Shield },
  { label: 'restApi', href: '/api-explorer', tourAnchor: 'project-shell-nav-api-explorer', icon: Globe },
  { label: 'realtime', href: '/realtime', tourAnchor: 'project-shell-nav-realtime', icon: Radio },
  { label: 'connection', href: '/connect', tourAnchor: 'project-shell-nav-connect', icon: Link2 },
  { label: 'backup', href: '/backup', tourAnchor: 'project-shell-nav-backup', icon: Download },
  { label: 'branches', href: '/branches', tourAnchor: 'project-shell-nav-branches', icon: GitBranch },
  { label: 'integrations', href: '/integrations', tourAnchor: 'project-shell-nav-integrations', icon: Plug },
  { label: 'flows', href: '/flows', tourAnchor: 'project-shell-nav-flows', icon: Workflow },
  { label: 'functions', href: '/functions', tourAnchor: 'project-shell-nav-functions', icon: Zap },
  { label: 'embeddings', href: '/embeddings', tourAnchor: 'project-shell-nav-embeddings', icon: BrainCircuit },
  { label: 'settings', href: '/settings', tourAnchor: 'project-shell-nav-settings', icon: Settings },
] as const;

export function ProjectShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const t = useTranslations('projectShell');
  const tErrors = useTranslations('errors');
  const tState = useTranslations('common.projectState');
  // Read by the callbacks that load the project: `t` changes with the language and the time zone, and as
  // a dependency it would load the project again.
  const text = useRef({ t, tErrors, tState });
  text.current = { t, tErrors, tState };
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const [project, setProject] = useState<Project | null>(null);
  const [projectLoading, setProjectLoading] = useState(true);
  useEffect(() => {
    setTabProjectName(project?.name ?? null);
    return () => setTabProjectName(null);
  }, [project?.name]);
  // The header is outside this tree and shows the open project's branch and connection details.
  useEffect(() => setOpenProject(project), [project]);
  useEffect(() => () => setOpenProject(null), []);
  // missing: 404/403 (gone or no access); error: anything else, worth a retry
  const [loadFailure, setLoadFailure] = useState<'missing' | 'error' | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const { activeTeamId, setActiveTeamId } = useDashboard();
  // Functions shows in the menu only where the server says it is open for this project.
  const functionsCapability = useFunctionsCapability(id);
  const navItems = useMemo(
    () => filterNavByFunctions([...baseNavItems], functionsCapability),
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
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  // Escape closes the open drawer and hands focus back to the button that opened it.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMobileNavOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);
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
    writeSidebarMode(PROJECT_SIDEBAR_KEY, sidebarMode);
  }, [sidebarMode]);

  useEffect(() => {
    savePreference(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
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

  // Menu links load their route when the pointer or focus reaches them, so the click only waits for data.
  const prefetchLink = useCallback(
    (e: React.SyntheticEvent<HTMLAnchorElement>) => router.prefetch(new URL(e.currentTarget.href).pathname),
    [router],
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
      toast.error(text.current.t('refreshFailed'));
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
        // This tab moved it to trash and already said so; only other tabs and other members learn it here.
        if (!movedToTrashHere(id)) toast.info(text.current.t('movedToTrash'));
        router.push('/dashboard/projects');
        return;
      }
      refreshProject();
    });
    return () => { unsubscribe?.(); };
  }, [id, projectLoading, project, refreshProject, router]);

  // Status changes made elsewhere (deactivate, reactivate, restore, rename) reach every open tab.
  useLiveArea({ project: id }, ['project', 'restore', 'deactivate', 'reactivate', 'settings', 'network-restrictions'], refreshProject);

  // A deactivated project is closed until a request or a member activates it. Opening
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
      const { t, tErrors } = text.current;
      const yes = await confirmDialog({
        title: t('wake.title'),
        description: byMember ? t('wake.byMember', { name }) : t('wake.idle', { name }),
        confirmText: t('wake.confirm'),
        cancelText: t('wake.cancel'),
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
        toast.success(res?.authRecreated ? text.current.tState('authRecreated') : t('wake.done'));
      } catch (err) {
        toast.error(errorText(err, tErrors, { fallback: t('wake.failed') }));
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

  if (!project && !projectLoading) {
    return (
      <ProjectProvider project={null} loading={false}>
        <div className="flex min-h-64 w-full flex-1 items-center justify-center">
          <NotFoundView
            code={null}
            title={loadFailure === 'error' ? t('loadFailed.title') : t('missing.title')}
            description={
              loadFailure === 'error' ? t('loadFailed.description') : t('missing.description')
            }
            actions={[{ label: t('allProjects'), href: '/dashboard/projects', icon: 'projects' }]}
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
  if (project && showsSetupView(project.status)) {
    return (
      <ProjectProvider project={project} loading={false} refreshProject={refreshProject}>
        <ProjectProvisioningView project={project} onReady={(ready) => setProject(ready)} />
      </ProjectProvider>
    );
  }

  const basePath = `/dashboard/projects/${id}`;
  // NOSQL projects surface the JS Query editor on /sql, so the nav label adapts.
  const navLabel = (item: (typeof baseNavItems)[number]) =>
    t(`nav.${item.href === '/sql' && project?.databaseType === 'NOSQL' ? 'query' : item.label}`);
  const openItem = navItems.find((item) => (item.href === '' ? pathname === basePath : pathname.startsWith(`${basePath}${item.href}`)));
  const isLogsRoute = pathname.startsWith(`${basePath}/logs`);
  const isFullHeightRoute = pathname.startsWith(`${basePath}/tables`) || pathname.startsWith(`${basePath}/sql`);

  return (
    <ProjectProvider project={project} loading={projectLoading} refreshProject={refreshProject}>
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
        id="project-menu-drawer"
        aria-label={t('label')}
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
            <nav aria-label={t('sections')} data-tour="project-shell-nav" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
              {navItems.map((item) => {
                const href = `${basePath}${item.href}`;
                const active =
                  item.href === ''
                    ? pathname === basePath
                    : pathname.startsWith(href);

                return (
                  <Link prefetch={false} onMouseEnter={prefetchLink} onFocus={prefetchLink}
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

            {project && (
            <div className="mx-2 mt-2 rounded-md border bg-muted/30 p-3" data-tour="project-shell-api-keys">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Key className="h-3 w-3 shrink-0" />
                  {t('apiKeys.title')}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
                  title={t('apiKeys.copy')}
                  aria-label={t('apiKeys.copy')}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(project.anonKey);
                      toast.success(t('apiKeys.copied'));
                    } catch {
                      toast.error(t('apiKeys.copyFailed'));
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
                {/* i18n-lint-disable-next-line -- the name of the API key */}
                anon: {project.anonKey}
              </p>
            </div>
            )}

            <div className="mx-2 mt-2 space-y-0.5">
              <Link prefetch={false} onMouseEnter={prefetchLink} onFocus={prefetchLink}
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
                {t('nav.logs')}
              </Link>
              <a
                href={`${process.env.NEXT_PUBLIC_DOCS_URL || 'https://basefyio.com'}/docs`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
              >
                <Book className="h-4 w-4 shrink-0" />
                {t('nav.documentation')}
                <ExternalLink className="ml-auto h-3 w-3 opacity-50" />
              </a>
            </div>

            <div className="mx-2 mt-3 mb-2">
              <SidebarControl
                mode={sidebarMode}
                onModeChange={(m) => {
                  setSidebarMode(m);
                  setAutoExpanded(false);
                }}
              />
            </div>
          </>
        ) : (
          <>
            <nav aria-label={t('sections')} data-tour="project-shell-nav" className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto py-2">
              {navItems.map((item) => {
                const href = `${basePath}${item.href}`;
                const active =
                  item.href === ''
                    ? pathname === basePath
                    : pathname.startsWith(href);

                return (
                  <Link prefetch={false} onMouseEnter={prefetchLink} onFocus={prefetchLink}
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
              <Link prefetch={false} onMouseEnter={prefetchLink} onFocus={prefetchLink}
                href={`${basePath}/logs`}
                data-tour="project-shell-nav-logs"
                title={t('nav.logs')}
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
                title={t('nav.documentation')}
                className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <Book className="h-4 w-4" />
              </a>
              <SidebarControl
                mode={sidebarMode}
                onModeChange={(m) => {
                  setSidebarMode(m);
                  setAutoExpanded(false);
                }}
              />
            </div>
          </>
        )}

        {/* Resize handle (chat-style) — only when expanded */}
        {sidebarExpanded && (
          <button
            type="button"
            aria-label={t('menu.resize')}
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
          ref={menuButtonRef}
          aria-label={t('menu.open')}
          aria-expanded={mobileNavOpen}
          aria-controls="project-menu-drawer"
          onClick={() => setMobileNavOpen(true)}
        >
          <Menu className="h-4 w-4" />
          {t('menu.button')}
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{project?.name}</span>
        {/* The header has no room for these below md. */}
        {project && (
          <>
            <BranchCrumb project={project} compact className="h-8 shrink-0 gap-1.5" />
            <ConnectButton project={project} compact />
          </>
        )}
      </div>
      {project && <ProjectPausedNotice project={project} onActivated={refreshProject} />}
      <DbTlsNotice project={project} />
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div
          className={cn(
            'h-full min-h-0 min-w-0 flex-1',
            // Tool pages (Data, SQL Editor, Logs) use the full width; every other page the one
            // content width (1200px, 32px padding) the rest of the dashboard uses.
            (isLogsRoute || isFullHeightRoute) ? 'flex flex-col overflow-hidden p-3 md:p-6' : 'overflow-y-auto px-4 py-6 md:p-8',
          )}
        >
          {/* Every project page gets a level-one heading (#155); pages that show their own title keep it. */}
          <h1 className="sr-only">
            {t('heading', { page: openItem ? t(`nav.${openItem.label}`) : t('headingFallback'), project: project?.name ?? '' })}
          </h1>
          {projectLoading ? <ContentLoader /> : (isLogsRoute || isFullHeightRoute) ? children : (
            <div className="mx-auto w-full max-w-[1200px]">{children}</div>
          )}
        </div>
        <ContextHelpPanel />
      </div>
      </div>
    </div>
    </ProjectProvider>
  );
}
