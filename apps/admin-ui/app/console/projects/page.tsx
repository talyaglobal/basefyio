'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { ArrowDown, ArrowUp, Download, RefreshCw, Search } from 'lucide-react';
import { api } from '@/lib/api';
import type { ConsoleProjectList, ConsoleProjectRow } from '@/lib/console-types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatBytes, formatCount, formatDate, formatUsd } from '@/components/console/format';
import { useTimeAgo } from '@/components/console/console-time';
import { ErrorState, RefreshFailed, PageHeader, Panel, Spinner, StatusBadge, td, tdRight, th, thRight } from '@/components/console/ui';
import { cn } from '@/lib/utils';
import { neutraliseCsvFormula } from '@/lib/csv-download';

type SortKey = 'name' | 'created' | 'db' | 'storage' | 'total' | 'buckets' | 'api' | 'egress' | 'cost' | 'price';

const SORTERS: Record<SortKey, (p: ConsoleProjectRow) => number | string> = {
  name: (p) => p.name.toLowerCase(),
  created: (p) => p.createdAt,
  db: (p) => p.dbSizeBytes,
  storage: (p) => p.storageBytes,
  total: (p) => p.dbSizeBytes + p.storageBytes,
  buckets: (p) => p.bucketCount ?? -1,
  api: (p) => p.apiRequests,
  egress: (p) => p.bandwidthBytes,
  cost: (p) => p.cost?.projectedRawUsd ?? -1,
  price: (p) => p.cost?.projectedPricedUsd ?? -1,
};

// PAUSED is the deactivated state; the legacy DEACTIVATED rows read the same word
// and are listed under the same chip.
const STATUSES = ['ALL', 'ACTIVE', 'PAUSED', 'DELETED'] as const;

