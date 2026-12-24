'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DataTable } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/format';
import {
  INVOCATION_STATUS_TONE,
  formatDuration,
  invocationsQuery,
  type FunctionInvocation,
  type FunctionInvocationDetail,
} from '@/lib/functions';
import { errorText } from '@/lib/i18n/error-text';
import { known } from '@/lib/i18n/known-text';
import { LogLines } from './log-lines';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

type Filter = 'all' | 'ok' | 'error';

export function InvocationsTab({ projectId, slug }: { projectId: string; slug: string }) {
  const t = useTranslations('functions.invocations');
  const tf = useTranslations('functions');
  const tErrors = useTranslations('errors');
  const [filter, setFilter] = useState<Filter>('all');
  const [items, setItems] = useState<FunctionInvocation[] | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState<{ cause: unknown; fallback: 'loadFailed' | 'moreFailed' } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setItems(null);
    setError(null);
    try {
      const page = await api.functions.invocations(projectId, slug, invocationsQuery({ status: filter === 'all' ? '' : filter }));
      setItems(page.items);
      setNextBefore(page.nextBefore);
    } catch (e) {
      setError({ cause: e, fallback: 'loadFailed' });
      setItems([]);
    }
  }, [projectId, slug, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function more() {
    if (!nextBefore) return;
    setLoadingMore(true);
    try {
      const page = await api.functions.invocations(
        projectId,
        slug,
        invocationsQuery({ before: nextBefore, status: filter === 'all' ? '' : filter }),
      );
      setItems((prev) => [...(prev ?? []), ...page.items]);
      setNextBefore(page.nextBefore);
    } catch (e) {
      setError({ cause: e, fallback: 'moreFailed' });
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="inv-status">{t('status')}</Label>
          <Select value={filter} onValueChange={(v) => setFilter(v as Filter)}>
            <SelectTrigger id="inv-status" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('all')}</SelectItem>
              <SelectItem value="ok">{t('succeeded')}</SelectItem>
              <SelectItem value="error">{t('failed')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" onClick={() => void load()}>
          {t('refresh')}
        </Button>
      </div>
      {error && (
        <Alert variant="danger" title={t('errorTitle')}>
          {errorText(error.cause, tErrors, { fallback: t(error.fallback) })}
        </Alert>
      )}
      {items === null ? (
        <Skeleton className="h-40 w-full" />
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          {filter === 'all' ? t('empty') : t('emptyFiltered')}
        </p>
      ) : (
        <DataTable caption={t('caption')}>
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t('time')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('result')}</th>
                <th scope="col" className="px-3 py-2 font-medium">HTTP</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('duration')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('trigger')}</th>
                <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">{t('details')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((inv) => (
                <tr key={inv.id} className="border-b last:border-0">
                  <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(inv.startedAt)}</td>
                  <td className="px-3 py-2">
                    <Badge variant={INVOCATION_STATUS_TONE[inv.status] ?? 'neutral'}>{known(tf, 'status', inv.status, inv.status)}</Badge>
                  </td>
                  <td className="px-3 py-2">{inv.httpStatus ?? '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2">{formatDuration(inv.durationMs)}</td>
                  <td className="whitespace-nowrap px-3 py-2">{known(tf, 'calledBy', inv.trigger, inv.trigger)}</td>
                  <td className="px-3 py-2 text-right">
                    <Button size="sm" variant="ghost" onClick={() => setOpenId(inv.id)} aria-label={t('openLabel', { time: formatDateTime(inv.startedAt) })}>
                      {t('open')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
      )}
      {nextBefore && (
        <div>
          <Button variant="outline" onClick={() => void more()} disabled={loadingMore}>
            {loadingMore && <Loader2 className="animate-spin" aria-hidden />} {t('loadOlder')}
          </Button>
        </div>
      )}
      <InvocationDialog projectId={projectId} slug={slug} invocationId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

function InvocationDialog({
  projectId,
  slug,
  invocationId,
  onClose,
}: {
  projectId: string;
  slug: string;
  invocationId: string | null;
  onClose: () => void;
}) {
  const t = useTranslations('functions.invocations');
  const serverTexts = useServerTexts();
  const tf = useTranslations('functions');
  const tErrors = useTranslations('errors');
  const [detail, setDetail] = useState<FunctionInvocationDetail | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);

  useEffect(() => {
    setDetail(null);
    setError(null);
    if (!invocationId) return;
    let cancelled = false;
    api.functions
      .invocation(projectId, slug, invocationId)
      .then((d) => !cancelled && setDetail(d))
      .catch((e) => !cancelled && setError({ cause: e }));
    return () => {
      cancelled = true;
    };
  }, [projectId, slug, invocationId]);

  return (
    <Dialog open={invocationId !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{detail ? formatDateTime(detail.startedAt) : t('loading')}</DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="danger" title={t('detailFailed')}>
            {errorText(error.cause, tErrors, { fallback: t('detailFailed') })}
          </Alert>
        )}
        {!detail && !error && <Skeleton className="h-32 w-full" />}
        {detail && (
          <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">{t('result')}</dt>
              <dd><Badge variant={INVOCATION_STATUS_TONE[detail.status] ?? 'neutral'}>{known(tf, 'status', detail.status, detail.status)}</Badge></dd>
              <dt className="text-muted-foreground">{t('httpStatus')}</dt>
              <dd>{detail.httpStatus ?? '—'}</dd>
              <dt className="text-muted-foreground">{t('duration')}</dt>
              <dd>{t('durationCpu', { duration: formatDuration(detail.durationMs), cpu: formatDuration(detail.cpuMs) })}</dd>
              <dt className="text-muted-foreground">{t('trigger')}</dt>
              <dd>{known(tf, 'calledBy', detail.trigger, detail.trigger)}</dd>
              {detail.error && (
                <>
                  <dt className="text-muted-foreground">{t('error')}</dt>
                  <dd className="break-words text-danger-text">{serverTexts.text(detail.error, detail.errorCode)}</dd>
                </>
              )}
            </dl>
            <div>
              <h3 className="mb-1.5 text-sm font-medium">{t('logs')}</h3>
              <LogLines lines={detail.logs ?? []} empty={t('noLogs')} label={t('logsLabel')} className="max-h-72" />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
