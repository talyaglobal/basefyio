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

/** Waits between attempts to open the dashboard: about 15 seconds, longer than one pod takes to swap. */
export const BOOT_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];

/**
 * Runs `attempt` again after a failure, waiting longer each time. During a release a request can be
 * answered by a pod that is starting or stopping; one failure is no reason to show an error screen.
 * Rejects with the last error when every attempt failed, or at once when `cancelled` turns true.
 */
export async function withRetry<T>(
  attempt: () => Promise<T>,
  cancelled: () => boolean,
  delays: number[] = BOOT_RETRY_DELAYS_MS,
): Promise<T> {
  for (let i = 0; ; i += 1) {
    try {
      return await attempt();
    } catch (err) {
      if (i >= delays.length || cancelled()) throw err;
      await new Promise((resolve) => setTimeout(resolve, delays[i]));
      if (cancelled()) throw err;
    }
  }
}
