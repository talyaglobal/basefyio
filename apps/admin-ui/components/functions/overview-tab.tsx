'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Check, Copy } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCopy } from '@/components/ui/code-block';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import {
  AUTH_MODES,
  apiBase,
  formatDuration,
  invocationUrl,
  usageOf,
  type EdgeFunction,
  type FunctionAuthMode,
  type FunctionsUsage,
} from '@/lib/functions';

export function OverviewTab({ projectId, fn, onChange }: { projectId: string; fn: EdgeFunction; onChange: (fn: EdgeFunction) => void }) {
  const t = useTranslations('functions.overview');
  const tAuth = useTranslations('functions.authMode');
  const tErrors = useTranslations('errors');
  const url = invocationUrl(apiBase(process.env.NEXT_PUBLIC_API_URL), fn.slug);
  const [copied, copy] = useCopy(url, t('url'));
  const [busy, setBusy] = useState(false);
  const [usage, setUsage] = useState<FunctionsUsage | null>(null);
  const [usageFailed, setUsageFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.functions
      .usage(projectId)
      .then((u) => !cancelled && setUsage(u))
      .catch(() => !cancelled && setUsageFailed(true));
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function patch(data: { authMode?: FunctionAuthMode; enabled?: boolean }) {
    setBusy(true);
    try {
      onChange(await api.functions.update(projectId, fn.slug, data));
      toast.success(t('saved'));
    } catch (e) {
      toast.error(errorText(e, tErrors, { fallback: t('saveFailed') }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="fn-url-h" className="flex flex-col gap-3 rounded-lg border bg-card p-5">
        <h2 id="fn-url-h" className="text-title-sm">{t('address')}</h2>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md border bg-muted/40 px-3 py-2 text-mono-sm" tabIndex={0} aria-label={t('invocationUrl')}>
            {url}
          </code>
          <Button type="button" variant="outline" size="icon" onClick={() => void copy()} aria-label={t('copyUrl')}>
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{t.rich('sendKey', { code: (chunks) => <code>{chunks}</code>, header: 'apikey' })}</p>
      </section>

      <section aria-labelledby="fn-access-h" className="flex flex-col gap-4 rounded-lg border bg-card p-5">
        <h2 id="fn-access-h" className="text-title-sm">{t('access')}</h2>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="fn-auth-mode">{t('whoCanCall')}</Label>
          <Select value={fn.authMode} onValueChange={(v) => void patch({ authMode: v as FunctionAuthMode })} disabled={busy}>
            <SelectTrigger id="fn-auth-mode" className="max-w-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUTH_MODES.map((m) => (
                <SelectItem key={m} value={m}>
                  {tAuth(`${m}.label`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">
            {tAuth(`${fn.authMode}.help`, { projectAddress: '/api/p/<project id>/functions/v1/<name>', sharedAddress: '/functions/v1/<name>' })}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Switch id="fn-enabled" checked={fn.enabled} onCheckedChange={(v) => void patch({ enabled: v })} disabled={busy} aria-label={t('functionEnabled')} />
          <Label htmlFor="fn-enabled">{fn.enabled ? t('enabled') : t('disabled')}</Label>
        </div>
      </section>

      <section aria-labelledby="fn-version-h" className="flex flex-col gap-2 rounded-lg border bg-card p-5">
        <h2 id="fn-version-h" className="text-title-sm">{t('deployment')}</h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">{t('activeVersion')}</dt>
          <dd>{fn.activeVersion != null ? `v${fn.activeVersion}` : t('notDeployed')}</dd>
          <dt className="text-muted-foreground">{t('created')}</dt>
          <dd>{formatDateTime(fn.createdAt)}</dd>
          <dt className="text-muted-foreground">{t('lastChange')}</dt>
          <dd>{formatDateTime(fn.updatedAt)}</dd>
        </dl>
      </section>

      <section aria-labelledby="fn-limits-h" className="flex flex-col gap-2 rounded-lg border bg-card p-5">
        <h2 id="fn-limits-h" className="text-title-sm">{t('usage')}</h2>
        {usageFailed ? (
          <p className="text-sm text-muted-foreground">{t('usageUnavailable')}</p>
        ) : !usage ? (
          <p className="text-sm text-muted-foreground">{t('loading')}</p>
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">{t('callsThisMonth')}</dt>
            <dd>{usageOf(usage.invocationsMonth, usage.limits.invocationsMonth, t)}</dd>
            <dt className="text-muted-foreground">{t('computeThisMonth')}</dt>
            <dd>{formatDuration(usage.computeMsMonth)}</dd>
            <dt className="text-muted-foreground">{t('timeLimit')}</dt>
            <dd>{formatDuration(usage.limits.wallClockMs)}</dd>
            <dt className="text-muted-foreground">{t('memory')}</dt>
            <dd>{usage.limits.memoryMb != null ? `${usage.limits.memoryMb} MB` : '—'}</dd>
            <dt className="text-muted-foreground">{t('parallelCalls')}</dt>
            <dd>{usage.limits.concurrency ?? '—'}</dd>
            <dt className="text-muted-foreground">{t('functionsPerProject')}</dt>
            <dd>{usage.limits.functions ?? '—'}</dd>
          </dl>
        )}
      </section>
    </div>
  );
}
