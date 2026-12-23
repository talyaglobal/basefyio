'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { RotateCcw, Trash2 } from 'lucide-react';
import { functionTriggersApi, type FunctionEventItem, type FunctionTrigger } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { DataTable } from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';

type Source = FunctionTrigger['source'];
const SOURCE_LABEL: Record<Source, string> = { database: 'Table rows', storage: 'Storage objects', auth: 'Auth users' };
const EVENT_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  delivered: 'success',
  pending: 'info',
  running: 'info',
  dead: 'danger',
};

function target(t: FunctionTrigger): string {
  if (t.source === 'database') return `${t.schema ?? 'public'}.${t.table ?? ''}`;
  if (t.source === 'storage') return t.bucket ? `bucket ${t.bucket}` : 'every bucket';
  return 'all users';
}

function stateBadge(t: FunctionTrigger) {
  if (!t.enabled) return <Badge variant="neutral">Off</Badge>;
  if (t.circuit?.open) return <Badge variant="warning">Paused after failures</Badge>;
  if (t.state === 'error') return <Badge variant="danger">Error</Badge>;
  if (t.state === 'paused') return <Badge variant="warning">Paused</Badge>;
  return <Badge variant="success">Active</Badge>;
}

/**
 * Event triggers of one function (rows, storage objects, auth users) and the latest deliveries, with "run again" for
 * dead events. Hidden behind the server switch: while it is off the routes answer 404 and the tab says so.
 */
