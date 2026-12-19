'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api';
import type { AuditLogEntry, RootAlert, RootAlertCounts, RootAlertList, RootAlertStatus } from '@/lib/types';
import { Button } from './ui/button';
import { Skeleton } from './ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { ROOT_ALERTS_CHANGED_EVENT, notifyRootAlertsChanged } from '@/lib/root-alerts';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { formatDateTime, humanizeCode, humanizeMessage } from '@/lib/format';

function severityClass(severity: string) {
  const v = severity.toUpperCase();
  if (v === 'CRITICAL') return 'bg-danger-subtle text-danger-text';
  if (v === 'HIGH') return 'bg-warning-subtle text-warning-text';
  if (v === 'MEDIUM') return 'bg-warning-subtle text-warning-text';
  return 'bg-muted text-muted-foreground';
}

export function RootAlertsPanel({
  showRead = true,
  title = 'ROOT Alerts',
}: {
  showRead?: boolean;
  title?: string;
}) {
  const [loading, setLoading] = useState(true);
  const [alerts, setAlerts] = useState<RootAlert[]>([]);
  const [counts, setCounts] = useState<RootAlertCounts | null>(null);
  // The home page (showRead=false) lists open, unread alerts only; the full panel has Open | Done | All.
  const [status, setStatus] = useState<RootAlertStatus>('open');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedAlert, setSelectedAlert] = useState<RootAlert | null>(null);
  const [selectedAudit, setSelectedAudit] = useState<AuditLogEntry | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);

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
        if (!quiet) toast.error(err.message || 'Failed to load root alerts');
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
      const what = action === 'read' ? 'mark the alert as read' : action === 'done' ? 'mark the alert as done' : 'reopen the alert';
      toast.error(err.message || `Failed to ${what}`);
    } finally {
      setBusyId(null);
    }
  }

  async function resolveAllRead() {
    setBulkBusy(true);
    try {
      const { count } = await api.observability.resolveReadRootAlerts();
      toast.success(count === 1 ? '1 alert marked as done' : `${count} alerts marked as done`);
      notifyRootAlertsChanged();
    } catch (err: any) {
      toast.error(err.message || 'Failed to mark read alerts as done');
    } finally {
      setBulkBusy(false);
    }
  }

  async function openDetails(alert: RootAlert) {
    setSelectedAlert(alert);
    setSelectedAudit(null);
    setDetailsOpen(true);

    if (!alert.relatedAuditLogId) return;

    setDetailsLoading(true);
    try {
      const row = await api.observability.getAuditLog(alert.relatedAuditLogId);
      setSelectedAudit(row);
    } catch (err: any) {
      if (err?.status === 404) {
        setSelectedAudit(null);
      } else {
        toast.error(err.message || 'Failed to load alert details');
      }
    } finally {
      setDetailsLoading(false);
    }
  }

  function renderJson(value: unknown) {
    if (value === null || value === undefined) {
      return '(none — legacy row or field not stored)';
    }
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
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
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-title-sm">
          <AlertTriangle className="h-4 w-4 text-warning-text" />
          {title}
        </h2>
        <div className="flex items-center gap-2">
          {showRead && counts && status !== 'resolved' && (
            <Button
              variant="outline"
              size="sm"
              disabled={bulkBusy || readOpen <= 0}
              onClick={() => void resolveAllRead()}
              title="Mark every alert that was read and is still open as done"
            >
              Mark read ones done
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Refresh
          </Button>
        </div>
      </div>

      {showRead && (
        <Tabs variant="secondary" value={status} onValueChange={(v) => setStatus(v as RootAlertStatus)}>
          <TabsList aria-label="Alert status">
            <TabsTrigger value="open">Open{counts ? ` (${counts.open})` : ''}</TabsTrigger>
            <TabsTrigger value="resolved">Done{counts ? ` (${counts.resolved})` : ''}</TabsTrigger>
            <TabsTrigger value="all">All</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      {loading ? (
        <div className="space-y-2" role="status">
          <span className="sr-only">Loading alerts…</span>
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
          {status === 'open' ? 'No open alerts.' : status === 'resolved' ? 'No alerts marked as done yet.' : 'No alerts.'}
        </p>
      ) : (
        <div className="max-h-[20rem] space-y-2 overflow-y-auto">
          {visibleAlerts.map((a) => (
            <div
              key={a.id}
              className={`rounded-lg border p-3 ${a.isResolved ? 'bg-muted/30 opacity-70' : a.isRead ? 'opacity-70' : ''}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{a.title}</p>
                  <p className="text-xs text-muted-foreground">{humanizeMessage(a.message)}</p>
                  {(a.relatedActorDisplay || a.relatedTargetDisplay) && (
                    <div className="mt-2 space-y-0.5 rounded-md bg-muted/40 px-2 py-1.5 text-xs text-foreground/90">
                      {a.relatedActorDisplay && (
                        <p>
                          <span className="text-muted-foreground">Actor:</span> {a.relatedActorDisplay}
                        </p>
                      )}
                      {a.relatedTargetDisplay && (
                        <p>
                          <span className="text-muted-foreground">Target:</span> {a.relatedTargetDisplay}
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
                      Done{a.resolvedByDisplay ? ` by ${a.resolvedByDisplay}` : ''}
                      {a.resolvedAt ? ` · ${formatDateTime(a.resolvedAt)}` : ''}
                      {a.resolutionNote ? ` · ${a.resolutionNote}` : ''}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`rounded-xs px-2 py-0.5 text-xs ${severityClass(a.severity)}`}>
                    {a.severity}
                  </span>
                  <Button size="sm" variant="outline" onClick={() => void openDetails(a)}>
                    Details
                  </Button>
                  {!a.isRead && !a.isResolved && (
                    <Button size="sm" variant="outline" disabled={busyId === a.id} onClick={() => void act(a, 'read')}>
                      Mark read
                    </Button>
                  )}
                  {a.isResolved ? (
                    <Button size="sm" variant="outline" disabled={busyId === a.id} onClick={() => void act(a, 'reopen')}>
                      <RotateCcw className="mr-1" aria-hidden />
                      Reopen
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busyId === a.id} onClick={() => void act(a, 'done')}>
                      <Check className="mr-1" aria-hidden />
                      Done
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={detailsOpen}
        onOpenChange={(open) => {
          setDetailsOpen(open);
          if (!open) {
            setSelectedAlert(null);
            setSelectedAudit(null);
            setDetailsLoading(false);
          }
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>ROOT Alert Details</DialogTitle>
            <DialogDescription>
              Full warning/error context including related audit trail.
            </DialogDescription>
          </DialogHeader>

          {selectedAlert && (
            <div className="space-y-4 text-sm">
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Alert</p>
                <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
                  <div><span className="text-muted-foreground">ID:</span> <span className="ml-1 font-mono text-xs">{selectedAlert.id}</span></div>
                  <div><span className="text-muted-foreground">Kind:</span> <span className="ml-1" title={selectedAlert.kind}>{humanizeCode(selectedAlert.kind)}</span></div>
                  <div><span className="text-muted-foreground">Severity:</span> <span className="ml-1">{selectedAlert.severity}</span></div>
                  <div><span className="text-muted-foreground">Read:</span> <span className="ml-1">{selectedAlert.isRead ? 'Yes' : 'No'}</span></div>
                  <div>
                    <span className="text-muted-foreground">Done:</span>{' '}
                    <span className="ml-1">
                      {selectedAlert.isResolved
                        ? `Yes${selectedAlert.resolvedByDisplay ? `, by ${selectedAlert.resolvedByDisplay}` : ''}${selectedAlert.resolvedAt ? `, ${formatDateTime(selectedAlert.resolvedAt)}` : ''}`
                        : 'No'}
                    </span>
                  </div>
                  {selectedAlert.resolutionNote && (
                    <div className="md:col-span-2"><span className="text-muted-foreground">Note:</span> <span className="ml-1">{selectedAlert.resolutionNote}</span></div>
                  )}
                  <div><span className="text-muted-foreground">Created:</span> <span className="ml-1">{formatDateTime(selectedAlert.createdAt)}</span></div>
                  <div>
                    <span className="text-muted-foreground">Related Audit ID:</span>{' '}
                    <span className="ml-1 font-mono text-xs">
                      {selectedAlert.relatedAuditLogId || '(none)'}
                    </span>
                  </div>
                </div>
                {(selectedAlert.relatedActorDisplay || selectedAlert.relatedTargetDisplay) && (
                  <div className="mt-3 rounded-md border border-border/80 bg-muted/30 px-3 py-2 text-xs">
                    {selectedAlert.relatedActorDisplay && (
                      <p>
                        <span className="font-medium text-muted-foreground">Who acted:</span>{' '}
                        {selectedAlert.relatedActorDisplay}
                      </p>
                    )}
                    {selectedAlert.relatedTargetDisplay && (
                      <p className="mt-1">
                        <span className="font-medium text-muted-foreground">Who / what was affected:</span>{' '}
                        {selectedAlert.relatedTargetDisplay}
                      </p>
                    )}
                  </div>
                )}
                <div className="mt-3">
                  <p className="font-medium">{selectedAlert.title}</p>
                  <p className="mt-1 text-muted-foreground">{humanizeMessage(selectedAlert.message)}</p>
                </div>
              </div>

              {detailsLoading ? (
                <div className="flex h-20 items-center justify-center rounded-lg border">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : selectedAlert.relatedAuditLogId ? (
                selectedAudit ? (
                  <div className="space-y-3 rounded-lg border p-3">
                    <p className="text-xs text-muted-foreground">Related Audit</p>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      <div><span className="text-muted-foreground">Trace ID:</span> <span className="ml-1 font-mono text-xs">{selectedAudit.traceId}</span></div>
                      <div><span className="text-muted-foreground">Action:</span> <span className="ml-1" title={selectedAudit.action}>{humanizeCode(selectedAudit.action)}</span></div>
                      <div className="md:col-span-2">
                        <span className="text-muted-foreground">Actor:</span>
                        {selectedAudit.actorDisplayName ? (
                          <div className="mt-0.5 text-foreground">
                            <span className="text-sm">{selectedAudit.actorDisplayName}</span>
                          </div>
                        ) : (
                          <span className="ml-1 font-mono text-xs">{selectedAudit.actorUserId}</span>
                        )}
                      </div>
                      <div><span className="text-muted-foreground">Role:</span> <span className="ml-1">{selectedAudit.actorRole}</span></div>
                      <div className="md:col-span-2">
                        <span className="text-muted-foreground">Resource:</span>
                        {selectedAudit.resourceDisplayName ? (
                          <div className="mt-0.5">
                            <span className="text-sm text-foreground">{selectedAudit.resourceDisplayName}</span>
                            <span className="ml-2 text-muted-foreground">
                              ({selectedAudit.resourceType}
                              {selectedAudit.resourceId ? ` · ${selectedAudit.resourceId}` : ''})
                            </span>
                          </div>
                        ) : (
                          <span className="ml-1">
                            {selectedAudit.resourceType}
                            {selectedAudit.resourceId ? ` / ${selectedAudit.resourceId}` : ''}
                          </span>
                        )}
                      </div>
                      <div><span className="text-muted-foreground">Result:</span> <span className="ml-1">{selectedAudit.success ? 'SUCCESS' : 'FAIL'}</span></div>
                      <div><span className="text-muted-foreground">Severity:</span> <span className="ml-1">{selectedAudit.severity}</span></div>
                      <div><span className="text-muted-foreground">Time:</span> <span className="ml-1">{formatDateTime(selectedAudit.createdAt)}</span></div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <p className="mb-1 text-xs text-muted-foreground">Before</p>
                        <pre className="max-h-52 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(selectedAudit.beforeJson)}</pre>
                      </div>
                      <div>
                        <p className="mb-1 text-xs text-muted-foreground">After</p>
                        <pre className="max-h-52 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(selectedAudit.afterJson)}</pre>
                      </div>
                    </div>

                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">Metadata</p>
                      <pre className="max-h-56 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(selectedAudit.metadataJson)}</pre>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                    Related audit log could not be found in the recent records window.
                  </div>
                )
              ) : (
                <div className="rounded-lg border p-3 text-xs text-muted-foreground">
                  This alert has no related audit log.
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

