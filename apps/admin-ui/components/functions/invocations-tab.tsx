'use client';

import { useCallback, useEffect, useState } from 'react';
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
import { LogLines } from './log-lines';

type Filter = 'all' | 'ok' | 'error';

export function InvocationsTab({ projectId, slug }: { projectId: string; slug: string }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [items, setItems] = useState<FunctionInvocation[] | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setItems(null);
    setError(null);
    try {
      const page = await api.functions.invocations(projectId, slug, invocationsQuery({ status: filter === 'all' ? '' : filter }));
      setItems(page.items);
      setNextBefore(page.nextBefore);
    } catch (e: any) {
      setError(e?.message || 'Could not load invocations.');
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
    } catch (e: any) {
      setError(e?.message || 'Could not load more.');
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="inv-status">Status</Label>
          <Select value={filter} onValueChange={(v) => setFilter(v as Filter)}>
            <SelectTrigger id="inv-status" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="ok">Succeeded</SelectItem>
              <SelectItem value="error">Failed</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      {error && (
        <Alert variant="danger" title="Something went wrong.">
          {error}
        </Alert>
      )}
      {items === null ? (
        <Skeleton className="h-40 w-full" />
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          No invocations{filter === 'all' ? ' yet' : ' match this filter'}. Calls to the function show up here.
        </p>
      ) : (
        <DataTable caption="Recent invocations">
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Time</th>
                <th scope="col" className="px-3 py-2 font-medium">Result</th>
                <th scope="col" className="px-3 py-2 font-medium">HTTP</th>
                <th scope="col" className="px-3 py-2 font-medium">Duration</th>
                <th scope="col" className="px-3 py-2 font-medium">Trigger</th>
                <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Details</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((inv) => (
                <tr key={inv.id} className="border-b last:border-0">
                  <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(inv.startedAt)}</td>
                  <td className="px-3 py-2">
                    <Badge variant={INVOCATION_STATUS_TONE[inv.status] ?? 'neutral'}>{inv.status}</Badge>
                  </td>
                  <td className="px-3 py-2">{inv.httpStatus ?? '—'}</td>
                  <td className="px-3 py-2">{formatDuration(inv.durationMs)}</td>
                  <td className="px-3 py-2">{inv.trigger}</td>
                  <td className="px-3 py-2 text-right">
                    <Button size="sm" variant="ghost" onClick={() => setOpenId(inv.id)} aria-label={`Open invocation from ${formatDateTime(inv.startedAt)}`}>
                      Open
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
            {loadingMore && <Loader2 className="animate-spin" aria-hidden />} Load older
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
  const [detail, setDetail] = useState<FunctionInvocationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDetail(null);
    setError(null);
    if (!invocationId) return;
    let cancelled = false;
    api.functions
      .invocation(projectId, slug, invocationId)
      .then((d) => !cancelled && setDetail(d))
      .catch((e: any) => !cancelled && setError(e?.message || 'Could not load the invocation.'));
    return () => {
      cancelled = true;
    };
  }, [projectId, slug, invocationId]);

  return (
    <Dialog open={invocationId !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Invocation</DialogTitle>
          <DialogDescription>{detail ? formatDateTime(detail.startedAt) : 'Loading...'}</DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="danger" title="Could not load the invocation.">
            {error}
          </Alert>
        )}
        {!detail && !error && <Skeleton className="h-32 w-full" />}
        {detail && (
          <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">Result</dt>
              <dd><Badge variant={INVOCATION_STATUS_TONE[detail.status] ?? 'neutral'}>{detail.status}</Badge></dd>
              <dt className="text-muted-foreground">HTTP status</dt>
              <dd>{detail.httpStatus ?? '—'}</dd>
              <dt className="text-muted-foreground">Duration</dt>
              <dd>{formatDuration(detail.durationMs)} (CPU {formatDuration(detail.cpuMs)})</dd>
              <dt className="text-muted-foreground">Trigger</dt>
              <dd>{detail.trigger}</dd>
              {detail.error && (
                <>
                  <dt className="text-muted-foreground">Error</dt>
                  <dd className="break-words text-danger-text">{detail.error}</dd>
                </>
              )}
            </dl>
            <div>
              <h3 className="mb-1.5 text-sm font-medium">Logs</h3>
              <LogLines lines={detail.logs ?? []} empty="This invocation wrote no logs." label="Invocation logs" className="max-h-72" />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
