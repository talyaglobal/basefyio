import type { Team } from './types';

export interface DashboardBootApi {
  auth: { me: () => Promise<unknown> };
  teams: { list: () => Promise<Team[]>; getActive: () => Promise<{ teamId: string }> };
}

export interface DashboardBootResult {
  teamId: string;
  /** The team list when it was read on the way; the caller must not ask for it again. */
  teams: Team[] | null;
}

/**
 * Which team the dashboard opens on. `GET /auth/me` creates the profile and the personal
 * organization of a new account, so without a remembered team everything waits for it. A
 * remembered team means a returning visitor: the team list is read at the same time, and only
 * when it does not confirm that team does the slower path (me, then the active team) run.
 * Rejects when no team could be determined.
 */
export async function resolveDashboardTeam(
  api: DashboardBootApi,
  rememberedTeamId: string | undefined,
  forgetRememberedTeam: () => void,
): Promise<DashboardBootResult> {
  const me = api.auth.me().catch(() => undefined);
  if (rememberedTeamId) {
    const teams = await api.teams.list().catch(() => null);
    if (teams?.some((t) => t.id === rememberedTeamId)) return { teamId: rememberedTeamId, teams };
    // The list loaded and the team is gone; an unreachable API keeps the remembered one.
    if (teams) forgetRememberedTeam();
  }
  await me;
  const { teamId } = await api.teams.getActive();
  return { teamId, teams: null };
}
