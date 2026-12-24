'use client';

import type { ElementType, ReactNode } from 'react';
import { BetaBadge } from '@/components/beta-badge';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  BookOpen,
  Activity,
  Gauge,
  BarChart3,
  Briefcase,
  HandCoins,
  Presentation,
  Box,
  ExternalLink,
  FlaskConical,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Rocket,
  Search,
  ShieldCheck,
  Trophy,
  TrendingUp,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { api } from '@/lib/api';
import { endThisSession } from '@/lib/sign-out';
import {
  hasSession,
  setRootMarker,
  startProactiveRefresh,
} from '@/lib/auth';
import type { UserProfile } from '@/lib/types';
import { DashboardContext, DEFAULT_FEATURES } from '@/lib/dashboard-context';
import { ConsoleAlertBar } from '@/components/console/alert-bar';
import { LanguageSwitcher } from '@/components/language-switcher';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { useEscape } from '@/lib/keyboard';
import { cn } from '@/lib/utils';
import { isRejectedSession, retryWithBackoff } from '@/lib/retry-with-backoff';
import { useLocaleProfileSync } from '@/lib/i18n/use-language';
import { ConsoleTitleSync } from '@/components/console/title-sync';

type NavKey =
  | 'overview'
  | 'projects'
  | 'storage'
  | 'costs'
  | 'manage'
  | 'reliability'
  | 'capacity'
  | 'functions'
  | 'tests'
  | 'techdocs'
  | 'marketingStrategy'
  | 'goToMarket'
  | 'productPresentation'
  | 'investorPresentation'
  | 'seo'
  | 'marketingAgency'
  | 'gamification'
  | 'careers';
type NavItem = { href: string; key: NavKey; icon: ElementType; exact?: boolean; badge?: 'careers' };

// The keys are the texts in consoleShell.nav, which the tab titles read too (lib/console-titles).
const NAV: Array<{ group: 'platform' | 'operations' | 'growth'; items: NavItem[] }> = [
  {
    group: 'platform',
    items: [
      { href: '/console', key: 'overview', icon: LayoutDashboard, exact: true },
      { href: '/console/projects', key: 'projects', icon: Box },
      { href: '/console/storage', key: 'storage', icon: HardDrive },
      { href: '/console/costs', key: 'costs', icon: Wallet },
    ],
  },
  {
    group: 'operations',
    items: [
      { href: '/console/manage', key: 'manage', icon: ShieldCheck },
      { href: '/console/reliability', key: 'reliability', icon: Activity },
      { href: '/console/capacity', key: 'capacity', icon: Gauge },
      { href: '/console/functions', key: 'functions', icon: Zap },
      { href: '/console/tests', key: 'tests', icon: FlaskConical },
      { href: '/console/techdocs', key: 'techdocs', icon: BookOpen },
    ],
  },
  {
    group: 'growth',
    items: [
      { href: '/console/marketing-strategy', key: 'marketingStrategy', icon: TrendingUp },
      { href: '/console/go-to-market', key: 'goToMarket', icon: Rocket },
      { href: '/console/product-presentation', key: 'productPresentation', icon: Presentation },
      { href: '/console/investor-presentation', key: 'investorPresentation', icon: HandCoins },
      { href: '/console/seo', key: 'seo', icon: Search },
      { href: '/console/marketing-agency', key: 'marketingAgency', icon: Megaphone },
      { href: '/console/gamification', key: 'gamification', icon: Trophy },
      { href: '/console/careers', key: 'careers', icon: Briefcase, badge: 'careers' },
    ],
  },
];

/** The customer app on the sibling host; same origin when running locally. */
function appUrl(path: string): string {
  if (typeof window === 'undefined') return path;
  const host = window.location.hostname;
  return host.startsWith('admin.') ? `https://app.${host.slice('admin.'.length)}${path}` : path;
}

