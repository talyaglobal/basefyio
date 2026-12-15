'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/format';
import { formatBytes, type EdgeFunction, type EdgeFunctionVersion } from '@/lib/functions';

export function VersionsTab({ projectId, fn, onChanged }: { projectId: string; fn: EdgeFunction; onChanged: () => void }) {
  const [versions, setVersions] = useState<EdgeFunctionVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await api.functions.versions(projectId, fn.slug);
      setVersions([...list].sort((a, b) => b.number - a.number));
    } catch (e: any) {
      setError(e?.message || 'Could not load versions.');
      setVersions((prev) => prev ?? []);
    }
  }, [projectId, fn.slug]);

  useEffect(() => {
    void load();
  }, [load, fn.activeVersion]);

  async function activate(v: EdgeFunctionVersion) {
    const rollback = fn.activeVersion != null && v.number < fn.activeVersion;
    const ok = await confirmDialog({
      title: rollback ? `Roll back to version ${v.number}?` : `Activate version ${v.number}?`,
      description: `New calls to ${fn.slug} will run version ${v.number} right away${fn.activeVersion != null ? ` instead of version ${fn.activeVersion}` : ''}.`,
      confirmText: rollback ? 'Roll back' : 'Activate',
    });
    if (!ok) return;
    setBusy(v.number);
    try {
      await api.functions.activate(projectId, fn.slug, v.number);
      toast.success(`Version ${v.number} is active`);
      onChanged();
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Could not activate this version.');
    } finally {
      setBusy(null);
    }
  }

  if (versions === null) return <Skeleton className="h-40 w-full" />;
  return (
    <div className="flex flex-col gap-4">
      {error && (
        <Alert variant="danger" title="Could not load versions." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
          {error}
        </Alert>
      )}
      {versions.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          No versions yet. Deploy from the Code tab or the command line.
        </p>
      ) : (
        <DataTable caption={`Versions of ${fn.slug}`}>
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Version</th>
                <th scope="col" className="px-3 py-2 font-medium">Build</th>
                <th scope="col" className="px-3 py-2 font-medium">Size</th>
                <th scope="col" className="px-3 py-2 font-medium">Deployed</th>
                <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id} className="border-b align-top last:border-0">
                  <td className="px-3 py-2 font-medium">
                    v{v.number} {v.active && <Badge variant="success">Active</Badge>}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={v.status === 'READY' ? 'success' : v.status === 'FAILED' ? 'danger' : 'info'}>
                      {v.status === 'READY' ? 'Built' : v.status === 'FAILED' ? 'Failed' : v.status}
                    </Badge>
                    {v.status === 'FAILED' && v.buildLog && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-sm text-muted-foreground">Build log</summary>
                        <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-muted/40 p-2 text-mono-sm whitespace-pre-wrap">{v.buildLog}</pre>
                      </details>
                    )}
                  </td>
                  <td className="px-3 py-2">{formatBytes(v.unpackedSize)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(v.createdAt)}</td>
                  <td className="px-3 py-2 text-right">
                    {!v.active && v.status === 'READY' && (
                      <Button size="sm" variant="outline" onClick={() => void activate(v)} disabled={busy !== null}>
                        {fn.activeVersion != null && v.number < fn.activeVersion ? 'Roll back to this' : 'Activate'}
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