export function TriggersTab({ projectId, slug }: { projectId: string; slug: string }) {
  const [triggers, setTriggers] = useState<FunctionTrigger[] | null>(null);
  const [events, setEvents] = useState<FunctionEventItem[] | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<Source>('database');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deadOnly, setDeadOnly] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [t, e] = await Promise.all([
        functionTriggersApi.list(projectId, slug),
        functionTriggersApi.events(projectId, slug, deadOnly ? 'dead' : undefined),
      ]);
      setTriggers(t);
      setEvents(e);
    } catch (err: any) {
      if (err?.status === 404) setOff(true);
      else setError(err?.message || 'Could not load triggers.');
      setTriggers((prev) => prev ?? []);
      setEvents((prev) => prev ?? []);
    }
  }, [projectId, slug, deadOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  if (off) {
    return (
      <Alert variant="info" title="Event triggers are not available yet.">
        Event triggers are not switched on for this server.
      </Alert>
    );
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const value = name.trim();
    if (source === 'database' && !value) return toast.error('Enter a table name, for example orders or sales.orders.');
    setSaving(true);
    try {
      const body: { source: Source; table?: string; schema?: string; bucket?: string } = { source };
      if (source === 'database') {
        const [a, b] = value.split('.', 2);
        if (b) Object.assign(body, { schema: a, table: b });
        else body.table = a;
      } else if (source === 'storage' && value) body.bucket = value;
      await functionTriggersApi.create(projectId, slug, body);
      toast.success('Trigger added');
      setName('');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not add the trigger.');
    } finally {
      setSaving(false);
    }
  }

  async function toggle(t: FunctionTrigger, enabled: boolean) {
    try {
      const next = await functionTriggersApi.update(projectId, slug, t.id, { enabled });
      setTriggers((prev) => prev?.map((x) => (x.id === t.id ? { ...x, ...next } : x)) ?? prev);
    } catch (err: any) {
      toast.error(err?.message || 'Could not update the trigger.');
    }
  }

  async function remove(t: FunctionTrigger) {
    const ok = await confirmDialog({
      title: 'Delete this trigger?',
      description: `${SOURCE_LABEL[t.source]} on ${target(t)} will stop calling this function. Waiting events are dropped; delivered ones stay listed.`,
      confirmText: 'Delete trigger',
      destructive: true,
    });
    if (!ok) return;
    try {
      await functionTriggersApi.remove(projectId, slug, t.id);
      toast.success('Trigger deleted');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not delete the trigger.');
    }
  }

  async function retry(id?: string) {
    try {
      const r = id ? await functionTriggersApi.retry(projectId, slug, id) : await functionTriggersApi.retryDead(projectId, slug);
      toast.success(r.retried ? `${r.retried} event${r.retried === 1 ? '' : 's'} queued again` : 'Nothing to run again');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not run the event again.');
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        A trigger calls this function with POST, as the service role, when rows change in a table (the table needs a primary key), when a storage object is created or deleted, or when a user is created, signs in or is deleted. Each event is delivered at least once and retried with backoff on 5xx answers; check <code>x-bf-event-id</code> to drop a repeat and <code>x-bf-event-signature</code> to trust the body.
      </p>
      {error && (
        <Alert variant="danger" title="Could not load triggers." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
          {error}
        </Alert>
      )}
      <form onSubmit={add} className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[12rem_1fr_auto] sm:items-end" autoComplete="off">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="trigger-source">Source</Label>
          <Select value={source} onValueChange={(v) => setSource(v as Source)}>
            <SelectTrigger id="trigger-source">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="database">{SOURCE_LABEL.database}</SelectItem>
              <SelectItem value="storage">{SOURCE_LABEL.storage}</SelectItem>
              <SelectItem value="auth">{SOURCE_LABEL.auth}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="trigger-target">{source === 'database' ? 'Table' : source === 'storage' ? 'Bucket (optional)' : 'Target'}</Label>
          <Input
            id="trigger-target"
            value={source === 'auth' ? '' : name}
            onChange={(e) => setName(e.target.value)}
            placeholder={source === 'database' ? 'orders or sales.orders' : source === 'storage' ? 'every bucket' : 'all users'}
            disabled={source === 'auth'}
            spellCheck={false}
          />
        </div>
        <Button type="submit" disabled={saving} loading={saving}>
          Add trigger
        </Button>
      </form>
      {triggers === null ? (
        <Skeleton className="h-24 w-full" />
      ) : triggers.length === 0 && error ? null : triggers.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No triggers yet.</p>
      ) : (
        <DataTable caption="Triggers of this function">
          <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Source</th>
              <th scope="col" className="px-3 py-2 font-medium">Events</th>
              <th scope="col" className="px-3 py-2 font-medium">State</th>
              <th scope="col" className="px-3 py-2 font-medium">Last event</th>
              <th scope="col" className="px-3 py-2 font-medium">Enabled</th>
              <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {triggers.map((t) => (
              <tr key={t.id} className="border-b last:border-0">
                <th scope="row" className="px-3 py-2 font-normal">
                  {SOURCE_LABEL[t.source]} <code className="ml-1 text-mono-sm">{target(t)}</code>
                </th>
                <td className="px-3 py-2">{t.events.join(', ')}</td>
                <td className="px-3 py-2">
                  {stateBadge(t)}
                  {t.state === 'error' && t.stateReason && <p className="mt-1 text-sm text-danger-text">{t.stateReason}</p>}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{t.lastEventAt ? formatDateTime(t.lastEventAt) : '—'}</td>
                <td className="px-3 py-2">
                  <Switch checked={t.enabled} onCheckedChange={(v) => void toggle(t, v)} aria-label={`Enable trigger on ${target(t)}`} />
                </td>
                <td className="px-3 py-2 text-right">
                  <Button size="icon-sm" variant="ghost" onClick={() => void remove(t)} aria-label={`Delete trigger on ${target(t)}`}>
                    <Trash2 aria-hidden />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-medium">Recent events</h3>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={deadOnly} onCheckedChange={setDeadOnly} aria-label="Show dead events only" />
            Dead only
          </label>
          <Button size="sm" variant="outline" onClick={() => void retry()}>
            Run dead events again
          </Button>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            Refresh
          </Button>
        </div>
      </div>
      {events === null ? (
        <Skeleton className="h-24 w-full" />
      ) : events.length === 0 && error ? null : events.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{deadOnly ? 'No dead events.' : 'No events yet.'}</p>
      ) : (
        <DataTable caption="Recent events of this function">
          <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Created</th>
              <th scope="col" className="px-3 py-2 font-medium">Type</th>
              <th scope="col" className="px-3 py-2 font-medium">Status</th>
              <th scope="col" className="px-3 py-2 font-medium">Attempts</th>
              <th scope="col" className="px-3 py-2 font-medium">Last answer</th>
              <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id} className="border-b last:border-0">
                <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(e.createdAt)}</td>
                <td className="px-3 py-2"><code className="text-mono-sm">{e.type}</code></td>
                <td className="px-3 py-2"><Badge variant={EVENT_TONE[e.status] ?? 'neutral'}>{e.status}</Badge></td>
                <td className="px-3 py-2">{e.attempts}/{e.maxAttempts}</td>
                <td className="px-3 py-2" title={e.lastError ?? undefined}>{e.lastHttpStatus ?? (e.lastError ? 'error' : '—')}</td>
                <td className="px-3 py-2 text-right">
                  {(e.status === 'dead' || e.status === 'delivered') && (
                    <Button size="icon-sm" variant="ghost" onClick={() => void retry(e.id)} aria-label={`Run event ${e.id} again`}>
                      <RotateCcw aria-hidden />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </div>
  );
}
