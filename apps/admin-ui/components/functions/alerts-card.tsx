'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Bell, Check, Copy } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useCopy } from '@/components/ui/code-block';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  ALERT_MAX_EMAILS,
  alertErrorMessage,
  minCallsProblem,
  parseEmailList,
  thresholdProblem,
  webhookUrlProblem,
  type AlertSettings,
  type AlertTestResult,
} from '@/lib/functions';

interface Draft {
  notifyOwners: boolean;
  emails: string;
  webhookUrl: string;
  errorRateEnabled: boolean;
  thresholdPct: string;
  minCalls: string;
  failedSchedules: boolean;
  quota: boolean;
}

function toDraft(s: AlertSettings): Draft {
  return {
    notifyOwners: s.notifyOwners,
    emails: s.emails.join(', '),
    webhookUrl: s.webhookUrl ?? '',
    errorRateEnabled: s.errorRate.enabled,
    thresholdPct: String(s.errorRate.thresholdPct),
    minCalls: String(s.errorRate.minCalls),
    failedSchedules: s.failedSchedules,
    quota: s.quota,
  };
}

/** Project-level alert settings for functions: who is told, when, and the signed webhook. */
export function AlertsCard({ projectId }: { projectId: string }) {
  const [saved, setSaved] = useState<AlertSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [testResult, setTestResult] = useState<AlertTestResult | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const s = await api.functions.alerts.get(projectId);
      setSaved(s);
      setDraft(toDraft(s));
    } catch (e: any) {
      setError(e?.message || 'Could not load alerts.');
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
    setTestResult(null);
  };

  const emailList = draft ? parseEmailList(draft.emails) : { emails: [], problem: null };
  const urlProblem = draft ? webhookUrlProblem(draft.webhookUrl) : null;
  const threshold = Number(draft?.thresholdPct);
  const minCalls = Number(draft?.minCalls);
  const thrProblem = draft?.thresholdPct.trim() === '' ? 'Enter a threshold.' : thresholdProblem(threshold);
  const callsProblem = draft?.minCalls.trim() === '' ? 'Enter a minimum.' : minCallsProblem(minCalls);
  const problem = emailList.problem ?? urlProblem ?? thrProblem ?? callsProblem;
  const dirty = !!saved && !!draft && JSON.stringify(toDraft(saved)) !== JSON.stringify(draft);
  const webhookSet = !!saved?.webhookUrl;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!draft || problem) return;
    setSaving(true);
    try {
      const url = draft.webhookUrl.trim();
      const res = await api.functions.alerts.update(projectId, {
        notifyOwners: draft.notifyOwners,
        emails: emailList.emails,
        webhookUrl: url || null,
        errorRate: { enabled: draft.errorRateEnabled, thresholdPct: threshold, minCalls },
        failedSchedules: draft.failedSchedules,
        quota: draft.quota,
      });
      const { webhookSecret, ...settings } = res;
      setSaved(settings);
      setDraft(toDraft(settings));
      if (webhookSecret) setSecret(webhookSecret);
      else if (!settings.webhookUrl) setSecret(null);
      setTouched(false);
      setTestResult(null);
      toast.success('Alert settings saved');
    } catch (err: any) {
      toast.error(alertErrorMessage(err, 'Could not save the alert settings.'));
    } finally {
      setSaving(false);
    }
  }

  async function sendTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.functions.alerts.test(projectId);
      setTestResult(result);
      toast.success(
        result.emails > 0
          ? `Test alert sent to ${result.emails} recipient${result.emails === 1 ? '' : 's'}`
          : 'Test alert sent',
      );
    } catch (err: any) {
      toast.error(alertErrorMessage(err, 'Could not send the test alert.'));
    } finally {
      setTesting(false);
    }
  }

  async function rotate() {
    const ok = await confirmDialog({
      title: 'Rotate the signing secret?',
      description: 'The old secret stops working at once. Update your receiver with the new one.',
      confirmText: 'Rotate secret',
      destructive: true,
    });
    if (!ok) return;
    setRotating(true);
    try {
      const res = await api.functions.alerts.rotateSecret(projectId);
      setSecret(res.webhookSecret);
      toast.success('Secret rotated');
    } catch (err: any) {
      toast.error(alertErrorMessage(err, 'Could not rotate the secret.'));
    } finally {
      setRotating(false);
    }
  }

  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-4" aria-labelledby="alerts-title">
      <div className="flex items-start gap-3">
        <Bell className="mt-0.5 size-5 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <h2 id="alerts-title" className="font-medium">Alerts</h2>
          <p className="text-sm text-muted-foreground">
            Get told when a function starts failing, a schedule gives up, or the monthly calls run low. Alerts go by email and, if you set one, to a webhook.
          </p>
        </div>
      </div>
      {error && (
        <Alert variant="danger" title="Could not load alerts." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
          {error}
        </Alert>
      )}
      {!draft ? (
        !error && <Skeleton className="h-40 w-full" />
      ) : (
        <form onSubmit={save} className="flex flex-col gap-5" autoComplete="off" noValidate>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 font-medium">Who is told</legend>
            <SwitchRow
              id="alerts-owners"
              label="Email the team owners"
              help="Owners of the team get every alert you switch on below."
              checked={draft.notifyOwners}
              onChange={(v) => set('notifyOwners', v)}
            />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="alerts-emails">Extra email addresses</Label>
              <Input
                id="alerts-emails"
                value={draft.emails}
                onChange={(e) => set('emails', e.target.value)}
                placeholder="oncall@example.com, dev@example.com"
                spellCheck={false}
                aria-invalid={touched && !!emailList.problem}
                aria-describedby="alerts-emails-help"
              />
              <FieldHelp id="alerts-emails-help" problem={touched ? emailList.problem : null}>
                Up to {ALERT_MAX_EMAILS} addresses, separated by commas.
              </FieldHelp>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="alerts-webhook">Webhook URL</Label>
              <Input
                id="alerts-webhook"
                type="url"
                value={draft.webhookUrl}
                onChange={(e) => set('webhookUrl', e.target.value)}
                placeholder="https://example.com/basefyio-alerts"
                spellCheck={false}
                aria-invalid={touched && !!urlProblem}
                aria-describedby="alerts-webhook-help"
              />
              <FieldHelp id="alerts-webhook-help" problem={touched ? urlProblem : null}>
                Optional. https only. Each alert is sent as a POST with a JSON body, signed with the header{' '}
                <code>x-basefyio-signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>, where the value is the HMAC-SHA256 of{' '}
                <code>&lt;t&gt;.&lt;raw body&gt;</code> with your signing secret.
              </FieldHelp>
            </div>
          </fieldset>

          {secret && (
            <SecretNotice secret={secret} onDismiss={() => setSecret(null)} />
          )}

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 font-medium">What is sent</legend>
            <SwitchRow
              id="alerts-error-rate"
              label="High error rate"
              help="Every 5 minutes basefyio looks at the last 15 minutes of each function and counts server errors (5xx answers), timeouts and crashes. An alert is sent once when a function crosses the threshold, with at least the minimum number of calls, and once when it recovers."
              checked={draft.errorRateEnabled}
              onChange={(v) => set('errorRateEnabled', v)}
            />
            {draft.errorRateEnabled && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="alerts-threshold">Error rate threshold (%)</Label>
                  <Input
                    id="alerts-threshold"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={100}
                    step={1}
                    value={draft.thresholdPct}
                    onChange={(e) => set('thresholdPct', e.target.value)}
                    aria-invalid={touched && !!thrProblem}
                    aria-describedby="alerts-threshold-help"
                  />
                  <FieldHelp id="alerts-threshold-help" problem={touched ? thrProblem : null}>
                    From 1 to 100.
                  </FieldHelp>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="alerts-min-calls">Minimum calls</Label>
                  <Input
                    id="alerts-min-calls"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={10000}
                    step={1}
                    value={draft.minCalls}
                    onChange={(e) => set('minCalls', e.target.value)}
                    aria-invalid={touched && !!callsProblem}
                    aria-describedby="alerts-min-calls-help"
                  />
                  <FieldHelp id="alerts-min-calls-help" problem={touched ? callsProblem : null}>
                    Fewer calls than this in the window never raise an alert. From 1 to 10,000.
                  </FieldHelp>
                </div>
              </div>
            )}
            <SwitchRow
              id="alerts-schedules"
              label="Failed schedules"
              help="A scheduled run that failed after its last retry."
              checked={draft.failedSchedules}
              onChange={(v) => set('failedSchedules', v)}
            />
            <SwitchRow
              id="alerts-quota"
              label="Monthly calls quota"
              help="At 80% and at 100% of the monthly calls. Team owners always get the quota email; this switch adds the extra addresses and the webhook."
              checked={draft.quota}
              onChange={(v) => set('quota', v)}
            />
          </fieldset>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saving || !dirty} loading={saving}>
              Save
            </Button>
            <Button type="button" variant="outline" onClick={() => void sendTest()} disabled={testing || dirty} loading={testing}>
              Send test alert
            </Button>
            {webhookSet && (
              <Button type="button" variant="outline" onClick={() => void rotate()} disabled={rotating || dirty} loading={rotating}>
                Rotate secret
              </Button>
            )}
            {dirty && <span className="text-sm text-muted-foreground">Save your changes to send a test or rotate the secret.</span>}
          </div>
          <div role="status" aria-live="polite">
            {testResult && <TestResult result={testResult} />}
          </div>
        </form>
      )}
    </section>
  );
}

