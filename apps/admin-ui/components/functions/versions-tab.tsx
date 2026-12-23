'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { formatBytes, type EdgeFunction, type EdgeFunctionVersion } from '@/lib/functions';

export function VersionsTab({ projectId, fn, onChanged }: { projectId: string; fn: EdgeFunction; onChanged: () => void }) {
  const t = useTranslations('functions.versions');
  const tErrors = useTranslations('errors');
  const [versions, setVersions] = useState<EdgeFunctionVersion[] | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await api.functions.versions(projectId, fn.slug);
      setVersions([...list].sort((a, b) => b.number - a.number));
    } catch (e) {
      setError({ cause: e });
      setVersions((prev) => prev ?? []);
    }
  }, [projectId, fn.slug]);

  useEffect(() => {
    void load();
  }, [load, fn.activeVersion]);

  async function activate(v: EdgeFunctionVersion) {
    const rollback = fn.activeVersion != null && v.number < fn.activeVersion;
    const ok = await confirmDialog({
      title: rollback ? t('rollbackTitle', { number: v.number }) : t('activateTitle', { number: v.number }),
      description:
        fn.activeVersion != null
          ? t('confirmDescriptionReplaces', { slug: fn.slug, number: v.number, current: fn.activeVersion })
          : t('confirmDescription', { slug: fn.slug, number: v.number }),
      confirmText: rollback ? t('rollback') : t('activate'),
    });
    if (!ok) return;
    setBusy(v.number);
    try {
      await api.functions.activate(projectId, fn.slug, v.number);
      toast.success(t('activated', { number: v.number }));
      onChanged();
      await load();
    } catch (e) {
      toast.error(errorText(e, tErrors, { fallback: t('activateFailed') }));
    } finally {
      setBusy(null);
    }
  }

  if (versions === null) return <Skeleton className="h-40 w-full" />;
  return (
    <div className="flex flex-col gap-4">
      {error && (
        <Alert variant="danger" title={t('loadFailed')} action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>}>
          {errorText(error.cause, tErrors, { fallback: t('loadFailed') })}
        </Alert>
      )}
      {versions.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          {t('empty')}
        </p>
      ) : (
        <DataTable caption={t('caption', { slug: fn.slug })}>
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t('version')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('build')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('size')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('deployed')}</th>
                <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">{t('actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id} className="border-b align-top last:border-0">
                  <td className="px-3 py-2 font-medium">
                    v{v.number} {v.active && <Badge variant="success">{t('active')}</Badge>}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={v.status === 'READY' ? 'success' : v.status === 'FAILED' ? 'danger' : 'info'}>
                      {v.status === 'READY' ? t('built') : v.status === 'FAILED' ? t('failed') : v.status}
                    </Badge>
                    {v.status === 'FAILED' && v.buildLog && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-sm text-muted-foreground">{t('buildLog')}</summary>
                        <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-muted/40 p-2 text-mono-sm whitespace-pre-wrap">{v.buildLog}</pre>
                      </details>
                    )}
                  </td>
                  <td className="px-3 py-2">{formatBytes(v.unpackedSize)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(v.createdAt)}</td>
                  <td className="px-3 py-2 text-right">
                    {!v.active && v.status === 'READY' && (
                      <Button size="sm" variant="outline" onClick={() => void activate(v)} disabled={busy !== null}>
                        {fn.activeVersion != null && v.number < fn.activeVersion ? t('rollbackToThis') : t('activate')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
      )}
    </div>
  );
}
