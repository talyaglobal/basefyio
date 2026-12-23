'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, Send, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { EdgeFunction } from '@/lib/functions';
import {
  TEST_METHODS,
  buildTestUrl,
  classifyTestResponse,
  formatBody,
  headersFromRows,
  relayErrorMessage,
  type HeaderRow,
  type TestMethod,
  type TestOutcome,
} from '@/lib/function-test';

type KeyChoice = 'anon' | 'service' | 'none';

interface TestResult {
  status: number;
  statusText: string;
  durationMs: number;
  headers: Array<[string, string]>;
  body: string;
  outcome: TestOutcome;
  invocationId: string | null;
  url: string;
}

/** Calls the live gateway address of the function. The last request and answer live in state only. */
export function TestTab({ projectId, fn }: { projectId: string; fn: EdgeFunction }) {
  const [method, setMethod] = useState<TestMethod>('POST');
  const [subPath, setSubPath] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<HeaderRow[]>([]);
  const [body, setBody] = useState('{\n  "name": "world"\n}');
  const [keyChoice, setKeyChoice] = useState<KeyChoice>(fn.authMode === 'public' ? 'none' : 'anon');
  const [serviceKey, setServiceKey] = useState('');
  const [sending, setSending] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);

  const hasBody = method !== 'GET';

  function updateRow(i: number, patch: Partial<HeaderRow>) {
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }

  async function revealService() {
    setRevealing(true);
    try {
      setServiceKey((await api.projects.revealServiceKey(projectId)).serviceKey);
    } catch (e: any) {
      toast.error(e?.message || 'The service key cannot be shown. Paste it instead.');
    } finally {
      setRevealing(false);
    }
  }

  async function send() {
    setSending(true);
    setError(null);
    setResult(null);
    try {
      const headers = headersFromRows(rows);
      if (keyChoice === 'anon') headers.apikey = (await api.projects.apiKeys(projectId)).anonKey;
      if (keyChoice === 'service') {
        if (!serviceKey.trim()) throw new Error('Enter the service key, or choose another key.');
        headers.apikey = serviceKey.trim();
      }
      if (hasBody && body.trim() && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = /^\s*[[{]/.test(body) ? 'application/json' : 'text/plain';
      }
      const base = (await api.projects.connect(projectId)).publicBaseUrl;
      const url = buildTestUrl(base, fn.slug, subPath, query, keyChoice === 'none' ? projectId : undefined);
      const started = performance.now();
      const res = await fetch(url, { method, headers, body: hasBody && body !== '' ? body : undefined, signal: AbortSignal.timeout(150_000) });
      const text = await res.text();
      const durationMs = Math.round(performance.now() - started);
      setResult({
        status: res.status,
        statusText: res.statusText,
        durationMs,
        headers: [...res.headers.entries()],
        body: text,
        outcome: classifyTestResponse(res.status, res.headers),
        invocationId: res.headers.get('x-bf-invocation-id'),
        url,
      });
    } catch (e: any) {
      setError(
        e?.name === 'TimeoutError'
          ? 'No answer after 150 seconds.'
          : e?.message === 'Failed to fetch'
            ? 'The request did not reach the gateway (network error, or the browser blocked it).'
            : e?.message || 'The request failed.',
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        Sends a real request to the live address of this function (it counts as an invocation). Nothing you enter here is saved.
      </p>

      <div className="grid gap-3 sm:grid-cols-[8rem_1fr_1fr]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-method">Method</Label>
          <Select value={method} onValueChange={(v) => setMethod(v as TestMethod)}>
            <SelectTrigger id="test-method"><SelectValue /></SelectTrigger>
            <SelectContent>
              {TEST_METHODS.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-path">Sub-path</Label>
          <Input id="test-path" value={subPath} onChange={(e) => setSubPath(e.target.value)} placeholder="items/42" autoComplete="off" spellCheck={false} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-query">Query string</Label>
          <Input id="test-query" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="limit=10&sort=desc" autoComplete="off" spellCheck={false} />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="test-key">Key to send</Label>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <Select value={keyChoice} onValueChange={(v) => setKeyChoice(v as KeyChoice)}>
              <SelectTrigger id="test-key"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="anon">Anon key</SelectItem>
                <SelectItem value="service">Service key</SelectItem>
                <SelectItem value="none">No key</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {keyChoice === 'service' && (
            <>
              <Input
                type="password"
                value={serviceKey}
                onChange={(e) => setServiceKey(e.target.value)}
                placeholder="Service key"
                aria-label="Service key"
                autoComplete="off"
                spellCheck={false}
                className="w-72"
              />
              <Button type="button" variant="outline" size="sm" onClick={() => void revealService()} disabled={revealing}>
                {revealing && <Loader2 className="animate-spin" aria-hidden />} Reveal
              </Button>
            </>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {fn.authMode === 'user'
            ? 'This function needs a signed-in user: also add a header Authorization with value "Bearer <user token>" below.'
            : fn.authMode === 'public'
              ? 'This function is public: no key is needed. Without a key the call goes to the project address, which names the project in the URL.'
              : 'The key is sent in the apikey header.'}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label>Request headers</Label>
        {rows.map((row, i) => (
          <div key={i} className="flex items-center gap-2">
            <Input value={row.key} onChange={(e) => updateRow(i, { key: e.target.value })} placeholder="Header name" aria-label={`Header ${i + 1} name`} autoComplete="off" spellCheck={false} className="w-56" />
            <Input value={row.value} onChange={(e) => updateRow(i, { value: e.target.value })} placeholder="Value" aria-label={`Header ${i + 1} value`} autoComplete="off" spellCheck={false} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove header ${i + 1}`} onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}>
              <X aria-hidden />
            </Button>
          </div>
        ))}
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => setRows((prev) => [...prev, { key: '', value: '' }])}>
            <Plus aria-hidden /> Add header
          </Button>
        </div>
      </div>

      {hasBody && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-body">Body</Label>
          <Textarea id="test-body" value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} className="h-40 font-mono text-mono-sm" />
          <p className="text-sm text-muted-foreground">JSON or plain text. Content-Type is set for you unless you add that header.</p>
        </div>
      )}

      <div>
        <Button onClick={() => void send()} disabled={sending}>
          {sending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />} Send request
        </Button>
      </div>

      <div aria-live="polite" className="flex flex-col gap-3">
        {error && <Alert variant="danger" title="Request failed.">{error}</Alert>}
        {result && <ResultView result={result} />}
      </div>
    </div>
  );
}

function ResultView({ result }: { result: TestResult }) {
  const relay = result.outcome === 'relay-error' ? relayErrorMessage(result.body) : null;
  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={result.outcome === 'ok' ? 'success' : result.outcome === 'relay-error' ? 'warning' : 'danger'}>
          {result.status} {result.statusText}
        </Badge>
        <span className="text-sm text-muted-foreground">{result.durationMs} ms</span>
        {result.invocationId && (
          <span className="text-sm text-muted-foreground">
            Invocation <code className="font-mono text-mono-sm">{result.invocationId}</code>: find it in the Logs and Invocations tabs.
          </span>
        )}
      </div>
      {relay && (
        <Alert variant="warning" title="The platform stopped this call before or after your code.">
          {relay.code ? <code className="font-mono text-mono-sm">{relay.code}</code> : null} {relay.message}
        </Alert>
      )}
      {result.outcome === 'function-error' && (
        <Alert variant="danger" title="Your function answered with an error status.">
          Check the Logs tab for what it printed.
        </Alert>
      )}
      <h3 className="text-sm font-medium">Response body</h3>
      <pre className="max-h-96 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-mono-sm whitespace-pre-wrap" tabIndex={0} aria-label="Response body">
        {result.body === '' ? '(empty)' : formatBody(result.body, result.headers.find(([k]) => k === 'content-type')?.[1] ?? null)}
      </pre>
      <details>
        <summary className="cursor-pointer text-sm font-medium">Response headers ({result.headers.length})</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-mono-sm whitespace-pre-wrap" tabIndex={0} aria-label="Response headers">
          {result.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}
        </pre>
      </details>
    </div>
  );
}
