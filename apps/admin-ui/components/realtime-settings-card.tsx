'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';

interface RealtimeSettingsCardProps {
  projectId: string;
}

interface EntityRow {
  kind: 'table' | 'collection';
  entity: string;
  enabled: boolean;
}

/**
 * Per-entity realtime opt-in (Supabase publication model): only enabled
 * tables/collections broadcast INSERT/UPDATE/DELETE events to SDK clients.
 */
export function RealtimeSettingsCard({ projectId }: RealtimeSettingsCardProps) {
  const [rows, setRows] = useState<EntityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const t = useTranslations('realtime.settings');
  const tErrors = useTranslations('errors');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [tables, collections, bindings] = await Promise.all([
        api.projects.tables(projectId).catch(() => []),
        api.projects.listCollections(projectId).catch(() => []),
        api.projects.listRealtimeBindings(projectId).catch(() => []),
      ]);
      const enabled = new Set(bindings.map((b) => `${b.kind}:${b.entity}`));
      const next: EntityRow[] = [
        ...tables
          .filter((table: { name: string; schema?: string }) => !table.schema || table.schema === 'public')
          .map((table: { name: string }) => ({
            kind: 'table' as const,
            entity: table.name,
            enabled: enabled.has(`table:${table.name}`),
          })),
        ...collections.map((c: { name: string }) => ({
          kind: 'collection' as const,
          entity: c.name,
          enabled: enabled.has(`collection:${c.name}`),
        })),
      ];
      setRows(next);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(row: EntityRow) {
    const key = `${row.kind}:${row.entity}`;
    setTogglingKey(key);
    try {
      await api.projects.setRealtimeBinding(projectId, {
        kind: row.kind,
        entity: row.entity,
        enabled: !row.enabled,
      });
      setRows((prev) =>
        prev.map((r) =>
          r.kind === row.kind && r.entity === row.entity ? { ...r, enabled: !r.enabled } : r,
        ),
      );
      toast.success(t('toggled', { enabled: row.enabled ? 'off' : 'on', name: row.entity }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('updateFailed') }));
    } finally {
      setTogglingKey(null);
    }
  }

  return (
    <section className="space-y-3 rounded-md border bg-card p-6">
      <p className="text-sm text-muted-foreground" data-tour="project-realtime-what-is-sent">
        {t.rich('intro', { code: (chunks) => <code className="rounded bg-muted px-1 py-0.5 text-xs">{chunks}</code> })}
      </p>

      {loading ? (
        <div className="flex h-16 items-center justify-center">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-tour="project-realtime-list">
          {t('empty')}
        </p>
      ) : (
        <div className="flex items-center justify-end gap-2 pb-1" data-tour="project-realtime-bulk">
          <span className="mr-auto text-xs text-muted-foreground" data-testid="realtime-count">
            {t('count', { enabled: String(rows.filter((r) => r.enabled).length), total: String(rows.length) })}
          </span>
          <button
            type="button"
            className="text-xs font-medium text-link hover:underline disabled:opacity-50"
            disabled={togglingKey === '__all__' || rows.every((r) => r.enabled)}
            onClick={async () => {
              const off = rows.filter((r) => !r.enabled);
              // Events carry full row data and any holder of a project key can read them (#33).
              if (!(await confirmDialog({
                title: t('allOnTitle'),
                description: t('allOnDescription', { count: off.length, shown: String(off.length) }),
                confirmText: t('allOnConfirm'),
              }))) return;
              setTogglingKey('__all__');
              try {
                for (const row of rows.filter((r) => !r.enabled)) {
                  await api.projects.setRealtimeBinding(projectId, { kind: row.kind, entity: row.entity, enabled: true });
                }
                setRows((prev) => prev.map((r) => ({ ...r, enabled: true })));
                toast.success(t('allOnDone'));
              } catch (err: any) {
                toast.error(errorText(err, tErrors, { fallback: t('allOnFailed') }));
                void load();
              } finally {
                setTogglingKey(null);
              }
            }}
          >
            {t('selectAll')}
          </button>
          <span className="text-xs text-muted-foreground">·</span>
          <button
            type="button"
            className="text-xs font-medium text-muted-foreground hover:underline disabled:opacity-50"
            disabled={togglingKey === '__all__' || rows.every((r) => !r.enabled)}
            onClick={async () => {
              const on = rows.filter((r) => r.enabled);
              if (!(await confirmDialog({
                title: t('allOffTitle'),
                description: t('allOffDescription', { count: on.length, shown: String(on.length) }),
                confirmText: t('allOffConfirm'),
                destructive: true,
              }))) return;
              setTogglingKey('__all__');
              try {
                for (const row of rows.filter((r) => r.enabled)) {
                  await api.projects.setRealtimeBinding(projectId, { kind: row.kind, entity: row.entity, enabled: false });
                }
                setRows((prev) => prev.map((r) => ({ ...r, enabled: false })));
                toast.success(t('allOffDone'));
              } catch (err: any) {
                toast.error(errorText(err, tErrors, { fallback: t('allOffFailed') }));
                void load();
              } finally {
                setTogglingKey(null);
              }
            }}
          >
            {t('clearAll')}
          </button>
        </div>
      )}
      {!loading && rows.length > 0 && (
        <div className="divide-y rounded-md border">
          {rows.map((row, rowIndex) => {
            const key = `${row.kind}:${row.entity}`;
            return (
              <div
                key={key}
                className="flex items-center justify-between px-4 py-2.5"
                data-tour={rowIndex === 0 ? 'project-realtime-list' : undefined}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-sm">{row.entity}</span>
                  <span className="shrink-0 rounded-xs bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {t(`kind.${row.kind}`)}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={row.enabled}
                  disabled={togglingKey === key}
                  onClick={() => toggle(row)}
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
                    row.enabled ? 'bg-primary' : 'bg-muted-foreground/30'
                  }`}
                  title={row.enabled ? t('disable') : t('enable')}
                >
                  <span
                    className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-background transition-transform ${
                      row.enabled ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
