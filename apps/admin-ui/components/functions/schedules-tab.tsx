'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { DataTable } from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';
import {
  MAX_SCHEDULES_PER_FUNCTION,
  SCHEDULE_STATUS_TONE,
  cronHint,
  cronProblem,
  parsePayload,
  type FunctionSchedule,
} from '@/lib/functions';

/** Cron schedules of one function. Times are UTC; a run is skipped while the previous one is still running. */
export function SchedulesTab({ projectId, slug }: { projectId: string; slug: string }) {
  const [items, setItems] = useState<FunctionSchedule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cron, setCron] = useState('');
  const [payload, setPayload] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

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

  const parsed = parsePayload(payload);
  const problem = cronProblem(cron) ?? (parsed.ok ? null : parsed.message);
  const full = (items?.length ?? 0) >= MAX_SCHEDULES_PER_FUNCTION;
  const hint = cronHint(cron);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (problem || !parsed.ok || full) return;
    setSaving(true);
    try {
      await api.functions.schedules.create(projectId, slug, {
        cron: cron.trim().replace(/\s+/g, ' '),
        ...(parsed.value !== undefined ? { payload: parsed.value } : {}),
      });
      toast.success('Schedule added');
      setCron('');
      setPayload('');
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
        A schedule calls this function with POST at the times you set, as the service role, with the header <code>x-bf-trigger: cron</code> and your payload as the body. Times are UTC. A run is skipped while the previous one is still running, and failed runs are not retried. The shortest interval is 5 minutes on the Free plan and 1 minute on paid plans.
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
        <Button type="submit" className="sm:mt-[1.625rem]" disabled={saving || full} loading={saving}>
          Add schedule
        </Button>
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
      ) : items.length === 0 ? (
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
              const h = cronHint(s.cron);
              return (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="px-3 py-2">
                    <code className="text-mono-sm">{s.cron}</code>
                    {h && <span className="ml-2 text-muted-foreground">{h}</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{s.enabled && s.nextRunAt ? formatDateTime(s.nextRunAt) : '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {s.lastRunAt ? formatDateTime(s.lastRunAt) : '—'}
                    {s.lastStatus && (
                      <Badge variant={SCHEDULE_STATUS_TONE[s.lastStatus] ?? 'neutral'} className="ml-2">{s.lastStatus}</Badge>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Switch checked={s.enabled} onCheckedChange={(v) => void toggle(s, v)} aria-label={`Enable schedule ${s.cron}`} />
                  </td>
                  <td className="px-3 py-2 text-right">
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
