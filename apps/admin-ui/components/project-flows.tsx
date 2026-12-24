'use client';

import { copyText } from '@/lib/copy-text';
import { useLiveArea } from '@/lib/use-live-refresh';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { latestRequest } from '@/lib/latest-request';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type { Flow, FlowAction, FlowRun, FlowActionType, FlowTriggerType, TextCode } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Play,
  Plus,
  Trash2,
  Workflow,
  ChevronDown,
  ChevronRight,
  Loader2,
  Pencil,
  Copy,
  KeyRound,
  Braces,
} from 'lucide-react';
import { formatFixed } from '@/lib/billing-format';
import { formatDateTime } from '@/lib/format';
import {
  MASKED_HEADER_VALUE,
  headerNameProblem,
  isSecretHeader,
  needsSecretAgain,
  withSecretHeader,
  withoutHeader,
} from '@/lib/flow-headers';
import { bodyProblem, bodyText, withParsedBody } from '@/lib/flow-body';
import { parseRunInput } from '@/lib/flow-input';
import { errorText } from '@/lib/i18n/error-text';
import { known } from '@/lib/i18n/known-text';
import type { Translator } from '@/lib/i18n/translator';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

const TRIGGER_TYPES: FlowTriggerType[] = ['manual', 'webhook', 'schedule'];
const ACTION_TYPES: FlowActionType[] = ['log', 'http.request', 'sql.read'];
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Catalog keys of the action types: a message key cannot hold the dot of "http.request". */
const ACTION_KEY = { log: 'log', 'http.request': 'http', 'sql.read': 'sql' } as const;

const CRON_EXAMPLES = [
  { cron: '*/15 * * * *', key: 'quarterHour' },
  { cron: '0 * * * *', key: 'hour' },
  { cron: '0 9 * * 1-5', key: 'weekdays' },
  { cron: '0 0 * * *', key: 'midnight' },
] as const;

// Code shown as it is: headers, template placeholders, field names and example values.
const SIGNATURE_HEADER = 'x-basefyio-webhook-signature: t=<unix seconds>,v1=<HMAC-SHA256 of "t.body", hex>';
const LEGACY_SIGNATURE_HEADER = 'x-basefyio-signature: sha256=…';
const TEMPLATE = {
  inputExample: '{{input.name}}',
  stepExample: '{{steps.0.status}}',
  runExample: '{{run.id}}',
  flowExample: '{{flow.name}}',
  okField: 'ok',
  statusField: 'status',
  detailField: 'detail',
};
const ORDER_ID_TEMPLATE = '{{input.id}}';
const BODY_EXAMPLE = '{"order": "{{input.id}}"}';
const INPUT_PLACEHOLDER = '{ "who": "world" }';
const CRON_PLACEHOLDER = '*/15 * * * *';
const SQL_PLACEHOLDER = "SELECT count(*) FROM orders WHERE created_at > now() - interval '1 day'";
const URL_PLACEHOLDER = 'https://example.com/webhook';

/** A fresh action of a type: switching type never carries the old fields along (#23). */
function blankAction(type: FlowActionType): FlowAction {
  if (type === 'log') return { type: 'log', message: '' };
  if (type === 'sql.read') return { type: 'sql.read', query: '' };
  return { type: 'http.request', method: 'POST', url: '' };
}

/** The page size of the run history the API returns by default. */
const RUNS_PAGE = 50;

