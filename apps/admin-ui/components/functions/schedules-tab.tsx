'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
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

/** Cron schedules of one function, read in the schedule's time zone; a run is skipped while the previous one is still running. */
export function SchedulesTab({ projectId, slug }: { projectId: string; slug: string }) {
  const [items, setItems] = useState<FunctionSchedule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      setError(e?.message || 'Could not load schedules.');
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
  const zoneProblem = isKnownTimeZone(zone) ? null : 'Pick a time zone from the list, for example UTC or Europe/Berlin.';
  const problem = cronProblem(cron) ?? zoneProblem ?? (parsed.ok ? null : parsed.message);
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
      toast.success('Schedule added');
      setCron('');
      setPayload('');
      setTimezone('UTC');
      setMaxRetries(0);
      setTouched(false);
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not add the schedule.');
    } finally {
      setSaving(false);
    }
  }

  async function toggle(s: FunctionSchedule, enabled: boolean) {
    try {
      const next = await api.functions.schedules.update(projectId, slug, s.id, { enabled });
      setItems((prev) => prev?.map((x) => (x.id === s.id ? next : x)) ?? prev);
    } catch (err: any) {
      toast.error(err?.message || 'Could not update the schedule.');
    }
  }

  async function runNow(s: FunctionSchedule) {
    setRunning(s.id);
    try {
      await api.functions.schedules.run(projectId, slug, s.id);
      toast.success('Run started');
      // The run happens in the background; look again once it has had time to finish.
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => void load(), 3000);
    } catch (err: any) {
      if (err?.status === 409 || err?.code === 'SCHEDULE_RUNNING') toast.error('The previous run is still going.');
      else toast.error(err?.message || 'Could not start the run.');
    } finally {
      setRunning(null);
    }
  }

  async function remove(s: FunctionSchedule) {
    const ok = await confirmDialog({
      title: 'Delete this schedule?',
      description: `"${s.cron}" will stop running. Past runs stay in Invocations.`,
      confirmText: 'Delete schedule',
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.functions.schedules.remove(projectId, slug, s.id);
      toast.success('Schedule deleted');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not delete the schedule.');
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        A schedule calls this function with POST at the times you set, as the service role, with the header <code>x-bf-trigger: cron</code> and your payload as the body. Cron fields are read in the schedule's time zone. A run is skipped while the previous one is still running. A failed run can be retried automatically. The shortest interval is 5 minutes on the Free plan and 1 minute on paid plans.
      </p>
      {error && (
        <Alert variant="danger" title="Could not load schedules." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
          {error}
        </Alert>
      )}
      <form onSubmit={add} className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-start" autoComplete="off">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-cron">Cron expression</Label>
          <Input
            id="schedule-cron"
            value={cron}
            onChange={(e) => setCron(e.target.value)}
            placeholder="*/5 * * * *"
            spellCheck={false}
            aria-invalid={touched && !!cronProblem(cron)}
            aria-describedby="schedule-help"
          />
          {hint && <p className="text-sm text-muted-foreground">Runs {hint}.</p>}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-payload">Payload (optional JSON)</Label>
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
          Add schedule
        </Button>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-timezone">Time zone</Label>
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
          <Label htmlFor="schedule-retries">Retries on failure</Label>
          <Select value={String(maxRetries)} onValueChange={(v) => setMaxRetries(Number(v))}>
            <SelectTrigger id="schedule-retries" aria-describedby="schedule-retries-help">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: MAX_SCHEDULE_RETRIES + 1 }, (_, n) => (
                <SelectItem key={n} value={String(n)}>
                  {n === 0 ? 'No retries' : n === 1 ? '1 retry' : `${n} retries`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id="schedule-retries-help" className="text-sm text-muted-foreground">
            A failed run (error, timeout or crash) is tried again after 1, 2 and 4 minutes; a pending retry is dropped when the next regular run starts.
          </p>
        </div>
        <p id="schedule-help" className={touched && problem ? 'text-sm text-danger-text sm:col-span-3' : 'text-sm text-muted-foreground sm:col-span-3'} role={touched && problem ? 'alert' : undefined}>
          {full
            ? `A function can have at most ${MAX_SCHEDULES_PER_FUNCTION} schedules.`
            : touched && problem
              ? problem
              : 'Five fields: minute hour day-of-month month day-of-week.'}
        </p>
      </form>
      {items === null ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 && error ? null : items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No schedules yet.</p>
      ) : (
        <DataTable caption="Schedules of this function">
          <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Schedule</th>
              <th scope="col" className="px-3 py-2 font-medium">Next run</th>
              <th scope="col" className="px-3 py-2 font-medium">Last run</th>
              <th scope="col" className="px-3 py-2 font-medium">Enabled</th>
              <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => {
              const h = cronHint(s.cron, s.timezone || 'UTC');
              const retry = retryNote(s, formatDateTime);
              return (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="px-3 py-2">
                    <code className="text-mono-sm">{s.cron}</code>
                    <span className="ml-2 text-muted-foreground">{s.timezone || 'UTC'}</span>
                    {h && <div className="text-muted-foreground">{h}</div>}
                    {s.maxRetries > 0 && (
                      <div className="text-caption text-muted-foreground">
                        {s.maxRetries === 1 ? '1 retry' : `${s.maxRetries} retries`} on failure
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{s.enabled && s.nextRunAt ? formatDateTime(s.nextRunAt) : '—'}</td>
                  <td className="px-3 py-2">
                    <div className="whitespace-nowrap">
                      {s.lastRunAt ? formatDateTime(s.lastRunAt) : '—'}
                      {s.lastStatus && (
                        <Badge variant={SCHEDULE_STATUS_TONE[s.lastStatus] ?? 'neutral'} className="ml-2">{s.lastStatus}</Badge>
                      )}
                    </div>
                    {s.lastError && (
                      <div className="max-w-xs text-caption text-danger-text" title={s.lastError}>
                        {shortenText(s.lastError, 80)}
                      </div>
                    )}
                    {retry && <div className="text-caption text-muted-foreground">{retry}</div>}
                  </td>
                  <td className="px-3 py-2">
                    <Switch checked={s.enabled} onCheckedChange={(v) => void toggle(s, v)} aria-label={`Enable schedule ${s.cron}`} />
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <Button
                      size="sm"
                      variant="outline"
                      className="mr-1"
                      onClick={() => void runNow(s)}
                      disabled={running === s.id}
                      loading={running === s.id}
                      aria-label={`Run schedule ${s.cron} now`}
                    >
                      <Play aria-hidden /> Run now
                    </Button>
                    <Button size="icon-sm" variant="ghost" onClick={() => void remove(s)} aria-label={`Delete schedule ${s.cron}`}>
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
