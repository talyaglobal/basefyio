'use client';

// The prompt the organization and billing pages show while the top bar is on "All organizations":
// every organization of the user as a card; picking one does what the top bar's switcher does
// (view + active organization + cookie), so the two always agree, and then shows the page.
import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Cookies from 'js-cookie';
import { toast } from 'sonner';
import { ArrowRight, Building2, CreditCard, Gauge, Users } from 'lucide-react';
import { api } from '@/lib/api';
import type { Team } from '@/lib/types';
import { customerPlanLabel } from '@/lib/plan-label';
import { hasOrganizationActionQuery, organizationChoice, type OrganizationChoice } from '@/lib/organization-choice';
import { useDashboard, useOrgNoun, orgPath } from '@/app/dashboard/layout';
import { OrganizationKindIcon } from '@/components/organization-kind';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconTile } from '@/components/ui/icon-tile';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Whether the current organization or billing page should ask for an organization first. A
 * payment, card or integration step keeps the active organization and moves the top bar to it,
 * so the page does not turn into the prompt once that step has cleaned up its address.
 */
export function useOrganizationChoice(): OrganizationChoice {
  const { viewTeamId, teams, activeTeamId, setViewTeamId } = useDashboard();
  const searchParams = useSearchParams();
  const action = hasOrganizationActionQuery(searchParams);
  useEffect(() => {
    if (action && viewTeamId === 'all' && activeTeamId) setViewTeamId(activeTeamId);
  }, [action, viewTeamId, activeTeamId, setViewTeamId]);
  return organizationChoice({ viewTeamId, organizationCount: teams.length, action });
}

// Gold is kept for the Feedback label alone; roles use the brand and neutral tones.
const ROLE: Record<Team['role'], { label: string; variant: 'brand' | 'info' | 'neutral' }> = {
  OWNER: { label: 'Owner', variant: 'brand' },
  ADMIN: { label: 'Admin', variant: 'info' },
  MEMBER: { label: 'Member', variant: 'neutral' },
};

export function OrganizationChooser({ section }: { section: 'organization' | 'billing' | 'usage' }) {
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const { teams, setViewTeamId, setActiveTeamId, profile } = useDashboard();
  const { on: orgUi, lower, lowers } = useOrgNoun();
  const [busy, setBusy] = useState<string | null>(null);
  const sorted = useMemo(() => [...teams].sort((a, b) => a.name.localeCompare(b.name)), [teams]);

  async function choose(team: Team) {
    if (busy) return;
    setBusy(team.id);
    try {
      await api.teams.setActive(team.id);
    } catch (err: any) {
      toast.error(err?.message || `Could not switch to this ${lower}`);
      setBusy(null);
      return;
    }
    Cookies.set('basefyio_active_team', team.id, { expires: 365, path: '/' });
    setViewTeamId(team.id);
    setActiveTeamId(team.id);
    if (orgUi && team.publicId && section !== 'usage') {
      // Stay on the same section (members, settings, billing) of the chosen organization.
      const sub = pathname.startsWith('/dashboard/org/')
        ? pathname.replace(/^\/dashboard\/org\/[^/]+/, '')
        : section === 'billing'
          ? '/billing'
          : '/members';
      const target = orgPath(team, sub);
      if (target !== pathname) router.replace(target);
    }
    setBusy(null);
  }

  const isBilling = section === 'billing';
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-start gap-4">
        <IconTile icon={section === 'usage' ? Gauge : isBilling ? CreditCard : Building2} tone="brand" size="lg" />
        <div className="min-w-0 space-y-1">
          <h1 className="font-display text-title-lg tracking-normal text-foreground">{orgUi ? 'Choose an organization' : 'Choose a team'}</h1>
          <p className="max-w-2xl text-body text-muted-foreground">
            {section === 'usage'
              ? `Usage is measured per ${lower}. Pick the one whose usage you want to see.`
              : isBilling
              ? `Plans, cards and invoices are kept per ${lower}. Pick the one whose billing you want to open.`
              : `Members, roles and settings belong to one ${lower}. Pick the one you want to open.`}{' '}
            The {lower} menu in the top bar follows your choice.
          </p>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-md" />)}
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" aria-label={`Your ${lowers}`}>
          {sorted.map((team) => {
            const plan = customerPlanLabel(team.plan, profile?.role === 'ROOT');
            const role = ROLE[team.role] ?? ROLE.MEMBER;
            return (
              <li key={team.id}>
                <Button
                  type="button"
                  variant="outline"
                  loading={busy === team.id}
                  disabled={!!busy && busy !== team.id}
                  onClick={() => void choose(team)}
                  className="group h-auto w-full items-start justify-start gap-3.5 whitespace-normal p-4 text-left hover:border-brand-border hover:bg-brand-subtle"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-md text-brand-text [&_svg]:size-5" aria-hidden>
                    {orgUi ? <OrganizationKindIcon kind={team.kind} className="h-5 w-5" /> : <Users />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-2">
                    <span className="flex items-start gap-2">
                      <span className="line-clamp-2 min-w-0 flex-1 break-words text-title-sm text-foreground">{team.name}</span>
                      <ArrowRight className="text-muted-foreground transition-colors group-hover:text-brand-text" aria-hidden />
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      {plan && <Badge variant="brand" dot>{plan}</Badge>}
                      <Badge variant={role.variant} dot>{role.label}</Badge>
                      {team.isPersonal && <Badge variant="neutral" icon={false}>Personal</Badge>}
                    </span>
                    <span className="text-caption font-normal text-muted-foreground">
                      {team.projectCount} project{team.projectCount === 1 ? '' : 's'} · {team.memberCount} member{team.memberCount === 1 ? '' : 's'}
                    </span>
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Loading place-holder while the list of organizations is on its way. */
export function OrganizationChoiceWait() {
  return (
    <div className="mx-auto max-w-5xl space-y-6" aria-busy="true">
      <Skeleton className="h-12 w-80" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-md" />)}
      </div>
    </div>
  );
}
