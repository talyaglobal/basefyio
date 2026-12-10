'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Receipt } from 'lucide-react';
import { api } from '@/lib/api';
import { useDashboard, useOrgNoun, orgPath } from '@/app/dashboard/layout';
import type { Team } from '@/lib/types';
import { formatDate } from '@/lib/format';
import {
  INVOICE_PAGE_LIMIT,
  billingFailure,
  formatMoney,
  invoiceStatusLabel,
  isGrandfathered,
  summarizeBilling,
  type OrgBillingResult,
  type SummaryRow,
} from '@/lib/billing-summary';
import { PageHeader } from '@/components/ui/page-header';
import { StatStrip, StatTile } from '@/components/ui/stat-tile';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';

/** Organizations loaded at once: each one costs two requests that reach the payment provider. */
const CONCURRENCY = 4;

async function loadOrganization(teamId: string): Promise<OrgBillingResult> {
  const [subscription, invoices] = await Promise.allSettled([
    api.billing.subscription(teamId),
    api.billing.invoices(teamId),
  ]);
  if (subscription.status === 'fulfilled' && invoices.status === 'fulfilled' && subscription.value) {
    const ok = { state: 'ok' as const, subscription: subscription.value, invoices: invoices.value || [] };
    if (!isGrandfathered(subscription.value)) return ok;
    // A failed cost read must not show as nothing owed.
    try {
      const costs = await api.billing.projectCosts(teamId);
      return { ...ok, usage: Math.round(costs.totals.amountUsd * 100) };
    } catch (err) {
      return billingFailure([err]);
    }
  }
  return billingFailure(
    [subscription, invoices].map((r) => (r.status === 'rejected' ? r.reason : null)),
  );
}

const ATTENTION = {
  suspended: { variant: 'danger', label: 'Suspended' },
  'payment-failed': { variant: 'warning', label: 'Payment failed' },
  'no-payment-method': { variant: 'warning', label: 'No payment method' },
} as const;

function invoiceStatusVariant(status: string) {
  const s = (status || '').toLowerCase();
  if (s === 'paid') return 'success';
  if (s === 'payment_failed' || s === 'uncollectible' || s === 'unpaid') return 'danger';
  if (s === 'open' || s === 'draft') return 'warning';
  return 'neutral';
}

/**
 * Billing across every organization the user belongs to. Read only: paying, cards and plan
 * changes stay on each organization's own page. The server decides per organization what
 * may be read.
 */
