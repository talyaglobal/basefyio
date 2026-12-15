'use client';

import { useCallback, useEffect, useState } from 'react';
import { Database } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { RealtimeDatabaseStatus } from '@/lib/realtime-types';
import { confirmDialog } from '@/components/ui/confirm-dialog';

/**
 * Where this project's change events come from. Hidden unless the server reports the capability as
 * available for the project (every gate open); until then the project keeps using the API source.
 */
export function RealtimeSourceCard({ projectId }: { projectId: string }) {
  const [db, setDb] = useState<RealtimeDatabaseStatus | null>(null);
  const [tables, setTables] = useState<string[]>([]);
  const [bound, setBound] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const status = await api.projects.realtimeStatus(projectId);
      const d = status.database ?? null;
      setDb(d);
      if (d?.available) {
        const [pv, bindings] = await Promise.all([
          api.projects.realtimePreviousValues(projectId),
          api.projects.listRealtimeBindings(projectId),
        ]);
        setTables(pv.tables);
        setBound(bindings.filter((b) => b.kind === 'table').map((b) => b.entity));
      }
    } catch {
      setDb(null);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!db?.available) return null;

  const switchTo = async (source: 'api' | 'database_log') => {
    setBusy(true);
    try {
      await api.projects.setRealtimeSource(projectId, source);
      toast.success(source === 'database_log' ? 'Events now come from the database log' : 'Events now come from the API');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not change the source');
    } finally {
      setBusy(false);
    }
  };

  const togglePrevious = async (entity: string, enabled: boolean) => {
    if (
      enabled &&
      !(await confirmDialog({
        title: `Keep previous values for ${entity}?`,
        description:
          'UPDATE and DELETE events will carry the whole old row. This sets REPLICA IDENTITY FULL on the table, so Postgres writes the full old row to its log for every update and delete: more log volume, disk and I/O. A DELETE on a table with row level security still reaches only subscribers who could read the row.',
        confirmText: 'Turn on',
      }))
    )
      return;
    setBusy(true);
    try {
      await api.projects.setRealtimePreviousValues(projectId, { entity, enabled });
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not change previous values');
    } finally {
      setBusy(false);
    }
  };

  const onLog = db.requested === 'database_log';
  const names = bound.map((e) => ({ entity: e, on: tables.includes(`public.${e}`) }));

  return (
    <section className="space-y-4 rounded-md border bg-card p-6" aria-labelledby="realtime-source-title">
      <div className="flex items-center gap-2">
        <Database className="h-5 w-5 text-primary" />
        <h2 id="realtime-source-title" className="text-lg font-semibold">
          Event source
        </h2>
      </div>
      <p className="text-sm text-muted-foreground">
        With the database log, changes made by any SQL client are delivered too, not only writes through the API.
        Delivery is best effort: if the stream restarts or falls behind, subscribers receive a <code>stream_gap</code>{' '}
        warning and should reload what they show. After a reconnect an event can arrive more than once, so handle
        events idempotently.
      </p>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          Current source: <strong>{db.source === 'database_log' ? 'database log' : 'API'}</strong>
          {db.stream ? ` (stream ${db.stream.state})` : ''}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => switchTo(onLog ? 'api' : 'database_log')}
          className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent disabled:opacity-50"
        >
          {onLog ? 'Use the API' : 'Use the database log'}
        </button>
      </div>
      {db.lastGap && (
        <p className="text-xs text-muted-foreground">
          Last announced gap: {new Date(db.lastGap.at).toLocaleString()} ({db.lastGap.reason})
        </p>
      )}
      {db.limits && (
        <p className="text-xs text-muted-foreground">
          Up to {db.limits.eventsPerSecond} events per second per project (burst {db.limits.burst}), and{' '}
          {db.limits.changesPerTransactionPerTable} changes per table in one transaction.
        </p>
      )}
      {names.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Previous values</h3>
          <ul className="divide-y rounded-md border text-sm">
            {names.map((n) => (
              <li key={n.entity} className="flex items-center justify-between px-3 py-2">
                <span>{n.entity}</span>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={n.on}
                    disabled={busy}
                    onChange={(e) => togglePrevious(n.entity, e.target.checked)}
                  />
                  Keep old row
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
