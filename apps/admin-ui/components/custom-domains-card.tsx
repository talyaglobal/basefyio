'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Copy, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { CustomDomain, CustomDomainStatus, CustomDomainsOverview } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { formatDateTime } from '@/lib/format';

const STATUS: Record<CustomDomainStatus, { label: string; variant: 'success' | 'warning' | 'danger' | 'info' | 'neutral' }> = {
  pending_dns: { label: 'Waiting for DNS', variant: 'warning' },
  verified: { label: 'Verified', variant: 'info' },
  issuing: { label: 'Issuing certificate', variant: 'info' },
  active: { label: 'Active', variant: 'success' },
  failed: { label: 'Failed', variant: 'danger' },
};

/** What the status means for the customer, in one sentence. */
function statusHelp(d: CustomDomain, overview: CustomDomainsOverview): string {
  switch (d.status) {
    case 'pending_dns':
      return d.kind === 'platform'
        ? 'The platform is checking that the name resolves. Press Verify to check again.'
        : 'Set the records below at your DNS provider, then press Verify. Changes can take a few minutes to an hour to appear.';
    case 'verified':
      return overview.provisioner === 'manual'
        ? 'Ownership is confirmed. The platform team issues the certificate next; the domain becomes active when it is ready.'
        : 'Ownership is confirmed. The certificate is requested next.';
    case 'issuing':
      return 'The certificate is being issued. This usually takes a minute or two. Press Verify to refresh.';
    case 'active':
      return `The API answers on https://${d.hostname} with its own certificate.`;
    case 'failed':
      return 'Check the records below and press Verify to try again.';
  }
}

function copy(text: string) {
  void navigator.clipboard.writeText(text).then(
    () => toast.success('Copied'),
    () => toast.error('Could not copy'),
  );
}

/**
 * Project settings: hostnames of the project's own that serve its API (feedback #1). Hidden while the
 * deployment does not offer custom domains.
 */
export function CustomDomainsCard({ projectId }: { projectId: string }) {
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

  const replace = (d: CustomDomain) =>
    setOverview((o) => (o ? { ...o, domains: o.domains.map((x) => (x.id === d.id ? d : x)) } : o));

  async function add() {
    setBusy('add');
    try {
      const d = await api.customDomains.add(projectId, hostname.trim());
      setOverview((o) => (o ? { ...o, domains: [...o.domains.filter((x) => x.id !== d.id), d] } : o));
      setHostname('');
      toast.success(`${d.hostname} added. Set its DNS records next.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not add the domain');
    } finally {
      setBusy(null);
    }
  }

  async function verify(d: CustomDomain) {
    setBusy(d.id);
    try {
      const next = await api.customDomains.verify(projectId, d.id);
      replace(next);
      if (next.status === d.status && next.lastError) toast.message(next.lastError);
    } catch (err: any) {
      toast.error(err?.message || 'Could not check the domain');
    } finally {
      setBusy(null);
    }
  }

  async function remove(d: CustomDomain) {
    const ok = await confirmDialog({
      title: `Remove ${d.hostname}?`,
      description:
        d.status === 'active'
          ? 'The API stops answering on this hostname and its certificate is deleted. Applications that use it will fail until they switch to another URL.'
          : 'The domain and its verification token are deleted.',
      confirmText: 'Remove domain',
      destructive: true,
    });
    if (!ok) return;
    setBusy(d.id);
    try {
      await api.customDomains.remove(projectId, d.id);
      setOverview((o) => (o ? { ...o, domains: o.domains.filter((x) => x.id !== d.id) } : o));
      toast.success(`${d.hostname} removed`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not remove the domain');
    } finally {
      setBusy(null);
    }
  }

  const atLimit = overview.domains.length >= overview.maxPerProject;
  const canAdd = overview.planAllows && overview.canManage && !atLimit;
  const example = overview.platformSuffix ? `api.example.com or yourname.${overview.platformSuffix}` : 'api.example.com';

  return (
    <section className="space-y-4 rounded-md border bg-card p-6" data-tour="project-settings-domains">
      <div>
        <h2 className="text-lg font-semibold">Custom domains</h2>
        <p className="text-sm text-muted-foreground">
          Serve this project&apos;s API on a hostname of your own, with its own TLS certificate. You prove that you
          control the hostname with a DNS record before any certificate is requested. Up to {overview.maxPerProject}{' '}
          domains per project.
          {overview.priceMonthlyCents != null && (
            <> Each domain costs ${(overview.priceMonthlyCents / 100).toFixed(2)} per month.</>
          )}
        </p>
      </div>

      {!overview.planAllows && (
        <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          {overview.planMessage}{' '}
          <Link href="/dashboard/feedbacks" className="underline underline-offset-2">
            Send a request
          </Link>
        </p>
      )}

      {overview.domains.length > 0 && (
        <ul className="space-y-3">
          {overview.domains.map((d) => {
            const s = STATUS[d.status];
            return (
              <li key={d.id} className="space-y-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono text-sm">{d.hostname}</span>
                    <Badge variant={s.variant}>{s.label}</Badge>
                  </div>
                  {overview.canManage && (
                    <div className="flex gap-2">
                      {d.status !== 'active' && (
                        <Button size="sm" variant="outline" onClick={() => void verify(d)} disabled={busy !== null}>
                          {busy === d.id ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
                          Verify
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => void remove(d)} disabled={busy !== null} aria-label={`Remove ${d.hostname}`}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{statusHelp(d, overview)}</p>
                {d.lastError && d.status !== 'active' && (
                  <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs">{d.lastError}</p>
                )}
                {d.records.length > 0 && d.status !== 'active' && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="text-muted-foreground">
                        <tr>
                          <th className="py-1 pr-3 font-medium">Type</th>
                          <th className="py-1 pr-3 font-medium">Name</th>
                          <th className="py-1 pr-3 font-medium">Value</th>
                          <th className="py-1 font-medium">
                            <span className="sr-only">Copy</span>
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
                                {d.lastCheck && <span className="ml-1 text-muted-foreground">{found ? '(found)' : '(not found)'}</span>}
                              </td>
                              <td className="break-all py-1.5 pr-3 font-mono">{r.name}</td>
                              <td className="break-all py-1.5 pr-3 font-mono">{r.value}</td>
                              <td className="py-1.5">
                                <Button size="sm" variant="ghost" onClick={() => copy(r.value)} aria-label={`Copy the ${r.type} value`}>
                                  <Copy className="h-3.5 w-3.5" />
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <p className="mt-1 text-xs text-muted-foreground">
                      If your DNS provider proxies records (for example an orange cloud), set the CNAME to DNS only.
                      Keep the TXT record while the domain is in use.
                    </p>
                  </div>
                )}
                {d.lastCheckedAt && (
                  <p className="text-xs text-muted-foreground">Last checked {formatDateTime(d.lastCheckedAt)}</p>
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
            <Label htmlFor="custom-domain-host">Hostname</Label>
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
            Add domain
          </Button>
        </form>
      )}
      {atLimit && overview.planAllows && (
        <p className="text-xs text-muted-foreground">This project has the most domains it can have. Remove one to add another.</p>
      )}
      {!overview.canManage && overview.planAllows && (
        <p className="text-xs text-muted-foreground">Your role can see these domains but not change them.</p>
      )}
    </section>
  );
}
