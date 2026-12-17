'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Database } from 'lucide-react';
import { api } from '@/lib/api';
import type { FunctionsDbPath } from '@/lib/functions';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

/**
 * Stage 17: the direct database path of the project's functions (BASEFYIO_DB_URL). Hidden while the server does not
 * offer it. Off by default; "rls" starts sessions as anon, "service" as service_role.
 */
export function DatabasePathCard({ projectId }: { projectId: string }) {
  const [state, setState] = useState<FunctionsDbPath | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const switchId = useId();
  const accessName = useId();

  const load = useCallback(async () => {
    setError(null);
    try {
      setState(await api.functions.egress.database(projectId));
    } catch (e: any) {
      // An API without the route: the path does not exist there.
      if (e?.status === 404) setState({ available: false, enabled: false, access: null, role: null, maxConnections: 0 });
      else setError(e?.message || 'Could not load the database path.');
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function apply(body: { enabled: true; access: 'rls' | 'service' } | { enabled: false }, done: string) {
    setSaving(true);
    try {
      setState(await api.functions.egress.setDatabase(projectId, body));
      toast.success(done);
    } catch (e: any) {
      toast.error(e?.message || 'Could not change the database path.');
    } finally {
      setSaving(false);
    }
  }

  if (!error && state && !state.available && !state.enabled) return null;

  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-4" aria-labelledby="db-path-title">
      <div className="flex items-start gap-3">
        <Database className="mt-0.5 size-5 text-muted-foreground" aria-hidden />
        <div className="flex flex-1 flex-col gap-1">
          <h2 id="db-path-title" className="font-medium">Database connection</h2>
          <p className="text-sm text-muted-foreground">
            Lets your functions connect to this project&apos;s database with a Postgres driver through{' '}
            <code className="text-mono-sm">BASEFYIO_DB_URL</code>. The connection uses a restricted role, never a superuser,
            limited to {state?.maxConnections ?? 5} connections.
          </p>
        </div>
      </div>
      {error && <Alert variant="danger" title="Could not load the database path.">{error}</Alert>}
      {state === null ? (
        !error && <Skeleton className="h-10 w-full" />
      ) : (
        <>
          <div className="flex items-center gap-3">
            <Switch
              id={switchId}
              checked={state.enabled}
              disabled={saving || (!state.available && !state.enabled)}
              onCheckedChange={(on) =>
                void apply(on ? { enabled: true, access: 'rls' } : { enabled: false }, on ? 'Database connection turned on' : 'Database connection turned off')
              }
            />
            <Label htmlFor={switchId}>Allow functions to connect to the database</Label>
            {state.role && <Badge variant="neutral"><code className="text-mono-sm">{state.role}</code></Badge>}
          </div>
          {state.enabled && (
            <fieldset className="flex flex-col gap-2" disabled={saving}>
              <legend className="mb-1 text-sm font-medium">Starting role</legend>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name={accessName}
                  className="mt-1"
                  checked={state.access === 'rls'}
                  onChange={() => void apply({ enabled: true, access: 'rls' }, 'Functions start as anon')}
                />
                <span>
                  <code className="text-mono-sm">anon</code>, row-level security applies (recommended). Switch to{' '}
                  <code className="text-mono-sm">authenticated</code> with <code className="text-mono-sm">SET LOCAL ROLE</code> inside a transaction.
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name={accessName}
                  className="mt-1"
                  checked={state.access === 'service'}
                  onChange={() => void apply({ enabled: true, access: 'service' }, 'Functions start as service_role')}
                />
                <span>
                  <code className="text-mono-sm">service_role</code>, bypasses row-level security like the service key. For trusted server-side work only.
                </span>
              </label>
            </fieldset>
          )}
          {state.enabled && (
            <p className="text-sm text-muted-foreground">Turning it off ends open connections and removes the role. Redeploy functions created before this setting existed.</p>
          )}
        </>
      )}
    </section>
  );
}
