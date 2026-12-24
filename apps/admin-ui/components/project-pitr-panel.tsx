'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { PitrRecoveryWindow, PitrRestoreJob } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CheckCircle2, Circle, History, Loader2, RotateCcw, TriangleAlert, XCircle } from 'lucide-react';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

function fmt(ts: string | null) {
  return ts ? formatDateTime(ts) : '—';
}

/** Format an ISO instant for a `datetime-local` input, in the viewer's timezone. */
function toLocalInput(iso: string) {
  const d = new Date(iso);
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 16);
}


/** The steps a restore walks through, in order, as the dialog shows them. */
const PHASES = ['waiting', 'preparing', 'downloading', 'replaying', 'extracting', 'restoring'] as const;

const POLL_MS = 3000;
/** The word typed to confirm a restore. It is compared, so it is the same in every language. */
const CONFIRM_WORD = 'RESTORE';

function isActive(job: PitrRestoreJob | null) {
  return !!job && (job.status === 'queued' || job.status === 'running');
}

/** Progress, outcome or failure of one restore job. */
function RestoreProgress({ job }: { job: PitrRestoreJob }) {
  const t = useTranslations('backups.pitr');
  const serverTexts = useServerTexts();
  const message = job.message && serverTexts.text(job.message, job.messageCode);
  const current = PHASES.findIndex((p) => p === job.phase);
  const failed = job.status === 'failed';
  const done = job.status === 'succeeded';
  return (
    <div className="space-y-3" aria-live="polite">
      <ol className="space-y-1.5 text-sm">
        {PHASES.filter((p) => p !== 'waiting' || job.status === 'queued' || current === 0).map((p) => {
          const idx = PHASES.indexOf(p);
          const state = done || idx < current ? 'done' : idx === current ? (failed ? 'failed' : 'current') : 'todo';
          return (
            <li key={p} className="flex items-center gap-2">
              {state === 'done' ? (
                <CheckCircle2 className="h-4 w-4 text-success-text" />
              ) : state === 'current' ? (
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
              ) : state === 'failed' ? (
                <XCircle className="h-4 w-4 text-destructive" />
              ) : (
                <Circle className="h-4 w-4 text-muted-foreground/50" />
              )}
              <span className={state === 'todo' ? 'text-muted-foreground' : ''}>{t(`phase.${p}`)}</span>
            </li>
          );
        })}
      </ol>
      {job.status === 'queued' && job.queuePosition ? (
        <p className="text-xs text-muted-foreground">
          {job.queuePosition === 1 ? t('nextInLine') : t('positionInLine', { position: String(job.queuePosition) })}
        </p>
      ) : null}
      {isActive(job) && (
        <p className="text-xs text-muted-foreground">
          {t('takesMinutes')}
        </p>
      )}
      {failed && (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {message || t('failed')}
        </p>
      )}
      {done && (
        <p
          className={
            job.exact === false
              ? 'rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning-text'
              : 'rounded-lg border border-success-border bg-success-subtle px-3 py-2 text-sm text-success-text'
          }
        >
          {job.exact === false
            ? message
            : job.restoredTo
              ? t('recoveredTo', { time: formatDateTime(job.restoredTo) })
              : t('recoveredToRequested')}
        </p>
      )}
    </div>
  );
}

/**
 * Point-in-time recovery. Unlike restoring a nightly snapshot, this rewinds the
 * database to any instant inside the retention window — so an accidental
 * `DELETE` at 14:32 can be undone by recovering to 14:31.
 */
