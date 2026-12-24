'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import type { LaunchPricing } from '@/lib/types';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { formatInstant, formatNumber } from '@/lib/format';
import {
  draftFromSettings,
  LAUNCH_PRICING_MAX_USD,
  serverErrorsToForm,
  utcInputToIso,
  validateLaunchPricingDraft,
  type LaunchPricingDraft,
  type LaunchPricingErrors,
} from '@/lib/launch-pricing';
import { errorText } from '@/lib/i18n/error-text';

/** The price fields; each has its label under `consolePricing.price`. */
const PRICE_INPUTS = ['proRegularUsd', 'enterpriseLaunchFromUsd', 'enterpriseRegularFromUsd'] as const;

/** Root console, Plans tab: the launch pricing window the website pricing page reads. ROOT only. */
export function LaunchPricingCard() {
  const text = useTranslations('consolePricing');
  const tErrors = useTranslations('errors');
  const errorsRef = useRef(tErrors);
  errorsRef.current = tErrors;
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
      .catch((err: Error) => !cancelled && setLoadError(errorText(err, errorsRef.current, { fallback: '' })));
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
    // The form logic words its findings in English; the same findings are said here in the reader's language.
    if (found.endsAt) found.endsAt = utcInputToIso(draft.endsAtUtc) ? text('endInFuture') : text('endMissing');
    for (const key of PRICE_INPUTS) if (found[key]) found[key] = text('priceRange', { max: formatNumber(LAUNCH_PRICING_MAX_USD) });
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
      setSaveError(errorText(err, tErrors, { fallback: text('saveFailed') }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4" aria-labelledby="launch-pricing-title">
      <div>
        <h2 id="launch-pricing-title" className="text-base font-semibold">{text('title')}</h2>
        <p className="text-sm text-muted-foreground">
          {text('description')}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {text('chargedPrices')}
        </p>
      </div>

      {loadError !== null && <Alert variant="danger" title={text('loadFailedTitle')}>{loadError || text('loadFailed')}</Alert>}
      {!draft && loadError === null && <Skeleton className="h-24 w-full" />}

      {draft && current && (
        <>
          <p className="text-sm text-muted-foreground">
            {current.endsAt
              ? text('nowWithEnd', { state: current.active ? 'launch' : 'regular', end: formatInstant(current.endsAt, 'UTC') })
              : text('nowWithoutEnd', { state: current.active ? 'launch' : 'regular' })}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="launch-pricing-ends-at">{text('endDate')}</Label>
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
                <Label htmlFor="launch-pricing-no-end">{text('noEndDate')}</Label>
              </div>
              {errors.endsAt && (
                <p id="launch-pricing-ends-at-error" className="text-xs text-destructive">{errors.endsAt}</p>
              )}
            </div>
            {PRICE_INPUTS.map((key) => (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={`launch-pricing-${key}`}>{text(`price.${key}`)}</Label>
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
          {saveError && <Alert variant="danger" title={text('notSavedTitle')}>{saveError}</Alert>}
          {saved && <Alert variant="success" title={text('savedTitle')}>{text('saved')}</Alert>}
          <div className="flex justify-end">
            <Button onClick={save} disabled={saving}>
              {saving ? text('saving') : text('save')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
