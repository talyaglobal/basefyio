/**
 * The header and the Overview page both name an organization: the header the
 * active one, Overview the viewed one. Opening a project of another team moves
 * the active team, so a single-team view has to move with it. "All" stays all.
 */
export function followActiveTeam(viewTeamId: string, activeTeamId: string): string {
  return viewTeamId === 'all' || !activeTeamId ? viewTeamId : activeTeamId;
}
