'use client';

import { copyText } from '@/lib/copy-text';
import { useLiveArea } from '@/lib/use-live-refresh';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { latestRequest } from '@/lib/latest-request';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type { Flow, FlowAction, FlowRun, FlowActionType, FlowTriggerType } from '@/lib/types';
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

const TRIGGER_TYPES: FlowTriggerType[] = ['manual', 'webhook', 'schedule'];
const ACTION_TYPES: FlowActionType[] = ['log', 'http.request', 'sql.read'];
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

const TRIGGER_LABEL: Record<FlowTriggerType, string> = {
  manual: 'Manual (Run button or API)',
  webhook: 'Webhook (signed HTTP call)',
  schedule: 'Schedule (cron)',
};
const TRIGGER_BADGE: Record<FlowTriggerType, string> = { manual: 'Manual', webhook: 'Webhook', schedule: 'Schedule' };
const ACTION_LABEL: Record<FlowActionType, string> = {
  log: 'Write a log line',
  'http.request': 'Send an HTTP request',
  'sql.read': 'Run SQL (read-only)',
};

const CRON_EXAMPLES: { cron: string; label: string }[] = [
  { cron: '*/15 * * * *', label: 'every 15 minutes' },
  { cron: '0 * * * *', label: 'every hour' },
  { cron: '0 9 * * 1-5', label: 'weekdays at 09:00' },
  { cron: '0 0 * * *', label: 'every day at midnight' },
];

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

const copy = (text: string, what: string) => copyText(text, `${what} copied`);

