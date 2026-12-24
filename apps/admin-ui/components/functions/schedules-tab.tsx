'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Play, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { DataTable } from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';
import {
  MAX_SCHEDULES_PER_FUNCTION,
  MAX_SCHEDULE_RETRIES,
  SCHEDULE_STATUS_TONE,
  cronHint,
  cronProblem,
  isKnownTimeZone,
  parsePayload,
  retryNote,
  shortenText,
  timeZoneOptions,
  type FunctionSchedule,
} from '@/lib/functions';
import { errorText } from '@/lib/i18n/error-text';
import { known } from '@/lib/i18n/known-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

/** Cron schedules of one function, read in the schedule's time zone; a run is skipped while the previous one is still running. */
export function SchedulesTab({ projectId, slug }: { projectId: string; slug: string }) {
  const t = useTranslations('functions.schedules');
  const serverTexts = useServerTexts();
  const tf = useTranslations('functions');
  const tErrors = useTranslations('errors');
  const [items, setItems] = useState<FunctionSchedule[] | null>(null);
  const [error, setError] = useState<{ failure: unknown } | null>(null);
  const [cron, setCron] = useState('');
  const [payload, setPayload] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [maxRetries, setMaxRetries] = useState(0);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zones = useMemo(() => timeZoneOptions(), []);

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(await api.functions.schedules.list(projectId, slug));
    } catch (e: any) {
      setError({ failure: e });
      setItems((prev) => prev ?? []);
    }
  }, [projectId, slug]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => () => {
    if (reloadTimer.current) clearTimeout(reloadTimer.current);
  }, []);

  const parsed = parsePayload(payload);
  const zone = timezone.trim();
  const zoneProblem = isKnownTimeZone(zone) ? null : t('zoneProblem');
  const problem = cronProblem(cron, t) ?? zoneProblem ?? (parsed.ok ? null : t('payloadInvalid'));
  const full = (items?.length ?? 0) >= MAX_SCHEDULES_PER_FUNCTION;
  const hint = cronHint(cron, zone || 'UTC');

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (problem || !parsed.ok || full) return;
    setSaving(true);
    try {
      await api.functions.schedules.create(projectId, slug, {
        cron: cron.trim().replace(/\s+/g, ' '),
        timezone: zone,
        maxRetries,
        ...(parsed.value !== undefined ? { payload: parsed.value } : {}),
      });
      toast.success(t('added'));
      setCron('');
      setPayload('');
      setTimezone('UTC');
      setMaxRetries(0);
      setTouched(false);
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('addFailed') }));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(s: FunctionSchedule, enabled: boolean) {
    try {
      const next = await api.functions.schedules.update(projectId, slug, s.id, { enabled });
      setItems((prev) => prev?.map((x) => (x.id === s.id ? next : x)) ?? prev);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('updateFailed') }));
    }
  }

  async function runNow(s: FunctionSchedule) {
    setRunning(s.id);
    try {
      await api.functions.schedules.run(projectId, slug, s.id);
      toast.success(t('runStarted'));
      // The run happens in the background; look again once it has had time to finish.
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => void load(), 3000);
    } catch (err: any) {
      if (err?.status === 409 || err?.code === 'SCHEDULE_RUNNING') toast.error(t('stillRunning'));
      else toast.error(errorText(err, tErrors, { fallback: t('runFailed') }));
    } finally {
      setRunning(null);
    }
  }

  async function remove(s: FunctionSchedule) {
    const ok = await confirmDialog({
      title: t('deleteTitle'),
      description: t('deleteText', { cron: s.cron }),
      confirmText: t('deleteConfirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.functions.schedules.remove(projectId, slug, s.id);
      toast.success(t('deleted'));
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('deleteFailed') }));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        {t.rich('intro', { code: (c) => <code>{c}</code> })}
      </p>
      {error !== null && (
        <Alert variant="danger" title={t('loadFailed')} action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>}>
          {errorText(error.failure, tErrors, { fallback: t('loadFailed') })}
        </Alert>
      )}
      <form onSubmit={add} className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-start" autoComplete="off">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-cron">{t('cronLabel')}</Label>
          <Input
            id="schedule-cron"
            value={cron}
            onChange={(e) => setCron(e.target.value)}
            placeholder="*/5 * * * *"
            spellCheck={false}
            aria-invalid={touched && !!cronProblem(cron, t)}
            aria-describedby="schedule-help"
          />
          {hint && <p className="text-sm text-muted-foreground">{t('runs', { ...hint })}</p>}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-payload">{t('payloadLabel')}</Label>
          <Textarea
            id="schedule-payload"
            value={payload}
            onChange={(e) => setPayload(e.target.value)}
            placeholder='{"task": "cleanup"}'
            rows={2}
            spellCheck={false}
            aria-invalid={touched && !parsed.ok}
            aria-describedby="schedule-help"
          />
        </div>
        <Button type="submit" className="sm:mt-[1.625rem] sm:row-span-2" disabled={saving || full} loading={saving}>
          {t('add')}
        </Button>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-timezone">{t('timezone')}</Label>
          <Input
            id="schedule-timezone"
            list="schedule-timezones"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            placeholder="UTC"
            spellCheck={false}
            aria-invalid={touched && !!zoneProblem}
            aria-describedby="schedule-help"
          />
          <datalist id="schedule-timezones">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-retries">{t('retriesLabel')}</Label>
          <Select value={String(maxRetries)} onValueChange={(v) => setMaxRetries(Number(v))}>
            <SelectTrigger id="schedule-retries" aria-describedby="schedule-retries-help">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: MAX_SCHEDULE_RETRIES + 1 }, (_, n) => (
                <SelectItem key={n} value={String(n)}>
                  {t('retries', { count: n })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id="schedule-retries-help" className="text-sm text-muted-foreground">
            {t('retriesHelp')}
          </p>
        </div>
        <p id="schedule-help" className={touched && problem ? 'text-sm text-danger-text sm:col-span-3' : 'text-sm text-muted-foreground sm:col-span-3'} role={touched && problem ? 'alert' : undefined}>
          {full
            ? t('full', { max: String(MAX_SCHEDULES_PER_FUNCTION) })
            : touched && problem
              ? problem
              : t('fiveFields')}
        </p>
      </form>
      {items === null ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 && error !== null ? null : items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t('none')}</p>
      ) : (
        <DataTable caption={t('caption')}>
          <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.schedule')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.nextRun')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.lastRun')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.enabled')}</th>
              <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">{t('column.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => {
              const h = cronHint(s.cron, s.timezone || 'UTC');
              const retry = retryNote(s, formatDateTime, t);
              const lastError = s.lastError && serverTexts.text(s.lastError, s.lastErrorCode);
              return (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="min-w-44 px-3 py-2">
                    <code className="text-mono-sm">{s.cron}</code>
                    <span className="ml-2 text-muted-foreground">{s.timezone || 'UTC'}</span>
                    {h && <div className="text-muted-foreground">{t('hint', { ...h })}</div>}
                    {s.maxRetries > 0 && (
                      <div className="text-caption text-muted-foreground">
                        {t('retriesOnFailure', { count: s.maxRetries })}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{s.enabled && s.nextRunAt ? formatDateTime(s.nextRunAt) : '—'}</td>
                  <td className="px-3 py-2">
                    <div className="whitespace-nowrap">
                      {s.lastRunAt ? formatDateTime(s.lastRunAt) : '—'}
                      {s.lastStatus && (
                        <Badge variant={SCHEDULE_STATUS_TONE[s.lastStatus] ?? 'neutral'} className="ml-2">{known(tf, 'status', s.lastStatus, s.lastStatus)}</Badge>
                      )}
                    </div>
                    {lastError && (
                      <div className="max-w-xs text-caption text-danger-text" title={lastError}>
                        {shortenText(lastError, 80)}
                      </div>
                    )}
                    {retry && <div className="text-caption text-muted-foreground">{retry}</div>}
                  </td>
                  <td className="px-3 py-2">
                    <Switch checked={s.enabled} onCheckedChange={(v) => void toggle(s, v)} aria-label={t('enableLabel', { cron: s.cron })} />
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <Button
                      size="sm"
                      variant="outline"
                      className="mr-1"
                      onClick={() => void runNow(s)}
                      disabled={running === s.id}
                      loading={running === s.id}
                      aria-label={t('runLabel', { cron: s.cron })}
                    >
                      <Play aria-hidden /> {t('runNow')}
                    </Button>
                    <Button size="icon-sm" variant="ghost" onClick={() => void remove(s)} aria-label={t('deleteLabel', { cron: s.cron })}>
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      )}
    </div>
  );
}
