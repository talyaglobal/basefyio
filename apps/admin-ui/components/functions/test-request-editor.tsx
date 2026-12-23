'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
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
import { errorText } from '@/lib/i18n/error-text';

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
  const t = useTranslations('functions.test');
  const tErrors = useTranslations('errors');
  const [method, setMethod] = useState<TestMethod>('POST');
  const [subPath, setSubPath] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<HeaderRow[]>([]);
  const [body, setBody] = useState('{\n  "name": "world"\n}');
  const [keyChoice, setKeyChoice] = useState<KeyChoice>(fn.authMode === 'public' ? 'none' : 'anon');
  const [serviceKey, setServiceKey] = useState('');
  const [sending, setSending] = useState(false);
  const [revealing, setRevealing] = useState(false);
  // What went wrong: one of this panel's own sentences, or the failed request itself.
  const [error, setError] = useState<{ reason: 'enterServiceKey' | 'noAnswer' | 'notReached' } | { cause: unknown } | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);

  const hasBody = method !== 'GET';

  function updateRow(i: number, patch: Partial<HeaderRow>) {
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }

  async function revealService() {
    setRevealing(true);
    try {
      setServiceKey((await api.projects.revealServiceKey(projectId)).serviceKey);
    } catch (e) {
      toast.error(errorText(e, tErrors, { fallback: t('revealFailed') }));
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
        if (!serviceKey.trim()) {
          setError({ reason: 'enterServiceKey' });
          return;
        }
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
          ? { reason: 'noAnswer' }
          : e?.message === 'Failed to fetch'
            ? { reason: 'notReached' }
            : { cause: e },
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        {t('intro')}
      </p>

      <div className="grid gap-3 sm:grid-cols-[8rem_1fr_1fr]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-method">{t('method')}</Label>
          <Select value={method} onValueChange={(v) => setMethod(v as TestMethod)}>
            <SelectTrigger id="test-method"><SelectValue /></SelectTrigger>
            <SelectContent>
              {TEST_METHODS.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-path">{t('subPath')}</Label>
          <Input id="test-path" value={subPath} onChange={(e) => setSubPath(e.target.value)} placeholder="items/42" autoComplete="off" spellCheck={false} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-query">{t('queryString')}</Label>
          <Input id="test-query" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="limit=10&sort=desc" autoComplete="off" spellCheck={false} />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="test-key">{t('keyToSend')}</Label>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <Select value={keyChoice} onValueChange={(v) => setKeyChoice(v as KeyChoice)}>
              <SelectTrigger id="test-key"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="anon">{t('anonKey')}</SelectItem>
                <SelectItem value="service">{t('serviceKey')}</SelectItem>
                <SelectItem value="none">{t('noKey')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {keyChoice === 'service' && (
            <>
              <Input
                type="password"
                value={serviceKey}
                onChange={(e) => setServiceKey(e.target.value)}
                placeholder={t('serviceKey')}
                aria-label={t('serviceKey')}
                autoComplete="off"
                spellCheck={false}
                className="w-72"
              />
              <Button type="button" variant="outline" size="sm" onClick={() => void revealService()} disabled={revealing}>
                {revealing && <Loader2 className="animate-spin" aria-hidden />} {t('reveal')}
              </Button>
            </>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {fn.authMode === 'user'
            ? t('keyHelp.user', { header: 'Authorization', value: 'Bearer <user token>' })
            : fn.authMode === 'public'
              ? t('keyHelp.public')
              : t('keyHelp.key')}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label>{t('requestHeaders')}</Label>
        {rows.map((row, i) => (
          <div key={i} className="flex items-center gap-2">
            <Input value={row.key} onChange={(e) => updateRow(i, { key: e.target.value })} placeholder={t('headerName')} aria-label={t('headerNameLabel', { number: i + 1 })} autoComplete="off" spellCheck={false} className="w-56" />
            <Input value={row.value} onChange={(e) => updateRow(i, { value: e.target.value })} placeholder={t('value')} aria-label={t('headerValueLabel', { number: i + 1 })} autoComplete="off" spellCheck={false} />
            <Button type="button" variant="ghost" size="icon" aria-label={t('removeHeader', { number: i + 1 })} onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}>
              <X aria-hidden />
            </Button>
          </div>
        ))}
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => setRows((prev) => [...prev, { key: '', value: '' }])}>
            <Plus aria-hidden /> {t('addHeader')}
          </Button>
        </div>
      </div>

      {hasBody && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="test-body">{t('body')}</Label>
          <Textarea id="test-body" value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} className="h-40 font-mono text-mono-sm" />
          <p className="text-sm text-muted-foreground">{t('bodyHelp')}</p>
        </div>
      )}

      <div>
        <Button onClick={() => void send()} disabled={sending}>
          {sending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />} {t('send')}
        </Button>
      </div>

      <div aria-live="polite" className="flex flex-col gap-3">
        {error && (
          <Alert variant="danger" title={t('requestFailed')}>
            {'reason' in error ? t(error.reason) : errorText(error.cause, tErrors, { fallback: t('failed') })}
          </Alert>
        )}
        {result && <ResultView result={result} />}
      </div>
    </div>
  );
}

function ResultView({ result }: { result: TestResult }) {
  const t = useTranslations('functions.test');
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
            {t.rich('invocation', { code: (chunks) => <code className="font-mono text-mono-sm">{chunks}</code>, id: result.invocationId })}
          </span>
        )}
      </div>
      {relay && (
        <Alert variant="warning" title={t('relayTitle')}>
          {relay.code ? <code className="font-mono text-mono-sm">{relay.code}</code> : null} {relay.message}
        </Alert>
      )}
      {result.outcome === 'function-error' && (
        <Alert variant="danger" title={t('functionErrorTitle')}>
          {t('functionErrorDescription')}
        </Alert>
      )}
      <h3 className="text-sm font-medium">{t('responseBody')}</h3>
      <pre className="max-h-96 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-mono-sm whitespace-pre-wrap" tabIndex={0} aria-label={t('responseBody')}>
        {result.body === '' ? t('empty') : formatBody(result.body, result.headers.find(([k]) => k === 'content-type')?.[1] ?? null)}
      </pre>
      <details>
        <summary className="cursor-pointer text-sm font-medium">{t('responseHeaders', { count: result.headers.length })}</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-mono-sm whitespace-pre-wrap" tabIndex={0} aria-label={t('responseHeadersLabel')}>
          {result.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}
        </pre>
      </details>
    </div>
  );
}