export function ProjectFlows({ projectId }: { projectId: string }) {
  const [flows, setFlows] = useState<Flow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Flow | 'new' | null>(null);
  const [restUrl, setRestUrl] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ flowId: string; secret: string } | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [loads] = useState(latestRequest);
  const load = useCallback(async () => {
    const isNewest = loads.next();
    try {
      const list = await api.flows.list(projectId);
      if (!isNewest()) return;
      setFlows(list);
      setLoadError(null);
    } catch (e: any) {
      if (isNewest()) setLoadError(e?.message || 'Failed to load flows');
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
        title="Flows"
        description="Automate work with triggers and actions. A flow runs its actions in order when triggered."
        actions={
          <Button onClick={() => setEditing('new')} data-tour="project-flows-new">
            <Plus className="mr-1 h-4 w-4" /> New flow
          </Button>
        }
      />

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
          <span>The flows could not be loaded: {loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : loadError && flows.length === 0 ? null : flows.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground" data-tour="project-flows-list">
          No flows yet. Create your first automation.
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
            <DialogTitle>Webhook secret</DialogTitle>
            <DialogDescription>
              Shown once. Store it now: it signs every call to this flow and cannot be read again (rotate it to get a new one).
            </DialogDescription>
          </DialogHeader>
          {secret && <WebhookHowTo url={webhookUrlFor(restUrl, secret.flowId)} secret={secret.secret} />}
          <DialogFooter>
            <Button onClick={() => setSecret(null)}>I stored it</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function WebhookHowTo({ url, secret }: { url: string | null; secret?: string }) {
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
          <Button size="sm" variant="outline" onClick={() => void copy(url, 'URL')} aria-label="Copy webhook URL">
            <Copy className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
      {secret && (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1">{secret}</code>
          <Button size="sm" variant="outline" onClick={() => void copy(secret, 'Secret')} aria-label="Copy webhook secret">
            <Copy className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
      <p className="text-muted-foreground">
        Send a POST with the header{' '}
        <code className="break-all">x-basefyio-webhook-signature: t=&lt;unix seconds&gt;,v1=&lt;HMAC-SHA256 of &quot;t.body&quot;, hex&gt;</code>.
        Requests older than 5 minutes and repeats of the same signed request are refused. The JSON body becomes the
        run&apos;s input. The older <code>x-basefyio-signature: sha256=…</code> header still works but is deprecated.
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
      if (!quiet) toast.error(e?.message || 'Failed to load runs');
      return null;
    }
  }, [projectId, flow.id]);

  const loadOlder = async () => {
    const last = runs?.[runs.length - 1];
    if (!last) return;
    setLoadingOlder(true);
    try {
      const older = await api.flows.runs(projectId, flow.id, last.id);
      setRuns((cur) => [...(cur ?? []), ...older]);
      setHasOlder(older.length === RUNS_PAGE);
    } catch (e: any) {
      toast.error(e?.message || 'Failed to load older runs');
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
      toast.error(e?.message || 'Failed to update flow');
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
      if (!finished) toast.message('Run queued and still running. Its result appears under Recent runs.');
      else if (finished.status === 'success') toast.success('Run succeeded');
      else toast.error(`Run failed${finished.error ? `: ${finished.error}` : ''}`);
    } catch (e: any) {
      toast.error(e?.message || 'Failed to run flow');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: 'Delete flow',
      description: `Delete "${flow.name}"? This cannot be undone.`,
      confirmText: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.flows.remove(projectId, flow.id);
      onChanged();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to delete flow');
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    const ok = await confirmDialog({
      title: 'Rotate webhook secret',
      description: 'Callers using the current secret are refused from now on. The new secret is shown once.',
      confirmText: 'Rotate',
      destructive: true,
    });
    if (!ok) return;
    try {
      const r = await api.flows.rotateWebhookSecret(projectId, flow.id);
      onSecret(r.webhookSecret);
    } catch (e: any) {
      toast.error(e?.message || 'Failed to rotate the secret');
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
          aria-label={expanded ? `Hide details of ${flow.name}` : `Show details of ${flow.name}`}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium">{flow.name}</span>
            <Badge variant="secondary" className="text-xs">
              {TRIGGER_BADGE[triggerType] ?? triggerType}
            </Badge>
            {triggerType === 'schedule' && flow.trigger?.cron && (
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{flow.trigger.cron}</code>
            )}
            <span className="text-xs text-muted-foreground">
              {flow.actions?.length ?? 0} action{(flow.actions?.length ?? 0) === 1 ? '' : 's'}
            </span>
          </div>
          {triggerType === 'schedule' && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {flow.enabled && nextRunAt ? `Next run ${formatDateTime(nextRunAt)} (cron in UTC)` : 'Not scheduled while disabled'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2" data-tour={tourAnchors ? 'project-flows-enabled' : undefined}>
            <Switch checked={flow.enabled} onCheckedChange={toggleEnabled} disabled={busy} aria-label="Flow enabled" />
            <span className="text-xs text-muted-foreground">{flow.enabled ? 'Enabled' : 'Disabled'}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => void run()} disabled={busy || !flow.enabled} data-tour={tourAnchors ? 'project-flows-run' : undefined}>
            {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1 h-3.5 w-3.5" />} Run
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setInputOpen(true)}
            disabled={busy || !flow.enabled}
            aria-label={`Run ${flow.name} with input`}
            title="Run with input"
          >
            <Braces className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" variant="ghost" onClick={onEdit} disabled={busy} aria-label={`Edit ${flow.name}`}>
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" variant="ghost" onClick={remove} disabled={busy} aria-label={`Delete ${flow.name}`}>
            <Trash2 className="h-3.5 w-3.5 text-danger-text" />
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-4 border-t p-4">
          {triggerType === 'webhook' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-medium text-muted-foreground">Webhook</div>
                <Button size="sm" variant="outline" onClick={rotate}>
                  <KeyRound className="mr-1 h-3.5 w-3.5" /> Rotate secret
                </Button>
              </div>
              <WebhookHowTo url={webhookUrl} />
            </div>
          )}
          <div>
            <div className="mb-2 text-xs font-medium text-muted-foreground">Recent runs</div>
            {runs === null ? (
              <div className="text-sm text-muted-foreground">Loading…</div>
            ) : runs.length === 0 ? (
              <div className="text-sm text-muted-foreground">No runs yet.</div>
            ) : (
              <div className="space-y-1">
                {runs.map((r) => (
                  <RunRow key={r.id} run={r} />
                ))}
                {hasOlder && (
                  <Button size="sm" variant="ghost" onClick={() => void loadOlder()} disabled={loadingOlder}>
                    {loadingOlder && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} Load older runs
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
              <DialogTitle>Run {flow.name} with input</DialogTitle>
              <DialogDescription>
                Actions read the input as <code>{'{{input.name}}'}</code>. It is stored with the run, so do not put secrets in it.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor={`flow-input-${flow.id}`}>Input (JSON, optional)</Label>
              <Textarea
                id={`flow-input-${flow.id}`}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={'{ "who": "world" }'}
                rows={6}
                spellCheck={false}
                className="font-mono text-xs"
                aria-invalid={runInput.error !== null}
              />
              {runInput.error !== null && (
                <p role="alert" className="text-xs text-danger-text">
                  {runInput.error}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setInputOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={runInput.error !== null}>
                <Play className="mr-1 h-3.5 w-3.5" /> Run
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** One run, with each action's outcome (HTTP status included) when opened. */
function RunRow({ run }: { run: FlowRun }) {
  const [open, setOpen] = useState(false);
  const steps = Array.isArray(run.result)
    ? (run.result as Array<{ type?: string; ok?: boolean; status?: number; detail?: string; responseBody?: string; durationMs?: number }>)
    : [];
  const totalMs = run.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null;
  return (
    <div className="rounded border text-xs">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? 'Hide run details' : 'Show run details'}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted/50"
      >
        <span className="flex items-center gap-1.5">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <span className={`rounded px-1.5 py-0.5 font-medium ${statusColor(run.status)}`}>{run.status}</span>
        </span>
        <span className="text-muted-foreground">
          {formatDateTime(run.createdAt)}
          {totalMs !== null && totalMs >= 0 ? ` · ${formatMs(totalMs)}` : ''}
        </span>
        {run.error ? (
          <span className="max-w-[45%] truncate text-danger-text">{run.error}</span>
        ) : (
          <span className="text-muted-foreground">Details</span>
        )}
      </button>
      {open && (
        <div className="space-y-1 border-t px-3 py-2">
          {steps.length === 0 && !run.error && <p className="text-muted-foreground">No step details recorded.</p>}
          {steps.map((s, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <span className={s.ok ? 'text-success-text' : 'text-danger-text'}>
                {s.ok ? 'OK' : 'Failed'}
              </span>
              <span>{s.type ? ACTION_LABEL[s.type as FlowActionType] ?? s.type : `Step ${i + 1}`}</span>
              {typeof s.status === 'number' && <code className="rounded bg-muted px-1">HTTP {s.status}</code>}
              {typeof s.durationMs === 'number' && <span className="text-muted-foreground">{formatMs(s.durationMs)}</span>}
              {s.detail && <span className="text-muted-foreground">{s.detail}</span>}
              {s.responseBody && (
                <pre
                  className="max-h-32 w-full overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-1.5 text-xs"
                  aria-label={`Response of step ${i + 1}`}
                >
                  {s.responseBody}
                </pre>
              )}
            </div>
          ))}
          {run.error && <p className="text-danger-text">{run.error}</p>}
          {run.input != null && (
            <pre className="max-h-32 overflow-auto rounded bg-muted p-1.5 text-xs">{JSON.stringify(run.input, null, 2)}</pre>
          )}
        </div>
      )}
    </div>
  );
}

/** Client checks mirroring the server's, so mistakes show inline before saving. */
function problemsOf(name: string, triggerType: FlowTriggerType, cron: string, actions: FlowAction[]) {
  const out: { name?: string; cron?: string; actions: Record<number, string> } = { actions: {} };
  if (!name.trim()) out.name = 'Give the flow a name.';
  if (triggerType === 'schedule' && cron.trim().split(/\s+/).filter(Boolean).length !== 5) {
    out.cron = 'Enter a 5-field cron expression, e.g. */15 * * * *.';
  }
  actions.forEach((a, i) => {
    if (a.type === 'log' && !a.message?.trim()) out.actions[i] = 'Enter the message to log.';
    if (a.type === 'http.request' && !/^https?:\/\/\S+$/i.test(a.url?.trim() ?? '')) out.actions[i] = 'Enter an http(s) URL.';
    if (a.type === 'sql.read' && !a.query?.trim()) out.actions[i] = 'Enter one SELECT statement.';
    if (a.type === 'http.request' && a.timeoutMs !== undefined) {
      if (!Number.isInteger(a.timeoutMs) || a.timeoutMs < 1000 || a.timeoutMs > 30000) {
        out.actions[i] = 'The timeout is 1 to 30 seconds.';
      }
    }
    if (a.type === 'http.request') {
      const empty = Object.entries(a.headers ?? {}).find(([, v]) => v === '');
      if (empty) out.actions[i] = `Enter a value for the ${empty[0]} header or remove it.`;
      const body = bodyProblem(a.body);
      if (body) out.actions[i] = body;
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
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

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
                aria-label={`${header} header of action ${index + 1}`}
                value={hidden ? '' : String(value)}
                placeholder={hidden ? 'Stored value (hidden); type to replace it' : 'Value'}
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
                aria-label={`Remove ${header} header of action ${index + 1}`}
              >
                <Trash2 className="h-3.5 w-3.5 text-danger-text" />
              </Button>
            </div>
            {secret && needsSecretAgain(action, header, stored) && (
              <p className="text-xs text-muted-foreground">
                No stored value for this URL: a stored value is never sent to a new URL. Enter the value or remove
                the header.
              </p>
            )}
          </div>
        );
      })}
      <div className="flex items-center gap-2">
        <Input
          className="h-8"
          value={name}
          placeholder="Header name, e.g. Authorization"
          aria-label={`New header name of action ${index + 1}`}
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
          Add header
        </Button>
      </div>
      {problem && <p className="text-xs text-danger-text">{problem}</p>}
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
  const [name, setName] = useState(flow?.name ?? '');
  const [triggerType, setTriggerType] = useState<FlowTriggerType>((flow?.trigger?.type as FlowTriggerType) ?? 'manual');
  const [cron, setCron] = useState(flow?.trigger?.cron ?? '');
  const [actions, setActions] = useState<FlowAction[]>(
    flow?.actions?.length ? flow.actions.map((a) => ({ ...a })) : [{ type: 'log', message: '' }],
  );
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const typed = JSON.stringify([name, triggerType, cron, actions]);
  const [opened] = useState(typed);
  /** Cancel, Escape or a click beside the dialog: a flow that was typed is not thrown away without a question. */
  const close = async () => {
    if (saving) return;
    if (typed !== opened) {
      const ok = await confirmDialog({
        title: 'Discard your changes?',
        description: 'This flow has changes that are not saved.',
        confirmText: 'Discard changes',
        destructive: true,
      });
      if (!ok) return;
    }
    onOpenChange(false);
  };

  const problems = problemsOf(name, triggerType, cron, actions);
  const hasProblems =
    !!problems.name || !!problems.cron || Object.keys(problems.actions).length > 0 || actions.length === 0;

  const addAction = () => setActions((a) => [...a, blankAction('log')]);
  const removeAction = (i: number) => setActions((a) => a.filter((_, idx) => idx !== i));
  const updateAction = (i: number, patch: Partial<FlowAction>) =>
    setActions((a) => a.map((act, idx) => (idx === i ? { ...act, ...patch } : act)));
  const changeActionType = (i: number, type: FlowActionType) =>
    setActions((a) => a.map((act, idx) => (idx === i ? (act.type === type ? act : blankAction(type)) : act)));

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
      toast.success(flow ? 'Flow saved' : 'Flow created');
      onSaved(saved as Flow & { webhookSecret?: string });
    } catch (e: any) {
      const raw = String(e?.message || 'Failed to save flow');
      const msg = /private|internal|loopback|localhost|metadata|blocked|not allowed|invalid url/i.test(raw)
        ? `${raw} Internal and private addresses are blocked for security; use a public https:// URL.`
        : raw;
      setSaveError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const saveErrorNode = saveError ? (
    <p role="alert" className="rounded-md border border-danger-border bg-danger-subtle p-2 text-xs text-danger-text">
      {saveError}
    </p>
  ) : null;

  const err = (msg?: string) => (touched && msg ? <p className="text-xs text-danger-text">{msg}</p> : null);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : void close())}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{flow ? `Edit ${flow.name}` : 'New flow'}</DialogTitle>
          <DialogDescription>Define a trigger and the actions to run, in order.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="flow-name">Name</Label>
            <Input id="flow-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Notify on new order" />
            {err(problems.name)}
          </div>

          <div className="space-y-1.5">
            <Label>Trigger</Label>
            <Select value={triggerType} onValueChange={(v) => setTriggerType(v as FlowTriggerType)}>
              <SelectTrigger aria-label="Trigger type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRIGGER_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {TRIGGER_LABEL[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {triggerType === 'schedule' && (
              <div className="space-y-1.5 pt-1">
                <Label htmlFor="flow-cron">Cron expression (UTC)</Label>
                <Input
                  id="flow-cron"
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                  placeholder="*/15 * * * *"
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
                      {ex.label}
                    </button>
                  ))}
                </div>
                {err(problems.cron)}
              </div>
            )}
            {triggerType === 'webhook' && (
              <p className="text-xs text-muted-foreground">
                After saving you get the flow&apos;s URL and a secret. Calls must be signed with the secret (HMAC-SHA256).
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Actions</Label>
              <Button size="sm" variant="outline" onClick={addAction}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Add
              </Button>
            </div>
            <p className="text-xs text-muted-foreground" data-testid="flow-actions-note">
              Actions run in order. In a log message, an HTTP URL (path and query), its headers and body you can use{' '}
              <code className="font-mono">{'{{input.name}}'}</code> (the run&apos;s input),{' '}
              <code className="font-mono">{'{{steps.0.status}}'}</code> (an earlier step&apos;s <code>ok</code>,{' '}
              <code>status</code> or <code>detail</code>, counting from 0), <code className="font-mono">{'{{run.id}}'}</code>{' '}
              and <code className="font-mono">{'{{flow.name}}'}</code>; a missing value is empty. SQL queries take no
              template values. An HTTP call gives up after 10 seconds without a response, or after the timeout you set
              (1 to 30 seconds, for the whole call). Redirects are not followed and a 3xx answer fails the
              step; a failed run is retried once, from the first action, after about 3 seconds. A run keeps the first
              2000 characters of each HTTP response, and every member of the team can read it: tokens, passwords and
              secret header values in it are masked, but avoid calling a service whose answer must stay private.
            </p>
            {touched && actions.length === 0 && <p className="text-xs text-danger-text">Add at least one action.</p>}
            {actions.map((action, i) => (
              <div key={i} className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <Select value={action.type} onValueChange={(v) => changeActionType(i, v as FlowActionType)}>
                    <SelectTrigger className="h-8 w-52" aria-label={`Action ${i + 1} type`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ACTION_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {ACTION_LABEL[t]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="flex-1" />
                  <Button size="sm" variant="ghost" onClick={() => removeAction(i)} aria-label={`Remove action ${i + 1}`}>
                    <Trash2 className="h-3.5 w-3.5 text-danger-text" />
                  </Button>
                </div>

                {action.type === 'log' && (
                  <Input
                    value={action.message ?? ''}
                    onChange={(e) => updateAction(i, { message: e.target.value })}
                    placeholder="Message to log, e.g. New order {{input.id}}"
                  />
                )}

                {action.type === 'sql.read' && (
                  <div className="space-y-1">
                    <textarea
                      value={action.query ?? ''}
                      onChange={(e) => updateAction(i, { query: e.target.value })}
                      placeholder="SELECT count(*) FROM orders WHERE created_at > now() - interval '1 day'"
                      aria-label={`SQL query of action ${i + 1}`}
                      rows={3}
                      spellCheck={false}
                      className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                    />
                    <p className="text-xs text-muted-foreground">
                      One SELECT, WITH, VALUES, TABLE or EXPLAIN statement on this project&apos;s database, read only and
                      rolled back, with the SQL editor&apos;s checks. The step result shows the row count and the first rows.
                    </p>
                  </div>
                )}

                {action.type === 'http.request' && (
                  <div className="flex gap-2">
                    <Select
                      value={action.method ?? 'POST'}
                      onValueChange={(v) => updateAction(i, { method: v as FlowAction['method'] })}
                    >
                      <SelectTrigger aria-label="HTTP method" className="h-9 w-28">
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
                      placeholder="https://example.com/webhook"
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
                      placeholder={'Request body (optional), e.g. {"order": "{{input.id}}"}'}
                      aria-label={`Request body of action ${i + 1}`}
                      rows={3}
                      spellCheck={false}
                      className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                    />
                  </>
                )}
                {action.type === 'http.request' && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    Timeout (seconds)
                    <Input
                      type="number"
                      min={1}
                      max={30}
                      className="h-8 w-24"
                      placeholder="10"
                      aria-label={`Timeout of action ${i + 1} in seconds`}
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
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {flow ? 'Save' : 'Create'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