function SwitchRow({ id, label, help, checked, onChange }: { id: string; label: string; help: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`} className="mt-0.5" />
      <div className="flex flex-col gap-0.5">
        <span id={`${id}-label`} className="text-sm font-medium">{label}</span>
        <p id={`${id}-help`} className="text-sm text-muted-foreground">{help}</p>
      </div>
    </div>
  );
}

function FieldHelp({ id, problem, children }: { id: string; problem: string | null; children: React.ReactNode }) {
  return (
    <p id={id} className={problem ? 'text-sm text-danger-text' : 'text-sm text-muted-foreground'} role={problem ? 'alert' : undefined}>
      {problem ?? children}
    </p>
  );
}

function SecretNotice({ secret, onDismiss }: { secret: string; onDismiss: () => void }) {
  const [done, copy] = useCopy(secret, 'Signing secret');
  return (
    <Alert
      variant="warning"
      title="Copy your signing secret now."
      action={<Button type="button" size="sm" variant="outline" onClick={onDismiss}>Done</Button>}
    >
      It is not shown again. Use it to check the <code>x-basefyio-signature</code> header of each webhook call.
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="break-all rounded-sm border bg-card px-2 py-1 text-mono-sm" data-testid="webhook-secret">{secret}</code>
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
          {done ? <Check aria-hidden /> : <Copy aria-hidden />} {done ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Alert>
  );
}

function TestResult({ result }: { result: AlertTestResult }) {
  const w = result.webhook;
  const webhookText = !w
    ? 'No webhook is set.'
    : w.error
      ? `The webhook call failed: ${w.error}`
      : `The webhook answered with HTTP ${w.status}.`;
  const bad = !!w && (!!w.error || w.status == null || w.status >= 400);
  return (
    <Alert variant={bad ? 'warning' : 'success'} title="Test alert sent.">
      {result.emails === 1 ? '1 email was sent.' : `${result.emails} emails were sent.`} {webhookText}
    </Alert>
  );
}
