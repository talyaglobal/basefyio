'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Globe, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { egressListProblem, egressPatternProblem, isHostPortEntry, type EgressTcp } from '@/lib/functions';
import { errorText } from '@/lib/i18n/error-text';

/** Project-level allow-list of hosts functions may call. `*` means any public host; `host:port` grants TCP (Stage 17). */
export function EgressCard({ projectId }: { projectId: string }) {
  const t = useTranslations('functions.egress');
  const tProblems = useTranslations('functions.problems');
  const tErrors = useTranslations('errors');
  const [hosts, setHosts] = useState<string[] | null>(null);
  const [tcp, setTcp] = useState<EgressTcp | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [draft, setDraft] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api.functions.egress.get(projectId);
      setHosts(res.hosts);
      setTcp(res.tcp ?? null);
    } catch (e) {
      setError({ cause: e });
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const entry = draft.trim().toLowerCase();
  const problem = egressPatternProblem(entry, tProblems, tcp) ?? (hosts?.includes(entry) ? t('duplicate') : null);
  // `*` covers every host on 80 and 443; host:port grants may sit beside it.
  const anyHost = !!hosts?.includes('*') && hosts.every((h) => h === '*' || isHostPortEntry(h));

  async function save(next: string[], done: string) {
    const listProblem = egressListProblem(next, tProblems, tcp);
    if (listProblem) {
      toast.error(listProblem);
      return;
    }
    setSaving(true);
    try {
      const res = await api.functions.egress.set(projectId, next);
      setHosts(res.hosts);
      toast.success(done);
      return true;
    } catch (e) {
      toast.error(errorText(e, tErrors, { fallback: t('saveFailed') }));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (problem || !hosts) return;
    // Adding a specific host narrows an open list to just that host; a host:port grant leaves the host rules alone.
    const grants = hosts.filter(isHostPortEntry);
    const next = entry === '*' ? ['*', ...grants] : isHostPortEntry(entry) ? [...hosts, entry] : [...hosts.filter((h) => h !== '*'), entry];
    if (await save(next, t('added', { host: entry }))) {
      setDraft('');
      setTouched(false);
    }
  }

  async function remove(host: string) {
    if (!hosts) return;
    const next = hosts.filter((h) => h !== host);
    // An empty list would block every call; say so by keeping the rule explicit.
    await save(next, t('removed', { host }));
  }

  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-4" aria-labelledby="egress-title">
      <div className="flex items-start gap-3">
        <Globe className="mt-0.5 size-5 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <h2 id="egress-title" className="font-medium">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">
            {tcp?.available ? t('descriptionTcp') : t('description')}
          </p>
        </div>
      </div>
      {error && (
        <Alert variant="danger" title={t('loadFailed')} action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>}>
          {errorText(error.cause, tErrors, { fallback: t('loadFailed') })}
        </Alert>
      )}
      {hosts === null ? (
        !error && <Skeleton className="h-16 w-full" />
      ) : (
        <>
          {anyHost && <p className="text-sm text-muted-foreground">{t('anyHost')}</p>}
          {hosts.length === 0 && <p className="text-sm text-warning-text">{t('emptyList')}</p>}
          <ul className="flex flex-wrap gap-2" aria-label={t('allowedHosts')}>
            {hosts.map((h) => (
              <li key={h}>
                <Badge variant="neutral" className="gap-1.5">
                  <code className="text-mono-sm">{h === '*' ? t('anyHostEntry') : h}</code>
                  {(!anyHost || isHostPortEntry(h)) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="size-4 rounded-sm"
                      onClick={() => void remove(h)}
                      disabled={saving}
                      aria-label={t('remove', { host: h })}
                    >
                      <X className="size-3" aria-hidden />
                    </Button>
                  )}
                </Badge>
              </li>
            ))}
          </ul>
          <form onSubmit={add} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-start" autoComplete="off">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="egress-host">{t('addLabel')}</Label>
              <Input
                id="egress-host"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={tcp?.available ? t('placeholderTcp') : t('placeholder')}
                spellCheck={false}
                aria-invalid={touched && !!problem}
                aria-describedby="egress-help"
              />
              <p id="egress-help" className={touched && problem ? 'text-sm text-danger-text' : 'text-sm text-muted-foreground'} role={touched && problem ? 'alert' : undefined}>
                {touched && problem
                  ? problem
                  : tcp?.available
                    ? t('helpTcp', { ports: tcp.ports.join(', ') })
                    : t('help')}
              </p>
            </div>
            <Button type="submit" className="sm:mt-[1.625rem]" disabled={saving} loading={saving}>
              {t('add')}
            </Button>
          </form>
          {anyHost ? null : (
            <div>
              <Button size="sm" variant="outline" disabled={saving} onClick={() => void save(['*', ...(hosts ?? []).filter(isHostPortEntry)], t('anyAllowed'))}>
                {t('allowAny')}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
