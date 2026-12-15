'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Copy } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCopy } from '@/components/ui/code-block';
import { formatDateTime } from '@/lib/format';
import {
  AUTH_MODES,
  AUTH_MODE_HELP,
  AUTH_MODE_LABEL,
  apiBase,
  formatDuration,
  invocationUrl,
  usageOf,
  type EdgeFunction,
  type FunctionAuthMode,
  type FunctionsUsage,
} from '@/lib/functions';

export function OverviewTab({ projectId, fn, onChange }: { projectId: string; fn: EdgeFunction; onChange: (fn: EdgeFunction) => void }) {
  const url = invocationUrl(apiBase(process.env.NEXT_PUBLIC_API_URL), fn.slug);
  const [copied, copy] = useCopy(url, 'URL');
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
      toast.success('Saved');
    } catch (e: any) {
      toast.error(e?.message || 'Could not save the change.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="fn-url-h" className="flex flex-col gap-3 rounded-lg border bg-card p-5">
        <h2 id="fn-url-h" className="text-title-sm">Address</h2>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md border bg-muted/40 px-3 py-2 text-mono-sm" tabIndex={0} aria-label="Invocation URL">
            {url}
          </code>
          <Button type="button" variant="outline" size="icon" onClick={() => void copy()} aria-label="Copy URL">
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">Send the project key in the <code>apikey</code> header, or use the SDK.</p>
      </section>

      <section aria-labelledby="fn-access-h" className="flex flex-col gap-4 rounded-lg border bg-card p-5">
        <h2 id="fn-access-h" className="text-title-sm">Access</h2>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="fn-auth-mode">Who can call it</Label>
          <Select value={fn.authMode} onValueChange={(v) => void patch({ authMode: v as FunctionAuthMode })} disabled={busy}>
            <SelectTrigger id="fn-auth-mode" className="max-w-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUTH_MODES.map((m) => (
                <SelectItem key={m} value={m}>
                  {AUTH_MODE_LABEL[m]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">{AUTH_MODE_HELP[fn.authMode]}</p>
        </div>
        <div className="flex items-center gap-3">
          <Switch id="fn-enabled" checked={fn.enabled} onCheckedChange={(v) => void patch({ enabled: v })} disabled={busy} aria-label="Function enabled" />
          <Label htmlFor="fn-enabled">{fn.enabled ? 'Enabled' : 'Disabled: calls are refused'}</Label>
        </div>
      </section>

      <section aria-labelledby="fn-version-h" className="flex flex-col gap-2 rounded-lg border bg-card p-5">
        <h2 id="fn-version-h" className="text-title-sm">Deployment</h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Active version</dt>
          <dd>{fn.activeVersion != null ? `v${fn.activeVersion}` : 'Not deployed yet'}</dd>
          <dt className="text-muted-foreground">Created</dt>
          <dd>{formatDateTime(fn.createdAt)}</dd>
          <dt className="text-muted-foreground">Last change</dt>
          <dd>{formatDateTime(fn.updatedAt)}</dd>
        </dl>
      </section>

      <section aria-labelledby="fn-limits-h" className="flex flex-col gap-2 rounded-lg border bg-card p-5">
        <h2 id="fn-limits-h" className="text-title-sm">Usage and limits</h2>
        {usageFailed ? (
          <p className="text-sm text-muted-foreground">Usage is not available right now.</p>
        ) : !usage ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Calls this month</dt>
            <dd>{usageOf(usage.invocationsMonth, usage.limits.invocationsMonth)}</dd>
            <dt className="text-muted-foreground">Compute this month</dt>
            <dd>{formatDuration(usage.computeMsMonth)}</dd>
            <dt className="text-muted-foreground">Time limit per call</dt>
            <dd>{formatDuration(usage.limits.wallClockMs)}</dd>
            <dt className="text-muted-foreground">Memory</dt>
            <dd>{usage.limits.memoryMb != null ? `${usage.limits.memoryMb} MB` : '—'}</dd>
            <dt className="text-muted-foreground">Parallel calls</dt>
            <dd>{usage.limits.concurrency ?? '—'}</dd>
            <dt className="text-muted-foreground">Functions per project</dt>
            <dd>{usage.limits.functions ?? '—'}</dd>
          </dl>
        )}
      </section>
    </div>
  );
}