export default function ConsoleProjectsPage() {
  const timeAgo = useTimeAgo();
  const t = useTranslations('consoleProjects.list');
  const tErrors = useTranslations('errors');
  const [data, setData] = useState<ConsoleProjectList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('ALL');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'cost', desc: true });

  const includeDeleted = status === 'DELETED';
  const latest = useRef(0);
  /** Which list `data` holds: the default one has no deleted projects in it. */
  const [holdsDeleted, setHoldsDeleted] = useState(false);
  const load = useCallback(async () => {
    const seq = ++latest.current;
    setLoading(true);
    setError(null);
    try {
      const next = await api.console.projects(includeDeleted);
      if (seq !== latest.current) return;
      setData(next);
      setHoldsDeleted(includeDeleted);
    } catch (err: any) {
      if (seq !== latest.current) return;
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    } finally {
      if (seq === latest.current) setLoading(false);
    }
  }, [includeDeleted]);

  useEffect(() => {
    load();
  }, [load]);

  // Links from elsewhere in the console (a team in the plan mix) arrive with ?q=.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q');
    if (q) setQuery(q);
  }, []);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const filtered = data.projects.filter((p) => {
      const state = p.status === 'DEACTIVATED' ? 'PAUSED' : p.status;
      if (status !== 'ALL' && state !== status) return false;
      if (!q) return true;
      return [p.name, p.slug, p.team.name, p.owner?.email ?? '', p.owner?.name ?? '']
        .some((s) => s.toLowerCase().includes(q));
    });
    const key = SORTERS[sort.key];
    return filtered.sort((a, b) => {
      const va = key(a);
      const vb = key(b);
      const cmp = va < vb ? -1 : va > vb ? 1 : 0;
      return sort.desc ? -cmp : cmp;
    });
  }, [data, query, status, sort]);

  const totals = useMemo(
    () =>
      rows.reduce(
        (sum, p) => ({
          db: sum.db + p.dbSizeBytes,
          storage: sum.storage + p.storageBytes,
          buckets: sum.buckets + (p.bucketCount ?? 0),
          api: sum.api + p.apiRequests,
          egress: sum.egress + p.bandwidthBytes,
          cost: sum.cost + (p.cost?.projectedRawUsd ?? 0),
          price: sum.price + (p.cost?.projectedPricedUsd ?? 0),
        }),
        { db: 0, storage: 0, buckets: 0, api: 0, egress: 0, cost: 0, price: 0 },
      ),
    [rows],
  );

  function header(label: string, key: SortKey, right = true) {
    const active = sort.key === key;
    const Arrow = sort.desc ? ArrowDown : ArrowUp;
    return (
      <th className={right ? thRight : th}>
        <button
          onClick={() => setSort({ key, desc: active ? !sort.desc : key !== 'name' })}
          className={cn('inline-flex items-center gap-1 uppercase hover:text-foreground', active && 'text-foreground')}
        >
          {label}
          {active && <Arrow className="h-3 w-3" />}
        </button>
      </th>
    );
  }

  function exportCsv() {
    const head = ['project', 'slug', 'status', 'team', 'owner', 'plan', 'db_bytes', 'storage_bytes', 'buckets', 'api_requests', 'egress_bytes', 'tier', 'our_cost_usd_projected', 'price_usd_projected', 'created'];
    const lines = rows.map((p) =>
      [p.name, p.slug, p.status, p.team.name, p.owner?.email ?? '', p.plan?.displayName ?? '', p.dbSizeBytes, p.storageBytes, p.bucketCount ?? '', p.apiRequests, p.bandwidthBytes, p.cost?.computeTier ?? '', p.cost?.projectedRawUsd ?? '', p.cost?.projectedPricedUsd ?? '', p.createdAt]
        // Always quoted, as before; formula cells are neutralised (#586).
        .map((v) => `"${neutraliseCsvFormula(String(v)).replace(/"/g, '""')}"`)
        .join(','),
    );
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `basefyio-projects-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <>
      <PageHeader
        title={t('title')}
        description={
          data
            ? t('description', { shown: rows.length, total: data.projects.length, ago: timeAgo(data.storageMeasuredAt) })
            : t('descriptionEmpty')
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={!rows.length}>
              <Download className="mr-2 h-3.5 w-3.5" />
              {t('csv')}
            </Button>
            <Button variant="outline" size="sm" onClick={load} disabled={loading}>
              <RefreshCw className={cn('mr-2 h-3.5 w-3.5', loading && 'animate-spin')} />
              {t('refresh')}
            </Button>
          </>
        }
      />

      {data && <RefreshFailed message={error} onRetry={load} />}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="pl-8"
          />
        </div>
        <div className="flex rounded-md border bg-card p-0.5">
          {STATUSES.map((s) => (
            <button
              key={s}
              onClick={() => setStatus(s)}
              className={cn(
                'rounded px-2.5 py-1 text-xs font-medium',
                status === s ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`filter.${s}`)}
            </button>
          ))}
        </div>
      </div>

      {loading && !data ? (
        <Spinner />
      ) : error && !data ? (
        <ErrorState message={error} onRetry={load} />
      ) : (
        <Panel flush>
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm">
              <thead className="border-b bg-muted/40">
                <tr>
                  {header(t('columns.project'), 'name', false)}
                  <th className={th}>{t('columns.teamOwner')}</th>
                  <th className={th}>{t('columns.plan')}</th>
                  {header(t('columns.database'), 'db')}
                  {header(t('columns.files'), 'storage')}
                  {header(t('columns.total'), 'total')}
                  {header(t('columns.buckets'), 'buckets')}
                  {header(t('columns.apiRequests'), 'api')}
                  {header(t('columns.egress'), 'egress')}
                  {header(t('columns.costPrice'), 'cost')}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} className="border-b last:border-0 hover:bg-muted/40">
                    <td className={td}>
                      <div className="flex items-center gap-2">
                        {/* No prefetch: one RSC request per visible row (177 on one scroll) is what floods the API. */}
                        <Link href={`/console/projects/${p.id}`} prefetch={false} className="max-w-[16rem] truncate font-medium hover:underline">
                          {p.name}
                        </Link>
                        {p.status !== 'ACTIVE' && <StatusBadge status={p.status} />}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {p.slug} · {formatDate(p.createdAt)}
                      </div>
                    </td>
                    <td className={td}>
                      <div className="max-w-[14rem] truncate">{p.team.name}</div>
                      <div className="max-w-[14rem] truncate text-xs text-muted-foreground">{p.owner?.email ?? '—'}</div>
                    </td>
                    <td className={td}>
                      {p.plan ? (
                        <span className={p.plan.priceMonthlyUsd > 0 ? 'font-medium' : 'text-muted-foreground'}>
                          {p.plan.displayName}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className={tdRight}>{formatBytes(p.dbSizeBytes)}</td>
                    <td className={tdRight}>{formatBytes(p.storageBytes)}</td>
                    <td className={`${tdRight} font-medium`}>{formatBytes(p.dbSizeBytes + p.storageBytes)}</td>
                    <td className={tdRight}>{p.bucketCount ?? '—'}</td>
                    <td className={tdRight}>{formatCount(p.apiRequests)}</td>
                    <td className={tdRight}>{formatBytes(p.bandwidthBytes)}</td>
                    <td className={tdRight}>
                      {p.cost ? (
                        <>
                          <div className="font-medium">{formatUsd(p.cost.projectedRawUsd)}</div>
                          <div className="text-xs text-muted-foreground">{formatUsd(p.cost.projectedPricedUsd)}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3 py-10 text-center text-sm text-muted-foreground">
                      {includeDeleted && !holdsDeleted
                        ? loading
                          ? t('loadingDeleted')
                          : t('deletedFailed')
                        : t('noMatch')}
                    </td>
                  </tr>
                )}
              </tbody>
              {rows.length > 0 && (
                <tfoot className="border-t bg-muted/40 font-medium">
                  <tr>
                    <td className={td} colSpan={3}>
                      {t('totalRow', { count: rows.length })}
                    </td>
                    <td className={tdRight}>{formatBytes(totals.db)}</td>
                    <td className={tdRight}>{formatBytes(totals.storage)}</td>
                    <td className={tdRight}>{formatBytes(totals.db + totals.storage)}</td>
                    <td className={tdRight}>{totals.buckets}</td>
                    <td className={tdRight}>{formatCount(totals.api)}</td>
                    <td className={tdRight}>{formatBytes(totals.egress)}</td>
                    <td className={tdRight}>
                      <div>{formatUsd(totals.cost)}</div>
                      <div className="text-xs font-normal text-muted-foreground">{formatUsd(totals.price)}</div>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}
