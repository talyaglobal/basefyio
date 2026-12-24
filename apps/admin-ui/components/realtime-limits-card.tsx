'use client';

import { useEffect, useState } from 'react';
import { Gauge } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import type { RealtimeProjectStatus } from '@/lib/realtime-types';
import { formatList } from '@/lib/format';
import { describeRealtimeLimits, silentSource } from '@/lib/realtime-inspector';

interface RealtimeLimitsCardProps {
  projectId: string;
}

/**
 * The limits the API reports for this project's realtime
 * (`GET /projects/:id/realtime-bindings/status`). Only what the server
 * returns is shown; nothing here is a plan quota.
 */
export function RealtimeLimitsCard({ projectId }: RealtimeLimitsCardProps) {
  const [status, setStatus] = useState<RealtimeProjectStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const t = useTranslations('realtime.limits');

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    api.projects
      .realtimeStatus(projectId)
      .then((s) => {
        if (!cancelled) setStatus(s);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const rows = status ? describeRealtimeLimits(status, t) : [];

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" aria-labelledby="realtime-limits-title">
      <div className="flex items-center gap-2">
        <Gauge className="h-5 w-5 text-primary" />
        <h2 id="realtime-limits-title" className="text-title-sm">
          {t('title')}
        </h2>
      </div>
      {failed ? (
        <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>
      ) : !status ? (
        <div className="flex h-12 items-center justify-center">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      ) : (
        <>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {rows.map((row) => (
              <div key={row.label} className="flex items-baseline justify-between gap-3 border-b py-1.5">
                <dt className="text-muted-foreground" title={row.hint}>
                  {row.label}
                </dt>
                <dd className="text-right font-medium">{row.value}</dd>
              </div>
            ))}
          </dl>
          {status.sources.silent.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('silent', { sources: formatList(status.sources.silent.map((source) => silentSource(source, t))) })}
            </p>
          )}
        </>
      )}
    </section>
  );
}
