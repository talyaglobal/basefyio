'use client';

import { useTranslations } from 'next-intl';
import { useDashboard, type OrgNoun } from '@/lib/dashboard-context';

/**
 * Team-scoped pages (members, billing) always show one team. Name it, and when
 * the header says "All Teams" explain why a single team is shown.
 */
export function ActiveTeamNote({ org = 'team' }: { org?: OrgNoun }) {
  const t = useTranslations('shell.activeTeam');
  const { activeTeamId, viewTeamId, teams } = useDashboard();
  const team = teams.find((item) => item.id === activeTeamId);
  if (!team) return null;
  return (
    <p className="mt-1 text-sm text-muted-foreground">
      {t.rich(viewTeamId === 'all' ? 'all' : 'one', {
        org,
        team: team.name,
        name: (words) => <span className="font-medium text-foreground">{words}</span>,
      })}
    </p>
  );
}
