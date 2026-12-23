'use client';

import { SessionEndedNotice } from '@/components/session-ended-notice';
import { tabTitle } from '@/lib/section-title';
import { useTabOrgName, useTabProjectName } from '@/lib/tab-title';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { ContentLoader } from '@/components/ui/content-loader';
import Link from 'next/link';
import Cookies from 'js-cookie';
import { toast } from 'sonner';
import { CreditCard } from 'lucide-react';
import { parseJwt, getAccessToken, hasSession, setRootMarker, startProactiveRefresh, stopProactiveRefresh } from '@/lib/auth';
import { api } from '@/lib/api';
import { resolveDashboardTeam, withRetry } from '@/lib/dashboard-boot';
import type { UserInfo, UserProfile, Team, FeatureFlags } from '@/lib/types';
import { cn } from '@/lib/utils';
import { suspendedRedirect } from '@/lib/suspended-routes';
import { CARDS_CHANGED_EVENT, cardGateRedirect } from '@/lib/card-gate';
import { CardRequiredNotice } from '@/components/card-required-notice';
import { Header } from '@/components/header';
import { AiAssistant } from '@/components/ai-assistant';
import { AiAssistantV2 } from '@/components/ai-assistant-v2';
import { PageGuidePanel } from '@/components/page-guide-panel';
import { ChangelogPopup } from '@/components/changelog-popup';
import { DashboardSidebar } from '@/components/dashboard-sidebar';
import { TourProvider } from '@/components/tour/tour-provider';
import { TourPrefsProvider } from '@/lib/tour-prefs';
import { subscribebasefyioRealtime, isRealtimePhase1Enabled } from '@/lib/basefyio-realtime';
import type { RealtimeEventEnvelope } from '@/lib/realtime-types';
import { followActiveTeam } from '@/lib/view-team';
import { useLocaleProfileSync } from '@/lib/i18n/use-language';
import { readPreference, savePreference } from '@/lib/preferences';

interface DashboardContextValue {
  activeTeamId: string;
  setActiveTeamId: (id: string) => void;
  /** 'all' or a specific teamId — controls which data is shown across pages */
  viewTeamId: string;
  setViewTeamId: (id: string) => void;
  refreshUser: () => void;
  refreshKey: number;
  refreshTeams: () => void;
  profile: UserProfile | null;
  refreshProfile: () => void;
  teams: Team[];
  inviteCount: number;
  /** Runtime switches from `GET /api/features`; everything is off until the API answers. */
  features: FeatureFlags;
  /** True once the flags were read (or the read failed); pages that redirect on a flag wait for it. */
  featuresLoaded: boolean;
}

export const DEFAULT_FEATURES: FeatureFlags = { organizations_ui: false, nav_v2: false, guided_tours: false, ai_panel_v2: false, careers: false };

/** Whether the simplified navigation (Phase 1) is on for this user. */
export function useNavV2() {
  return useContext(DashboardContext).features.nav_v2;
}

export const DashboardContext = createContext<DashboardContextValue>({
  activeTeamId: '',
  setActiveTeamId: () => {},
  viewTeamId: 'all',
  setViewTeamId: () => {},
  refreshUser: () => {},
  refreshKey: 0,
  refreshTeams: () => {},
  profile: null,
  refreshProfile: () => {},
  teams: [],
  inviteCount: 0,
  features: DEFAULT_FEATURES,
  featuresLoaded: false,
});

export function useActiveTeam() {
  return useContext(DashboardContext);
}

export function useFeatureFlags() {
  return useContext(DashboardContext).features;
}

/**
 * The word the dashboard uses for a team: "Organization" once the operator
 * has switched the organization pages on, "Team" until then. Identifiers,
 * routes and the API never change — only what people read.
 */
export function useOrgNoun() {
  const on = useContext(DashboardContext).features.organizations_ui;
  return on
    ? { on, noun: 'Organization', nouns: 'Organizations', lower: 'organization', lowers: 'organizations' }
    : { on, noun: 'Team', nouns: 'Teams', lower: 'team', lowers: 'teams' };
}

/** Waits between profile retries after a failed load (#338). */
const PROFILE_RETRY_DELAYS_MS = [1_000, 3_000, 8_000, 15_000];

/** The organization route for a team, when the organization pages are on and the team has a public id. */
export function orgPath(team: Pick<Team, 'id' | 'publicId'> | null | undefined, sub = ''): string {
  const id = team?.publicId || team?.id;
  return id ? `/dashboard/org/${id}${sub}` : '/dashboard/projects';
}

