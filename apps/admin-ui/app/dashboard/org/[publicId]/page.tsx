'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { FolderOpen, Mail, Users, CreditCard, ExternalLink } from 'lucide-react';
import { useOrganization } from '@/contexts/organization-context';
import { orgPath } from '@/lib/dashboard-context';
import { Button } from '@/components/ui/button';
import { safeHref } from '@/lib/ai-markdown';

function Stat({
  label,
  value,
  hint,
  href,
  icon: Icon,
}: {
  label: string;
  value: string | number;
  hint?: string;
  href: string;
  icon: React.ElementType;
}) {
  return (
    <Link
      href={href}
      className="group rounded-md border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-accent/40"
    >
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <Icon className="h-4 w-4 opacity-70 group-hover:opacity-100" aria-hidden="true" />
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </Link>
  );
}

export default function OrganizationOverviewPage() {
  const { organization, loading } = useOrganization();
  const t = useTranslations('org.overview');

  if (loading && !organization) {
    return <div className="h-40 rounded-md border bg-muted/30" />;
  }
  if (!organization) return null;

  const base = orgPath({ id: organization.id, publicId: organization.publicId });
  const { counts } = organization;
  // Addresses saved before they were checked: only web links are shown.
  const website = organization.websiteUrl ? safeHref(organization.websiteUrl) : null;
  const projectsHint =
    counts.projectsDeactivated > 0
      ? t('projectsMixed', { active: counts.projectsAwake, deactivated: counts.projectsDeactivated })
      : counts.projects === 0
        ? t('noProjects')
        : t('allActive');

  return (
    <div className="space-y-6">
      {organization.description && (
        <p className="max-w-2xl text-sm text-muted-foreground">{organization.description}</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-tour="org-overview-stats">
        <Stat label={t('projects')} value={counts.projects} hint={projectsHint} href={`${base}/projects`} icon={FolderOpen} />
        <Stat
          label={t('members')}
          value={counts.members}
          hint={counts.members === 1 ? t('justYou') : undefined}
          href={`${base}/members`}
          icon={Users}
        />
        <Stat
          label={t('invites')}
          value={counts.pendingInvites}
          hint={counts.pendingInvites === 0 ? t('nobodyWaiting') : t('waiting')}
          href={`${base}/members`}
          icon={Mail}
        />
        <Stat
          label={t('plan')}
          // i18n-lint-disable-next-line -- the name of a plan
          value={organization.plan?.displayName ?? 'Free'}
          hint={t('planHint')}
          href={`${base}/billing`}
          icon={CreditCard}
        />
      </div>

      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm">
          <Link href="/dashboard/projects" data-tour="org-overview-open-projects">{t('openProjects')}</Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link href={`${base}/members`} data-tour="org-overview-invite">{t('inviteMember')}</Link>
        </Button>
        {website && (
          <Button asChild size="sm" variant="ghost">
            <a href={website} target="_blank" rel="noreferrer noopener">
              {t('website')}{' '}
              <ExternalLink className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}