export function AllOrganizationsBilling() {
  const { teams, refreshKey, activeTeamId, setActiveTeamId, setViewTeamId, features, featuresLoaded } = useDashboard();
  const { nouns, noun, lower, lowers } = useOrgNoun();
  const router = useRouter();
  const [results, setResults] = useState<Record<string, OrgBillingResult>>({});

  const organizations = useMemo(() => [...teams].sort((a, b) => a.name.localeCompare(b.name)), [teams]);
  const ids = organizations.map((t) => t.id).join(',');

  const load = useCallback(async (teamId: string) => {
    const result = await loadOrganization(teamId);
    setResults((prev) => ({ ...prev, [teamId]: result }));
  }, []);

  // A refresh keeps the figures on screen until the new ones arrive.
  const generation = useRef(0);
  useEffect(() => {
    const mine = ++generation.current;
    const queue = ids ? ids.split(',') : [];
    const worker = async () => {
      while (mine === generation.current) {
        const next = queue.shift();
        if (!next) return;
        await load(next);
      }
    };
    for (let i = 0; i < CONCURRENCY; i++) void worker();
    return () => {
      generation.current++;
    };
  }, [ids, refreshKey, load]);

  const retry = (teamId: string) => {
    setResults((prev) => ({ ...prev, [teamId]: { state: 'loading' } }));
    void load(teamId);
  };

  const summary = summarizeBilling(organizations, results);
  const failedIds = summary.rows.filter((r) => r.state === 'failed').map((r) => r.organization.id);

  // Without the organization pages there is no address per organization: choose it, then
  // this page shows its billing.
  async function openWithoutAddress(teamId: string) {
    try {
      if (teamId !== activeTeamId) {
        await api.teams.setActive(teamId);
        setActiveTeamId(teamId);
      }
      setViewTeamId(teamId);
      router.push('/dashboard/billing');
    } catch (err: any) {
      toast.error(err.message || `Could not switch ${lower}`);
    }
  }

  const organizationLink = (team: Team, children: React.ReactNode, label?: string) =>
    features.organizations_ui ? (
      <Link href={orgPath(team, '/billing')} aria-label={label} className="font-medium underline-offset-2 hover:underline">
        {children}
      </Link>
    ) : (
      <button
        type="button"
        disabled={!featuresLoaded}
        aria-label={label}
        onClick={() => void openWithoutAddress(team.id)}
        className="text-left font-medium underline-offset-2 hover:underline"
      >
        {children}
      </button>
    );

  const outstandingCell = (row: SummaryRow<Team>) => {
    if (row.state === 'loading') return <Skeleton className="ml-auto h-3 w-16" />;
    if (row.state === 'no-access') return <span className="text-muted-foreground">No billing access</span>;
    if (row.state === 'failed') {
      return (
        <span className="inline-flex items-center gap-2">
          <span className="text-danger-text">Failed to load</span>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Retry ${row.organization.name}`}
            onClick={() => retry(row.organization.id)}
          >
            Retry
          </Button>
        </span>
      );
    }
    if (!row.outstanding.length) return formatMoney(0, 'usd');
    return (
      <>
        {row.outstanding.map((m) => (
          <div key={m.currency}>{formatMoney(m.amount, m.currency)}</div>
        ))}
        {row.usage > 0 && <div className="text-xs text-muted-foreground">usage, not invoiced</div>}
      </>
    );
  };

  const missing = [
    summary.failed > 0 && `${summary.failed} ${summary.failed === 1 ? lower : lowers} failed to load.`,
    summary.truncated > 0 &&
      `Only the latest ${INVOICE_PAGE_LIMIT} invoices are counted for ${summary.truncated} ${summary.truncated === 1 ? lower : lowers}.`,
  ].filter(Boolean);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Billing"
        description={`All ${lowers}. Pick one to pay, manage cards or change its plan.`}
      />

      {summary.loading === 0 && missing.length > 0 && (
        <Alert
          variant="warning"
          title="Totals are incomplete."
          action={
            failedIds.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => failedIds.forEach(retry)}>
                Retry
              </Button>
            )
          }
        >
          {missing.join(' ')}
        </Alert>
      )}

      {summary.loading > 0 ? (
        <StatStrip>
          {['monthly', 'invoiced', 'paid', 'outstanding'].map((k) => (
            <StatTile key={k} label={k} value="" loading />
          ))}
        </StatStrip>
      ) : summary.loaded === 0 ? (
        <Alert variant="neutral" title="No totals to show.">
          {summary.failed > 0 ? 'Nothing could be loaded.' : `You do not have billing access in any of your ${lowers}.`}
        </Alert>
      ) : (
        summary.totals.map((t) => (
          <section key={t.currency} className="space-y-2" aria-label={`Totals in ${t.currency.toUpperCase()}`}>
            {summary.totals.length > 1 && (
              <h2 className="text-body-sm font-medium text-muted-foreground">{t.currency.toUpperCase()}</h2>
            )}
            <StatStrip>
              {(
                [
                  ['Monthly plan cost', t.monthly],
                  ['Invoiced', t.invoiced],
                  ['Paid', t.paid],
                  ['Outstanding', t.outstanding],
                ] as const
              ).map(([label, amount]) => (
                <StatTile
                  key={label}
                  label={label}
                  value={amount === null ? '—' : formatMoney(amount, t.currency)}
                  delta={summary.complete ? undefined : 'Incomplete'}
                  trend="flat"
                />
              ))}
            </StatStrip>
          </section>
        ))
      )}

      {summary.loading === 0 && summary.usage > 0 && (
        <p className="text-sm text-muted-foreground">
          Outstanding includes {formatMoney(summary.usage, 'usd')} of project usage this period on Grandfathered
          plans. It is not invoiced.
        </p>
      )}

      {summary.noAccess > 0 && summary.loaded > 0 && (
        <p className="text-sm text-muted-foreground">
          Totals leave out {summary.noAccess} {summary.noAccess === 1 ? lower : lowers} without billing access.
        </p>
      )}

      <div className="rounded-xl border bg-card p-6">
        <h2 className="mb-4 text-lg font-semibold text-foreground">{nouns}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="pb-3 pr-4 font-medium">{noun}</th>
                <th className="pb-3 pr-4 font-medium">Plan</th>
                <th className="pb-3 pr-4 text-right font-medium">Outstanding</th>
                <th className="pb-3 text-right font-medium">Billing</th>
              </tr>
            </thead>
            <tbody>
              {summary.rows.map((row) => (
                <tr key={row.organization.id} className="border-b last:border-0">
                  <td className="py-3 pr-4">{organizationLink(row.organization, row.organization.name)}</td>
                  <td className="py-3 pr-4">
                    <span className="flex flex-wrap items-center gap-2">
                      {row.planLabel ?? '—'}
                      {row.attention && (
                        <Badge variant={ATTENTION[row.attention].variant}>{ATTENTION[row.attention].label}</Badge>
                      )}
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-right tabular-nums">{outstandingCell(row)}</td>
                  <td className="py-3 text-right">
                    {organizationLink(row.organization, 'Open', `Open billing for ${row.organization.name}`)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-xl border bg-card p-6">
        <h2 className="mb-4 text-lg font-semibold text-foreground">Invoices</h2>
        {summary.failed > 0 && (
          <p className="mb-3 text-sm text-muted-foreground">
            Invoices of {lowers} that failed to load are not listed.
          </p>
        )}
        {summary.invoices.length === 0 ? (
          summary.loading > 0 ? (
            <Skeleton className="h-16 w-full" />
          ) : (
            <EmptyState icon={Receipt} title="No invoices to show" dashed />
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="pb-3 pr-4 font-medium">Date</th>
                  <th className="pb-3 pr-4 font-medium">{noun}</th>
                  <th className="pb-3 pr-4 font-medium">Invoice</th>
                  <th className="pb-3 pr-4 text-right font-medium">Amount</th>
                  <th className="pb-3 pr-4 text-right font-medium">Paid</th>
                  <th className="pb-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {summary.invoices.map((inv) => (
                  <tr key={inv.id} className="border-b last:border-0">
                    <td className="whitespace-nowrap py-3 pr-4">{formatDate(inv.createdAt)}</td>
                    <td className="py-3 pr-4">{organizationLink(inv.organization, inv.organization.name)}</td>
                    <td className="py-3 pr-4 font-mono text-xs">{inv.stripeInvoiceId || inv.id.slice(0, 8)}</td>
                    <td className="py-3 pr-4 text-right tabular-nums">{formatMoney(inv.amountDue, inv.currency || 'usd')}</td>
                    <td className="py-3 pr-4 text-right tabular-nums">{formatMoney(inv.amountPaid, inv.currency || 'usd')}</td>
                    <td className="py-3">
                      <Badge variant={invoiceStatusVariant(inv.status)}>{invoiceStatusLabel(inv.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
