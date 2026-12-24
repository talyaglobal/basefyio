'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { known } from '@/lib/i18n/known-text';
import { errorText } from '@/lib/i18n/error-text';
import { formatFixed } from '@/lib/billing-format';
import { formatDateTime, formatNumber } from '@/lib/format';
import { api } from '@/lib/api';
import type { EntityVectorSearchResult, EntityVectorStatus } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import { latestRequest } from '@/lib/latest-request';
import { clientVectorSnippets } from '@/lib/client-vectors';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AlertTriangle, RefreshCw, Search, Sparkles } from 'lucide-react';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

/** Dot paths of the scalar fields of an entity definition, in field order. */
export function entityFieldPaths(fields: unknown[], prefix = ''): string[] {
  const out: string[] = [];
  for (const f of fields ?? []) {
    if (!f || typeof f !== 'object') continue;
    const field = f as { name?: unknown; kind?: unknown; children?: unknown };
    if (typeof field.name !== 'string' || !field.name) continue;
    const path = prefix ? `${prefix}.${field.name}` : field.name;
    if (field.kind === 'object' && Array.isArray(field.children)) {
      out.push(...entityFieldPaths(field.children, path));
    } else {
      // Scalars and arrays: an array's items are embedded as JSON text.
      out.push(path);
    }
  }
  return out;
}

/**
 * Vectors of one Data Engine entity: the current setup and counts, a form to
 * turn on platform mode (vectors computed from chosen fields) or client mode
 * (your own vectors of a fixed width), a re-embed with progress, and a text
 * search over a platform-mode entity.
 */
