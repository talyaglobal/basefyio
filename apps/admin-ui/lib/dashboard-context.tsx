'use client';

// What the dashboard shell (components/dashboard-shell.tsx) and the console shell share with everything
// below them. Apart from the shells, so that a page reading it does not pull in the whole frame.
import { createContext, useContext } from 'react';
import type { FeatureFlags, Team, UserProfile } from '@/lib/types';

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

/** Which of the two words a message uses: the `org` argument of `{org, select, organization {…} other {…}}`. */
export type OrgNoun = 'organization' | 'team';

/**
 * The word the dashboard uses for a team: "Organization" once the operator
 * has switched the organization pages on, "Team" until then. Identifiers,
 * routes and the API never change — only what people read.
 *
 * Text passes `org` to a message that holds the whole sentence for each word: t('searchOrgs', { org }).
 * `noun`, `nouns`, `lower` and `lowers` are English words for text that is not in a catalog yet; a
 * sentence built around them cannot be translated. The last file that stops using them removes them.
 */
export function useOrgNoun() {
  const on = useContext(DashboardContext).features.organizations_ui;
  const org: OrgNoun = on ? 'organization' : 'team';
  return on
    ? { on, org, noun: 'Organization', nouns: 'Organizations', lower: 'organization', lowers: 'organizations' }
    : { on, org, noun: 'Team', nouns: 'Teams', lower: 'team', lowers: 'teams' };
}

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
