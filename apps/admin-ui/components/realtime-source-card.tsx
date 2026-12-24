'use client';

import { useCallback, useEffect, useState } from 'react';
import { Database } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { formatDateTime } from '@/lib/format';
import { api } from '@/lib/api';
import type { RealtimeDatabaseStatus } from '@/lib/realtime-types';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { known } from '@/lib/i18n/known-text';

/**
 * Where this project's change events come from. Hidden unless the server reports the capability as
 * available for the project (every gate open); until then the project keeps using the API source.
 */
export function RealtimeSourceCard({ projectId }: { projectId: string }) {
  const [db, setDb] = useState<RealtimeDatabaseStatus | null>(null);
  const [tables, setTables] = useState<string[]>([]);
  const [bound, setBound] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const t = useTranslations('realtime.source');
  const tErrors = useTranslations('errors');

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
      toast.success(source === 'database_log' ? t('nowLog') : t('nowApi'));
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('changeFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const togglePrevious = async (entity: string, enabled: boolean) => {
    if (
      enabled &&
      !(await confirmDialog({
        title: t('previousTitle', { name: entity }),
        description: t('previousDescription'),
        confirmText: t('turnOn'),
      }))
    )
      return;
    setBusy(true);
    try {
      await api.projects.setRealtimePreviousValues(projectId, { entity, enabled });
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('previousFailed') }));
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
          {t('title')}
        </h2>
      </div>
      <p className="text-sm text-muted-foreground">
        {t.rich('intro', { code: (chunks) => <code>{chunks}</code> })}
      </p>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          {t.rich(db.stream ? 'currentStream' : 'current', {
            source: db.source,
            state: db.stream?.state ?? '',
            strong: (chunks) => <strong>{chunks}</strong>,
          })}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => switchTo(onLog ? 'api' : 'database_log')}
        >
          {onLog ? t('useApi') : t('useLog')}
        </Button>
      </div>
      {db.lastGap && (
        <p className="text-xs text-muted-foreground">
          {t('lastGap', { time: formatDateTime(db.lastGap.at), reason: known(t, 'gapReason', db.lastGap.reason, db.lastGap.reason) })}
        </p>
      )}
      {db.limits && (
        <p className="text-xs text-muted-foreground">
          {t('rate', {
            events: String(db.limits.eventsPerSecond),
            burst: String(db.limits.burst),
            changes: String(db.limits.changesPerTransactionPerTable),
          })}
        </p>
      )}
      {names.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t('previous')}</h3>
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
                  {t('keepOld')}
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
