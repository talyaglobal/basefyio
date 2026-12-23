'use client';

import type { ElementType } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import Cookies from 'js-cookie';
import {
  Book,
  ExternalLink,
  ShieldCheck,
  Bot,
  Box,
  Check,
  Gauge,
  Plug,
  ChevronDown,
  ChevronRight,
  CreditCard,
  KeyRound,
  LayoutDashboard,
  MessageSquareText,
  UserCircle,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { SidebarControl } from '@/components/sidebar-control';
import { writeSidebarMode, DASHBOARD_SIDEBAR_KEY, type SidebarMode } from '@/lib/sidebar-mode';
import { NAV_ACTIVE_MARKER } from '@/lib/nav-style';
import { isBillingPath, isOrganizationPath } from '@/lib/dashboard-nav';
import { showsAllOrganizations } from '@/lib/billing-summary';
import { api } from '@/lib/api';
import { useFeedbackUpdateCount } from '@/lib/feedback-updates';
import { feedbackBadgeKind, rootBadgeTitle } from '@/lib/feedback-format';
import type { AppMessages } from '@/lib/i18n/messages';
import type { Translator } from '@/lib/i18n/translator';
import type { Team } from '@/lib/types';
import { useDashboard, useOrgNoun, orgPath, type OrgNoun } from '@/lib/dashboard-context';
import { useTourActive } from '@/components/tour/tour-provider';
import { appVersionLabel, fetchLatestChangelog } from '@/lib/latest-changelog';

const COLLAPSED_KEY = 'basefyio_dashboard_nav_collapsed';
const SIDEBAR_MODE_KEY = 'basefyio_dashboard_sidebar_mode';
const EXPANDED_W = 220;
const COLLAPSED_W = 52;

function isProjectDetailPath(pathname: string) {
  return /^\/dashboard\/projects\/[^/]+/.test(pathname);
}

type NavItem = {
  href: string;
  /** Its name: a message of `shell.nav`. */
  label: Exclude<keyof AppMessages['shell']['nav'], 'feedbackBadge' | 'updates'>;
  icon: ElementType;
  isActive: (pathname: string) => boolean;
  /** Stable identity for React keys; the href of an entry may change once the teams are known. */
  id?: string;
};

const ALL_NAV_ITEMS: NavItem[] = [
  {
    href: '/dashboard',
    label: 'overview',
    icon: LayoutDashboard,
    isActive: (p) => p === '/dashboard',
  },
  {
    href: '/dashboard/projects',
    label: 'projects',
    icon: Box,
    isActive: (p) => p === '/dashboard/projects',
  },
  {
    href: '/dashboard/team',
    label: 'team',
    icon: Users,
    isActive: (p) => p.startsWith('/dashboard/team'),
  },
  {
    href: '/dashboard/usage',
    label: 'usage',
    icon: Gauge,
    isActive: (p) => p.startsWith('/dashboard/usage'),
  },
  {
    href: '/dashboard/team#integrations',
    label: 'integrations',
    icon: Plug,
    isActive: () => false,
  },
  {
    href: '/dashboard/billing',
    label: 'billing',
    icon: CreditCard,
    isActive: isBillingPath,
  },
  {
    href: '/dashboard/account',
    label: 'account',
    icon: UserCircle,
    isActive: (p) =>
      p.startsWith('/dashboard/profile') ||
      (p.startsWith('/dashboard/account') && !p.startsWith('/dashboard/account/api-tokens') &&
        !p.startsWith('/dashboard/account/mcp')),
  },
  {
    href: '/dashboard/account/api-tokens',
    label: 'apiTokens',
    icon: KeyRound,
    isActive: (p) => p.startsWith('/dashboard/account/api-tokens'),
  },
  {
    href: '/dashboard/account/mcp',
    label: 'mcp',
    icon: Bot,
    isActive: (p) => p.startsWith('/dashboard/account/mcp'),
  },
  {
    href: '/dashboard/feedbacks',
    label: 'yourFeedbacks',
    icon: MessageSquareText,
    isActive: (p) => p.startsWith('/dashboard/feedbacks'),
  },
];

const DOCS_URL = process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.basefyio.com';

// Root tools live in their own console on admin.<domain>; one door to it.
const ROOT_NAV_ITEMS: NavItem[] = [
  {
    href: '/console',
    label: 'admin',
    icon: ShieldCheck,
    isActive: () => false,
  },
];

/**
 * The root console is served from admin.<domain> (see middleware.ts). Point
 * its link at that host so the address shown on hover is where it really goes.
 */
function hrefForHost(href: string, host: string) {
  const isConsole = href === '/console' || href.startsWith('/console/');
  if (host.startsWith('app.') && isConsole) return `https://admin.${host.slice('app.'.length)}${href}`;
  return href;
}

function renderNavLink(
  { href, label: labelKey, icon: Icon, isActive, id }: NavItem,
  t: Translator<'shell.nav'>,
  org: OrgNoun,
  pathname: string,
  collapsed: boolean,
  host: string,
  router: { prefetch: (href: string) => void },
  updates = 0,
  badgeTitle?: string,
) {
  const label = t(labelKey, { org });
  const active = isActive(pathname);
  const target = hrefForHost(href, host);
  // Every sidebar link used to prefetch as soon as it was on screen: a dozen background
  // requests on each page load (#151). A route is prefetched when the pointer or focus
  // reaches the link instead. Links to another host are not prefetched at all.
  const prefetchNow = () => {
    if (target.startsWith('/')) router.prefetch(target);
  };
  return (
    <Link
      key={id ?? href}
      href={target}
      prefetch={false}
      onMouseEnter={prefetchNow}
      onFocus={prefetchNow}
      title={collapsed ? label : undefined}
      className={cn(
        'relative flex items-center gap-3 rounded-sm px-2.5 py-2 text-sm transition-colors',
        active
          ? 'bg-brand-subtle font-medium text-brand-text'
          : 'text-muted-foreground hover:bg-hover hover:text-foreground',
        active && !collapsed && NAV_ACTIVE_MARKER,
        collapsed && 'justify-center px-0',
      )}
    >
      <Icon className={cn('h-4 w-4 shrink-0', active && 'text-brand-text')} />
      {!collapsed && <span className="truncate">{label}</span>}
      {updates > 0 && (
        <span
          className={cn(
            'flex h-4 min-w-4 items-center justify-center rounded-sm bg-danger px-1 text-caption font-semibold leading-none text-danger-foreground',
            collapsed ? 'absolute right-1 top-0.5' : 'ml-auto',
          )}
          aria-label={t('updates', { count: updates })}
          title={badgeTitle}
        >
          {updates > 9 ? '9+' : updates}
        </span>
      )}
    </Link>
  );
}

export function DashboardSidebar({
  activeTeamId,
  refreshKey,
  isRoot = false,
  onTeamChange,
}: {
  activeTeamId: string;
  refreshKey: number;
  isRoot?: boolean;
  onTeamChange: (teamId: string, opts?: { source?: 'user-switch' | 'route-sync' }) => void;
}) {
  const t = useTranslations('shell.nav');
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const { teams, viewTeamId } = useDashboard();
  const { on: orgUi, org } = useOrgNoun();
  const team = teams.find((item) => item.id === activeTeamId) ?? null;
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>('open');
  const [autoExpanded, setAutoExpanded] = useState(false);
  const [teamDropdownOpen, setTeamDropdownOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [host, setHost] = useState('');
  const [appVersion, setAppVersion] = useState('');
  // Keep the sidebar expanded while the workspace tour points at it.
  const tourHold = useTourActive('shell');
  const feedbackUpdates = useFeedbackUpdateCount(isRoot);

  useEffect(() => {
    fetchLatestChangelog()
      .then((d) => { const v = appVersionLabel(d); if (v) setAppVersion(v); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    try {
      const m = localStorage.getItem(SIDEBAR_MODE_KEY);
      if (m === 'auto' || m === 'open' || m === 'collapsed') {
        setSidebarMode(m);
      } else {
        const legacyCollapsed = localStorage.getItem(COLLAPSED_KEY);
        setSidebarMode(legacyCollapsed === '1' ? 'auto' : 'open');
      }
    } catch {
      /* ignore */
    }
    setHost(window.location.hostname);
    setHydrated(true);
  }, []);

  useEffect(() => {
    const onGlobalPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-sidebar-team-dropdown="true"]')) return;
      setTeamDropdownOpen(false);
    };
    document.addEventListener('mousedown', onGlobalPointerDown);
    return () => document.removeEventListener('mousedown', onGlobalPointerDown);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      writeSidebarMode(DASHBOARD_SIDEBAR_KEY, sidebarMode);
      localStorage.setItem(COLLAPSED_KEY, sidebarMode === 'auto' ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [sidebarMode, hydrated]);

  const sortedTeams = useMemo(() => {
    return [...teams].sort((a, b) => a.name.localeCompare(b.name));
  }, [teams]);

  if (isProjectDetailPath(pathname)) {
    return null;
  }

  const collapsed = (sidebarMode === 'collapsed' || (sidebarMode === 'auto' && !autoExpanded)) && !tourHold;
  const w = collapsed ? COLLAPSED_W : EXPANDED_W;
  // With the organization pages on, the "Team" entry becomes the active
  // organization's address; the old route keeps working and forwards there.
  // Every entry keeps its original href as its React key: while the teams are
  // still loading the organization entries would otherwise share one fallback
  // address, and three siblings with one key left a stale "Organization" row
  // behind after the real addresses arrived.
  const items = orgUi
    ? ALL_NAV_ITEMS.map((item) =>
        item.href === '/dashboard/team'
          ? {
              ...item,
              id: item.href,
              href: team ? orgPath(team, '/members') : item.href,
              isActive: isOrganizationPath,
            }
          : item.href === '/dashboard/billing'
            ? {
                ...item,
                id: item.href,
                href: team && !showsAllOrganizations(viewTeamId, teams.length) ? orgPath(team, '/billing') : item.href,
              }
            : { ...item, id: item.href },
      )
    : ALL_NAV_ITEMS;
  // Root-only entries live in their own group pinned to the bottom of the nav,
  // so "Admin" always sits below the regular navigation.
  const rootItems = isRoot ? ROOT_NAV_ITEMS : [];

  async function switchTeam(teamId: string) {
    try {
      await api.teams.setActive(teamId);
      Cookies.set('basefyio_active_team', teamId, { expires: 365, path: '/' });
      onTeamChange(teamId, { source: 'user-switch' });
      setTeamDropdownOpen(false);
      router.push('/dashboard/projects');
    } catch {
      // keep silent here; header/toast handles broader team switching UX
    }
  }

  const { awaiting, changed } = feedbackUpdates;
  // The operators' own count stays English, like the rest of what only they see.
  const badgeTitle = isRoot
    ? rootBadgeTitle(feedbackUpdates.total)
    : t(`feedbackBadge.${feedbackBadgeKind(changed, awaiting)}`, { awaiting, changed });

  return (
    <aside
      aria-label={t('label')}
      className={cn(
        'hidden md:flex shrink-0 flex-col border-r border-border bg-card transition-[width] duration-200 ease-out',
        !hydrated && 'opacity-0',
        hydrated && 'opacity-100',
      )}
      style={{ width: w }}
      onMouseEnter={() => {
        if (sidebarMode === 'auto') setAutoExpanded(true);
      }}
      onMouseLeave={() => {
        if (sidebarMode === 'auto') setAutoExpanded(false);
      }}
    >

      <nav aria-label={t('sections')} data-tour="shell-sidebar" className="flex flex-1 flex-col gap-0.5 p-2 overflow-y-auto">
        {items.map((item) => renderNavLink(item, t, org, pathname, collapsed, host, router, item.href === '/dashboard/feedbacks' ? feedbackUpdates.total : 0, item.href === '/dashboard/feedbacks' ? badgeTitle : undefined))}

        <div className="mt-auto flex flex-col gap-0.5 border-t border-border pt-2">
          {rootItems.map((item) => renderNavLink(item, t, org, pathname, collapsed, host, router))}
          <a
            href={DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={collapsed ? t('docs') : undefined}
            className={cn(
              'relative flex items-center gap-3 rounded-sm px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground',
              collapsed && 'justify-center px-0',
            )}
          >
            <Book className="h-4 w-4 shrink-0" />
            {!collapsed && (
              <>
                <span className="truncate">{t('docs')}</span>
                <ExternalLink className="ml-auto h-3 w-3 text-muted-foreground/50" />
              </>
            )}
          </a>
        </div>
      </nav>

      <div className="shrink-0 border-t border-border p-2">
        <div className={cn('flex items-center', collapsed ? 'justify-center' : 'justify-between gap-2')}>
          <SidebarControl
            mode={sidebarMode}
            onModeChange={(m) => {
              setSidebarMode(m);
              setAutoExpanded(false);
            }}
          />
          {!collapsed && appVersion && <span className="text-xs italic text-muted-foreground">{appVersion}</span>}
        </div>
      </div>
    </aside>
  );
}
