'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Loader2, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { AuditLogEntry, RootAlert } from '@/lib/types';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { Label } from './ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { formatDateTime, humanizeCode } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { alertText, notifyRootAlertsChanged } from '@/lib/root-alerts';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

export function alertSeverityClass(severity: string) {
  const v = severity.toUpperCase();
  if (v === 'CRITICAL') return 'bg-danger-subtle text-danger-text';
  if (v === 'HIGH' || v === 'MEDIUM') return 'bg-warning-subtle text-warning-text';
  return 'bg-muted text-muted-foreground';
}

/** `notStored` stands in for a value the row does not have. */
function renderJson(value: unknown, notStored: string) {
  if (value === null || value === undefined) return notStored;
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
  const t = useTranslations('consoleAlerts.details');
  const serverTexts = useServerTexts(open);
  const tAudit = useTranslations('consoleAlerts.audit');
  const tAlerts = useTranslations('consoleAlerts');
  const tErrors = useTranslations('errors');
  // Read by the effect: as dependencies they would open the alert again after a change of language.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const [current, setCurrent] = useState<RootAlert | null>(alert);
  // Marked done in this dialog: “by you”.
  const [doneHere, setDoneHere] = useState(false);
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
    setDoneHere(false);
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
          if (alive && err?.status !== 404) toast.error(errorText(err, text.current.tErrors, { fallback: text.current.t('loadFailed') }));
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
          resolvedByDisplay: null,
        });
        setDoneHere(true);
      } else {
        await api.observability.reopenRootAlert(current.id);
        setCurrent({ ...current, isResolved: false, resolvedAt: null, resolvedById: null, resolutionNote: null, resolvedByDisplay: null });
        setDoneHere(false);
        setNote('');
      }
      changed.current = true;
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tAlerts(`failed.${action}`) }));
    } finally {
      setBusy(false);
    }
  }

  const a = current;

  function doneText({ isResolved, resolvedByDisplay: name, resolvedAt }: RootAlert): string {
    if (!isResolved) return t('no');
    const date = resolvedAt ? formatDateTime(resolvedAt) : null;
    if (doneHere && date) return t('doneByYouAt', { date });
    if (name) return date ? t('doneByAt', { name, date }) : t('doneBy', { name });
    return date ? t('doneAt', { date }) : t('yes');
  }

  return (
    <Dialog open={open && !!a} onOpenChange={close}>
      <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        {a && (
          <div className="space-y-4 text-sm">
            <div className="rounded-lg border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="font-medium">{alertText(a, serverTexts).title}</p>
                <span className={`rounded-xs px-2 py-0.5 text-xs ${alertSeverityClass(a.severity)}`}>{a.severity}</span>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{alertText(a, serverTexts).message}</p>

              <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
                <div><span className="text-muted-foreground">{t('kind')}</span> <span className="ml-1" title={a.kind}>{humanizeCode(a.kind)}</span></div>
                <div><span className="text-muted-foreground">{t('created')}</span> <span className="ml-1">{formatDateTime(a.createdAt)}</span></div>
                <div><span className="text-muted-foreground">{t('read')}</span> <span className="ml-1">{a.isRead ? t('yes') : t('no')}</span></div>
                <div>
                  <span className="text-muted-foreground">{t('done')}</span>{' '}
                  <span className="ml-1">
                    {doneText(a)}
                  </span>
                </div>
                {a.resolutionNote && (
                  <div className="md:col-span-2"><span className="text-muted-foreground">{t('note')}</span> <span className="ml-1">{a.resolutionNote}</span></div>
                )}
                <div><span className="text-muted-foreground">{t('id')}</span> <span className="ml-1 font-mono text-xs">{a.id}</span></div>
                <div>
                  <span className="text-muted-foreground">{t('auditId')}</span>{' '}
                  <span className="ml-1 font-mono text-xs">{a.relatedAuditLogId || t('noAuditId')}</span>
                </div>
              </div>

              {(a.relatedActorDisplay || a.relatedTargetDisplay) && (
                <div className="mt-3 rounded-md border border-border/80 bg-muted/30 px-3 py-2 text-xs">
                  {a.relatedActorDisplay && (
                    <p>
                      <span className="font-medium text-muted-foreground">{t('whoActed')}</span> {a.relatedActorDisplay}
                    </p>
                  )}
                  {a.relatedTargetDisplay && (
                    <p className="mt-1">
                      <span className="font-medium text-muted-foreground">{t('whoAffected')}</span> {a.relatedTargetDisplay}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-3 space-y-2 border-t pt-3">
                {!a.isResolved && (
                  <div className="space-y-1">
                    <Label htmlFor={`root-alert-note-${a.id}`} className="text-xs text-muted-foreground">
                      {t('noteLabel')}
                    </Label>
                    <Textarea
                      id={`root-alert-note-${a.id}`}
                      value={note}
                      maxLength={NOTE_MAX}
                      rows={2}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder={t('notePlaceholder')}
                    />
                  </div>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  {!a.isRead && !a.isResolved && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('read')}>
                      {tAlerts('markRead')}
                    </Button>
                  )}
                  {a.isResolved ? (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('reopen')}>
                      <RotateCcw className="mr-1" aria-hidden />
                      {tAlerts('reopen')}
                    </Button>
                  ) : (
                    <Button size="sm" disabled={busy} onClick={() => void act('done')}>
                      <Check className="mr-1" aria-hidden />
                      {tAlerts('markDone')}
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
                  <p className="text-xs text-muted-foreground">{tAudit('title')}</p>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    <div><span className="text-muted-foreground">{tAudit('traceId')}</span> <span className="ml-1 font-mono text-xs">{audit.traceId}</span></div>
                    <div><span className="text-muted-foreground">{tAudit('action')}</span> <span className="ml-1" title={audit.action}>{humanizeCode(audit.action)}</span></div>
                    <div className="md:col-span-2">
                      <span className="text-muted-foreground">{tAudit('actor')}</span>
                      {audit.actorDisplayName ? (
                        <div className="mt-0.5 text-foreground">
                          <span className="text-sm">{audit.actorDisplayName}</span>
                        </div>
                      ) : (
                        <span className="ml-1 font-mono text-xs">{audit.actorUserId}</span>
                      )}
                    </div>
                    <div><span className="text-muted-foreground">{tAudit('role')}</span> <span className="ml-1">{audit.actorRole}</span></div>
                    <div className="md:col-span-2">
                      <span className="text-muted-foreground">{tAudit('resource')}</span>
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
                    <div><span className="text-muted-foreground">{tAudit('result')}</span> <span className="ml-1">{audit.success ? tAudit('success') : tAudit('fail')}</span></div>
                    <div><span className="text-muted-foreground">{tAudit('severity')}</span> <span className="ml-1">{audit.severity}</span></div>
                    <div><span className="text-muted-foreground">{tAudit('time')}</span> <span className="ml-1">{formatDateTime(audit.createdAt)}</span></div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">{tAudit('before')}</p>
                      <pre className="max-h-52 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(audit.beforeJson, tAudit('notStored'))}</pre>
                    </div>
                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">{tAudit('after')}</p>
                      <pre className="max-h-52 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(audit.afterJson, tAudit('notStored'))}</pre>
                    </div>
                  </div>

                  <div>
                    <p className="mb-1 text-xs text-muted-foreground">{tAudit('metadata')}</p>
                    <pre className="max-h-56 overflow-auto rounded border bg-muted/30 p-2 text-xs">{renderJson(audit.metadataJson, tAudit('notStored'))}</pre>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                  {t('auditMissing')}
                </div>
              )
            ) : (
              <div className="rounded-lg border p-3 text-xs text-muted-foreground">{t('noAudit')}</div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
