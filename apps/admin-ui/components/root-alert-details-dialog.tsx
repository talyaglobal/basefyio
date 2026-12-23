'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { AuditLogEntry, RootAlert } from '@/lib/types';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { Label } from './ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { formatDateTime, humanizeCode } from '@/lib/format';
import { alertMessage, notifyRootAlertsChanged } from '@/lib/root-alerts';

export function alertSeverityClass(severity: string) {
  const v = severity.toUpperCase();
  if (v === 'CRITICAL') return 'bg-danger-subtle text-danger-text';
  if (v === 'HIGH' || v === 'MEDIUM') return 'bg-warning-subtle text-warning-text';
  return 'bg-muted text-muted-foreground';
}

function renderJson(value: unknown) {
  if (value === null || value === undefined) return '(none — legacy row or field not stored)';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const NOTE_MAX = 500;

/**
 * One ROOT alert in full: message, severity, time, read and done state, the related audit record,
 * and the Mark read / Mark done / Reopen actions. Opening it marks the alert read. Other views
 * (panel, shell badge) are told to reload when it closes, so a list that empties while it is open
 * does not pull the dialog away; focus returns to whatever opened it.
 */
export function RootAlertDetailsDialog({
  alert,
  open,
  onOpenChange,
}: {
  alert: RootAlert | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [current, setCurrent] = useState<RootAlert | null>(alert);
  const [audit, setAudit] = useState<AuditLogEntry | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const changed = useRef(false);

  // A newly opened alert: take its copy, mark it read, load its audit record.
  useEffect(() => {
    if (!open || !alert) return;
    let alive = true;
    setCurrent(alert);
    setAudit(null);
    setNote('');
    if (!alert.isRead) {
      api.observability
        .markRootAlertRead(alert.id)
        .then(() => {
          changed.current = true;
          if (alive) setCurrent((c) => (c && c.id === alert.id ? { ...c, isRead: true } : c));
        })
        .catch(() => {
          // Mark read stays offered in the dialog.
        });
    }
    if (alert.relatedAuditLogId) {
      setAuditLoading(true);
      api.observability
        .getAuditLog(alert.relatedAuditLogId)
        .then((row) => alive && setAudit(row))
        .catch((err: any) => {
          if (alive && err?.status !== 404) toast.error(err?.message || 'Failed to load alert details');
        })
        .finally(() => alive && setAuditLoading(false));
    } else {
      setAuditLoading(false);
    }
    return () => {
      alive = false;
    };
  }, [open, alert]);

  function close(next: boolean) {
    onOpenChange(next);
    if (!next && changed.current) {
      changed.current = false;
      notifyRootAlertsChanged();
    }
  }

  async function act(action: 'read' | 'done' | 'reopen') {
    if (!current) return;
    setBusy(true);
    try {
      if (action === 'read') {
        await api.observability.markRootAlertRead(current.id);
        setCurrent({ ...current, isRead: true });
      } else if (action === 'done') {
        const trimmed = note.trim();
        const row = await api.observability.resolveRootAlert(current.id, trimmed || undefined);
        setCurrent({
          ...current,
          isRead: true,
          isResolved: true,
          resolvedAt: row?.resolvedAt ?? new Date().toISOString(),
          resolutionNote: row?.resolutionNote ?? (trimmed || null),
          resolvedByDisplay: 'you',
        });
      } else {
        await api.observability.reopenRootAlert(current.id);
        setCurrent({ ...current, isResolved: false, resolvedAt: null, resolvedById: null, resolutionNote: null, resolvedByDisplay: null });
        setNote('');
      }
      changed.current = true;
    } catch (err: any) {
      const what = action === 'read' ? 'mark the alert as read' : action === 'done' ? 'mark the alert as done' : 'reopen the alert';
      toast.error(err?.message || `Failed to ${what}`);
    } finally {
      setBusy(false);
    }
  }

  const a = current;

  return (
    <Dialog open={open && !!a} onOpenChange={close}>
      <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>ROOT Alert Details</DialogTitle>
          <DialogDescription>Full warning/error context including related audit trail.</DialogDescription>
        </DialogHeader>

        {a && (
          <div className="space-y-4 text-sm">
            <div className="rounded-lg border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="font-medium">{a.title}</p>
                <span className={`rounded-xs px-2 py-0.5 text-xs ${alertSeverityClass(a.severity)}`}>{a.severity}</span>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{alertMessage(a.message)}</p>

              <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
                <div><span className="text-muted-foreground">Kind:</span> <span className="ml-1" title={a.kind}>{humanizeCode(a.kind)}</span></div>
                <div><span className="text-muted-foreground">Created:</span> <span className="ml-1">{formatDateTime(a.createdAt)}</span></div>
                <div><span className="text-muted-foreground">Read:</span> <span className="ml-1">{a.isRead ? 'Yes' : 'No'}</span></div>
                <div>
                  <span className="text-muted-foreground">Done:</span>{' '}
                  <span className="ml-1">
                    {a.isResolved
                      ? `Yes${a.resolvedByDisplay ? `, by ${a.resolvedByDisplay}` : ''}${a.resolvedAt ? `, ${formatDateTime(a.resolvedAt)}` : ''}`
                      : 'No'}
                  </span>
                </div>
                {a.resolutionNote && (
                  <div className="md:col-span-2"><span className="text-muted-foreground">Note:</span> <span className="ml-1">{a.resolutionNote}</span></div>
                )}
                <div><span className="text-muted-foreground">ID:</span> <span className="ml-1 font-mono text-xs">{a.id}</span></div>
                <div>
                  <span className="text-muted-foreground">Related Audit ID:</span>{' '}
                  <span className="ml-1 font-mono text-xs">{a.relatedAuditLogId || '(none)'}</span>
                </div>
              </div>

              {(a.relatedActorDisplay || a.relatedTargetDisplay) && (
                <div className="mt-3 rounded-md border border-border/80 bg-muted/30 px-3 py-2 text-xs">
                  {a.relatedActorDisplay && (
                    <p>
                      <span className="font-medium text-muted-foreground">Who acted:</span> {a.relatedActorDisplay}
                    </p>
                  )}
                  {a.relatedTargetDisplay && (
                    <p className="mt-1">
                      <span className="font-medium text-muted-foreground">Who / what was affected:</span> {a.relatedTargetDisplay}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-3 space-y-2 border-t pt-3">
                {!a.isResolved && (
                  <div className="space-y-1">
                    <Label htmlFor={`root-alert-note-${a.id}`} className="text-xs text-muted-foreground">
                      Note when marking done (optional)
                    </Label>
                    <Textarea
                      id={`root-alert-note-${a.id}`}
                      value={note}
                      maxLength={NOTE_MAX}
                      rows={2}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="What was done about it"
                    />
                  </div>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  {!a.isRead && !a.isResolved && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('read')}>
                      Mark read
                    </Button>
                  )}
                  {a.isResolved ? (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('reopen')}>
                      <RotateCcw className="mr-1" aria-hidden />
                      Reopen
                    </Button>
                  ) : (
                    <Button size="sm" disabled={busy} onClick={() => void act('done')}>
                      <Check className="mr-1" aria-hidden />
                      Mark done
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {auditLoading ? (
              <div className="flex h-20 items-center justify-center rounded-lg border">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : a.relatedAuditLogId ? (
              audit ? (
                <div className="space-y-3 rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground">Related Audit</p>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    <div><span className="text-muted-foreground">Trace ID:</span> <span className="ml-1 font-mono text-xs">{audit.traceId}</span></div>
                    <div><span className="text-muted-foreground">Action:</span> <span className="ml-1" title={audit.action}>{humanizeCode(audit.action)}</span></div>
                    <div className="md:col-span-2">
                      <span className="text-muted-foreground">Actor:</span>
                      {audit.actorDisplayName ? (
                        <div className="mt-0.5 text-foreground">
                          <span className="text-sm">{audit.actorDisplayName}</span>
                        </div>
                      ) : (
                        <span className="ml-1 font-mono text-xs">{audit.actorUserId}</span>
                      )}
                    </div>
                    <div><span className="text-muted-foreground">Role:</span> <span className="ml-1">{audit.actorRole}</span></div>
                    <div className="md:col-span-2">
                      <span className="text-muted-foreground">Resource:</span>
                      {audit.resourceDisplayName ? (
                        <div className="mt-0.5">
                          <span className="text-sm text-foreground">{audit.resourceDisplayName}</span>
                          <span className="ml-2 text-muted-foreground">
                            ({audit.resourceType}
                            {audit.resourceId ? ` · ${audit.resourceId}` : ''})
                          </span>
                        </div>
                      ) : (
                        <span className="ml-1">
                          {audit.resourceType}
                          {audit.resourceId ? ` / ${audit.resourceId}` : ''}
                        </span>
                      )}
                    </div>
                    <div><span className="text-muted-foreground">Result:</span> <span className="ml-1">{audit.success ? 'SUCCESS' : 'FAIL'}</span></div>
                    <div><span className="text-muted-foreground">Severity:</span> <span className="ml-1">{audit.severity}</span></div>
                    <div><span className="text-muted-foreground">Time:</span> <span className="ml-1">{formatDateTime(audit.createdAt)}</span></div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">Before</p>
                      <pre className="max-h-52 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(audit.beforeJson)}</pre>
                    </div>
                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">After</p>
                      <pre className="max-h-52 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(audit.afterJson)}</pre>
                    </div>
                  </div>

                  <div>
                    <p className="mb-1 text-xs text-muted-foreground">Metadata</p>
                    <pre className="max-h-56 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(audit.metadataJson)}</pre>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                  Related audit log could not be found in the recent records window.
                </div>
              )
            ) : (
              <div className="rounded-lg border p-3 text-xs text-muted-foreground">This alert has no related audit log.</div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
