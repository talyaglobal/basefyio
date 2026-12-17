'use client';

import { useCallback, useEffect, useState } from 'react';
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

/** Project-level allow-list of hosts functions may call. `*` means any public host; `host:port` grants TCP (Stage 17). */
export function EgressCard({ projectId }: { projectId: string }) {
  const [hosts, setHosts] = useState<string[] | null>(null);
  const [tcp, setTcp] = useState<EgressTcp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api.functions.egress.get(projectId);
      setHosts(res.hosts);
      setTcp(res.tcp ?? null);
    } catch (e: any) {
      setError(e?.message || 'Could not load network access.');
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const entry = draft.trim().toLowerCase();
  const problem = egressPatternProblem(entry, tcp) ?? (hosts?.includes(entry) ? 'That host is already in the list.' : null);
  // `*` covers every host on 80 and 443; host:port grants may sit beside it.
  const anyHost = !!hosts?.includes('*') && hosts.every((h) => h === '*' || isHostPortEntry(h));

  async function save(next: string[], done: string) {
    const listProblem = egressListProblem(next, tcp);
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
    } catch (e: any) {
      toast.error(e?.message || 'Could not save network access.');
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
    if (await save(next, `${entry} added`)) {
      setDraft('');
      setTouched(false);
    }
  }

  async function remove(host: string) {
    if (!hosts) return;
    const next = hosts.filter((h) => h !== host);
    // An empty list would block every call; say so by keeping the rule explicit.
    await save(next, `${host} removed`);
  }

  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-4" aria-labelledby="egress-title">
      <div className="flex items-start gap-3">
        <Globe className="mt-0.5 size-5 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <h2 id="egress-title" className="font-medium">Network access</h2>
          <p className="text-sm text-muted-foreground">
            Which hosts your functions may call. Calls use ports 80 and 443
            {tcp?.available ? ', and other ports only to an exact host:port you grant' : ''}. Mail ports and private addresses are never reachable, whatever this list says.
          </p>
        </div>
      </div>
      {error && (
        <Alert variant="danger" title="Could not load network access." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
          {error}
        </Alert>
      )}
      {hosts === null ? (
        !error && <Skeleton className="h-16 w-full" />
      ) : (
        <>
          {anyHost && <p className="text-sm text-muted-foreground">Any public host is allowed. Add a host to allow only the hosts you list.</p>}
          {hosts.length === 0 && <p className="text-sm text-warning-text">The list is empty, so functions cannot call any host.</p>}
          <ul className="flex flex-wrap gap-2" aria-label="Allowed hosts">
            {hosts.map((h) => (
              <li key={h}>
                <Badge variant="neutral" className="gap-1.5">
                  <code className="text-mono-sm">{h === '*' ? '* (any public host)' : h}</code>
                  {(!anyHost || isHostPortEntry(h)) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="size-4 rounded-sm"
                      onClick={() => void remove(h)}
                      disabled={saving}
                      aria-label={`Remove ${h}`}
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
              <Label htmlFor="egress-host">Add a host</Label>
              <Input
                id="egress-host"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={tcp?.available ? 'api.example.com, *.example.com or db.example.com:5432' : 'api.example.com or *.example.com'}
                spellCheck={false}
                aria-invalid={touched && !!problem}
                aria-describedby="egress-help"
              />
              <p id="egress-help" className={touched && problem ? 'text-sm text-danger-text' : 'text-sm text-muted-foreground'} role={touched && problem ? 'alert' : undefined}>
                {touched && problem
                  ? problem
                  : `An exact host, *.example.com for all its subdomains, or * for any public host.${tcp?.available ? ` For another port, an exact host:port (ports ${tcp.ports.join(', ')}).` : ''}`}
              </p>
            </div>
            <Button type="submit" className="sm:mt-[1.625rem]" disabled={saving} loading={saving}>
              Add host
            </Button>
          </form>
          {anyHost ? null : (
            <div>
              <Button size="sm" variant="outline" disabled={saving} onClick={() => void save(['*', ...(hosts ?? []).filter(isHostPortEntry)], 'Any public host is allowed')}>
                Allow any public host
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
