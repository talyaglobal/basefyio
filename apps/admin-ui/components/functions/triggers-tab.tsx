'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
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
import { errorText } from '@/lib/i18n/error-text';
import { known } from '@/lib/i18n/known-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

type Source = FunctionTrigger['source'];
const EVENT_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  delivered: 'success',
  pending: 'info',
  running: 'info',
  dead: 'danger',
};

/** What a trigger watches, as the arguments of the messages that name it. */
function targetOf(trigger: FunctionTrigger): { kind: 'table' | 'bucket' | 'buckets' | 'users'; name: string } {
  if (trigger.source === 'database') return { kind: 'table', name: `${trigger.schema ?? 'public'}.${trigger.table ?? ''}` };
  if (trigger.source === 'storage') return trigger.bucket ? { kind: 'bucket', name: trigger.bucket } : { kind: 'buckets', name: '' };
  return { kind: 'users', name: '' };
}

/**
 * Event triggers of one function (rows, storage objects, auth users) and the latest deliveries, with "run again" for
 * dead events. Hidden behind the server switch: while it is off the routes answer 404 and the tab says so.
 */
export function TriggersTab({ projectId, slug }: { projectId: string; slug: string }) {
  const t = useTranslations('functions.triggers');
  const serverTexts = useServerTexts();
  const tErrors = useTranslations('errors');
  const [triggers, setTriggers] = useState<FunctionTrigger[] | null>(null);
  const [events, setEvents] = useState<FunctionEventItem[] | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<{ failure: unknown } | null>(null);
  const [source, setSource] = useState<Source>('database');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deadOnly, setDeadOnly] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, e] = await Promise.all([
        functionTriggersApi.list(projectId, slug),
        functionTriggersApi.events(projectId, slug, deadOnly ? 'dead' : undefined),
      ]);
      setTriggers(list);
      setEvents(e);
    } catch (err: any) {
      if (err?.status === 404) setOff(true);
      else setError({ failure: err });
      setTriggers((prev) => prev ?? []);
      setEvents((prev) => prev ?? []);
    }
  }, [projectId, slug, deadOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  if (off) {
    return (
      <Alert variant="info" title={t('unavailableTitle')}>
        {t('unavailableText')}
      </Alert>
    );
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const value = name.trim();
    if (source === 'database' && !value) return toast.error(t('needsTable'));
    setSaving(true);
    try {
      const body: { source: Source; table?: string; schema?: string; bucket?: string } = { source };
      if (source === 'database') {
        const [a, b] = value.split('.', 2);
        if (b) Object.assign(body, { schema: a, table: b });
        else body.table = a;
      } else if (source === 'storage' && value) body.bucket = value;
      await functionTriggersApi.create(projectId, slug, body);
      toast.success(t('added'));
      setName('');
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('addFailed') }));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(trigger: FunctionTrigger, enabled: boolean) {
    try {
      const next = await functionTriggersApi.update(projectId, slug, trigger.id, { enabled });
      setTriggers((prev) => prev?.map((x) => (x.id === trigger.id ? { ...x, ...next } : x)) ?? prev);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('updateFailed') }));
    }
  }

  async function remove(trigger: FunctionTrigger) {
    const ok = await confirmDialog({
      title: t('deleteTitle'),
      description: t('deleteText', targetOf(trigger)),
      confirmText: t('deleteConfirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await functionTriggersApi.remove(projectId, slug, trigger.id);
      toast.success(t('deleted'));
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('deleteFailed') }));
    }
  }

  async function retry(id?: string) {
    try {
      const r = id ? await functionTriggersApi.retry(projectId, slug, id) : await functionTriggersApi.retryDead(projectId, slug);
      toast.success(r.retried ? t('queued', { count: r.retried }) : t('nothingToRun'));
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('runFailed') }));
    }
  }

  function targetText(trigger: FunctionTrigger): string {
    const { kind, name: of } = targetOf(trigger);
    if (kind === 'table') return of;
    if (kind === 'bucket') return t('target.bucket', { name: of });
    return t(kind === 'buckets' ? 'target.everyBucket' : 'target.allUsers');
  }

  function stateBadge(trigger: FunctionTrigger) {
    if (!trigger.enabled) return <Badge variant="neutral">{t('state.off')}</Badge>;
    if (trigger.circuit?.open) return <Badge variant="warning">{t('state.circuit')}</Badge>;
    if (trigger.state === 'error') return <Badge variant="danger">{t('state.error')}</Badge>;
    if (trigger.state === 'paused') return <Badge variant="warning">{t('state.paused')}</Badge>;
    return <Badge variant="success">{t('state.active')}</Badge>;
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
      <form onSubmit={add} className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[minmax(12rem,auto)_1fr_auto] sm:items-end" autoComplete="off">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="trigger-source">{t('sourceLabel')}</Label>
          <Select value={source} onValueChange={(v) => setSource(v as Source)}>
            <SelectTrigger id="trigger-source">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="database">{t('source.database')}</SelectItem>
              <SelectItem value="storage">{t('source.storage')}</SelectItem>
              <SelectItem value="auth">{t('source.auth')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="trigger-target">{source === 'database' ? t('table') : source === 'storage' ? t('bucketOptional') : t('targetLabel')}</Label>
          <Input
            id="trigger-target"
            value={source === 'auth' ? '' : name}
            onChange={(e) => setName(e.target.value)}
            placeholder={source === 'database' ? t('tablePlaceholder') : source === 'storage' ? t('target.everyBucket') : t('target.allUsers')}
            disabled={source === 'auth'}
            spellCheck={false}
          />
        </div>
        <Button type="submit" disabled={saving} loading={saving}>
          {t('add')}
        </Button>
      </form>
      {triggers === null ? (
        <Skeleton className="h-24 w-full" />
      ) : triggers.length === 0 && error !== null ? null : triggers.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t('none')}</p>
      ) : (
        <DataTable caption={t('caption')}>
          <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.source')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.events')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.state')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.lastEvent')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.enabled')}</th>
              <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">{t('column.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {triggers.map((trigger) => (
              <tr key={trigger.id} className="border-b last:border-0">
                <th scope="row" className="px-3 py-2 font-normal">
                  {t(`source.${trigger.source}`)} <code className="ml-1 text-mono-sm">{targetText(trigger)}</code>
                </th>
                <td className="px-3 py-2">{trigger.events.join(', ')}</td>
                <td className="px-3 py-2">
                  {stateBadge(trigger)}
                  {trigger.state === 'error' && trigger.stateReason && <p className="mt-1 text-sm text-danger-text">{trigger.stateReason}</p>}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{trigger.lastEventAt ? formatDateTime(trigger.lastEventAt) : '—'}</td>
                <td className="px-3 py-2">
                  <Switch checked={trigger.enabled} onCheckedChange={(v) => void toggle(trigger, v)} aria-label={t('enableLabel', targetOf(trigger))} />
                </td>
                <td className="px-3 py-2 text-right">
                  <Button size="icon-sm" variant="ghost" onClick={() => void remove(trigger)} aria-label={t('deleteLabel', targetOf(trigger))}>
                    <Trash2 aria-hidden />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{t('recent')}</h3>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={deadOnly} onCheckedChange={setDeadOnly} aria-label={t('deadLabel')} />
            {t('deadOnly')}
          </label>
          <Button size="sm" variant="outline" onClick={() => void retry()}>
            {t('runDead')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            {t('refresh')}
          </Button>
        </div>
      </div>
      {events === null ? (
        <Skeleton className="h-24 w-full" />
      ) : events.length === 0 && error !== null ? null : events.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{deadOnly ? t('noDead') : t('noEvents')}</p>
      ) : (
        <DataTable caption={t('eventsCaption')}>
          <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.created')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.type')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.status')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.attempts')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('column.lastAnswer')}</th>
              <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">{t('column.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id} className="border-b last:border-0">
                <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(e.createdAt)}</td>
                <td className="px-3 py-2"><code className="text-mono-sm">{e.type}</code></td>
                <td className="px-3 py-2"><Badge variant={EVENT_TONE[e.status] ?? 'neutral'}>{known(t, 'eventStatus', e.status, e.status)}</Badge></td>
                <td className="px-3 py-2">{e.attempts}/{e.maxAttempts}</td>
                <td className="px-3 py-2" title={e.lastError ? serverTexts.text(e.lastError, e.lastErrorCode) : undefined}>{e.lastHttpStatus ?? (e.lastError ? t('answerError') : '—')}</td>
                <td className="px-3 py-2 text-right">
                  {(e.status === 'dead' || e.status === 'delivered') && (
                    <Button size="icon-sm" variant="ghost" onClick={() => void retry(e.id)} aria-label={t('runEvent', { id: String(e.id) })}>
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