/** The client shell of the console: session check, sidebar, profile context. The server layout wraps it. */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const t = useTranslations('consoleShell');
  const router = useRouter();
  const pathname = usePathname() ?? '/console';
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [newApplications, setNewApplications] = useState(0);

  // Below lg the sidebar is a drawer, closed until the menu button opens it (as the project menu of the dashboard is).
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (menuOpen) closeButtonRef.current?.focus();
  }, [menuOpen]);
  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  }, []);
  useEscape(closeMenu, menuOpen);

  const [loadError, setLoadError] = useState<string | null>(null);
  // A newer load (Retry, remount) makes an older one stop touching state.
  const loadRun = useRef(0);

  // The console follows the account's language and the last choice, as the dashboard does.
  useLocaleProfileSync(profile);

  const loadProfile = useCallback(async () => {
    const run = ++loadRun.current;
    setLoadError(null);
    // Transient failures (network, 5xx, timeout) are retried a few times with a growing wait. A
    // rejected session is not: the API client has already cleared the tokens and is sending the
    // user to /login, so the spinner just stays until that navigation lands.
    const result = await retryWithBackoff(() => api.auth.getProfile(), {
      isFatal: isRejectedSession,
      isCancelled: () => loadRun.current !== run,
    });
    if (loadRun.current !== run) return;
    if (!result.ok) {
      if (result.stopped === 'exhausted') {
        const message = result.error instanceof Error ? result.error.message : '';
        // Empty stands for the general sentence, translated where it is drawn.
        setLoadError(message);
      }
      return;
    }
    const p = result.value;
    if (p.role !== 'ROOT') {
      // The console is root-only; everyone else belongs in the app.
      window.location.replace(appUrl('/dashboard'));
      return;
    }
    setRootMarker(true);
    setProfile(p);
  }, []);

  useEffect(() => {
    if (!hasSession()) {
      router.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }
    startProactiveRefresh();
    void loadProfile();
    return () => {
      loadRun.current++;
    };
  }, [router, loadProfile]);

  // The Careers item shows how many applications are still NEW; quiet on failure.
  useEffect(() => {
    if (!profile) return;
    let alive = true;
    const read = () =>
      api.careers
        .summary()
        .then((c) => alive && setNewApplications(c.newApplications ?? 0))
        .catch(() => {});
    void read();
    const timer = setInterval(read, 60_000);
    const onChange = (e: Event) => {
      const n = (e as CustomEvent<number>).detail;
      if (typeof n === 'number') setNewApplications(n);
    };
    window.addEventListener('careers:new-count', onChange);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('careers:new-count', onChange);
    };
  }, [profile]);

  const contextValue = useMemo(
    () => ({
      activeTeamId: '',
      setActiveTeamId: () => {},
      viewTeamId: 'all',
      setViewTeamId: () => {},
      refreshUser: () => {},
      refreshKey: 0,
      refreshTeams: () => {},
      profile,
      refreshProfile: () => {
        api.auth.getProfile().then(setProfile).catch(() => {});
      },
      teams: [],
      inviteCount: 0,
      features: DEFAULT_FEATURES,
      featuresLoaded: true,
    }),
    [profile],
  );

  function signOut() {
    // Clears local state and revokes the session server-side, access token included.
    endThisSession();
    window.location.href = '/login?handoff=none';
  }

  if (!profile) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Suspense fallback={null}>
          <ConsoleTitleSync />
        </Suspense>
        {loadError !== null ? (
          <div role="alert" className="max-w-sm px-6 text-center">
            <p className="text-sm font-medium">{t('load.failed')}</p>
            <p className="mt-1 text-sm text-muted-foreground">{loadError || t('load.profileFailed')}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t('load.stillSignedIn')}</p>
            <div className="mt-4 flex items-center justify-center gap-3">
              <Button type="button" size="sm" onClick={() => void loadProfile()}>
                {t('load.retry')}
              </Button>
              <Link href="/login" className="text-sm text-muted-foreground hover:text-foreground">
                {t('load.signInAgain')}
              </Link>
            </div>
          </div>
        ) : (
          <div
            role="status"
            aria-label={t('load.loading')}
            className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-foreground"
          />
        )}
      </div>
    );
  }

  const isActive = (item: NavItem) =>
    item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
  const openItem = NAV.flatMap((section) => section.items).find(isActive);

  return (
    <DashboardContext.Provider value={contextValue}>
      <div className="min-h-screen bg-muted/30">
        {/* Fixed, not sticky: html/body set overflow-x hidden, which breaks sticky. */}
        {menuOpen && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={closeMenu} aria-hidden />}
        <aside
          id="console-menu"
          className={cn(
            'fixed inset-y-0 left-0 z-30 flex w-60 flex-col bg-zinc-950 text-zinc-300',
            'max-lg:z-40 max-lg:w-72 max-lg:max-w-[85vw] max-lg:shadow-float',
            !menuOpen && 'max-lg:hidden',
          )}
        >
          <div className="flex items-center gap-2.5 px-4 py-5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10">
              <BarChart3 className="h-4 w-4 text-white" />
            </div>
            <div className="leading-tight">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-white">
                basefyio
                <BetaBadge tone="dark" />
              </div>
              <div className="text-[11px] uppercase tracking-wider text-zinc-400">{t('brandSubtitle')}</div>
            </div>
            <Button
              ref={closeButtonRef}
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('menu.close')}
              onClick={closeMenu}
              className="ml-auto h-11 w-11 text-inherit lg:hidden"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <nav className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-2 pb-4">
            {NAV.map((section) => (
              <div key={section.group}>
                <div className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  {t(`nav.groups.${section.group}`)}
                </div>
                <div className="space-y-0.5">
                  {section.items.map((item) => {
                    const active = isActive(item);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        // The open page closes the drawer too; its address does not change.
                        onClick={() => setMenuOpen(false)}
                        className={cn(
                          'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors max-lg:py-2.5',
                          active ? 'bg-white/10 font-medium text-white' : 'hover:bg-white/5 hover:text-white',
                        )}
                      >
                        <item.icon className="h-4 w-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{t(`nav.${item.key}`)}</span>
                        {item.badge === 'careers' && newApplications > 0 && (
                          <span
                            className="shrink-0 rounded bg-white/15 px-1.5 text-caption tabular-nums text-white"
                            aria-label={t('newApplications', { count: newApplications })}
                          >
                            {newApplications > 99 ? '99+' : newApplications}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <div className="space-y-1 border-t border-white/10 p-3 text-sm">
            <div className="truncate px-2 pb-1 text-xs text-zinc-400" title={profile.email}>
              {profile.email}
            </div>
            <a
              href={appUrl('/dashboard')}
              className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-white/5 hover:text-white"
            >
              <ExternalLink className="h-4 w-4" />
              {t('openApp')}
            </a>
            <ThemeToggle withLabel className="text-zinc-300 hover:bg-white/5 hover:text-white" />
            <LanguageSwitcher
              align="start"
              className="w-full justify-start gap-2.5 px-2 text-inherit hover:bg-white/5 hover:text-white"
            />
            <button
              onClick={signOut}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-white/5 hover:text-white"
            >
              <LogOut className="h-4 w-4" />
              {t('signOut')}
            </button>
          </div>
        </aside>

        <Suspense fallback={null}>
          <ConsoleTitleSync />
        </Suspense>
        <div className="fixed inset-x-0 top-0 z-20 flex h-14 items-center gap-3 border-b bg-card px-4 lg:hidden">
          <Button
            ref={menuButtonRef}
            type="button"
            variant="outline"
            className="h-10"
            aria-label={t('menu.open')}
            aria-expanded={menuOpen}
            aria-controls="console-menu"
            onClick={() => setMenuOpen(true)}
          >
            <Menu className="h-4 w-4" />
            {t('menu.button')}
          </Button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{openItem ? t(`nav.${openItem.key}`) : null}</span>
        </div>
        <main className="min-w-0 pt-14 lg:pl-60 lg:pt-0">
          <ConsoleAlertBar />
          <div className="mx-auto max-w-[1600px] px-4 py-6 lg:px-6 lg:py-8">{children}</div>
        </main>
      </div>
    </DashboardContext.Provider>
  );
}
