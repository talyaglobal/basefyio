'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Check, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api';
import type { RootAlert, RootAlertCounts, RootAlertList, RootAlertStatus } from '@/lib/types';
import { Button } from './ui/button';
import { Skeleton } from './ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { ROOT_ALERTS_CHANGED_EVENT, alertText, notifyRootAlertsChanged } from '@/lib/root-alerts';
import { toast } from 'sonner';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { RootAlertDetailsDialog, alertSeverityClass as severityClass } from './root-alert-details-dialog';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

export function RootAlertsPanel({
  showRead = true,
  title,
}: {
  showRead?: boolean;
  /** Without one: “Root Alerts”, or “Root Alerts (Unread)” when only unread ones are listed. */
  title?: string;
}) {
  const t = useTranslations('consoleAlerts.panel');
  const serverTexts = useServerTexts();
  const tAlerts = useTranslations('consoleAlerts');
  const tErrors = useTranslations('errors');
  // Read by `load`: as dependencies they would load the alerts again after a change of language.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const [loading, setLoading] = useState(true);
  const [alerts, setAlerts] = useState<RootAlert[]>([]);
  const [counts, setCounts] = useState<RootAlertCounts | null>(null);
  // The home page (showRead=false) lists open, unread alerts only; the full panel has Open | Done | All.
  const [status, setStatus] = useState<RootAlertStatus>('open');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedAlert, setSelectedAlert] = useState<RootAlert | null>(null);

  /** `quiet` reloads in place (after an action or a change elsewhere) without the skeleton or an error toast. */
  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const res = (await api.observability.listRootAlertsByStatus(status, 50)) as RootAlertList | RootAlert[];
        // An API from before "done" existed answers with a plain array of open alerts.
        if (Array.isArray(res)) {
          setAlerts(res);
          setCounts(null);
        } else {
          setAlerts(res.items);
          setCounts(res.counts);
        }
      } catch (err: any) {
        if (!quiet) toast.error(errorText(err, text.current.tErrors, { fallback: text.current.t('loadFailed') }));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [status],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const refresh = () => void load(true);
    window.addEventListener(ROOT_ALERTS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(ROOT_ALERTS_CHANGED_EVENT, refresh);
  }, [load]);

  async function act(alert: RootAlert, action: 'read' | 'done' | 'reopen') {
    setBusyId(alert.id);
    try {
      if (action === 'read') await api.observability.markRootAlertRead(alert.id);
      else if (action === 'done') await api.observability.resolveRootAlert(alert.id);
      else await api.observability.reopenRootAlert(alert.id);
      // Every view (this panel, the shell badge) reloads from the API.
      notifyRootAlertsChanged();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tAlerts(`failed.${action}`) }));
    } finally {
      setBusyId(null);
    }
  }

  async function resolveAllRead() {
    setBulkBusy(true);
    try {
      const { count } = await api.observability.resolveReadRootAlerts();
      toast.success(t('bulkDone', { count }));
      notifyRootAlertsChanged();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('bulkFailed') }));
    } finally {
      setBulkBusy(false);
    }
  }

  function openDetails(alert: RootAlert) {
    setSelectedAlert(alert);
    setDetailsOpen(true);
  }

  const visibleAlerts = showRead ? alerts : alerts.filter((a) => !a.isRead && !a.isResolved);
  // Read alerts still open: what "Mark read ones done" would close (resolving marks read, so unread ones are all open).
  const readOpen = counts ? counts.open - counts.unread : 0;

  if (!showRead && !loading && visibleAlerts.length === 0) {
    return null;
  }

  return (
    // min-h holds the panel's place while it loads (a skeleton, not a spinner), so the page
    // below does not jump when the alerts arrive; the list scrolls instead of growing without end.
    <section className="min-h-[120px] space-y-3 rounded-md border bg-card p-4" aria-busy={loading || undefined}>
      <div className="flex items-center justify-between gap-2 max-md:flex-wrap">
        <h2 className="flex items-center gap-2 text-title-sm">
          <AlertTriangle className="h-4 w-4 shrink-0 text-warning-text" />
          {title ?? (showRead ? t('title') : t('titleUnread'))}
        </h2>
        <div className="flex items-center gap-2">
          {showRead && counts && status !== 'resolved' && (
            <Button
              variant="outline"
              size="sm"
              disabled={bulkBusy || readOpen <= 0}
              onClick={() => void resolveAllRead()}
              title={t('markAllReadDoneHint')}
            >
              {t('markAllReadDone')}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t('refresh')}
          </Button>
        </div>
      </div>

      {showRead && (
        <Tabs variant="secondary" value={status} onValueChange={(v) => setStatus(v as RootAlertStatus)}>
          <TabsList aria-label={t('statusLabel')}>
            <TabsTrigger value="open">{t('status.open')}{counts ? ` (${counts.open})` : ''}</TabsTrigger>
            <TabsTrigger value="resolved">{t('status.resolved')}{counts ? ` (${counts.resolved})` : ''}</TabsTrigger>
            <TabsTrigger value="all">{t('status.all')}</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      {loading ? (
        <div className="space-y-2" role="status">
          <span className="sr-only">{t('loading')}</span>
          {[0, 1].map((i) => (
            <div key={i} className="flex h-[60px] items-center gap-3 rounded-lg border p-3">
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-3 w-2/5" />
                <Skeleton className="h-3 w-3/5" />
              </div>
              <Skeleton className="h-control-sm w-20 rounded-md" />
            </div>
          ))}
        </div>
      ) : visibleAlerts.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {t(`none.${status}`)}
        </p>
      ) : (
        <div className="max-h-[20rem] space-y-2 overflow-y-auto">
          {visibleAlerts.map((a) => (
            <div
              key={a.id}
              className={`rounded-lg border p-3 ${a.isResolved ? 'bg-muted/30 opacity-70' : a.isRead ? 'opacity-70' : ''}`}
            >
              <div className="flex items-start justify-between gap-3 max-md:flex-col">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{alertText(a, serverTexts).title}</p>
                  <p className="text-xs text-muted-foreground">{alertText(a, serverTexts).message}</p>
                  {(a.relatedActorDisplay || a.relatedTargetDisplay) && (
                    <div className="mt-2 space-y-0.5 rounded-md bg-muted/40 px-2 py-1.5 text-xs text-foreground/90">
                      {a.relatedActorDisplay && (
                        <p>
                          <span className="text-muted-foreground">{t('actor')}</span> {a.relatedActorDisplay}
                        </p>
                      )}
                      {a.relatedTargetDisplay && (
                        <p>
                          <span className="text-muted-foreground">{t('target')}</span> {a.relatedTargetDisplay}
                        </p>
                      )}
                    </div>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatDateTime(a.createdAt)}
                  </p>
                  {a.isResolved && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      <Check className="mr-1 inline h-3 w-3" aria-hidden />
                      {a.resolvedByDisplay ? t('resolvedBy', { name: a.resolvedByDisplay }) : t('resolved')}
                      {a.resolvedAt ? ` · ${formatDateTime(a.resolvedAt)}` : ''}
                      {a.resolutionNote ? ` · ${a.resolutionNote}` : ''}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2 max-md:flex-wrap">
                  <span className={`rounded-xs px-2 py-0.5 text-xs ${severityClass(a.severity)}`}>
                    {a.severity}
                  </span>
                  <Button size="sm" variant="outline" onClick={() => openDetails(a)}>
                    {t('details')}
                  </Button>
                  {!a.isRead && !a.isResolved && (
                    <Button size="sm" variant="outline" disabled={busyId === a.id} onClick={() => void act(a, 'read')}>
                      {tAlerts('markRead')}
                    </Button>
                  )}
                  {a.isResolved ? (
                    <Button size="sm" variant="outline" disabled={busyId === a.id} onClick={() => void act(a, 'reopen')}>
                      <RotateCcw className="mr-1" aria-hidden />
                      {tAlerts('reopen')}
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busyId === a.id} onClick={() => void act(a, 'done')}>
                      <Check className="mr-1" aria-hidden />
                      {t('done')}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <RootAlertDetailsDialog
        alert={selectedAlert}
        open={detailsOpen}
        onOpenChange={(open) => {
          setDetailsOpen(open);
          if (!open) setSelectedAlert(null);
        }}
      />
    </section>
  );
}

