'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Database } from 'lucide-react';
import { api } from '@/lib/api';
import type { FunctionsDbPath } from '@/lib/functions';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { errorText } from '@/lib/i18n/error-text';

/**
 * Stage 17: the direct database path of the project's functions (BASEFYIO_DB_URL). Hidden while the server does not
 * offer it. Off by default; "rls" starts sessions as anon, "service" as service_role.
 */
export function DatabasePathCard({ projectId }: { projectId: string }) {
  const t = useTranslations('functions.database');
  const tErrors = useTranslations('errors');
  const [state, setState] = useState<FunctionsDbPath | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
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
      else setError({ cause: e });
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
    } catch (e) {
      toast.error(errorText(e, tErrors, { fallback: t('changeFailed') }));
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
          <h2 id="db-path-title" className="font-medium">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">
            {t.rich('description', {
              code: (chunks) => <code className="text-mono-sm">{chunks}</code>,
              variable: 'BASEFYIO_DB_URL',
              max: state?.maxConnections ?? 5,
            })}
          </p>
        </div>
      </div>
      {error && <Alert variant="danger" title={t('loadFailed')}>{errorText(error.cause, tErrors, { fallback: t('loadFailed') })}</Alert>}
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
                void apply(on ? { enabled: true, access: 'rls' } : { enabled: false }, on ? t('turnedOn') : t('turnedOff'))
              }
            />
            <Label htmlFor={switchId}>{t('allow')}</Label>
            {state.role && <Badge variant="neutral"><code className="text-mono-sm">{state.role}</code></Badge>}
          </div>
          {state.enabled && (
            <fieldset className="flex flex-col gap-2" disabled={saving}>
              <legend className="mb-1 text-sm font-medium">{t('startingRole')}</legend>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name={accessName}
                  className="mt-1"
                  checked={state.access === 'rls'}
                  onChange={() => void apply({ enabled: true, access: 'rls' }, t('startsAs', { role: 'anon' }))}
                />
                <span>
                  {t.rich('rls', {
                    code: (chunks) => <code className="text-mono-sm">{chunks}</code>,
                    anon: 'anon',
                    authenticated: 'authenticated',
                    statement: 'SET LOCAL ROLE',
                  })}
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name={accessName}
                  className="mt-1"
                  checked={state.access === 'service'}
                  onChange={() => void apply({ enabled: true, access: 'service' }, t('startsAs', { role: 'service_role' }))}
                />
                <span>
                  {t.rich('service', { code: (chunks) => <code className="text-mono-sm">{chunks}</code>, role: 'service_role' })}
                </span>
              </label>
            </fieldset>
          )}
          {state.enabled && (
            <p className="text-sm text-muted-foreground">{t('turnOffNote')}</p>
          )}
        </>
      )}
    </section>
  );
}
