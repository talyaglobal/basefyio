'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import type { ConsoleStorage, StorageCategory } from '@/lib/console-types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatBytes, formatCount, formatDate } from '@/components/console/format';
import { useTimeAgo } from '@/components/console/console-time';
import {
  ErrorState,
  RefreshFailed,
  Meter,
  PageHeader,
  Panel,
  Spinner,
  StatCard,
  StatusBadge,
  td,
  tdRight,
  th,
  thRight,
} from '@/components/console/ui';
import { cn } from '@/lib/utils';

const PAGE = 50;

const CATEGORIES: StorageCategory[] = ['project', 'deleted_project', 'backups', 'platform', 'orphan'];

export default function ConsoleStoragePage() {
  const timeAgo = useTimeAgo();
  const t = useTranslations('consoleStorage');
  const tErrors = useTranslations('errors');
  const [data, setData] = useState<ConsoleStorage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<StorageCategory | 'all'>('all');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measuring = useRef(false);

  const load = useCallback(async () => {
    try {
      const next = await api.console.storage();
      setData(next);
      setError(null);
      // Keep polling while a full pass runs; the inventory lands when it ends.
      if (poll.current) clearTimeout(poll.current);
      measuring.current = next.refreshing;
      if (next.refreshing) poll.current = setTimeout(load, 5000);
    } catch (err) {
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
      // One failed answer does not end the wait for a running pass.
      if (poll.current) clearTimeout(poll.current);
      if (measuring.current) poll.current = setTimeout(load, 5000);
    } finally {
      setLoading(false);
    }
  }, [t, tErrors]);

  useEffect(() => {
    load();
    return () => {
      if (poll.current) clearTimeout(poll.current);
    };
  }, [load]);

  async function measure() {
    try {
      const { started } = await api.console.refreshStorage();
      toast.message(started ? t('measureStarted') : t('measureRunning'));
      load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('measureFailed') }));
    }
  }

  const buckets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.buckets ?? []).filter(
      (b) =>
        (filter === 'all' || b.category === filter) &&
        (!q || [b.bucket, b.project?.name, b.project?.teamName].some((v) => v?.toLowerCase().includes(q))),
    );
  }, [data, filter, query]);

  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner />;

  const largest = data.buckets[0]?.sizeBytes ?? 0;

  return (
    <>
      <PageHeader
        title={t('title')}
        description={
          data.measuredAt
            ? t('summary', {
                size: formatBytes(data.summary.totalBytes),
                buckets: data.summary.bucketCount,
                bucketsText: formatCount(data.summary.bucketCount),
                objects: data.summary.objectCount,
                objectsText: formatCount(data.summary.objectCount),
                ago: timeAgo(data.measuredAt),
              })
            : t('notMeasured')
        }
        actions={
          <Button variant="outline" size="sm" onClick={measure} disabled={data.refreshing}>
            <RefreshCw className={cn('mr-2 h-3.5 w-3.5', data.refreshing && 'animate-spin')} />
            {data.refreshing ? t('measuring') : t('measureNow')}
          </Button>
        }
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {CATEGORIES.map((c) => (
          <button key={c} onClick={() => setFilter(filter === c ? 'all' : c)} className="h-full text-left">
            <StatCard
              label={t(`category.${c}.label`)}
              value={formatBytes(data.summary.byCategory[c])}
              hint={t(`category.${c}.hint`)}
              tone={(c === 'deleted_project' || c === 'orphan') && data.summary.byCategory[c] > 0 ? 'bad' : 'default'}
            />
          </button>
        ))}
      </div>

      <Panel
        className="mt-4"
        title={filter === 'all' ? t('allBuckets') : t(`category.${filter}.label`)}
        description={t('listSummary', { count: buckets.length, size: formatBytes(buckets.reduce((s, b) => s + b.sizeBytes, 0)) })}
        actions={
          <div className="flex items-center gap-3">
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShown(PAGE);
              }}
              placeholder={t('searchPlaceholder')}
              aria-label={t('searchLabel')}
              className="h-8 w-72 max-w-full text-sm"
            />
            {filter !== 'all' && (
              <button onClick={() => setFilter('all')} className="text-xs font-medium text-primary hover:underline">
                {t('showAll')}
              </button>
            )}
          </div>
        }
        flush
      >
        {data.buckets.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            {t('empty')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm">
              <thead className="border-b bg-muted/40">
                <tr>
                  <th className={th}>{t('columns.bucket')}</th>
                  <th className={th}>{t('columns.owner')}</th>
                  <th className={thRight}>{t('columns.objects')}</th>
                  <th className={thRight}>{t('columns.size')}</th>
                  <th className={`${th} w-32`} />
                  <th className={thRight}>{t('columns.created')}</th>
                </tr>
              </thead>
              <tbody>
                {buckets.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-sm text-muted-foreground">
                      {query ? t('noMatchQuery', { query: query.trim() }) : t('noMatchFilter')}
                    </td>
                  </tr>
                )}
                {buckets.slice(0, shown).map((b) => (
                  <tr key={b.bucket} className="border-b last:border-0 hover:bg-muted/40">
                    <td className={`${td} font-mono text-xs`}>{b.bucket}</td>
                    <td className={td}>
                      {b.project ? (
                        <div className="flex items-center gap-2">
                          <Link href={`/console/projects/${b.project.id}`} prefetch={false} className="hover:underline">
                            {b.project.name}
                          </Link>
                          {b.project.status !== 'ACTIVE' && <StatusBadge status={b.project.status} />}
                          <span className="text-xs text-muted-foreground">{b.project.teamName}</span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">
                          {b.category === 'platform' ? t('category.platform.label') : b.category === 'backups' ? t('category.backups.label') : t('noOwningProject')}
                        </span>
                      )}
                    </td>
                    <td className={tdRight}>{formatCount(b.objectCount)}</td>
                    <td className={`${tdRight} font-medium`}>{formatBytes(b.sizeBytes)}</td>
                    <td className={td}>
                      <Meter value={largest ? b.sizeBytes / largest : 0} />
                    </td>
                    <td className={`${tdRight} text-muted-foreground`}>{formatDate(b.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {buckets.length > shown && (
              <div className="border-t p-3 text-center">
                <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE)}>
                  {t('showMore', { count: Math.min(PAGE, buckets.length - shown), left: formatCount(buckets.length - shown) })}
                </Button>
              </div>
            )}
          </div>
        )}
      </Panel>
    </>
  );
}
