'use client';

import { useActiveTeam } from '@/lib/dashboard-context';
import { Blueprints } from '@/components/blueprints';
import { ActiveTeamNote } from '@/components/active-team-note';

export default function BlueprintsPage() {
  const { activeTeamId } = useActiveTeam();
  return (
    <>
      {/* The list belongs to one organization (the active one), also while the header says "All Organizations". */}
      <ActiveTeamNote org="organization" />
      <Blueprints teamId={activeTeamId} />
    </>
  );
}
