'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { formatPercent, uiLocale } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';
import type { CapacityOverview, SimulationInput, SimulationResult } from '@/lib/capacity-types';
import { Button } from '@/components/ui/button';
import { formatNumber } from '@/components/console/format';
import { Panel } from '@/components/console/ui';
import { promptDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import { CapacityMeter, useFmtUnit, utilizationTone } from './meters';

/** The presets the server is known to send; a new one shows its key. */
const PRESETS = ['today', 'everyone_awake', 'customers_100', 'customers_500', 'customers_1000', 'customers_5000'] as const;

interface Field {
  key: 'projects' | 'awakeShare' | 'rpsPerProject' | 'dbConnectionsPerProject' | 'dbGbPerProject' | 'storageGbPerProject' | 'sseClientsPerProject' | 'apiReplicas';
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
}

const FIELDS: Field[] = [
  { key: 'projects', min: 1, max: 20000, step: 1 },
  { key: 'awakeShare', min: 0, max: 1, step: 0.01, format: (v) => formatPercent(v * 100, 0) },
  { key: 'rpsPerProject', min: 0, max: 50, step: 0.01 },
  { key: 'dbConnectionsPerProject', min: 0, max: 50, step: 0.1 },
  { key: 'dbGbPerProject', min: 0, max: 100, step: 0.05 },
  { key: 'storageGbPerProject', min: 0, max: 500, step: 0.1 },
  { key: 'sseClientsPerProject', min: 0, max: 100, step: 0.1 },
  { key: 'apiReplicas', min: 1, max: 16, step: 1 },
];

export function SimulationPanel({ overview, scenarios, onScenariosChange }: { overview: CapacityOverview; scenarios: Record<string, SimulationInput>; onScenariosChange: () => void }) {
  const fmtUnit = useFmtUnit();
  const t = useTranslations('consoleCapacity.simulation');
  const tErrors = useTranslations('errors');
  const [input, setInput] = useState<SimulationInput>(overview.presets.today);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const serverTexts = useServerTexts(Boolean(result?.textCodes));
  const [pending, setPending] = useState(false);
  const [pgCeiling, setPgCeiling] = useState<number | ''>('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const payload = useMemo<SimulationInput>(
    () => ({ ...input, ceilings: pgCeiling !== '' && pgCeiling > 0 ? { pg_connections: Number(pgCeiling) } : undefined }),
    [input, pgCeiling],
  );

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    setPending(true);
    timer.current = setTimeout(async () => {
      try {
        setResult(await api.capacity.simulate(payload));
      } catch (err: any) {
        toast.error(errorText(err, tErrors, { fallback: t('failed') }));
      } finally {
        setPending(false);
      }
    }, 300);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [payload, t, tErrors]);

  function set<K extends keyof SimulationInput>(key: K, value: SimulationInput[K]) {
    setInput((prev) => ({ ...prev, [key]: value }));
  }

  async function save() {
    const name = await promptDialog({ title: t('dialog.title'), description: t('dialog.description'), confirmText: t('dialog.confirm') } as any);
    if (!name) return;
    try {
      await api.capacity.saveScenario(name.trim().slice(0, 40), payload);
      toast.success(t('saved'));
      onScenariosChange();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('saveFailed') }));
    }
  }

  return (
    <Panel
      title={t('title')}
      description={t('description')}
      actions={
        <Button size="sm" variant="outline" onClick={save}>
          {t('save')}
        </Button>
      }
    >
      <div className="mb-3 flex flex-wrap gap-1.5">
        {Object.entries(overview.presets).map(([key, preset]) => (
          <button
            key={key}
            type="button"
            onClick={() => setInput(preset)}
            className="rounded-full border px-2.5 py-1 text-xs hover:bg-accent"
          >
            {(PRESETS as readonly string[]).includes(key) ? t(`presets.${key as (typeof PRESETS)[number]}`) : key}
          </button>
        ))}
        {Object.entries(scenarios).map(([name, preset]) => (
          <button
            key={`s-${name}`}
            type="button"
            onClick={() => setInput(preset)}
            className="rounded-full border border-primary/40 px-2.5 py-1 text-xs hover:bg-accent"
            title={t('savedScenario')}
          >
            {name}
          </button>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          {FIELDS.map((f) => {
            const value = Number(input[f.key] ?? 0);
            const label = t(`fields.${f.key}`);
            return (
              <label key={f.key} className="block text-xs">
                <span className="flex items-center justify-between text-muted-foreground">
                  <span>{label}</span>
                  <span className="tabular-nums text-foreground">{f.format ? f.format(value) : formatNumber(value)}</span>
                </span>
                <span className="mt-1 flex items-center gap-2">
                  <input
                    type="range"
                    min={f.min}
                    max={f.max}
                    step={f.step}
                    value={value}
                    onChange={(e) => set(f.key, Number(e.target.value) as never)}
                    className="w-full accent-[hsl(var(--primary))]"
                    aria-label={label}
                  />
                  <input
                    type="number"
                    min={f.min}
                    max={f.max}
                    step={f.step}
                    value={value}
                    onChange={(e) => set(f.key, Number(e.target.value) as never)}
                    className="h-7 w-24 rounded-md border bg-background px-2 text-right text-xs tabular-nums"
                    aria-label={t('numberField', { label })}
                  />
                </span>
              </label>
            );
          })}
          <label className="block text-xs">
            <span className="text-muted-foreground">{t('pgOverride')}</span>
            <input
              type="number"
              min={0}
              step={10}
              value={pgCeiling}
              onChange={(e) => setPgCeiling(e.target.value === '' ? '' : Number(e.target.value))}
              className="mt-1 h-7 w-32 rounded-md border bg-background px-2 text-right text-xs tabular-nums"
            />
          </label>
        </div>

        <div className={cn('space-y-3 transition-opacity', pending && 'opacity-60')}>
          {result ? (
            <>
              <div
                className={cn(
                  'rounded-lg border p-3 text-sm',
                  result.fits ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-red-500/40 bg-red-500/10',
                )}
              >
                <div className="font-medium">{result.fits ? t('fits') : t('over')}</div>
                <p className="mt-1 text-xs text-muted-foreground">{result.nextStep}</p>
              </div>
              <ul className="space-y-2.5">
                {result.resources.map((r) => {
                  const tone = utilizationTone(r.utilization, r.target);
                  const first = r.key === result.firstSaturated;
                  const label = serverTexts.line(r.label, result.textCodes);
                  return (
                    <li key={r.key} className={cn('rounded-md px-2 py-1.5', first && 'bg-muted/50 ring-1 ring-border')}>
                      <div className="flex items-center justify-between text-xs">
                        <span className={cn('font-medium', first && 'text-foreground')}>
                          {label}
                          {first && <span className="ml-1.5 rounded bg-foreground/10 px-1 text-[10px] uppercase">{t('first')}</span>}
                        </span>
                        <span className="tabular-nums text-muted-foreground">
                          {fmtUnit(r.usage, r.unit)} / {fmtUnit(r.ceiling, r.unit)} · {formatPercent(r.utilization * 100, 0)}
                          {r.saturatesAt !== null && <> · {t('fullAt', { projects: r.saturatesAt, count: r.saturatesAt.toLocaleString(uiLocale()) })}</>}
                        </span>
                      </div>
                      <CapacityMeter utilization={r.utilization} target={r.target} className="mt-1" label={`${label} ${formatPercent(r.utilization * 100, 0)}`} />
                      <span className="sr-only">{tone}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <div className="h-40 animate-pulse rounded-lg bg-muted/30" />
          )}
        </div>
      </div>
    </Panel>
  );
}