function statusColor(status: string) {
  switch (status) {
    case 'success':
      return 'bg-success/15 text-success-text';
    case 'failed':
      return 'bg-danger/15 text-danger-text';
    case 'running':
      return 'bg-info-subtle text-info-text';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

/** The signed public endpoint of a webhook flow, from the project's REST base URL. */
function webhookUrlFor(restUrl: string | null, flowId: string): string | null {
  if (!restUrl) return null;
  return `${restUrl.replace(/\/rest\/v1\/?$/, '')}/webhooks/flows/${flowId}`;
}

export function ProjectFlows({ projectId }: { projectId: string }) {
  const t = useTranslations('flows');
  const tErrors = useTranslations('errors');
  const [flows, setFlows] = useState<Flow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Flow | 'new' | null>(null);
  const [restUrl, setRestUrl] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ flowId: string; secret: string } | null>(null);

  const [loadError, setLoadError] = useState<{ failure: unknown } | null>(null);
  const [loads] = useState(latestRequest);
  const load = useCallback(async () => {
    const isNewest = loads.next();
    try {
      const list = await api.flows.list(projectId);
      if (!isNewest()) return;
      setFlows(list);
      setLoadError(null);
    } catch (e: any) {
      if (isNewest()) setLoadError({ failure: e });
    } finally {
      if (isNewest()) setLoading(false);
    }
  }, [projectId, loads]);
  useLiveArea({ project: projectId }, ['flows'], load);

  useEffect(() => {
    load();
    api.projects
      .connect(projectId)
      .then((c: any) => setRestUrl(c?.restUrl ?? null))
      .catch(() => setRestUrl(null));
  }, [load, projectId]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button onClick={() => setEditing('new')} data-tour="project-flows-new">
            <Plus className="mr-1 h-4 w-4" /> {t('newFlow')}
          </Button>
        }
      />

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
          <span>{t('loadError', { error: errorText(loadError.failure, tErrors, { fallback: t('loadFailed') }) })}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>{t('tryAgain')}</Button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : loadError && flows.length === 0 ? null : flows.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground" data-tour="project-flows-list">
          {t('empty')}
        </div>
      ) : (
        <div className="space-y-3">
          {flows.map((flow, index) => (
            <FlowCard
              key={flow.id}
              tourAnchors={index === 0}
              projectId={projectId}
              flow={flow}
              webhookUrl={webhookUrlFor(restUrl, flow.id)}
              onEdit={() => setEditing(flow)}
              onSecret={(s) => setSecret({ flowId: flow.id, secret: s })}
              onChanged={load}
            />
          ))}
        </div>
      )}

      <FlowDialog
        key={editing === 'new' ? 'new' : editing?.id ?? 'closed'}
        open={editing !== null}
        flow={editing === 'new' ? null : editing}
        onOpenChange={(v) => !v && setEditing(null)}
        projectId={projectId}
        onSaved={(saved) => {
          setEditing(null);
          load();
          if (saved?.webhookSecret) setSecret({ flowId: saved.id, secret: saved.webhookSecret });
        }}
      />

      <Dialog open={secret !== null} onOpenChange={(v) => !v && setSecret(null)}>
        {/* Shown once: only a button closes it, never a stray click or Escape. */}
        <DialogContent className="max-w-lg" onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{t('secret.title')}</DialogTitle>
            <DialogDescription>
              {t('secret.description')}
            </DialogDescription>
          </DialogHeader>
          {secret && <WebhookHowTo url={webhookUrlFor(restUrl, secret.flowId)} secret={secret.secret} />}
          <DialogFooter>
            <Button onClick={() => setSecret(null)}>{t('secret.stored')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function WebhookHowTo({ url, secret }: { url: string | null; secret?: string }) {
  const t = useTranslations('flows.howTo');
  const tc = useTranslations('common.copy');
  const copy = (text: string, label: string) => copyText(text, tc('done', { label }));
  const sample = `BODY='{"orderId":42}'
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -X POST "${url ?? '<webhook URL>'}" \\
  -H "Content-Type: application/json" \\
  -H "x-basefyio-webhook-signature: t=$T,v1=$SIG" \\
  -d "$BODY"`;
  return (
    <div className="space-y-2 text-xs">
      {url && (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1">{url}</code>
          <Button size="sm" variant="outline" onClick={() => void copy(url, t('urlLabel'))} aria-label={t('copyUrl')}>
            <Copy className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
      {secret && (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1">{secret}</code>
          <Button size="sm" variant="outline" onClick={() => void copy(secret, t('secretLabel'))} aria-label={t('copySecret')}>
            <Copy className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
      <p className="text-muted-foreground">
        {t.rich('send', {
          header: SIGNATURE_HEADER,
          legacyHeader: LEGACY_SIGNATURE_HEADER,
          signature: (chunks) => <code className="break-all">{chunks}</code>,
          old: (chunks) => <code>{chunks}</code>,
        })}
      </p>
      <pre className="whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{sample}</pre>
    </div>
  );
}

function FlowCard({
  projectId,
  flow,
  webhookUrl,
  onEdit,
  onSecret,
  onChanged,
  tourAnchors,
}: {
  projectId: string;
  tourAnchors?: boolean;
  flow: Flow;
  webhookUrl: string | null;
  onEdit: () => void;
  onSecret: (secret: string) => void;
  onChanged: () => void;
}) {
  const t = useTranslations('flows.card');
  const serverTexts = useServerTexts();
  const tFlows = useTranslations('flows');
  const tInput = useTranslations('flows.input');
  const tErrors = useTranslations('errors');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [runs, setRuns] = useState<FlowRun[] | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [inputOpen, setInputOpen] = useState(false);
  const [inputText, setInputText] = useState('');
  const runInput = parseRunInput(inputText);
  const triggerType = (flow.trigger?.type ?? 'manual') as FlowTriggerType;
  const nextRunAt = (flow as Flow & { nextRunAt?: string | null }).nextRunAt ?? null;

  const loadRuns = useCallback(async (quiet = false) => {
    try {
      const list = await api.flows.runs(projectId, flow.id);
      setRuns(list);
      setHasOlder(list.length === RUNS_PAGE);
      return list;
    } catch (e: any) {
      if (!quiet) toast.error(errorText(e, tErrors, { fallback: t('runsFailed') }));
      return null;
    }
  }, [projectId, flow.id, t, tErrors]);

  const loadOlder = async () => {
    const last = runs?.[runs.length - 1];
    if (!last) return;
    setLoadingOlder(true);
    try {
      const older = await api.flows.runs(projectId, flow.id, last.id);
      setRuns((cur) => [...(cur ?? []), ...older]);
      setHasOlder(older.length === RUNS_PAGE);
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('olderFailed') }));
    } finally {
      setLoadingOlder(false);
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    setBusy(true);
    try {
      await api.flows.setEnabled(projectId, flow.id, enabled);
      onChanged();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('updateFailed') }));
    } finally {
      setBusy(false);
    }
  };

  /** Queue a run, then report how it ended instead of "triggered" (#23). */
  const run = async (input?: unknown) => {
    setBusy(true);
    try {
      const queued = await api.flows.trigger(projectId, flow.id, input);
      setExpanded(true);
      const runId = queued?.runId;
      let finished: FlowRun | undefined;
      for (let i = 0; runId && i < 15; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const list = await loadRuns(true);
        finished = list?.find((r) => r.id === runId && (r.status === 'success' || r.status === 'failed'));
        if (finished) break;
      }
      if (!finished) toast.message(t('queued'));
      else if (finished.status === 'success') toast.success(t('succeeded'));
      else toast.error(finished.error ? t('runFailedWith', { error: serverTexts.text(finished.error, finished.errorCode) }) : t('runFailed'));
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('runFailedRequest') }));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: tFlows('delete.title'),
      description: tFlows('delete.description', { name: flow.name }),
      confirmText: tFlows('delete.confirm'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.flows.remove(projectId, flow.id);
      onChanged();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('deleteFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    const ok = await confirmDialog({
      title: tFlows('rotate.title'),
      description: tFlows('rotate.description'),
      confirmText: tFlows('rotate.confirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      const r = await api.flows.rotateWebhookSecret(projectId, flow.id);
      onSecret(r.webhookSecret);
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('rotateFailed') }));
    }
  };

  const submitInput = (e: React.FormEvent) => {
    e.preventDefault();
    if (runInput.error !== null) return;
    setInputOpen(false);
    void run(runInput.input);
  };

  const toggleExpand = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && runs === null) void loadRuns();
  };

  return (
    <div className="rounded-lg border bg-card" data-tour={tourAnchors ? 'project-flows-list' : undefined}>
      <div className="flex flex-wrap items-center gap-3 p-4">
        <button
          onClick={toggleExpand}
          className="text-muted-foreground hover:text-foreground"
          data-tour={tourAnchors ? 'project-flows-runs' : undefined}
          aria-label={expanded ? t('hideDetails', { name: flow.name }) : t('showDetails', { name: flow.name })}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium">{flow.name}</span>
            <Badge variant="secondary" className="text-xs">
              {TRIGGER_TYPES.includes(triggerType) ? tFlows(`badge.${triggerType}`) : triggerType}
            </Badge>
            {triggerType === 'schedule' && flow.trigger?.cron && (
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{flow.trigger.cron}</code>
            )}
            <span className="text-xs text-muted-foreground">
              {t('actions', { count: flow.actions?.length ?? 0 })}
            </span>
          </div>
          {triggerType === 'schedule' && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {flow.enabled && nextRunAt ? t('nextRun', { date: formatDateTime(nextRunAt) }) : t('notScheduled')}
            </p>
          )}
        </div>
        {/* A line of its own on a phone: beside the name it left no room for the name. */}
        <div className="flex w-full items-center gap-1.5 sm:w-auto sm:gap-3">
          <div className="flex items-center gap-2" data-tour={tourAnchors ? 'project-flows-enabled' : undefined}>
            <Switch checked={flow.enabled} onCheckedChange={toggleEnabled} disabled={busy} aria-label={t('flowEnabled')} />
            <span className="text-xs text-muted-foreground">{flow.enabled ? t('enabled') : t('disabled')}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => void run()} disabled={busy || !flow.enabled} data-tour={tourAnchors ? 'project-flows-run' : undefined}>
            {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1 h-3.5 w-3.5" />} {t('run')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="px-2 sm:px-3"
            onClick={() => setInputOpen(true)}
            disabled={busy || !flow.enabled}
            aria-label={t('runNameWithInput', { name: flow.name })}
            title={t('runWithInput')}
          >
            <Braces className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" variant="ghost" className="px-2 sm:px-3" onClick={onEdit} disabled={busy} aria-label={t('edit', { name: flow.name })}>
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" variant="ghost" className="px-2 sm:px-3" onClick={remove} disabled={busy} aria-label={t('delete', { name: flow.name })}>
            <Trash2 className="h-3.5 w-3.5 text-danger-text" />
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-4 border-t p-4">
          {triggerType === 'webhook' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-medium text-muted-foreground">{t('webhook')}</div>
                <Button size="sm" variant="outline" onClick={rotate}>
                  <KeyRound className="mr-1 h-3.5 w-3.5" /> {t('rotate')}
                </Button>
              </div>
              <WebhookHowTo url={webhookUrl} />
            </div>
          )}
          <div>
            <div className="mb-2 text-xs font-medium text-muted-foreground">{t('recentRuns')}</div>
            {runs === null ? (
              <div className="text-sm text-muted-foreground">{tFlows('loading')}</div>
            ) : runs.length === 0 ? (
              <div className="text-sm text-muted-foreground">{t('noRuns')}</div>
            ) : (
              <div className="space-y-1">
                {runs.map((r) => (
                  <RunRow key={r.id} run={r} />
                ))}
                {hasOlder && (
                  <Button size="sm" variant="ghost" onClick={() => void loadOlder()} disabled={loadingOlder}>
                    {loadingOlder && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} {t('loadOlder')}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <Dialog open={inputOpen} onOpenChange={setInputOpen}>
        <DialogContent className="max-w-lg">
          <form onSubmit={submitInput} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{tInput('title', { name: flow.name })}</DialogTitle>
              <DialogDescription>
                {tInput.rich('description', { example: TEMPLATE.inputExample, code: (chunks) => <code>{chunks}</code> })}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor={`flow-input-${flow.id}`}>{tInput('label')}</Label>
              <Textarea
                id={`flow-input-${flow.id}`}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={INPUT_PLACEHOLDER}
                rows={6}
                spellCheck={false}
                className="font-mono text-xs"
                aria-invalid={runInput.error !== null}
              />
              {runInput.error !== null && (
                <p role="alert" className="text-xs text-danger-text">
                  {tInput('notJson', { reason: runInput.error })}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setInputOpen(false)}>
                {tFlows('cancel')}
              </Button>
              <Button type="submit" disabled={runInput.error !== null}>
                <Play className="mr-1 h-3.5 w-3.5" /> {tInput('run')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function formatMs(ms: number, t: Translator<'flows.run'>): string {
  return ms < 1000 ? t('ms', { value: String(ms) }) : t('seconds', { value: formatFixed(ms / 1000, 1) });
}

/** One run, with each action's outcome (HTTP status included) when opened. */
function RunRow({ run }: { run: FlowRun }) {
  const t = useTranslations('flows.run');
  const tAction = useTranslations('flows.action');
  const [open, setOpen] = useState(false);
  const serverTexts = useServerTexts();
  const error = run.error && serverTexts.text(run.error, run.errorCode);
  const steps = Array.isArray(run.result)
    ? (run.result as Array<{ type?: string; ok?: boolean; status?: number; detail?: string; detailCode?: TextCode; responseBody?: string; durationMs?: number }>)
    : [];
  const totalMs = run.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null;
  return (
    <div className="rounded border text-xs">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? t('hide') : t('show')}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted/50"
      >
        <span className="flex items-center gap-1.5">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <span className={`whitespace-nowrap rounded px-1.5 py-0.5 font-medium ${statusColor(run.status)}`}>{known(t, 'status', run.status, run.status)}</span>
        </span>
        <span className="text-muted-foreground">
          {formatDateTime(run.createdAt)}
          {totalMs !== null && totalMs >= 0 ? ` · ${formatMs(totalMs, t)}` : ''}
        </span>
        {error ? (
          <span className="max-w-[45%] truncate text-danger-text">{error}</span>
        ) : (
          <span className="shrink-0 text-muted-foreground">{t('details')}</span>
        )}
      </button>
      {open && (
        <div className="space-y-1 border-t px-3 py-2">
          {steps.length === 0 && !run.error && <p className="text-muted-foreground">{t('noSteps')}</p>}
          {steps.map((s, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <span className={s.ok ? 'text-success-text' : 'text-danger-text'}>
                {s.ok ? t('ok') : t('failed')}
              </span>
              <span>{s.type ? (s.type in ACTION_KEY ? tAction(ACTION_KEY[s.type as FlowActionType]) : s.type) : t('step', { step: String(i + 1) })}</span>
              {typeof s.status === 'number' && <code className="rounded bg-muted px-1">HTTP {s.status}</code>}
              {typeof s.durationMs === 'number' && <span className="text-muted-foreground">{formatMs(s.durationMs, t)}</span>}
              {s.detail && <span className="text-muted-foreground">{serverTexts.text(s.detail, s.detailCode)}</span>}
              {s.responseBody && (
                <pre
                  className="max-h-32 w-full overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-1.5 text-xs"
                  aria-label={t('response', { step: String(i + 1) })}
                >
                  {s.responseBody}
                </pre>
              )}
            </div>
          ))}
          {error && <p className="text-danger-text">{error}</p>}
          {run.input != null && (
            <pre className="max-h-32 overflow-auto rounded bg-muted p-1.5 text-xs">{JSON.stringify(run.input, null, 2)}</pre>
          )}
        </div>
      )}
    </div>
  );
}

/** Client checks mirroring the server's, so mistakes show inline before saving. */
function problemsOf(
  name: string,
  triggerType: FlowTriggerType,
  cron: string,
  actions: FlowAction[],
  t: Translator<'flows.problem'>,
) {
  const out: { name?: string; cron?: string; actions: Record<number, string> } = { actions: {} };
  if (!name.trim()) out.name = t('name');
  if (triggerType === 'schedule' && cron.trim().split(/\s+/).filter(Boolean).length !== 5) {
    out.cron = t('cron', { example: CRON_PLACEHOLDER });
  }
  actions.forEach((a, i) => {
    if (a.type === 'log' && !a.message?.trim()) out.actions[i] = t('message');
    if (a.type === 'http.request' && !/^https?:\/\/\S+$/i.test(a.url?.trim() ?? '')) out.actions[i] = t('url');
    if (a.type === 'sql.read' && !a.query?.trim()) out.actions[i] = t('query');
    if (a.type === 'http.request' && a.timeoutMs !== undefined) {
      if (!Number.isInteger(a.timeoutMs) || a.timeoutMs < 1000 || a.timeoutMs > 30000) {
        out.actions[i] = t('timeout');
      }
    }
    if (a.type === 'http.request') {
      const empty = Object.entries(a.headers ?? {}).find(([, v]) => v === '');
      if (empty) out.actions[i] = t('emptyHeader', { header: empty[0] });
      if (bodyProblem(a.body)) out.actions[i] = t('body');
    }
  });
  return out;
}

/** The request headers of an HTTP action: every stored one, and a field to add another (#165). */
function HeaderFields({
  action,
  stored,
  index,
  onChange,
}: {
  action: FlowAction;
  stored: FlowAction[];
  index: number;
  onChange: (headers: Record<string, string>) => void;
}) {
  const t = useTranslations('flows.header');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<ReturnType<typeof headerNameProblem>>(null);

  const add = () => {
    const next = name.trim();
    if (!next) return;
    const why = headerNameProblem(action, next);
    setProblem(why);
    if (why) return;
    onChange({ ...action.headers, [next]: '' });
    setName('');
  };

  return (
    <div className="space-y-1">
      {Object.entries(action.headers ?? {}).map(([header, value]) => {
        const secret = isSecretHeader(header);
        const hidden = secret && value === MASKED_HEADER_VALUE;
        return (
          <div key={header} className="space-y-1">
            <div className="flex items-center gap-2">
              <code className="shrink-0 text-xs text-muted-foreground">{header}</code>
              <Input
                type={secret ? 'password' : 'text'}
                autoComplete={secret ? 'new-password' : 'off'}
                className="h-8"
                aria-label={t('value', { header, number: String(index + 1) })}
                value={hidden ? '' : String(value)}
                placeholder={hidden ? t('hidden') : t('valuePlaceholder')}
                onChange={(e) =>
                  onChange(
                    secret
                      ? withSecretHeader(action, header, e.target.value)
                      : { ...action.headers, [header]: e.target.value },
                  )
                }
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onChange(withoutHeader(action, header))}
                aria-label={t('remove', { header, number: String(index + 1) })}
              >
                <Trash2 className="h-3.5 w-3.5 text-danger-text" />
              </Button>
            </div>
            {secret && needsSecretAgain(action, header, stored) && (
              <p className="text-xs text-muted-foreground">
                {t('needsAgain')}
              </p>
            )}
          </div>
        );
      })}
      <div className="flex items-center gap-2">
        <Input
          className="h-8"
          value={name}
          placeholder={t('namePlaceholder')}
          aria-label={t('newName', { number: String(index + 1) })}
          onChange={(e) => {
            setName(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            add();
          }}
        />
        <Button size="sm" variant="outline" onClick={add} disabled={!name.trim()}>
          {t('add')}
        </Button>
      </div>
      {problem && <p className="text-xs text-danger-text">{t(problem)}</p>}
    </div>
  );
}

function FlowDialog({
  open,
  flow,
  onOpenChange,
  projectId,
  onSaved,
}: {
  open: boolean;
  flow: Flow | null;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  onSaved: (saved: (Flow & { webhookSecret?: string }) | null) => void;
}) {
  const t = useTranslations('flows.dialog');
  const tFlows = useTranslations('flows');
  const tProblem = useTranslations('flows.problem');
  const tErrors = useTranslations('errors');
  const [name, setName] = useState(flow?.name ?? '');
  const [triggerType, setTriggerType] = useState<FlowTriggerType>((flow?.trigger?.type as FlowTriggerType) ?? 'manual');
  const [cron, setCron] = useState(flow?.trigger?.cron ?? '');
  const [actions, setActions] = useState<FlowAction[]>(
    flow?.actions?.length ? flow.actions.map((a) => ({ ...a })) : [{ type: 'log', message: '' }],
  );
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const [saveError, setSaveError] = useState<{ failure: unknown } | null>(null);

  const typed = JSON.stringify([name, triggerType, cron, actions]);
  const [opened] = useState(typed);
  /** Cancel, Escape or a click beside the dialog: a flow that was typed is not thrown away without a question. */
  const close = async () => {
    if (saving) return;
    if (typed !== opened) {
      const ok = await confirmDialog({
        title: t('discardTitle'),
        description: t('discardDescription'),
        confirmText: t('discardConfirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    onOpenChange(false);
  };

  const problems = problemsOf(name, triggerType, cron, actions, tProblem);
  const hasProblems =
    !!problems.name || !!problems.cron || Object.keys(problems.actions).length > 0 || actions.length === 0;

  const addAction = () => setActions((a) => [...a, blankAction('log')]);
  const removeAction = (i: number) => setActions((a) => a.filter((_, idx) => idx !== i));
  const updateAction = (i: number, patch: Partial<FlowAction>) =>
    setActions((a) => a.map((act, idx) => (idx === i ? { ...act, ...patch } : act)));
  const changeActionType = (i: number, type: FlowActionType) =>
    setActions((a) => a.map((act, idx) => (idx === i ? (act.type === type ? act : blankAction(type)) : act)));

  /** The server's refusal of a private address gets one more sentence about why. */
  const saveErrorText = (failure: unknown) => {
    const raw = String((failure as { message?: unknown } | null)?.message || '');
    const text = errorText(failure, tErrors, { fallback: t('saveFailed') });
    return /private|internal|loopback|localhost|metadata|blocked|not allowed|invalid url/i.test(raw)
      ? t('blocked', { error: text })
      : text;
  };

  const save = async () => {
    setTouched(true);
    if (hasProblems) return;
    setSaving(true);
    setSaveError(null);
    try {
      const body = {
        name: name.trim(),
        trigger: triggerType === 'schedule' ? { type: triggerType, cron: cron.trim() } : { type: triggerType },
        actions: actions.map((a) => withParsedBody(a, flow?.actions ?? [])),
        // An edit says nothing about the switch: the flow may have been switched off since this opened.
        ...(flow ? {} : { enabled: true }),
      };
      const saved = flow ? await api.flows.update(projectId, flow.id, body) : await api.flows.create(projectId, body);
      toast.success(flow ? t('saved') : t('created'));
      onSaved(saved as Flow & { webhookSecret?: string });
    } catch (e: any) {
      setSaveError({ failure: e });
      toast.error(saveErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  const saveErrorNode = saveError ? (
    <p role="alert" className="rounded-md border border-danger-border bg-danger-subtle p-2 text-xs text-danger-text">
      {saveErrorText(saveError.failure)}
    </p>
  ) : null;

  const err = (msg?: string) => (touched && msg ? <p className="text-xs text-danger-text">{msg}</p> : null);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : void close())}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{flow ? t('editTitle', { name: flow.name }) : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="flow-name">{t('name')}</Label>
            <Input id="flow-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} />
            {err(problems.name)}
          </div>

          <div className="space-y-1.5">
            <Label>{t('trigger')}</Label>
            <Select value={triggerType} onValueChange={(v) => setTriggerType(v as FlowTriggerType)}>
              <SelectTrigger aria-label={t('triggerType')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRIGGER_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {tFlows(`trigger.${type}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {triggerType === 'schedule' && (
              <div className="space-y-1.5 pt-1">
                <Label htmlFor="flow-cron">{t('cronLabel')}</Label>
                <Input
                  id="flow-cron"
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                  placeholder={CRON_PLACEHOLDER}
                  className="font-mono"
                />
                <div className="flex flex-wrap gap-1.5">
                  {CRON_EXAMPLES.map((ex) => (
                    <button
                      key={ex.cron}
                      type="button"
                      onClick={() => setCron(ex.cron)}
                      className="rounded border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted"
                    >
                      {tFlows(`cron.${ex.key}`)}
                    </button>
                  ))}
                </div>
                {err(problems.cron)}
              </div>
            )}
            {triggerType === 'webhook' && (
              <p className="text-xs text-muted-foreground">
                {t('webhookNote')}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t('actions')}</Label>
              <Button size="sm" variant="outline" onClick={addAction}>
                <Plus className="mr-1 h-3.5 w-3.5" /> {t('add')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground" data-testid="flow-actions-note">
              {t.rich('note', {
                ...TEMPLATE,
                mono: (chunks) => <code className="font-mono">{chunks}</code>,
                code: (chunks) => <code>{chunks}</code>,
              })}
            </p>
            {touched && actions.length === 0 && <p className="text-xs text-danger-text">{t('noActions')}</p>}
            {actions.map((action, i) => (
              <div key={i} className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <Select value={action.type} onValueChange={(v) => changeActionType(i, v as FlowActionType)}>
                    <SelectTrigger className="h-8 w-auto min-w-52 max-w-full" aria-label={t('actionType', { number: String(i + 1) })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ACTION_TYPES.map((type) => (
                        <SelectItem key={type} value={type}>
                          {tFlows(`action.${ACTION_KEY[type]}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="flex-1" />
                  <Button size="sm" variant="ghost" onClick={() => removeAction(i)} aria-label={t('removeAction', { number: String(i + 1) })}>
                    <Trash2 className="h-3.5 w-3.5 text-danger-text" />
                  </Button>
                </div>

                {action.type === 'log' && (
                  <Input
                    value={action.message ?? ''}
                    onChange={(e) => updateAction(i, { message: e.target.value })}
                    placeholder={t('logPlaceholder', { example: ORDER_ID_TEMPLATE })}
                  />
                )}

                {action.type === 'sql.read' && (
                  <div className="space-y-1">
                    <textarea
                      value={action.query ?? ''}
                      onChange={(e) => updateAction(i, { query: e.target.value })}
                      placeholder={SQL_PLACEHOLDER}
                      aria-label={t('sqlLabel', { number: String(i + 1) })}
                      rows={3}
                      spellCheck={false}
                      className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                    />
                    <p className="text-xs text-muted-foreground">
                      {t('sqlNote')}
                    </p>
                  </div>
                )}

                {action.type === 'http.request' && (
                  <div className="flex gap-2">
                    <Select
                      value={action.method ?? 'POST'}
                      onValueChange={(v) => updateAction(i, { method: v as FlowAction['method'] })}
                    >
                      <SelectTrigger aria-label={t('method')} className="h-9 w-28">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {HTTP_METHODS.map((m) => (
                          <SelectItem key={m} value={m}>
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={action.url ?? ''}
                      onChange={(e) => updateAction(i, { url: e.target.value })}
                      placeholder={URL_PLACEHOLDER}
                    />
                  </div>
                )}
                {action.type === 'http.request' && (
                  <>
                    <HeaderFields
                      action={action}
                      stored={flow?.actions ?? []}
                      index={i}
                      onChange={(headers) => updateAction(i, { headers })}
                    />
                    <textarea
                      value={bodyText(action.body)}
                      onChange={(e) => updateAction(i, { body: e.target.value === '' ? undefined : e.target.value })}
                      placeholder={t('bodyPlaceholder', { example: BODY_EXAMPLE })}
                      aria-label={t('bodyLabel', { number: String(i + 1) })}
                      rows={3}
                      spellCheck={false}
                      className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                    />
                  </>
                )}
                {action.type === 'http.request' && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    {t('timeout')}
                    <Input
                      type="number"
                      min={1}
                      max={30}
                      className="h-8 w-24"
                      placeholder="10"
                      aria-label={t('timeoutLabel', { number: String(i + 1) })}
                      value={action.timeoutMs === undefined ? '' : action.timeoutMs / 1000}
                      onChange={(e) =>
                        updateAction(i, {
                          timeoutMs: e.target.value === '' ? undefined : Math.round(Number(e.target.value) * 1000),
                        })
                      }
                    />
                  </label>
                )}
                {err(problems.actions[i])}
              </div>
            ))}
          </div>
        </div>
        {saveErrorNode}

        <DialogFooter>
          <Button variant="outline" onClick={() => void close()} disabled={saving}>
            {tFlows('cancel')}
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {flow ? t('save') : t('create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
