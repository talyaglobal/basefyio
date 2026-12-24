'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';
import { Copy, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { CustomDomain, CustomDomainStatus, CustomDomainsOverview } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { formatMoney } from '@/lib/billing-summary';
import { formatDateTime } from '@/lib/format';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

const STATUS: Record<CustomDomainStatus, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  pending_dns: 'warning',
  verified: 'info',
  issuing: 'info',
  active: 'success',
  failed: 'danger',
};

/** What the status means for the customer, in one sentence. */
function statusHelp(d: CustomDomain, overview: CustomDomainsOverview, t: Translator<'projectSettings.customDomains'>): string {
  switch (d.status) {
    case 'pending_dns':
      return d.kind === 'platform' ? t('help.platform') : t('help.records');
    case 'verified':
      return overview.provisioner === 'manual' ? t('help.manual') : t('help.verified');
    case 'issuing':
      return t('help.issuing');
    case 'active':
      return t('help.active', { hostname: d.hostname });
    case 'failed':
      return t('help.failed');
  }
}

/**
 * Project settings: hostnames of the project's own that serve its API (feedback #1). Hidden while the
 * deployment does not offer custom domains.
 */
export function CustomDomainsCard({ projectId }: { projectId: string }) {
  const t = useTranslations('projectSettings.customDomains');
  const tErrors = useTranslations('errors');
  const serverTexts = useServerTexts();
  const [overview, setOverview] = useState<CustomDomainsOverview | null>(null);
  const [hostname, setHostname] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api.customDomains
      .list(projectId)
      .then(setOverview)
      // A failed refresh keeps the domains on screen; before the first answer there is nothing to show.
      .catch(() => undefined);
  }, [projectId]);

  useLiveArea({ project: projectId }, ['custom-domains'], load);
  useEffect(load, [load]);

  if (!overview || !overview.enabled) return null;

  function copy(text: string) {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(t('copied')),
      () => toast.error(t('copyFailed')),
    );
  }

  const replace = (d: CustomDomain) =>
    setOverview((o) => (o ? { ...o, domains: o.domains.map((x) => (x.id === d.id ? d : x)) } : o));

  async function add() {
    setBusy('add');
    try {
      const d = await api.customDomains.add(projectId, hostname.trim());
      setOverview((o) => (o ? { ...o, domains: [...o.domains.filter((x) => x.id !== d.id), d] } : o));
      setHostname('');
      toast.success(t('added', { hostname: d.hostname }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('addFailed') }));
    } finally {
      setBusy(null);
    }
  }

  async function verify(d: CustomDomain) {
    setBusy(d.id);
    try {
      const next = await api.customDomains.verify(projectId, d.id);
      replace(next);
      if (next.status === d.status && next.lastError) toast.message(serverTexts.text(next.lastError, next.lastErrorCode));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('checkFailed') }));
    } finally {
      setBusy(null);
    }
  }

  async function remove(d: CustomDomain) {
    const ok = await confirmDialog({
      title: t('removeTitle', { hostname: d.hostname }),
      description: d.status === 'active' ? t('removeActive') : t('removeOther'),
      confirmText: t('removeConfirm'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(d.id);
    try {
      await api.customDomains.remove(projectId, d.id);
      setOverview((o) => (o ? { ...o, domains: o.domains.filter((x) => x.id !== d.id) } : o));
      toast.success(t('removed', { hostname: d.hostname }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('removeFailed') }));
    } finally {
      setBusy(null);
    }
  }

  const atLimit = overview.domains.length >= overview.maxPerProject;
  const canAdd = overview.planAllows && overview.canManage && !atLimit;
  const example = overview.platformSuffix ? t('exampleWithSuffix', { suffix: overview.platformSuffix }) : 'api.example.com';

  return (
    <section className="space-y-4 rounded-md border bg-card p-6" data-tour="project-settings-domains">
      <div>
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <p className="text-sm text-muted-foreground">
          {t('intro', { max: String(overview.maxPerProject) })}
          {overview.priceMonthlyCents != null && (
            <> {t('price', { price: formatMoney(overview.priceMonthlyCents, 'usd') })}</>
          )}
        </p>
      </div>

      {!overview.planAllows && (
        <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          {overview.planMessage}{' '}
          <Link href="/dashboard/feedbacks" className="underline underline-offset-2">
            {t('sendRequest')}
          </Link>
        </p>
      )}

      {overview.domains.length > 0 && (
        <ul className="space-y-3">
          {overview.domains.map((d) => {
            const variant = STATUS[d.status];
            return (
              <li key={d.id} className="space-y-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono text-sm">{d.hostname}</span>
                    <Badge variant={variant}>{t(`status.${d.status}`)}</Badge>
                  </div>
                  {overview.canManage && (
                    <div className="flex gap-2">
                      {d.status !== 'active' && (
                        <Button size="sm" variant="outline" onClick={() => void verify(d)} disabled={busy !== null}>
                          {busy === d.id ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
                          {t('verify')}
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => void remove(d)} disabled={busy !== null} aria-label={t('removeLabel', { hostname: d.hostname })}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{statusHelp(d, overview, t)}</p>
                {d.lastError && d.status !== 'active' && (
                  <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs">{serverTexts.text(d.lastError, d.lastErrorCode)}</p>
                )}
                {d.records.length > 0 && d.status !== 'active' && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="text-muted-foreground">
                        <tr>
                          <th className="py-1 pr-3 font-medium">{t('column.type')}</th>
                          <th className="py-1 pr-3 font-medium">{t('column.name')}</th>
                          <th className="py-1 pr-3 font-medium">{t('column.value')}</th>
                          <th className="py-1 font-medium">
                            <span className="sr-only">{t('column.copy')}</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.records.map((r) => {
                          const found = r.type === 'TXT' ? d.lastCheck?.txt : d.lastCheck?.route;
                          return (
                            <tr key={r.type} className="border-t align-top" title={r.purpose}>
                              <td className="py-1.5 pr-3 font-mono">
                                {r.type}
                                {d.lastCheck && <span className="ml-1 text-muted-foreground">{found ? t('found') : t('notFound')}</span>}
                              </td>
                              <td className="break-all py-1.5 pr-3 font-mono">{r.name}</td>
                              <td className="break-all py-1.5 pr-3 font-mono">{r.value}</td>
                              <td className="py-1.5">
                                <Button size="sm" variant="ghost" onClick={() => copy(r.value)} aria-label={t('copyValue', { type: r.type })}>
                                  <Copy className="h-3.5 w-3.5" />
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('proxyNote')}
                    </p>
                  </div>
                )}
                {d.lastCheckedAt && (
                  <p className="text-xs text-muted-foreground">{t('lastChecked', { date: formatDateTime(d.lastCheckedAt) })}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {overview.planAllows && overview.canManage && (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (hostname.trim() && canAdd) void add();
          }}
        >
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="custom-domain-host">{t('hostname')}</Label>
            <Input
              id="custom-domain-host"
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              placeholder={example}
              autoComplete="off"
              spellCheck={false}
              disabled={busy !== null || atLimit}
            />
          </div>
          <Button type="submit" disabled={busy !== null || !hostname.trim() || !canAdd}>
            {busy === 'add' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {t('add')}
          </Button>
        </form>
      )}
      {atLimit && overview.planAllows && (
        <p className="text-xs text-muted-foreground">{t('atLimit')}</p>
      )}
      {!overview.canManage && overview.planAllows && (
        <p className="text-xs text-muted-foreground">{t('readOnly')}</p>
      )}
    </section>
  );
}
