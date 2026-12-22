'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { LaunchPricing } from '@/lib/types';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import {
  draftFromSettings,
  serverErrorsToForm,
  validateLaunchPricingDraft,
  type LaunchPricingDraft,
  type LaunchPricingErrors,
} from '@/lib/launch-pricing';

const PRICE_INPUTS = [
  { key: 'proRegularUsd', label: 'Pro regular price (USD/month)' },
  { key: 'enterpriseLaunchFromUsd', label: 'Enterprise launch price from (USD/month)' },
  { key: 'enterpriseRegularFromUsd', label: 'Enterprise regular price from (USD/month)' },
] as const;

/** Root console, Plans tab: the launch pricing window the website pricing page reads. ROOT only. */
export function LaunchPricingCard() {
  const [current, setCurrent] = useState<LaunchPricing | null>(null);
  const [draft, setDraft] = useState<LaunchPricingDraft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<LaunchPricingErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.console
      .launchPricing()
      .then((lp) => {
        if (cancelled) return;
        setCurrent(lp);
        setDraft(draftFromSettings(lp));
      })
      .catch((err: Error) => !cancelled && setLoadError(err.message || 'Could not load the launch pricing.'));
    return () => {
      cancelled = true;
    };
  }, []);

  const edit = (patch: Partial<LaunchPricingDraft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setSaved(false);
    setSaveError(null);
  };

  const save = async () => {
    if (!draft) return;
    const { value, errors: found } = validateLaunchPricingDraft(draft);
    setErrors(found);
    setSaved(false);
    setSaveError(null);
    if (!value) return;
    setSaving(true);
    try {
      const lp = await api.console.setLaunchPricing(value);
      setCurrent(lp);
      setDraft(draftFromSettings(lp));
      setSaved(true);
    } catch (err: any) {
      setErrors(serverErrorsToForm(err?.details));
      setSaveError(err?.message || 'Could not save the launch pricing.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4" aria-labelledby="launch-pricing-title">
      <div>
        <h2 id="launch-pricing-title" className="text-base font-semibold">Launch pricing</h2>
        <p className="text-sm text-muted-foreground">
          While the end date is in the future, the website pricing page shows the launch prices with the regular price
          next to them. After it, the cards show the regular prices. The Pro plan price itself (what Stripe charges) is
          edited on the plan, not here.
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          The Enterprise and Pro plan prices charged are set in the Plans tab; when the launch ends, update them there
          to the regular prices.
        </p>
      </div>

      {loadError && <Alert variant="danger" title="Could not load.">{loadError}</Alert>}
      {!draft && !loadError && <Skeleton className="h-24 w-full" />}

      {draft && current && (
        <>
          <p className="text-sm text-muted-foreground">
            Now: {current.active ? 'launch prices are shown' : 'regular prices are shown'}
            {current.endsAt ? ` (end ${current.endsAt.replace('T', ' ').slice(0, 19)} UTC).` : ' (no end date).'}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="launch-pricing-ends-at">End date (UTC)</Label>
              <Input
                id="launch-pricing-ends-at"
                type="datetime-local"
                step={1}
                value={draft.endsAtUtc}
                disabled={draft.noEndDate || saving}
                aria-invalid={!!errors.endsAt}
                aria-describedby={errors.endsAt ? 'launch-pricing-ends-at-error' : undefined}
                onChange={(e) => edit({ endsAtUtc: e.target.value })}
                className="w-[240px]"
              />
              <div className="flex items-center gap-2 text-sm">
                <Switch
                  id="launch-pricing-no-end"
                  checked={draft.noEndDate}
                  disabled={saving}
                  onCheckedChange={(v) => edit({ noEndDate: v })}
                />
                <Label htmlFor="launch-pricing-no-end">No end date</Label>
              </div>
              {errors.endsAt && (
                <p id="launch-pricing-ends-at-error" className="text-xs text-destructive">{errors.endsAt}</p>
              )}
            </div>
            {PRICE_INPUTS.map(({ key, label }) => (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={`launch-pricing-${key}`}>{label}</Label>
                <Input
                  id={`launch-pricing-${key}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  value={draft[key]}
                  disabled={saving}
                  aria-invalid={!!errors[key]}
                  aria-describedby={errors[key] ? `launch-pricing-${key}-error` : undefined}
                  onChange={(e) => edit({ [key]: e.target.value } as Partial<LaunchPricingDraft>)}
                  className="w-[160px]"
                />
                {errors[key] && (
                  <p id={`launch-pricing-${key}-error`} className="text-xs text-destructive">{errors[key]}</p>
                )}
              </div>
            ))}
          </div>
          {saveError && <Alert variant="danger" title="Not saved.">{saveError}</Alert>}
          {saved && <Alert variant="success" title="Saved.">The website shows the change within about two minutes.</Alert>}
          <div className="flex justify-end">
            <Button onClick={save} disabled={saving}>
              {saving ? 'Saving...' : 'Save launch pricing'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
