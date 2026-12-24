'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CheckCircle2, CloudOff, CloudUpload, Loader2, ShieldCheck, TriangleAlert, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import type { BackupHealth, BackupVerification } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { known } from '@/lib/i18n/known-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

function fmt(ts: string | null | undefined) {
  return ts ? formatDateTime(ts) : '—';
}

function fmtDuration(ms: number | null | undefined) {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
}

const STATUS_STYLE: Record<BackupVerification['status'], string> = {
  PASSED: 'bg-success-subtle text-success-text',
  FAILED: 'bg-danger-subtle text-danger-text',
  SKIPPED: 'bg-warning-subtle text-warning-text',
  RUNNING: 'bg-info-subtle text-info-text',
};

export function VerificationStatusChip({
  status,
  notConfigured = false,
}: {
  status: BackupVerification['status'];
  notConfigured?: boolean;
}) {
  const t = useTranslations('backups.health.chip');
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-xs px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[status]}`}
    >
      {status === 'RUNNING' && <Loader2 className="h-3 w-3 animate-spin" />}
      {status === 'PASSED' && <CheckCircle2 className="h-3 w-3" />}
      {status === 'FAILED' && <XCircle className="h-3 w-3" />}
      {status === 'SKIPPED' && <TriangleAlert className="h-3 w-3" />}
      {notConfigured
        ? t('notConfigured')
        : status === 'PASSED'
          ? t('verified')
          : status === 'FAILED'
            ? t('failed')
            : t(status === 'SKIPPED' ? 'skipped' : 'running')}
    </span>
  );
}

/**
 * Whether the backups of this project exist somewhere other than this host,
 * and whether the newest one has actually been proven restorable. The nightly
 * archive list says a file exists; this card says what it is worth.
 */
export function ProjectBackupHealthPanel({
  projectId,
  health,
  loading,
  onRefresh,
  hasBackup,
}: {
  projectId: string;
  health: BackupHealth | null;
  loading: boolean;
  onRefresh: () => Promise<void> | void;
  /** A nightly archive exists to verify; without one the run would only report SKIPPED. */
  hasBackup: boolean;
}) {
  const t = useTranslations('backups.health');
  const tErrors = useTranslations('errors');
  const serverTexts = useServerTexts();
  const [verifying, setVerifying] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const latest = health?.verification.latest ?? null;
  const label = (words: ReactNode) => <span className="text-muted-foreground">{words}</span>;
  const running = verifying || health?.verification.running || latest?.status === 'RUNNING';
  const offsite = health?.offsite;
  const copiesUploaded = offsite ? Object.values(offsite.copies).filter((c) => c.status === 'UPLOADED').length : 0;

  async function verifyNow() {
    setVerifying(true);
    try {
      await api.projects.verifyBackup(projectId);
      toast.success(t('started'));
      // The drill takes seconds for a small project and minutes for a large one;
      // poll until the newest row leaves RUNNING, then hand the result back.
      for (let i = 0; i < 120 && alive.current; i++) {
        await new Promise((r) => setTimeout(r, i < 24 ? 5000 : 15000));
        const h = await api.projects.backupHealth(projectId).catch(() => null);
        const row = h?.verification.latest;
        if (row && row.status !== 'RUNNING') {
          if (row.status === 'PASSED') toast.success(t('passed'));
          else if (row.status === 'FAILED') toast.error(t('failed', { reason: row.error ? serverTexts.text(row.error, row.errorCode) : t('seeDetails') }));
          else if (row.notConfigured) toast.warning(t('notConfiguredText'));
          else toast.message(t('skipped', { reason: row.error ? serverTexts.text(row.error, row.errorCode) : '' }));
          break;
        }
      }
      if (alive.current) await onRefresh();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('startFailed') }));
    } finally {
      if (alive.current) setVerifying(false);
    }
  }

  return (
    <section className="rounded-md border bg-card p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div data-tour="project-backup-health">
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <p className="text-xs text-muted-foreground">
            {t('intro')}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void onRefresh()} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : t('refresh')}
        </Button>
      </div>

      {/* Off-site copies */}
      <div className="flex items-start gap-3 rounded-lg border p-3 text-sm">
        {offsite?.enabled ? (
          <CloudUpload className="mt-0.5 h-4 w-4 shrink-0 text-success-text" />
        ) : offsite?.misconfigured ? (
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
        ) : (
          <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0">
          {offsite?.enabled ? (
            <>
              <p className="font-medium">
                {t.rich('offsiteEnabled', {
                  encrypted: offsite.encrypted ? 'yes' : 'no',
                  note: (words) => <span className="ml-2 text-xs font-normal text-muted-foreground">{words}</span>,
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('copied', { count: copiesUploaded })}
              </p>
            </>
          ) : offsite?.misconfigured ? (
            <>
              <p className="font-medium text-warning-text">{t('offsiteMisconfigured')}</p>
              <p className="text-xs text-muted-foreground">{offsite.reason && serverTexts.text(offsite.reason, offsite.reasonCode)}</p>
            </>
          ) : (
            <>
              <p className="font-medium">{t('offsiteNone')}</p>
              <p className="text-xs text-muted-foreground">
                {t('offsiteNoneHint')}
              </p>
            </>
          )}
          {health?.localEncryption && (
            <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
              <ShieldCheck className="h-3 w-3" /> {t('localEncryption')}
            </p>
          )}
        </div>
      </div>

      {/* Restore verification */}
      <div className="rounded-lg border p-3 text-sm space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <p className="font-medium">{t('verification')}</p>
            {latest ? <VerificationStatusChip status={latest.status} notConfigured={latest.notConfigured} /> : (
              <span className="text-xs text-muted-foreground">{t('notYetVerified')}</span>
            )}
          </div>
          <Button size="sm" onClick={() => void verifyNow()} data-tour="project-backup-verify" disabled={!!running || loading || !hasBackup} title={hasBackup ? undefined : t('noBackupYet')}>
            {running ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('verifying')}
              </>
            ) : (
              t('verifyNow')
            )}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {t('how')}{' '}
          {health && (health.verification.enabled ? t('scheduled') : t('scheduleOff'))}
        </p>
        {latest && latest.status !== 'RUNNING' && (
          <div className="grid gap-1 text-xs sm:grid-cols-2">
            <span>
              {t.rich('finished', { label, time: fmt(latest.finishedAt), duration: fmtDuration(latest.durationMs) })}
            </span>
            {!latest.notConfigured && (
              <>
                <span>
                  {t.rich('archive', { label, name: latest.backupObjectKey?.split('/').pop() ?? '—' })}
                </span>
                <span>
                  {latest.tablesExpected != null
                    ? t.rich('tablesRestoredOf', {
                        label,
                        restored: String(latest.tablesRestored ?? '—'),
                        expected: String(latest.tablesExpected),
                      })
                    : t.rich('tablesRestored', { label, restored: String(latest.tablesRestored ?? '—') })}
                </span>
                <span>
                  {latest.countsCompared
                    ? t.rich('rowCounts', {
                        label,
                        compared: String(latest.details?.compared ?? 0),
                        mismatched: String(latest.rowsMismatched ?? 0),
                      })
                    : t.rich('rowCountsMissing', { label })}
                </span>
              </>
            )}
            {latest.psqlErrorCount != null && latest.psqlErrorCount > 0 && (
              <span className="text-danger-text">{t('psqlErrors', { count: String(latest.psqlErrorCount) })}</span>
            )}
            {latest.error && latest.status !== 'PASSED' && (
              <span className="sm:col-span-2 text-warning-text">
                {latest.notConfigured ? t('notConfiguredText') : serverTexts.text(latest.error, latest.errorCode)}
              </span>
            )}
          </div>
        )}
        {health && health.verifications.length > 1 && (
          <button
            type="button"
            className="text-xs text-link underline-offset-2 hover:underline"
            onClick={() => setHistoryOpen((o) => !o)}
          >
            {historyOpen ? t('hideHistory') : t('showHistory', { count: String(health.verifications.length) })}
          </button>
        )}
        {historyOpen && health && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3 font-medium">{t('columns.started')}</th>
                  <th className="py-1 pr-3 font-medium">{t('columns.trigger')}</th>
                  <th className="py-1 pr-3 font-medium">{t('columns.verdict')}</th>
                  <th className="py-1 pr-3 font-medium">{t('columns.tables')}</th>
                  <th className="py-1 pr-3 font-medium">{t('columns.mismatches')}</th>
                  <th className="py-1 pr-3 font-medium">{t('columns.duration')}</th>
                </tr>
              </thead>
              <tbody>
                {health.verifications.map((v) => (
                  <tr key={v.id} className="border-t">
                    <td className="py-1 pr-3 whitespace-nowrap">{fmt(v.startedAt)}</td>
                    <td className="py-1 pr-3">{known(t, 'trigger', v.trigger, v.trigger)}</td>
                    <td className="py-1 pr-3">
                      <VerificationStatusChip status={v.status} notConfigured={v.notConfigured} />
                    </td>
                    <td className="py-1 pr-3">{v.tablesRestored ?? '—'}</td>
                    <td className="py-1 pr-3">{v.countsCompared ? v.rowsMismatched ?? 0 : '—'}</td>
                    <td className="py-1 pr-3">{fmtDuration(v.durationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