export function ProjectPitrPanel({ projectId }: { projectId: string }) {
  const t = useTranslations('backups.pitr');
  const serverTexts = useServerTexts();
  const tErrors = useTranslations('errors');
  const [window, setWindow] = useState<PitrRecoveryWindow | null>(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [restoring, setRestoring] = useState(false);
  /** The restore this panel is following (started here, or found active on load). */
  const [job, setJob] = useState<PitrRestoreJob | null>(null);
  const [startError, setStartError] = useState<{ failure: unknown } | null>(null);
  // Read through a ref by the effect below, so that a new translator does not run it again.
  const text = useRef(t);
  text.current = t;
  const announced = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const w = await api.projects.getRecoveryWindow(projectId);
      setWindow(w);
      if (w.latest) setTarget(toLocalInput(w.latest));
    } catch {
      setWindow(null);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  // Pick an active restore back up after a reload or from another tab.
  useEffect(() => {
    let cancelled = false;
    api.projects
      .getPitrStatus(projectId)
      .then(({ job: latest }) => {
        if (cancelled || !latest) return;
        if (isActive(latest)) setJob(latest);
        else announced.current = latest.jobId;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // Poll the job while it is queued or running. A failed poll (network, deploy)
  // keeps the last known state and tries again rather than giving up.
  const jobId = job?.jobId;
  const active = isActive(job);
  useEffect(() => {
    if (!jobId || !active) return;
    let cancelled = false;
    const timer = setInterval(() => {
      api.projects
        .getPitrRestoreJob(projectId, jobId)
        .then((next) => {
          if (!cancelled) setJob(next);
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [projectId, jobId, active]);

  // Announce the outcome once, whether or not the dialog is still open.
  useEffect(() => {
    if (!job || isActive(job) || announced.current === job.jobId) return;
    announced.current = job.jobId;
    const message = job.message && serverTexts.text(job.message, job.messageCode);
    if (job.status === 'succeeded') {
      const t = text.current;
      if (job.exact === false) toast.warning(message || t('nearestSnapshot'));
      else
        toast.success(
          job.restoredTo ? t('recoveredToast', { time: formatDateTime(job.restoredTo) }) : t('recoveredRequestedToast'),
        );
      load();
    } else if (job.status === 'failed') {
      toast.error(message || text.current('recoveryFailed'));
    }
  }, [job, load, serverTexts]);

  const jobMessage = job?.message && serverTexts.text(job.message, job.messageCode);
  const ready = !!window?.earliest;
  const mode = window?.mode ?? 'docker';
  const clusterMode = mode === 'cluster';

  // Before the first physical base there is nothing to replay onto, so a target
  // that early lands on the nearest snapshot instead of the exact instant.
  const approximate =
    !!target &&
    (!window?.continuousFrom ||
      new Date(target).getTime() < new Date(window.continuousFrom).getTime());

  // Validate in the browser so an out-of-window time is explained before the request is made.
  const targetMs = target ? new Date(target).getTime() : NaN;
  const outOfWindow =
    !target || Number.isNaN(targetMs)
      ? t('pickTime')
      : window?.latest && targetMs > new Date(window.latest).getTime()
        ? t('afterLatest', { time: fmt(window.latest) })
        : window?.earliest && targetMs < new Date(window.earliest).getTime()
          ? t('beforeEarliest', { time: fmt(window.earliest) })
          : null;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  async function submitRestore() {
    if (outOfWindow) {
      toast.error(outOfWindow);
      return;
    }
    if (confirmText.trim().toUpperCase() !== CONFIRM_WORD) {
      toast.error(t('typeRestore'));
      return;
    }
    setRestoring(true);
    setStartError(null);
    try {
      const iso = new Date(target).toISOString();
      // Answers at once with a job; the dialog then follows its progress.
      const started = await api.projects.restoreToTimestamp(projectId, iso);
      setJob(started);
      setConfirmText('');
    } catch (err: any) {
      // A restore already running for this project: follow that one instead.
      const existing = err?.status === 409 ? err?.details?.jobId : null;
      if (existing) {
        try {
          setJob(await api.projects.getPitrRestoreJob(projectId, existing));
        } catch {
          /* fall through to the message */
        }
      }
      setStartError({ failure: err });
    } finally {
      setRestoring(false);
    }
  }

  return (
    <section className="rounded-md border bg-card p-6 space-y-4" data-tour="project-backup-pitr">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <History className="h-4 w-4 text-muted-foreground" />
            {t('title')}
          </h2>
          {/* It says what recovery can do: wrong until the answer is here, and where recovery is not offered. */}
          {!loading && mode !== 'unavailable' && (
            <p className="mt-1 text-sm text-muted-foreground">
              {t('intro')}
            </p>
          )}
        </div>
      </div>

      {job && isActive(job) && !confirmOpen && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-selected px-3 py-2 text-sm">
          <span className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            {t(job.status === 'queued' ? 'queued' : 'inProgress', { time: formatDateTime(job.targetTime) })}
            {jobMessage ? <span className="text-muted-foreground">{t('jobMessage', { message: jobMessage })}</span> : null}
          </span>
          <Button size="sm" variant="outline" onClick={() => setConfirmOpen(true)}>
            {t('showProgress')}
          </Button>
        </div>
      )}
      {job && job.status === 'failed' && !confirmOpen && (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {t('lastFailed', { reason: jobMessage || t('noReason') })}
        </p>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('reading')}
        </div>
      ) : mode === 'unavailable' ? (
        <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {t('unavailable')}
        </div>
      ) : !ready ? (
        <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {clusterMode ? t('noBaseCluster') : t('noBase')}
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border bg-muted/30 px-3 py-2">
              <p className="text-xs text-muted-foreground">{t('earliest')}</p>
              <p className="text-sm font-medium">{fmt(window!.earliest)}</p>
            </div>
            {clusterMode ? (
              <div className="rounded-lg border bg-muted/30 px-3 py-2">
                <p className="text-xs text-muted-foreground">{t('changeLog')}</p>
                <p className="text-sm font-medium">
                  {t(window!.archivingHealthy === false ? 'delayed' : window!.archivingHealthy ? 'current' : 'unknown')}
                </p>
              </div>
            ) : (
              <div className="rounded-lg border bg-muted/30 px-3 py-2">
                <p className="text-xs text-muted-foreground">
                  {t('exactFrom')}
                </p>
                <p className="text-sm font-medium">
                  {window!.continuousFrom ? fmt(window!.continuousFrom) : t('notYet')}
                </p>
              </div>
            )}
            <div className="rounded-lg border bg-muted/30 px-3 py-2">
              <p className="text-xs text-muted-foreground">{t('latest')}</p>
              <p className="text-sm font-medium">{fmt(window!.latest)}</p>
            </div>
            <div className="rounded-lg border bg-muted/30 px-3 py-2">
              <p className="text-xs text-muted-foreground">{t('retention')}</p>
              <p className="text-sm font-medium">{t('days', { days: String(window!.retentionDays) })}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pitr-target">{t('recoverTo')}</Label>
              <Input
                id="pitr-target"
                type="datetime-local"
                value={target}
                step={1}
                min={window!.earliest ? toLocalInput(window!.earliest) : undefined}
                max={window!.latest ? toLocalInput(window!.latest) : undefined}
                onChange={(e) => setTarget(e.target.value)}
                className="w-[230px]"
              />
            </div>
            <Button
              variant="outline"
              onClick={() => {
                setConfirmText('');
                setStartError(null);
                if (job && !isActive(job)) setJob(null);
                setConfirmOpen(true);
              }}
              disabled={!!outOfWindow || isActive(job)}
            >
              <RotateCcw className="mr-2 h-4 w-4" />
              {t('recover')}
            </Button>
          </div>

          {outOfWindow && target && (
            <p role="alert" className="text-xs text-destructive">{outOfWindow}</p>
          )}

          {approximate && (
            <p className="rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
              {window!.continuousFrom
                ? t('exactReachesBack', { time: fmt(window!.continuousFrom) })
                : t('noContinuousLog')}
            </p>
          )}

          {clusterMode && window!.archivingHealthy === false && (
            <p className="rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
              {t('archiveBehind')}
            </p>
          )}

          <p className="text-xs text-muted-foreground">
            {clusterMode
              ? t('clusterBackups', { count: window!.baseBackupCount })
              : t('baseBackups', { backups: window!.baseBackupCount, segments: window!.walSegmentCount })}
          </p>
        </>
      )}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {job ? (
                <History className="h-4 w-4 text-muted-foreground" />
              ) : (
                <TriangleAlert className="h-4 w-4 text-destructive" />
              )}
              {job ? t('title') : t('earlierState')}
            </DialogTitle>
            <DialogDescription>
              {job ? (
                <>
                  {t.rich('recoveringTo', {
                    time: formatDateTime(job.targetTime),
                    zone: timeZone,
                    strong: (words) => <strong>{words}</strong>,
                  })}
                </>
              ) : (
                <>
                  {t.rich('replaces', {
                    time: target ? formatDateTime(target) : '—',
                    zone: timeZone,
                    mode: clusterMode ? 'cluster' : 'docker',
                    strong: (words) => <strong>{words}</strong>,
                  })}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          {job ? (
            <RestoreProgress job={job} />
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="pitr-confirm">
                {t.rich('typeToConfirm', {
                  word: (words) => <span className="font-semibold text-foreground">{words}</span>,
                })}
              </Label>
              <Input
                id="pitr-confirm"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={CONFIRM_WORD}
                autoFocus
              />
            </div>
          )}
          {startError && (
            <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {errorText(startError.failure, tErrors, { fallback: t('startFailed') })}
            </p>
          )}
          <DialogFooter>
            {job ? (
              <Button variant="outline" onClick={() => setConfirmOpen(false)}>
                {t(isActive(job) ? 'closeRunning' : 'close')}
              </Button>
            ) : (
              <>
                <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={restoring}>
                  {t('cancel')}
                </Button>
                <Button
                  variant="destructive"
                  onClick={submitRestore}
                  disabled={restoring || !!outOfWindow || confirmText.trim().toUpperCase() !== CONFIRM_WORD}
                >
                  {restoring && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {t('recoverDatabase')}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