export function EntityVectorsDialog({
  open,
  onOpenChange,
  projectId,
  entityName,
  fields,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  entityName: string;
  fields: unknown[];
}) {
  const t = useTranslations('documents.vectors');
  const serverTexts = useServerTexts(open);
  const tErrors = useTranslations('errors');
  const failure = (err: unknown) => errorText(err, tErrors, { fallback: t('requestFailed') });
  // `failure` changes with the language; the status must not load again for that.
  const failureRef = useRef(failure);
  failureRef.current = failure;
  const [status, setStatus] = useState<EntityVectorStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [unsupported, setUnsupported] = useState<{ error: unknown } | null>(null);
  const [mode, setMode] = useState<'platform' | 'client'>('platform');
  const [paths, setPaths] = useState<string[]>([]);
  const [dimensions, setDimensions] = useState('1536');
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<EntityVectorSearchResult | null>(null);

  const fieldPaths = useMemo(() => entityFieldPaths(fields), [fields]);

  // The API address for the client-mode how-to (#361), read once when that mode is chosen.
  const [apiUrl, setApiUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!open || mode !== 'client' || apiUrl) return;
    let alive = true;
    api.projects
      .connect(projectId)
      .then((c) => {
        if (alive) setApiUrl(String(c.restUrl ?? '').replace(/\/api\/rest\/v1\/?$/, '') || null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, mode, apiUrl, projectId]);
  const howTo = useMemo(
    () =>
      clientVectorSnippets({
        apiUrl: apiUrl || 'https://<your API URL>',
        projectId,
        entity: entityName,
        dimensions: Number(dimensions),
      }),
    [apiUrl, projectId, entityName, dimensions],
  );

  // One dialog serves every entity: an answer for the previous one must not be shown for this one.
  const loads = useRef(latestRequest());
  const load = useCallback(async () => {
    const newest = loads.current.next();
    setLoading(true);
    try {
      const s = await api.projects.entityVectorStatus(projectId, entityName);
      if (!newest()) return null;
      setStatus(s);
      setUnsupported(null);
      setLoadFailed(false);
      return s;
    } catch (err: any) {
      if (!newest()) return null;
      setLoadFailed(true);
      if (err?.code === 'VECTOR_NOT_SUPPORTED' || err?.status === 501) setUnsupported({ error: err });
      else toast.error(failureRef.current(err));
      return null;
    } finally {
      if (newest()) setLoading(false);
    }
  }, [projectId, entityName]);

  const searches = useRef(latestRequest());

  // Load on open, and take the form defaults from the current setup.
  useEffect(() => {
    if (!open) return;
    searches.current.next();
    setResults(null);
    setSearching(false);
    setQuery('');
    setStatus(null);
    setUnsupported(null);
    setLoadFailed(false);
    setMode('platform');
    setPaths([]);
    setDimensions('1536');
    load().then((s) => {
      if (!s) return;
      if (s.mode === 'client') {
        setMode('client');
        setDimensions(String(s.dimensions ?? 1536));
      } else {
        setMode('platform');
        setPaths(s.sourcePaths ?? []);
      }
    });
  }, [open, load, reload]);

  // Follow a running re-embed.
  const running = status?.reembed?.status === 'QUEUED' || status?.reembed?.status === 'RUNNING';
  const pendingWork = status?.mode === 'platform' && (status.pending ?? 0) > 0;
  useEffect(() => {
    if (!open || (!running && !pendingWork)) return;
    const h = setInterval(() => void load(), running ? 3000 : 6000);
    return () => clearInterval(h);
  }, [open, running, pendingWork, load]);

  const platformBlocked = status?.platformKeyAllowed === false;
  const hasVectors = (status?.embedded ?? 0) > 0;

  function togglePath(p: string) {
    setPaths((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : cur.length >= 8 ? cur : [...cur, p]));
  }

  async function save() {
    if (mode === 'platform' && paths.length === 0) {
      toast.error(t('chooseField'));
      return;
    }
    const dims = Number(dimensions);
    if (mode === 'client' && (!Number.isInteger(dims) || dims < 1 || dims > 2048)) {
      toast.error(t('badDimensions'));
      return;
    }
    const switching = !!status?.mode && status.mode !== mode;
    const widthChange = mode === 'client' && status?.mode === 'client' && status.dimensions !== dims;
    let purge = false;
    if (hasVectors && (switching || widthChange)) {
      purge = await confirmDialog({
        title: t('deleteTitle'),
        description: t('deleteDescription', { count: status!.embedded ?? 0, shown: String(status!.embedded) }),
        confirmText: t('deleteConfirm'),
        destructive: true,
      });
      if (!purge) return;
    }
    setSaving(true);
    try {
      await api.projects.setEntityVectorConfig(
        projectId,
        entityName,
        mode === 'platform' ? { mode, sourcePaths: paths } : { mode, dimensions: dims },
        { purge },
      );
      toast.success(mode === 'platform' ? t('platformOn') : t('clientOn'));
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setSaving(false);
    }
  }

  async function turnOff() {
    const ok = await confirmDialog({
      title: t('offTitle'),
      description: hasVectors
        ? t('offDescription', { count: status!.embedded ?? 0, shown: String(status!.embedded) })
        : t('offDescriptionNone'),
      confirmText: t('turnOff'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.projects.deleteEntityVectorConfig(projectId, entityName, { purge: true });
      toast.success(t('offDone'));
      setResults(null);
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  async function reembed() {
    try {
      await api.projects.reembedEntity(projectId, entityName);
      toast.success(t('reembedStarted'));
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    const newest = searches.current.next();
    setSearching(true);
    try {
      const found = await api.projects.searchEntityVectors(projectId, entityName, { query: query.trim(), limit: 10 });
      if (newest()) setResults(found);
    } catch (err: any) {
      if (!newest()) return;
      setResults(null);
      toast.error(failure(err));
    } finally {
      if (newest()) setSearching(false);
    }
  }

  const reembedState = status?.reembed;
  const progress = reembedState && reembedState.total > 0 ? Math.min(100, Math.round((reembedState.done / reembedState.total) * 100)) : 0;
  const daily = status?.dailyTokens;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {t.rich('description', { name: entityName, strong: (chunks) => <strong>{chunks}</strong> })}
          </DialogDescription>
        </DialogHeader>

        {unsupported ? (
          <p className="text-sm text-muted-foreground">{failure(unsupported.error)}</p>
        ) : !status && loadFailed && !loading ? (
          <div className="space-y-3 py-6 text-center text-sm text-muted-foreground" role="alert">
            <p>{t('loadFailed')}</p>
            <Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>{t('tryAgain')}</Button>
          </div>
        ) : !status ? (
          <div className="flex items-center justify-center py-10">
            <div className="h-5 w-5 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        ) : (
          <div className="space-y-5 text-sm">
            {/* Current state */}
            <section className="rounded-md border p-3 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium">{t('current')}</span>
                {status.mode ? (
                  <>
                    <Badge variant="secondary" className="text-xs">{status.mode}</Badge>
                    <Badge variant="outline" className="text-xs">{t('dimensionsBadge', { count: status.dimensions ?? 0, shown: String(status.dimensions) })}</Badge>
                    {status.modelTag && <Badge variant="outline" className="text-xs font-mono">{status.modelTag}</Badge>}
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">{t('off')}</span>
                )}
                <Button variant="ghost" size="icon" className="ml-auto h-7 w-7" onClick={() => void load()} title={t('refresh')}>
                  <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                </Button>
              </div>
              {status.mode && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
                  <div><div className="text-muted-foreground">{t('embedded')}</div><div className="font-mono">{status.embedded} / {status.total}</div></div>
                  {status.mode === 'platform' && (
                    <>
                      <div><div className="text-muted-foreground">{t('pending')}</div><div className="font-mono">{status.pending ?? 0}</div></div>
                      <div><div className="text-muted-foreground">{t('failed')}</div><div className={cn('font-mono', (status.failed ?? 0) > 0 && 'text-destructive')}>{status.failed ?? 0}</div></div>
                    </>
                  )}
                  {status.sourcePaths && (
                    <div className="col-span-2 sm:col-span-1"><div className="text-muted-foreground">{t('fields')}</div><div className="font-mono truncate" title={status.sourcePaths.join(', ')}>{status.sourcePaths.join(', ')}</div></div>
                  )}
                </div>
              )}
              {status.mismatch && (
                <p className="flex items-start gap-1.5 text-xs text-warning-text">
                  <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                  {t('mismatch', { model: status.currentModelTag ?? '' })}
                </p>
              )}
              {status.mode === 'platform' && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={reembed} disabled={running || platformBlocked}>
                      <Sparkles className="mr-1 h-3.5 w-3.5" /> {t('reembed')}
                    </Button>
                    {reembedState && (
                      <span className="text-xs text-muted-foreground">
                        {t(reembedState.failed > 0 ? 'lastRunFailed' : 'lastRun', {
                          status: known(t, 'runStatus', reembedState.status, reembedState.status.toLowerCase()),
                          done: String(reembedState.done),
                          total: String(reembedState.total),
                          failed: String(reembedState.failed),
                        })}
                      </span>
                    )}
                  </div>
                  {running && (
                    <div className="h-1.5 w-full overflow-hidden rounded bg-muted">
                      <div className="h-full bg-primary transition-colors" style={{ width: `${progress}%` }} />
                    </div>
                  )}
                  {reembedState?.status === 'FAILED' && reembedState.lastError && (
                    <p className="text-xs text-destructive break-words">{serverTexts.text(reembedState.lastError, reembedState.lastErrorCode)}</p>
                  )}
                </div>
              )}
            </section>

            {platformBlocked && (
              <p className="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/5 p-3 text-xs">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-warning-text" />
                {t('planHint')}
              </p>
            )}
            {daily && daily.limit !== null && !platformBlocked && (
              <p className="text-xs text-muted-foreground">
                {daily.resetsAt
                  ? t('usage', { used: formatNumber(daily.used ?? 0), limit: formatNumber(daily.limit), time: formatDateTime(daily.resetsAt) })
                  : t('usageUtc', { used: formatNumber(daily.used ?? 0), limit: formatNumber(daily.limit) })}
              </p>
            )}

            {/* Setup */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t('setup')}</span>
                <div className="flex flex-wrap gap-1 sm:ml-auto">
                  <Button size="sm" variant={mode === 'platform' ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => setMode('platform')}>
                    {t('platform')}
                  </Button>
                  <Button size="sm" variant={mode === 'client' ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => setMode('client')}>
                    {t('client')}
                  </Button>
                </div>
              </div>
              {mode === 'platform' ? (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {t('platformHelp')}
                  </p>
                  {fieldPaths.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t('noFields')}</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {fieldPaths.map((p) => {
                        const idx = paths.indexOf(p);
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => togglePath(p)}
                            className={cn(
                              'rounded border px-2 py-0.5 font-mono text-xs transition-colors',
                              idx >= 0 ? 'border-primary bg-selected text-primary' : 'hover:bg-muted',
                            )}
                          >
                            {idx >= 0 && <span className="mr-1 text-xs">{idx + 1}</span>}
                            {p}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{t('dimensions')}</span>
                  <Input
                    className="h-8 w-28 text-xs font-mono"
                    inputMode="numeric"
                    value={dimensions}
                    onChange={(e) => setDimensions(e.target.value.replace(/[^0-9]/g, ''))}
                  />
                  <span className="text-xs text-muted-foreground">{t('dimensionsHint')}</span>
                </div>
              )}
              {mode === 'client' && (
                <details className="rounded-md border bg-muted/20 p-3 text-xs" open={status.mode === 'client'} data-testid="client-vectors-howto">
                  <summary className="cursor-pointer font-medium">{t('howTo')}</summary>
                  <p className="mt-2 text-muted-foreground">
                    {t.rich('howToText', { code: (chunks) => <code className="font-mono">{chunks}</code> })}
                  </p>
                  <p className="mt-2 font-medium">JavaScript (basefyio-js)</p>{/* i18n-lint-disable-line -- product names */}
                  <pre className="mt-1 overflow-x-auto rounded bg-muted p-2 font-mono text-xs leading-snug">{howTo.sdk}</pre>
                  <p className="mt-2 font-medium">HTTP</p>
                  <pre className="mt-1 overflow-x-auto rounded bg-muted p-2 font-mono text-xs leading-snug">{howTo.curl}</pre>
                </details>
              )}
              <div className="flex items-center gap-2">
                <Button size="sm" className="h-8 text-xs" onClick={save} disabled={saving || (mode === 'platform' && platformBlocked)}>
                  {saving ? t('saving') : status.mode ? t('save') : t('turnOn')}
                </Button>
                {status.mode && (
                  <Button size="sm" variant="ghost" className="h-8 text-xs text-destructive" onClick={turnOff}>
                    {t('turnOff')}
                  </Button>
                )}
              </div>
            </section>

            {/* Search */}
            {status.mode === 'platform' && (
              <section className="space-y-2">
                <span className="font-medium">{t('search')}</span>
                <form onSubmit={search} className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      className="h-8 pl-8 text-xs"
                      placeholder={t('searchPlaceholder')}
                      value={query}
                      maxLength={8000}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm" className="h-8 text-xs" disabled={searching || !query.trim() || status.mismatch || platformBlocked}>
                    {searching ? t('searching') : t('search')}
                  </Button>
                </form>
                {results && (
                  results.data.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t('noHits', { scanned: String(results.scanned) })}</p>
                  ) : (
                    <div className="divide-y rounded-md border">
                      {results.data.map((hit) => {
                        const { _id, _entity, _projectId, _schemaVersion, _version, _eventSequence, _status, _createdAt, _updatedAt, _createdBy, _deletedAt, _distance, _score, ...userData } = hit;
                        const preview = JSON.stringify(userData);
                        return (
                          <div key={hit._id} className="flex items-start gap-3 px-3 py-2">
                            <span className="font-mono text-xs tabular-nums w-12 shrink-0">{formatFixed(_score, 3)}</span>
                            <div className="min-w-0">
                              <code className="text-xs text-muted-foreground font-mono">{hit._id}</code>
                              <p className="text-xs text-muted-foreground truncate font-mono">
                                {preview.length > 200 ? preview.slice(0, 200) + '...' : preview}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                )}
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
