'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { Inbox, Search, Star, Trash2, TriangleAlert } from 'lucide-react';
import { api } from '@/lib/api';
import type {
  CareersSummary,
  JobApplicationCounts,
  JobApplicationListItem,
  JobApplicationStatus,
  JobPostingListItem,
} from '@/lib/careers-types';
import {
  APPLICATION_STATUSES,
  applicationsEmptyHint,
  isRetentionDue,
  retentionDaysLeft,
  totalCount,
} from '@/lib/careers-utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DataTable } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner, ErrorState, th, td } from '@/components/console/ui';
import { formatDateTime } from '@/components/console/format';
import { useTimeAgo } from '@/components/console/console-time';
import { cn } from '@/lib/utils';
import { ApplicationStatusBadge, useCareersText } from './shared';
import { ApplicationDialog } from './application-dialog';

const PAGE_SIZE = 25;

export function ApplicationsTab({
  postings,
  summary,
  onSummaryChanged,
}: {
  postings: JobPostingListItem[];
  summary: CareersSummary;
  onSummaryChanged: () => void;
}) {
  const timeAgo = useTimeAgo();
  const t = useTranslations('consoleCareers.applications');
  const tHint = useTranslations('consoleCareers.emptyHint');
  const tErrors = useTranslations('errors');
  const text = useCareersText();
  const [status, setStatus] = useState<JobApplicationStatus | ''>('');
  const [postingId, setPostingId] = useState('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<JobApplicationListItem[]>([]);
  const [counts, setCounts] = useState<Partial<JobApplicationCounts>>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const page = await api.careers.applications({ status, postingId, q: debounced, limit: PAGE_SIZE });
      if (seq !== requestSeq.current) return;
      setItems(page.items);
      setCounts(page.counts ?? {});
      setNextCursor(page.nextCursor);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [status, postingId, debounced]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await api.careers.applications({ status, postingId, q: debounced, cursor: nextCursor, limit: PAGE_SIZE });
      setItems((prev) => [...prev, ...page.items.filter((i) => !prev.some((p) => p.id === i.id))]);
      setCounts(page.counts ?? counts);
      setNextCursor(page.nextCursor);
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('moreFailed') }));
    } finally {
      setLoadingMore(false);
    }
  }

  async function purgeExpired() {
    const n = summary.expiredApplications;
    const ok = await confirmDialog({
      title: t('purgeDialog.title', { count: n }),
      description: t('purgeDialog.description', { count: n }),
      confirmText: t('purgeDialog.confirm', { count: n }),
      destructive: true,
    });
    if (!ok) return;
    setPurging(true);
    try {
      const r = await api.careers.purgeExpired();
      const deleted = r.deleted ?? 0;
      if (r.failed > 0) {
        toast.warning(t('purgePartly', { deleted, failed: r.failed }));
      } else {
        toast.success(t('purged', { count: deleted }));
      }
      onSummaryChanged();
      void load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('purgeFailed') }));
    } finally {
      setPurging(false);
    }
  }

  const total = totalCount(counts);
  const filtered = !!(status || postingId || debounced.trim());

  return (
    <div className="space-y-4">
      {summary.expiredApplications > 0 && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning-border bg-warning-subtle px-4 py-3 text-warning-text"
        >
          <div className="flex min-w-0 items-start gap-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{t('expiredNotice', { count: summary.expiredApplications })}</span>
          </div>
          <Button variant="destructive-outline" size="sm" loading={purging} onClick={() => void purgeExpired()}>
            <Trash2 aria-hidden />
            {t('purgeButton', { count: summary.expiredApplications })}
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('filterByStatus')}>
        <Button
          size="sm"
          variant={status === '' ? 'secondary' : 'outline'}
          aria-pressed={status === ''}
          onClick={() => setStatus('')}
        >
          {t('all')}
          <span className="tabular-nums text-muted-foreground">{total}</span>
        </Button>
        {APPLICATION_STATUSES.map((s) => (
          <Button
            key={s}
            size="sm"
            variant={status === s ? 'secondary' : 'outline'}
            aria-pressed={status === s}
            onClick={() => setStatus(status === s ? '' : s)}
          >
            {text.applicationStatus(s)}
            <span className="tabular-nums text-muted-foreground">{counts[s] ?? 0}</span>
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchLabel')}
            className="pl-8"
          />
        </div>
        <Select value={postingId || 'all'} onValueChange={(v) => setPostingId(v === 'all' ? '' : v)}>
          <SelectTrigger aria-label={t('filterByPosting')} className="w-full sm:w-64">
            <SelectValue placeholder={t('allPostings')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('allPostings')}</SelectItem>
            <SelectItem value="open">{t('openApplications')}</SelectItem>
            {postings.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : items.length === 0 ? (
        filtered ? (
          <EmptyState
            icon={Inbox}
            title={t('noMatchTitle')}
            description={t('noMatchDescription')}
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setStatus('');
                setPostingId('');
                setSearch('');
              }}
            >
              {t('clearFilters')}
            </Button>
          </EmptyState>
        ) : (
          <EmptyState
            icon={Inbox}
            title={t('noneTitle')}
            description={tHint(applicationsEmptyHint(summary))}
          />
        )
      ) : (
        <>
          <DataTable caption={t('tableCaption')}>
            <thead className="border-b bg-muted/50">
              <tr>
                <th className={th}>{t('columns.applicant')}</th>
                <th className={th}>{t('columns.role')}</th>
                <th className={th}>{t('columns.status')}</th>
                <th className={th}>{t('columns.rating')}</th>
                <th className={th}>{t('columns.location')}</th>
                <th className={th}>{t('columns.received')}</th>
                <th className={th}>{t('columns.retention')}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((a) => {
                const due = isRetentionDue(a.retainUntil);
                const soon = !due && retentionDaysLeft(a.retainUntil) <= 30;
                return (
                  <tr
                    key={a.id}
                    className="cursor-pointer hover:bg-hover"
                    onClick={() => setOpenId(a.id)}
                  >
                    <td className={cn(td, 'min-w-48')}>
                      <Button
                        variant="link"
                        className="h-auto max-w-full justify-start whitespace-normal px-0 text-left font-medium text-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenId(a.id);
                        }}
                      >
                        {a.fullName}
                      </Button>
                      <div className="truncate text-xs text-muted-foreground">{a.email}</div>
                    </td>
                    <td className={cn(td, 'min-w-40')}>{a.postingTitle}</td>
                    <td className={td}>
                      <ApplicationStatusBadge status={a.status} />
                    </td>
                    <td className={td}>
                      {a.rating ? (
                        <span className="inline-flex items-center gap-1 tabular-nums" title={t('ratedTitle', { rating: a.rating })}>
                          <Star className="size-3.5 text-gold-text" aria-hidden />
                          {a.rating}/5
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{t('notRated')}</span>
                      )}
                    </td>
                    <td className={cn(td, 'min-w-32')}>{a.location}</td>
                    <td className={cn(td, 'whitespace-nowrap')} title={formatDateTime(a.createdAt)}>
                      {timeAgo(a.createdAt)}
                    </td>
                    <td
                      className={cn(td, 'whitespace-nowrap', due ? 'text-danger-text' : soon ? 'text-warning-text' : 'text-muted-foreground')}
                      title={formatDateTime(a.retainUntil)}
                    >
                      {text.retention(a.retainUntil)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              {filtered ? t('showing', { count: items.length }) : t('showingOf', { count: items.length, total })}
            </span>
            {nextCursor && (
              <Button variant="outline" size="sm" loading={loadingMore} onClick={() => void loadMore()}>
                {t('loadMore')}
              </Button>
            )}
          </div>
        </>
      )}

      <ApplicationDialog
        applicationId={openId}
        onClose={() => setOpenId(null)}
        onChanged={(next) => {
          setItems((prev) =>
            prev.map((i) => (i.id === next.id ? { ...i, status: next.status, rating: next.rating } : i)),
          );
          void api.careers
            .applications({ status, postingId, q: debounced, limit: 1 })
            .then((p) => setCounts(p.counts ?? {}))
            .catch(() => {});
          onSummaryChanged();
        }}
        onDeleted={(id) => {
          setItems((prev) => prev.filter((i) => i.id !== id));
          setOpenId(null);
          void load();
          onSummaryChanged();
        }}
      />
    </div>
  );
}