/** The plans block of a team's billing page; the plain billing route when the team is not known yet. */
export function billingPlansPath(team: Pick<Team, 'id' | 'publicId'> | null | undefined): string {
  return `${team?.publicId || team?.id ? orgPath(team, '/billing') : '/dashboard/billing'}#plans`;
}

export function useDashboard() {
  return useContext(DashboardContext);
}

export function useViewTeam() {
  const ctx = useContext(DashboardContext);
  return { viewTeamId: ctx.viewTeamId, setViewTeamId: ctx.setViewTeamId, teams: ctx.teams };
}

export function useTeams() {
  return useContext(DashboardContext).teams;
}

export function useInviteCount() {
  return useContext(DashboardContext).inviteCount;
}


export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [user, setUser] = useState<UserInfo | null>(null);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(null);
  const [viewTeamId, setViewTeamIdRaw] = useState<string>(() => {
    if (typeof window !== 'undefined') return readPreference('basefyio_view_team', 'session') || 'all';
    return 'all';
  });
  const setViewTeamId = useCallback((id: string) => {
    setViewTeamIdRaw(id);
    savePreference('basefyio_view_team', id, 'session');
  }, []);
  // Whatever moved the active team (opening a project, an organization page), a
  // single-team view follows, so the header and Overview name the same one (#375).
  useEffect(() => {
    const next = followActiveTeam(viewTeamId, activeTeamId ?? '');
    if (next !== viewTeamId) setViewTeamId(next);
    // Only a change of the active team: a freshly picked view precedes its switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeamId]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [profile, setProfileState] = useState<UserProfile | null>(null);
  // When the GET behind `profile` was sent; guided-tour prefs ignore a response older than a reset.
  const [profileStartedAt, setProfileStartedAt] = useState(0);
  const fetchProfile = useCallback(() => {
    const startedAt = Date.now();
    return api.auth.getProfile().then((p) => {
      setProfileState(p);
      setProfileStartedAt(startedAt);
      return p;
    });
  }, []);
  const [teams, setTeams] = useState<Team[]>([]);
  const [inviteCount, setInviteCount] = useState(0);
  const [features, setFeatures] = useState<FeatureFlags>(DEFAULT_FEATURES);
  const [featuresLoaded, setFeaturesLoaded] = useState(false);
  // Set when the initial team load fails (e.g. backend 502/unreachable) so we
  // can show a friendly error with Retry instead of an infinite spinner.
  const [initError, setInitError] = useState(false);
  const [accountStatusLoaded, setAccountStatusLoaded] = useState(false);
  // Cached billing data — fetched once per team, not on every navigation
  const [billingData, setBillingData] = useState<any>(null);
  const [billingBanner, setBillingBanner] = useState<{
    planName: string;
    type: 'warning' | 'error';
    message: string;
    action: string;
  } | null>(null);
  // Reads the first load already started or finished; each is used once, by the effect that owns it.
  const subscriptionAhead = useRef<{ teamId: string; promise: ReturnType<typeof api.billing.subscription> } | null>(null);
  const teamsAlreadyLoaded = useRef(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const frozenRedirectToastShown = useRef(false);
  const pathname = usePathname();
  const isProjectDetailRoute =
    pathname.startsWith('/dashboard/projects/') &&
    pathname !== '/dashboard/projects';
  // Pages that lay out their own full-width shell (the projects list with its folder rail, the
  // internal admin tools). Every other page gets the one content width: 1200px, 32px padding.
  const isFullWidthRoute = pathname === '/dashboard/projects' || pathname.startsWith('/dashboard/admin');

  const tabProjectName = useTabProjectName();
  const tabOrgName = useTabOrgName();
  useEffect(() => {
    const wanted = tabTitle(pathname, { projectName: tabProjectName, orgName: tabOrgName });
    if (!wanted) return;
    document.title = wanted;
    // Next re-applies the layout's static metadata title after a client navigation and would put
    // the same name on every tab; set ours again whenever the <title> element is changed.
    const el = document.querySelector('title');
    if (!el) return;
    const observer = new MutationObserver(() => {
      if (document.title !== wanted) document.title = wanted;
    });
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname, tabProjectName, tabOrgName]);

  useEffect(() => {
    const forcePasswordChange = Cookies.get('basefyio_force_password_change') === '1';
    if (forcePasswordChange) {
      router.replace('/set-new-password');
      return;
    }
    // Only treat the user as logged out when BOTH tokens are gone. The access
    // token can be briefly absent (refresh in flight, large-token cookie drop),
    // and the user demanded the session never end on its own — only an explicit
    // Logout clears both tokens. A genuinely logged-out visitor has neither.
    if (!hasSession()) {
      // Keep the page they asked for, so signing in (or the admin console's
      // session handoff) returns them to it.
      router.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }

    const token = getAccessToken();
    if (token) setUser(parseJwt(token));
    // Also without an access token: a refresh token still in script-readable
    // storage (older session, OAuth fragment) is moved into the HttpOnly
    // cookie right away and yields a fresh access token (#15).
    startProactiveRefresh();

    let cancelled = false;

    async function init() {
      setInitError(false);

      // A failed or slow profile load is retried a few times, never left as a forever spinner
      // on the pages that wait for it (#338). A 401 is refreshed silently inside request().
      const loadProfile = (attempt: number) => {
        const startedAt = Date.now();
        api.auth
          .getProfile()
          .then((p) => {
            if (cancelled) return;
            setProfileState(p);
            setProfileStartedAt(startedAt);
            if (p.forcePasswordChange) {
              Cookies.set('basefyio_force_password_change', '1', { expires: 7, path: '/' });
              router.replace('/set-new-password');
            }
          })
          .catch(() => {
            if (cancelled || attempt >= PROFILE_RETRY_DELAYS_MS.length) return;
            setTimeout(() => {
              if (!cancelled) loadProfile(attempt + 1);
            }, PROFILE_RETRY_DELAYS_MS[attempt]);
          });
      };

      const cachedTeam = Cookies.get('basefyio_active_team');
      if (cachedTeam) {
        // The page content waits for the account status, so for a returning visitor that read
        // starts now instead of after the team list; the effect below picks it up.
        const promise = api.billing.subscription(cachedTeam);
        promise.catch(() => {});
        subscriptionAhead.current = { teamId: cachedTeam, promise };
        loadProfile(0);
      }

      try {
        const { teamId, teams: list } = await withRetry(
          () => resolveDashboardTeam(api, cachedTeam, () => Cookies.remove('basefyio_active_team')),
          () => cancelled,
        );
        if (cancelled) return;
        if (list) {
          setTeams(list);
          teamsAlreadyLoaded.current = true;
        } else {
          Cookies.set('basefyio_active_team', teamId, { expires: 365, path: '/' });
        }
        setActiveTeamId(teamId);
      } catch {
        // Could not determine a team after all attempts → surface a retryable
        // error instead of spinning forever.
        if (!cancelled) setInitError(true);
        return;
      }
      if (!cachedTeam) loadProfile(0);
    }

    init();

    return () => {
      cancelled = true;
      stopProactiveRefresh();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  // Fetch billing data once per team — no pathname dependency so navigation doesn't re-trigger this
  useEffect(() => {
    if (!activeTeamId) return;
    let isMounted = true;

    const ahead = subscriptionAhead.current;
    subscriptionAhead.current = null;
    const request = ahead?.teamId === activeTeamId ? ahead.promise : api.billing.subscription(activeTeamId);
    request.then((sub: any) => {
      if (!isMounted) return;
      setBillingData(sub ?? null);
      if (!sub?.plan) setAccountStatusLoaded(true);
    }).catch((err) => {
      console.error('Failed to load billing subscription:', err);
      setBillingData(null);
      setAccountStatusLoaded(true);
    });

    return () => { isMounted = false; };
  }, [activeTeamId, refreshKey]);

  // Every plan except Free needs a card (lib/card-gate). Asked per organization, and again when the
  // billing page reloads its cards. A failed question leaves the dashboard open.
  const [cardGate, setCardGate] = useState<{ teamId: string; cardRequired: boolean; canAddCard: boolean } | null>(null);
  useEffect(() => {
    if (!activeTeamId) return;
    let live = true;
    const ask = () => {
      api.billing
        .cardGate(activeTeamId)
        .then((g) => { if (live) setCardGate({ teamId: activeTeamId, ...g }); })
        .catch(() => { if (live) setCardGate(null); });
    };
    ask();
    window.addEventListener(CARDS_CHANGED_EVENT, ask);
    return () => {
      live = false;
      window.removeEventListener(CARDS_CHANGED_EVENT, ask);
    };
  }, [activeTeamId, refreshKey]);

  const gateTeam = teams.find((t) => t.id === activeTeamId);
  const gateBillingPath =
    featuresLoaded && features.organizations_ui && gateTeam?.publicId ? orgPath(gateTeam, '/billing') : '/dashboard/billing';
  const needsCard = !!cardGate && cardGate.teamId === activeTeamId && cardGate.cardRequired;
  const cardRedirect = featuresLoaded
    ? cardGateRedirect({
        pathname,
        billingPath: gateBillingPath,
        activeOrgIds: [gateTeam?.id, gateTeam?.publicId],
        cardRequired: needsCard,
      })
    : null;
  useEffect(() => {
    if (!cardRedirect || !activeTeamId) return;
    // The card form is on the organization's own view, not on the all-organizations prompt.
    setViewTeamId(activeTeamId);
    router.replace(cardRedirect);
  }, [cardRedirect, activeTeamId, router, setViewTeamId]);

  // Derive banner + frozen-redirect from cached billingData whenever pathname changes
  useEffect(() => {
    if (billingData === null) return;
    const sub = billingData;
    if (!sub?.plan) {
      setAccountStatusLoaded(true);
      return;
    }

    const isPaidPlan = sub.plan.priceMonthly > 0 && sub.plan.name !== 'legacy';
    const hasPaymentMethod = sub.hasPaymentMethod === true;
    const accountStatus = sub.accountStatus || 'ACTIVE';
    const subscriptionStatus = sub.status || 'ACTIVE';

    // The organization billing page is where /dashboard/billing forwards; allowing only
    // the old address made the two redirect into each other forever (#345, #346).
    const activeTeam = teams.find((t) => t.id === activeTeamId);
    const billingPath =
      featuresLoaded && features.organizations_ui && activeTeam?.publicId
        ? orgPath(activeTeam, '/billing')
        : '/dashboard/billing';
    const redirectTo = suspendedRedirect(pathname, billingPath);

    if (accountStatus !== 'FROZEN') {
      frozenRedirectToastShown.current = false;
    }

    if (accountStatus === 'FROZEN' && redirectTo) {
      // Under All organizations the billing pages ask which organization first; the payment
      // forms are on the active organization's own view, so move the top bar there.
      if (activeTeamId) setViewTeamId(activeTeamId);
      router.replace(redirectTo);
      if (!frozenRedirectToastShown.current) {
        frozenRedirectToastShown.current = true;
        toast.error('Your account is suspended. Please update your payment method to access this page.');
      }
    }

    setAccountStatusLoaded(true);

    if (accountStatus === 'FROZEN') {
      setBillingBanner({
        planName: sub.plan.displayName,
        type: 'error',
        message: 'Account suspended due to payment failure. Please update your payment method.',
        action: 'Retry Payment',
      });
    } else if (subscriptionStatus === 'PAST_DUE' && isPaidPlan) {
      setBillingBanner({
        planName: sub.plan.displayName,
        type: 'warning',
        message: 'Payment failed. Please update your payment method to avoid service interruption.',
        action: 'Update Card',
      });
    } else if (isPaidPlan && !hasPaymentMethod) {
      setBillingBanner({
        planName: sub.plan.displayName,
        type: 'warning',
        message: 'Add a payment method to keep your subscription active.',
        action: 'Add Payment Method',
      });
    } else {
      setBillingBanner(null);
    }
  }, [billingData, pathname, router, teams, activeTeamId, featuresLoaded, features.organizations_ui, setViewTeamId]);

  const handleTeamChange = useCallback((id: string) => {
    setActiveTeamId(id);
    Cookies.set('basefyio_active_team', id, { expires: 365, path: '/' });
  }, []);

  const handleHeaderTeamChange = useCallback(
    (id: string, opts?: { source?: 'user-switch' | 'route-sync' }) => {
      handleTeamChange(id);
      const source = opts?.source ?? 'user-switch';
      const isProjectDetailPage =
        pathname.startsWith('/dashboard/projects/') && pathname !== '/dashboard/projects';
      if (source === 'user-switch' && isProjectDetailPage) {
        router.push('/dashboard/projects');
      }
    },
    [handleTeamChange, pathname, router],
  );

  const refreshUser = useCallback(() => {
    fetchProfile().then((p) => {
      if (p.forcePasswordChange) {
        Cookies.set('basefyio_force_password_change', '1', { expires: 7, path: '/' });
        router.replace('/set-new-password');
      } else {
        Cookies.remove('basefyio_force_password_change', { path: '/' });
      }
      setUser((prev) =>
        prev ? { ...prev, email: p.email } : prev,
      );
    }).catch(() => {});
  }, [router, fetchProfile]);

  const refreshProfile = useCallback(() => {
    fetchProfile().catch(() => {});
  }, [fetchProfile]);

  // The language saved in the account and the bf_locale cookie follow each other, once per page load.
  useLocaleProfileSync(profile);

  // Mirror ROOT status into a root-domain cookie so basefyio.com can show the
  // Admin link in its footer. Purely a UI hint; the routes stay API-gated.
  useEffect(() => {
    if (!profile) return;
    setRootMarker(profile.role === 'ROOT');
  }, [profile]);

  const refreshTeams = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  // Single source-of-truth for teams + invites — Header and Sidebar read from context
  useEffect(() => {
    if (!activeTeamId) return;
    // Keep the same array reference when the team list is unchanged, so the
    // memoized context value (and every effect that depends on `teams`) does
    // not churn and re-fire on each refetch.
    const listed = teamsAlreadyLoaded.current;
    teamsAlreadyLoaded.current = false;
    if (!listed) api.teams
      .list()
      .then((next) =>
        setTeams((prev) =>
          prev.length === next.length &&
          prev.every(
            (t, i) =>
              t.id === next[i]?.id &&
              t.name === next[i]?.name &&
              t.publicId === next[i]?.publicId &&
              t.kind === next[i]?.kind &&
              t.plan?.name === next[i]?.plan?.name &&
              t.role === next[i]?.role,
          )
            ? prev
            : next,
        ),
      )
      .catch(() => {});
    api.teams.myInvites().then((inv) => setInviteCount(inv.length)).catch(() => {});
    // Flags are public and cached 30 s on the API; a failed read keeps everything off.
    api.features
      .me()
      .catch(() => api.features.all())
      .then((f) => {
        const next: FeatureFlags = {
          organizations_ui: !!f?.organizations_ui,
          nav_v2: !!f?.nav_v2,
          guided_tours: !!f?.guided_tours,
          ai_panel_v2: !!f?.ai_panel_v2,
          careers: !!f?.careers,
        };
        setFeatures((prev) =>
          prev.organizations_ui === next.organizations_ui &&
          prev.nav_v2 === next.nav_v2 &&
          prev.guided_tours === next.guided_tours &&
          prev.ai_panel_v2 === next.ai_panel_v2 &&
          prev.careers === next.careers
            ? prev
            : next,
        );
      })
      .catch(() => {})
      .finally(() => setFeaturesLoaded(true));
  }, [activeTeamId, refreshKey]);

  useEffect(() => {
    if (!activeTeamId) return;
    if (!isRealtimePhase1Enabled()) return;
    let debounceTimer: ReturnType<typeof setTimeout>;
    const unsubscribe = subscribebasefyioRealtime(`team:${activeTeamId}`, (event: RealtimeEventEnvelope) => {
      if (event.teamId !== activeTeamId) return;
      // Only refresh the dashboard for events that change the team's project or
      // member LIST. Per-project data activity is published to the team channel
      // as `project_activity` on every row write / table change / AI-agent query
      // — bumping refreshKey on those flooded the dashboard with full refetches
      // (the "constantly refreshing" loop). Ignore them here; project pages have
      // their own project-channel live refresh.
      if (event.entityType === 'project_activity') return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => setRefreshKey((k) => k + 1), 800);
    });
    return () => {
      clearTimeout(debounceTimer);
      unsubscribe?.();
    };
  }, [activeTeamId]);

  // NOTE: every hook must run before any early return — keep this useMemo
  // above the loading guard below (React error #310 otherwise).
  const contextValue = useMemo(
    () => ({
      // Non-null in practice: the Provider only renders its children after the
      // `!activeTeamId` guard below, so consumers never see a null here.
      activeTeamId: (activeTeamId ?? '') as string,
      setActiveTeamId: handleTeamChange,
      viewTeamId,
      setViewTeamId,
      refreshKey,
      refreshTeams,
      refreshUser,
      profile,
      refreshProfile,
      teams,
      inviteCount,
      features,
      featuresLoaded,
    }),
    [
      activeTeamId,
      features,
      featuresLoaded,
      handleTeamChange,
      viewTeamId,
      setViewTeamId,
      refreshKey,
      refreshTeams,
      refreshUser,
      profile,
      refreshProfile,
      teams,
      inviteCount,
    ],
  );

  if (initError) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 px-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10">
          <svg className="h-6 w-6 text-destructive" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M12 9v4M12 17h.01" />
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
          </svg>
        </div>
        <div>
          <h2 className="text-lg font-semibold">Can&apos;t reach the server</h2>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            We couldn&apos;t load your workspace. This is usually temporary — please try again
            in a moment. Your session is still active.
          </p>
        </div>
        <button
          onClick={() => window.location.reload()}
          className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Try again
        </button>
      </div>
    );
  }

  if (!user || !activeTeamId) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <DashboardContext.Provider value={contextValue}>
      <TourPrefsProvider
        userId={profile?.id ?? null}
        serverPrefs={profile?.tours ?? null}
        serverPrefsStartedAt={profileStartedAt}
        available={featuresLoaded && features.guided_tours}
      >
      <TourProvider
        features={features}
        featuresLoaded={featuresLoaded}
        autoBlocked={billingBanner?.type === 'error'}
      >
      <div className="flex h-screen flex-col overflow-hidden">
        <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[100] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring">Skip to content</a>
        <SessionEndedNotice />
        <Header user={user} activeTeamId={activeTeamId} onTeamChange={handleHeaderTeamChange} refreshKey={refreshKey} profile={profile} />
        <div className="flex flex-1 min-h-0 overflow-hidden">
          <DashboardSidebar
            activeTeamId={activeTeamId}
            refreshKey={refreshKey}
            isRoot={profile?.role === 'ROOT'}
            onTeamChange={handleHeaderTeamChange}
          />
          <main id="main-content" tabIndex={-1} className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col focus:outline-none max-md:pb-12',
            isProjectDetailRoute ? 'overflow-hidden' : 'overflow-y-auto',
          )}>
            {needsCard && (
              <div className="px-3 pt-3 sm:px-4 md:px-6">
                <CardRequiredNotice organizationName={gateTeam?.name ?? null} canAddCard={cardGate!.canAddCard} billingPath={gateBillingPath} />
              </div>
            )}
            {billingBanner && !needsCard && !bannerDismissed && !pathname.includes('/billing') && (
              <div className={`flex items-center justify-between gap-4 border-b px-6 py-3 ${
                billingBanner.type === 'error'
                  ? 'bg-danger-subtle border-danger-border'
                  : 'bg-warning-subtle border-warning-border'
              }`}>
                <div className={`flex items-center gap-3 text-sm ${
                  billingBanner.type === 'error' ? 'text-danger-text' : 'text-warning-text'
                }`}>
                  <CreditCard className="h-4 w-4 shrink-0" />
                  <span>
                    <strong>{billingBanner.planName}</strong> plan: {billingBanner.message}
                  </span>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <Link
                    href="/dashboard/billing?addCard=1"
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      billingBanner.type === 'error'
                        ? 'bg-danger text-danger-foreground hover:bg-danger/90'
                        : 'bg-warning text-warning-foreground hover:bg-warning/90'
                    }`}
                  >
                    {billingBanner.action}
                  </Link>
                  <button
                    onClick={() => setBannerDismissed(true)}
                    className={`text-xs font-medium underline underline-offset-2 ${
                      billingBanner.type === 'error'
                        ? 'text-danger-text hover:opacity-80'
                        : 'text-warning-text hover:opacity-80'
                    }`}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            <div
              className={
                isProjectDetailRoute
                  ? 'relative flex h-full min-h-0 flex-1'
                  : isFullWidthRoute
                    ? 'flex-1 p-3 sm:p-4 md:p-6'
                    : 'flex-1 px-4 py-6 md:p-8'
              }
            >
              {/* Gate children until account status is resolved to prevent frozen-user flash */}
              {(!accountStatusLoaded && activeTeamId) || cardRedirect ? (
                <div className="flex flex-1" data-tour-block>
                  <ContentLoader />
                </div>
              ) : isProjectDetailRoute || isFullWidthRoute ? (
                children
              ) : (
                <div className="mx-auto w-full max-w-[1200px]">{children}</div>
              )}
            </div>
          </main>
          {/* #161: the rebuilt panel only once the flags say so; until then (and with the flag off) the shipped one. */}
          <PageGuidePanel />
          {featuresLoaded && features.ai_panel_v2 ? <AiAssistantV2 /> : <AiAssistant />}
        </div>
        <ChangelogPopup />
      </div>
      </TourProvider>
      </TourPrefsProvider>
    </DashboardContext.Provider>
  );
}
