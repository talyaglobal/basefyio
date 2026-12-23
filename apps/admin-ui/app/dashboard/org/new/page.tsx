'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { errorText } from '@/lib/i18n/error-text';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import type { LaunchPricing, OrganizationKind } from '@/lib/types';
import { PlanOption } from '@/components/plan-option';
import type { DisplayPlan } from '@/lib/plan-display';
import { ownsFreeOrganization } from '@/lib/owns-free-org';
import { useDashboard, orgPath } from '@/lib/dashboard-context';
import { SELECTABLE_ORGANIZATION_KINDS } from '@/components/organization-kind';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';


const STEPS = ['name', 'type', 'plan'] as const;

/**
 * /dashboard/org/new — name → type → plan. The organization is created on
 * the free plan; a paid choice opens Stripe checkout and the plan applies once
 * the payment succeeds, never before.
 */
export default function NewOrganizationPage() {
  const tKind = useTranslations('organizations.kind');
  const t = useTranslations('org.new');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const { features, featuresLoaded, setActiveTeamId, refreshTeams, teams } = useDashboard();
  // The server refuses a second free organization; this only tells the person before they try.
  const ownsFreeOrg = ownsFreeOrganization(teams);

  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<OrganizationKind>('COMPANY');
  const [plans, setPlans] = useState<DisplayPlan[] | null>(null);
  const [launch, setLaunch] = useState<LaunchPricing | null>(null);
  const [planName, setPlanName] = useState('free');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (ownsFreeOrg && planName === 'free') setPlanName('pro');
  }, [ownsFreeOrg, planName]);

  useEffect(() => {
    if (featuresLoaded && !features.organizations_ui) router.replace('/dashboard/projects');
  }, [featuresLoaded, features.organizations_ui, router]);

  useEffect(() => {
    api.billing
      .plans()
      .then((list: any[]) => {
        const visible = (list || [])
          .filter((p) => p && p.isPublic !== false)
          .map((p) => ({ ...p, name: String(p.name), displayName: String(p.displayName ?? p.name), priceMonthly: Number(p.priceMonthly ?? 0) }) as DisplayPlan)
          .sort((a, b) => a.priceMonthly - b.priceMonthly);
        setPlans(visible);
        if (!visible.some((p) => p.name === 'free') && visible[0]) setPlanName(visible[0].name);
      })
      .catch(() => setPlans([]));
    api.billing.publicLaunchPricing().then(setLaunch);
  }, []);

  const nameOk = name.trim().length >= 2 && name.trim().length <= 60;
  const chosenPlan = useMemo(() => plans?.find((p) => p.name === planName) ?? null, [plans, planName]);
  const paid = !!chosenPlan && chosenPlan.priceMonthly > 0;

  async function create() {
    if (!nameOk || submitting) return;
    setSubmitting(true);
    try {
      const origin = window.location.origin;
      const result = await api.organizations.create({
        name: name.trim(),
        kind,
        planName: paid ? planName : undefined,
        successUrl: paid ? `${origin}/dashboard/billing?success=true` : undefined,
        cancelUrl: paid ? `${origin}/dashboard/billing?canceled=true` : undefined,
      });
      const org = result.organization;
      // The new organization becomes the active one before any redirect, so
      // the billing return page shows it.
      setActiveTeamId(org.id);
      await api.teams.setActive(org.id).catch(() => {});
      refreshTeams();
      if (result.checkoutUrl) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      toast.success(t('created', { name: org.name }));
      router.push(orgPath({ id: org.id, publicId: org.publicId }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('createFailed') }));
      setSubmitting(false);
    }
  }

  return (
    // The wizard's fields keep a readable column, left-aligned on the page grid.
    <div className="max-w-3xl space-y-6">
      <PageHeader title={t('title')} description={t('description')} />

      <ol className="flex items-center gap-2 text-xs" aria-label={t('steps')} data-tour="org-new-steps">
        {STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            <span
              className={cn(
                'flex h-6 w-6 items-center justify-center rounded-full border text-xs font-semibold',
                i < step && 'border-primary bg-primary text-primary-foreground',
                i === step && 'border-primary text-primary',
                i > step && 'text-muted-foreground',
              )}
            >
              {i < step ? <Check className="h-3 w-3" /> : i + 1}
            </span>
            <span className={cn(i === step ? 'font-medium' : 'text-muted-foreground')}>{t(`step.${label}`)}</span>
            {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-border" />}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <section className="space-y-4 rounded-md border p-5">
          <div className="space-y-1.5" data-tour="org-new-name">
            <Label htmlFor="org-new-name">{t('name')}</Label>
            <Input
              id="org-new-name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && nameOk) setStep(1);
              }}
              // i18n-lint-disable-next-line -- a sample company name
              placeholder="Acme"
              maxLength={60}
            />
            <p className="text-xs text-muted-foreground">{t('nameHint')}</p>
          </div>
          <div className="flex justify-end">
            <Button onClick={() => setStep(1)} disabled={!nameOk} data-tour="org-new-next">
              {t('next')}{' '}
              <ArrowRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
        </section>
      )}

      {step === 1 && (
        <section className="space-y-4 rounded-md border p-5">
          <div>
            <h2 className="font-semibold">{t('kindTitle')}</h2>
            <p className="text-xs text-muted-foreground">{t('kindHint')}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label={t('kindGroup')}>
            {SELECTABLE_ORGANIZATION_KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                role="radio"
                aria-checked={kind === k.value}
                onClick={() => setKind(k.value)}
                className={cn(
                  'flex items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-accent/50',
                  kind === k.value && 'border-primary bg-selected ring-1 ring-primary',
                )}
              >
                <k.icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                <span>
                  <span className="block text-sm font-medium">{tKind(`${k.value}.label`)}</span>
                  <span className="block text-xs text-muted-foreground">{tKind(`${k.value}.description`)}</span>
                </span>
              </button>
            ))}
          </div>
          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => setStep(0)}>
              <ArrowLeft className="mr-1 h-4 w-4" /> {t('back')}
            </Button>
            <Button onClick={() => setStep(2)}>
              {t('next')}{' '}
              <ArrowRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="space-y-4 rounded-md border p-5">
          <div>
            <h2 className="font-semibold">{t('planTitle')}</h2>
            <p className="text-xs text-muted-foreground">
              {ownsFreeOrg
                ? t('planHintOwnsFree')
                : t('planHint')}
            </p>
          </div>
          {plans === null ? (
            <div className="h-28 rounded-lg bg-muted/30" />
          ) : plans.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noPlans')}</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label={t('planGroup')}>
              {plans.map((p) => (
                <PlanOption key={p.name} plan={p} launch={launch} selected={planName === p.name} onSelect={() => setPlanName(p.name)} disabledNote={ownsFreeOrg && p.priceMonthly <= 0 ? t('freeTaken') : undefined} />
              ))}
            </div>
          )}
          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => setStep(1)} disabled={submitting}>
              <ArrowLeft className="mr-1 h-4 w-4" /> {t('back')}
            </Button>
            <Button onClick={create} disabled={submitting || !nameOk || (ownsFreeOrg && !paid)}>
              {submitting ? t('creating') : paid ? t('createPaid') : t('create')}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
