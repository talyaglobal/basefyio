'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { CopyableId } from '@/components/ui/copyable-id';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { formatDateInputValue, formatDateTime, formatNumber, uiLocale } from '@/lib/format';
import type { QuickbooksSuspectSyncs } from '@/lib/types';
import { errorText } from '@/lib/i18n/error-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

function money(cents: number, currency = 'usd') {
  return new Intl.NumberFormat(uiLocale(), { style: 'currency', currency: (currency || 'usd').toUpperCase() }).format((cents || 0) / 100);
}
function dollars(n: number, currency = 'USD') {
  return new Intl.NumberFormat(uiLocale(), { style: 'currency', currency: (currency || 'USD').toUpperCase() }).format(n || 0);
}
function fmtDate(d?: string | null) {
  return d ? formatDateTime(d) : '—';
}

export function QuickbooksTab() {
  const text = useTranslations('consoleQuickbooks');
  // For load(), which must not run again when the translator changes.
  const textRef = useRef(text);
  textRef.current = text;
  const tErrors = useTranslations('errors');
  const errorsRef = useRef(tErrors);
  errorsRef.current = tErrors;
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [suspect, setSuspect] = useState<QuickbooksSuspectSyncs | null>(null);
  const serverTexts = useServerTexts(Boolean(data?.recentSyncs?.length));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const dash = await api.billing.quickbooksDashboard();
      setData(dash);
      if (dash?.connected) {
        // Read-only history check; a failure here must not hide the dashboard.
        api.billing.quickbooksSuspectSyncs().then(setSuspect).catch(() => setSuspect(null));
      }
    } catch (err: any) {
      toast.error(errorText(err, errorsRef.current, { fallback: textRef.current('loadFailed') }));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const p = new URLSearchParams(window.location.search);
    const qb = p.get('qb');
    if (qb === 'connected') toast.success(textRef.current('connected'));
    else if (qb === 'error') toast.error(textRef.current('connectionFailed', { reason: p.get('reason') || '' }));
    if (qb) window.history.replaceState(null, '', '/dashboard/admin');
  }, [load]);

  async function connect() {
    setBusy(true);
    try {
      const { url } = await api.billing.quickbooksAuthorizeUrl();
      window.location.href = url;
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: text('startFailed') }));
      setBusy(false);
    }
  }
  async function disconnect() {
    if (!(await confirmDialog({
      title: text('disconnectDialog.title'),
      description: text('disconnectDialog.description'),
      confirmText: text('disconnectDialog.confirm'),
      destructive: true,
    }))) return;
    setBusy(true);
    try { await api.billing.quickbooksDisconnect(); toast.success(text('disconnected')); await load(); }
    catch (err: any) { toast.error(errorText(err, tErrors)); } finally { setBusy(false); }
  }
  async function toggleAuto() {
    setBusy(true);
    try { const r = await api.billing.quickbooksSetAutoCreate(!data.autoCreate); setData({ ...data, autoCreate: r.autoCreate }); }
    catch (err: any) { toast.error(errorText(err, tErrors)); } finally { setBusy(false); }
  }
  async function retrySync(l: any) {
    if (!(await confirmDialog({
      title: text('retryDialog.title'),
      description: text('retryDialog.description', { invoice: String(l.invoiceId), amount: money(l.amountCents, l.currency) }),
      confirmText: text('retryDialog.confirm'),
    }))) return;
    setRetryingId(l.id);
    try {
      const r = await api.billing.quickbooksRetrySync(l.id);
      toast.success(r.outcome === 'created' ? text('receiptCreated') : text('alreadyInQuickbooks'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: text('retryFailed') }));
    } finally {
      setRetryingId(null);
      await load();
    }
  }
  async function runTest() {
    if (!(await confirmDialog({
      title: text('testDialog.title'),
      description: text('testDialog.description'),
      confirmText: text('testDialog.confirm'),
    }))) return;
    setTesting(true);
    try {
      const r = await api.billing.quickbooksTest();
      toast.success(text('testCreated', { number: String(r.docNumber || r.id) }));
      await load();
      if (r.url) window.open(r.url, '_blank');
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: text('testFailed') }));
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return <div className="flex justify-center py-10"><div className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-foreground" /></div>;
  }
  if (!data) return null;

  // Not connected / not configured states
  if (!data.connected) {
    return (
      <div className="space-y-4">
        <Header />
        {!data.configured ? (
          <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
            <p className="font-medium text-warning-text">{text('notConfigured')}</p>
            <p className="mt-1 text-muted-foreground">{text('notConfiguredHint')}</p>
          </div>
        ) : (
          <div>
            <Button onClick={connect} disabled={busy}>{busy ? text('redirecting') : text('connect')}</Button>
          </div>
        )}
      </div>
    );
  }

  const s = data.summary || {};
  const live = data.live || {};

  return (
    <div className="space-y-6">
      <Header />

      {/* Connection banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-success-text">
          <span className="h-2 w-2 shrink-0 rounded-full bg-success" />
          {data.companyName || live.company?.name
            ? text.rich('connectedTo', { company: data.companyName || live.company?.name, b: (c) => <strong>{c}</strong> })
            : text.rich('connectedToYours', { b: (c) => <strong>{c}</strong> })}
          <span className="text-muted-foreground">· {data.environment} · {text('since', { date: fmtDate(data.connectedAt) })}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={runTest} disabled={testing}>{testing ? text('creating') : text('runTest')}</Button>
          <Button variant="outline" size="sm" onClick={load} disabled={busy}>{text('refresh')}</Button>
          <Button variant="outline" size="sm" onClick={connect} disabled={busy}>{text('reconnect')}</Button>
          <Button variant="destructive" size="sm" onClick={disconnect} disabled={busy}>{text('disconnect')}</Button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={text('stats.inQuickbooks')} value={formatNumber(s.success ?? 0)} tone="emerald" />
        <Stat label={text('stats.deleted')} value={formatNumber(s.deleted ?? 0)} />
        <Stat label={text('stats.failed')} value={formatNumber(s.failed ?? 0)} tone={s.failed ? 'red' : undefined} />
        <Stat label={text('stats.total')} value={money(s.totalAmountCents ?? 0)} />
      </div>

      {/* Auto-create toggle */}
      <label className="flex items-center justify-between gap-3 rounded-lg border p-4">
        <div>
          <p className="text-sm font-medium text-foreground">{text('autoCreate')}</p>
          <p className="text-xs text-muted-foreground">{text('autoCreateHint', { date: fmtDate(s.lastSyncAt) })}</p>
        </div>
        <button aria-label={text('autoCreateLabel')} type="button" role="switch" aria-checked={data.autoCreate} disabled={busy} onClick={toggleAuto}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${data.autoCreate ? 'bg-primary' : 'bg-muted'}`}>
          <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-background transition-transform ${data.autoCreate ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
      </label>

      {/* Live QuickBooks Sales Receipts */}
      <section className="rounded-lg border">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h3 className="text-sm font-semibold">{text('receiptsTitle')} {live.company?.name ? `· ${live.company.name}` : ''}</h3>
          {live.available && <span className="text-xs text-muted-foreground">{text('shown', { count: live.salesReceiptCount })} · {dollars(live.salesReceiptTotal)}</span>}
        </div>
        {!live.available ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">
            {live.error ? text('liveUnavailableReason', { error: live.error }) : text('liveUnavailable')}
          </p>
        ) : live.salesReceipts.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">{text('noReceipts')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm max-lg:min-w-[46rem]">
              <thead><tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2">{text('columns.date')}</th><th className="px-4 py-2">{text('columns.docNumber')}</th><th className="px-4 py-2">{text('columns.customer')}</th>
                <th className="px-4 py-2 text-right">{text('columns.amount')}</th><th className="px-4 py-2">{text('columns.note')}</th><th className="px-4 py-2"></th>
              </tr></thead>
              <tbody>
                {live.salesReceipts.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="px-4 py-2">{formatDateInputValue(r.txnDate) || r.txnDate || '—'}</td>
                    <td className="px-4 py-2 font-mono text-xs">{r.docNumber || r.id}</td>
                    <td className="px-4 py-2">{r.customer || '—'}</td>
                    <td className="px-4 py-2 text-right font-medium">{dollars(r.total, r.currency)}</td>
                    <td className="px-4 py-2 max-w-[260px] truncate text-xs text-muted-foreground" title={r.privateNote || ''}>{r.privateNote || '—'}</td>
                    <td className="px-4 py-2 text-right"><a href={r.url} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">{text('openInQuickbooks')}</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Past syncs recorded as success without a receipt (read-only) */}
      {suspect && suspect.count > 0 && (
        <section className="rounded-lg border border-warning/40 bg-warning/10">
          <div className="border-b border-warning/40 px-4 py-3">
            <h3 className="text-sm font-semibold text-warning-text">
              {text('suspect.title', { count: suspect.count, amount: money(suspect.totalAmountCents) })}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {text('suspect.description')}
              {suspect.shown < suspect.count ? ` ${text('suspect.latest', { count: suspect.shown })}` : ''}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm max-lg:min-w-[46rem]">
              <thead><tr className="border-b border-warning/40 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2">{text('columns.when')}</th><th className="px-4 py-2">{text('columns.invoice')}</th><th className="px-4 py-2">{text('columns.customer')}</th>
                <th className="px-4 py-2 text-right">{text('columns.amount')}</th><th className="px-4 py-2">{text('columns.note')}</th><th className="px-4 py-2">intuit_tid</th>
              </tr></thead>
              <tbody>
                {suspect.rows.map((r) => (
                  <tr key={r.id} className="border-b border-warning/20 last:border-0">
                    <td className="px-4 py-2">{fmtDate(r.createdAt)}</td>
                    <td className="px-4 py-2 text-xs"><CopyableId value={r.invoiceId} label={text('invoiceId')} /></td>
                    <td className="px-4 py-2">{r.customerName || '—'}</td>
                    <td className="px-4 py-2 text-right font-medium">{money(r.amountCents, r.currency)}</td>
                    <td className="px-4 py-2 text-xs text-muted-foreground">{r.hasReceiptElsewhere ? text('suspect.receiptElsewhere') : text('suspect.noReceipt')}</td>
                    <td className="px-4 py-2 text-xs"><CopyableId value={r.intuitTid} label={text('intuitId')} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Local sync log (incl. failures) */}
      <section className="rounded-lg border">
        <div className="border-b px-4 py-3"><h3 className="text-sm font-semibold">{text('activity')}</h3></div>
        {(!data.recentSyncs || data.recentSyncs.length === 0) ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">{text('noActivity')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm max-lg:min-w-[46rem]">
              <thead><tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2">{text('columns.when')}</th><th className="px-4 py-2">{text('columns.customer')}</th><th className="px-4 py-2 text-right">{text('columns.amount')}</th>
                <th className="px-4 py-2">{text('columns.status')}</th><th className="px-4 py-2">{text('columns.receipt')}</th><th className="px-4 py-2">intuit_tid</th>
              </tr></thead>
              <tbody>
                {data.recentSyncs.map((l: any) => (
                  <tr key={l.id} className="border-b last:border-0">
                    <td className="px-4 py-2">{fmtDate(l.createdAt)}</td>
                    <td className="px-4 py-2">{l.customerName || '—'}</td>
                    <td className="px-4 py-2 text-right font-medium">{money(l.amountCents, l.currency)}</td>
                    <td className="px-4 py-2">
                      {l.status === 'success'
                        ? <span className="rounded-xs bg-success/15 px-2 py-0.5 text-xs text-success-text">{text('status.success')}</span>
                        : l.status === 'deleted'
                        ? <span className="rounded-xs bg-muted px-2 py-0.5 text-xs text-muted-foreground">{text('status.deleted')}</span>
                        : <span className="rounded-xs bg-danger/15 px-2 py-0.5 text-xs text-danger-text" title={l.error ? serverTexts.text(l.error, l.errorCode) : ''}>{text('status.failed')}</span>}
                      {l.status === 'failed' && (
                        <p className="mt-1 max-w-[320px] break-words text-xs text-danger-text">{l.error ? serverTexts.text(l.error, l.errorCode) : text('noReason')}</p>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {l.url ? <a href={l.url} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">{text('openInQuickbooks')}</a> : '—'}
                      {l.status === 'failed' && (
                        <div className="mt-1">
                          <Button variant="outline" size="sm" onClick={() => retrySync(l)} disabled={retryingId !== null}>
                            {retryingId === l.id ? text('retrying') : text('retry')}
                          </Button>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2 text-xs"><CopyableId value={l.intuitTid} label={text('intuitId')} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Header() {
  const text = useTranslations('consoleQuickbooks');
  return (
    <div>
      {/* i18n-lint-disable-next-line -- product name */}
      <h2 className="text-lg font-semibold text-foreground">QuickBooks</h2>
      <p className="text-sm text-muted-foreground">
        {text.rich('intro', { b: (c) => <strong>{c}</strong> })}
      </p>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'emerald' | 'red' }) {
  const color = tone === 'emerald' ? 'text-success-text' : tone === 'red' ? 'text-danger-text' : 'text-foreground';
  return (
    <div className="rounded-lg border p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${color}`}>{value}</p>
    </div>
  );
}
