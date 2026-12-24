'use client';

import { setTabOrgName } from '@/lib/tab-title';
import { customerPlanLabel } from '@/lib/plan-label';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import Cookies from 'js-cookie';
import { useTranslations } from 'next-intl';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { orgSyncStep } from '@/lib/organization-route-sync';
import type { OrganizationOverview } from '@/lib/types';
import { useDashboard, orgPath } from '@/lib/dashboard-context';
import { OrganizationContext } from '@/contexts/organization-context';
import { OrganizationKindIcon } from '@/components/organization-kind';
import { OrganizationKindBadge } from '@/components/organization-kind-badge';
import { Button } from '@/components/ui/button';
import { OrganizationChooser, OrganizationChoiceWait, useOrganizationChoice } from '@/components/organization-chooser';
import { cn } from '@/lib/utils';

const TABS = [
  { sub: '', label: 'overview' },
  { sub: '/projects', label: 'projects' },
  { sub: '/members', label: 'members' },
  { sub: '/billing', label: 'billing' },
  { sub: '/settings', label: 'settings' },
] as const;

/**
 * /dashboard/org/[publicId]: the organization's shareable address. Opening it
 * makes that organization the active one, the way a project route does, so
 * the pages underneath (members, billing) that read the active team show the
 * right organization.
 */
export default function OrganizationLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ publicId: string }>();
  const publicId = params?.publicId ?? '';
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const { activeTeamId, setActiveTeamId, features, featuresLoaded, refreshKey, teams, profile } = useDashboard();

  const choice = useOrganizationChoice();
  const t = useTranslations('org.layout');
  const [organization, setOrganization] = useState<OrganizationOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    if (!publicId) return;
    try {
      const org = await api.organizations.get(publicId);
      setOrganization(org);
      setMissing(false);
    } catch (err: any) {
      if (err?.status === 404 || err?.status === 403) setMissing(true);
    } finally {
      setLoading(false);
    }
  }, [publicId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // The organization's name goes into the browser tab title (feedback #87).
  useEffect(() => {
    setTabOrgName(organization?.name ?? null);
    return () => setTabOrgName(null);
  }, [organization?.name]);

  // Off means these pages do not exist yet; the team pages carry on.
  useEffect(() => {
    if (featuresLoaded && !features.organizations_ui) router.replace('/dashboard/projects');
  }, [featuresLoaded, features.organizations_ui, router]);

  // The address and the active organization stay in step (lib/organization-route-sync): opening an
  // address makes its organization active, picking another one in the header moves to its address.
  const confirmedRef = useRef(false);
  useEffect(() => {
    confirmedRef.current = false;
  }, [publicId]);
  useEffect(() => {
    const step = orgSyncStep({ routeId: publicId, organization, activeTeamId, confirmed: confirmedRef.current });
    if (!organization || step === 'wait') return;
    if (step === 'in-step') {
      confirmedRef.current = true;
      return;
    }
    if (step === 'adopt-route') {
      setActiveTeamId(organization.id);
      Cookies.set('basefyio_active_team', organization.id, { expires: 365, path: '/' });
      void api.teams.setActive(organization.id).catch(() => {});
      return;
    }
    const picked = teams.find((item) => item.id === activeTeamId);
    if (!picked) return;
    const current = orgPath({ id: organization.id, publicId: organization.publicId });
    const sub = pathname.startsWith(current) ? pathname.slice(current.length) : '';
    confirmedRef.current = false;
    router.replace(orgPath(picked, sub));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publicId, organization?.id, activeTeamId]);

  // The pages below load, and pay, for the active organization: they wait until it is this one.
  const inStep = !!organization && organization.id === activeTeamId;

  const base = orgPath(organization ? { id: organization.id, publicId: organization.publicId } : { id: publicId, publicId });
  const contextValue = useMemo(
    () => ({ organization, loading, refresh: () => void load() }),
    [organization, loading, load],
  );

  // Under "All organizations" these pages ask which organization first (owner, 2026-12-15).
  if (choice === 'choose') {
    return <OrganizationChooser section={/\/billing(\/|$)/.test(pathname) ? 'billing' : 'organization'} />;
  }
  if (choice === 'wait') return <OrganizationChoiceWait />;

  if (missing) {
    return (
      <div className="mx-auto max-w-lg py-16 text-center space-y-4">
        <h1 className="font-display text-title-lg tracking-normal text-foreground">{t('notFound')}</h1>
        <p className="text-sm text-muted-foreground">
          {t('notFoundHint')}
        </p>
        <Button variant="outline" onClick={() => router.push('/dashboard/projects')}>
          {t('back')}
        </Button>
      </div>
    );
  }

  return (
    <OrganizationContext.Provider value={contextValue}>
      <div className="space-y-6">
        <header className="flex items-start gap-3" data-tour="org-overview-header">
          <div className="flex h-8 w-6 items-center justify-center text-brand-text shrink-0">
            {organization ? (
              <OrganizationKindIcon kind={organization.kind} className="h-6 w-6" />
            ) : (
              <span className="h-6 w-6 rounded bg-background/40" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="break-words font-display text-title-lg tracking-normal text-foreground">
              {organization?.name ?? (loading ? t('loading') : t('fallbackName'))}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {organization && <OrganizationKindBadge kind={organization.kind} />}
              {/* The kind badge already says it for the organization made at sign-up. */}
              {organization?.isPersonal && organization.kind !== 'PERSONAL' && (
                <span className="rounded-xs border px-2 py-0.5 text-xs font-medium">{t('personal')}</span>
              )}
              {customerPlanLabel(organization?.plan, profile?.role === 'ROOT') && (
                <span className="rounded-xs border border-brand-border bg-brand-subtle px-2 py-0.5 text-xs font-medium text-brand-text">
                  {customerPlanLabel(organization?.plan, profile?.role === 'ROOT')}
                </span>
              )}
              {organization?.organizationId && (
                <span className="font-mono text-xs" title={t('addressTitle')}>
                  {organization.organizationId}
                </span>
              )}
            </div>
          </div>
        </header>

        <nav className="flex gap-1 overflow-x-auto border-b" aria-label={t('sections')} data-tour="org-overview-tabs">
          {TABS.map((tab) => {
            const href = `${base}${tab.sub}`;
            const active = tab.sub === '' ? pathname === base : pathname.startsWith(href);
            return (
              <Link
                key={tab.sub || 'overview'}
                href={href}
                className={cn(
                  '-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors',
                  active
                    ? 'border-brand font-medium text-brand-text'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {t(`tabs.${tab.label}`)}
              </Link>
            );
          })}
        </nav>

        {inStep ? (
          children
        ) : !organization && !loading ? (
          <div className="space-y-3 py-10 text-center text-sm text-muted-foreground">
            <p>{t('loadFailed')}</p>
            <Button variant="outline" onClick={() => { setLoading(true); void load(); }}>
              {t('retry')}
            </Button>
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">{t('loading')}</p>
        )}
      </div>
    </OrganizationContext.Provider>
  );
}
