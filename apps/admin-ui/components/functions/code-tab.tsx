'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Rocket } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  bytesToText,
  findEntrypoint,
  packWithEntry,
  unpackTarGz,
  type TarFile,
} from '@/lib/functions-archive';
import { starterSource, type DeployResult, type EdgeFunction } from '@/lib/functions';

/** Single-file editor for the entrypoint; other files of the opened version ride along unchanged. */
export function CodeTab({ projectId, fn, onDeployed }: { projectId: string; fn: EdgeFunction; onDeployed: () => void }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [entry, setEntry] = useState('index.ts');
  const [others, setOthers] = useState<TarFile[]>([]);
  const [source, setSource] = useState('');
  const [saved, setSaved] = useState('');
  const [deploying, setDeploying] = useState(false);
  const [activate, setActivate] = useState(true);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [deployError, setDeployError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      let number = fn.activeVersion;
      if (number == null) {
        const versions = await api.functions.versions(projectId, fn.slug);
        number = versions.reduce<number | null>((max, v) => (max == null || v.number > max ? v.number : max), null);
      }
      if (number == null) {
        setSource(starterSource());
        setSaved('');
        setOthers([]);
        setEntry('index.ts');
      } else {
        const files = await unpackTarGz(await api.functions.source(projectId, fn.slug, number));
        const main = findEntrypoint(files);
        if (!main) throw new Error('This version has no entrypoint file.');
        const text = bytesToText(main.data);
        setEntry(main.path);
        setOthers(files.filter((f) => f.path !== main.path));
        setSource(text);
        setSaved(text);
      }
    } catch (e: any) {
      setLoadError(e?.message || 'Could not load the source.');
    } finally {
      setLoading(false);
    }
  }, [projectId, fn.slug, fn.activeVersion]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => source !== saved, [source, saved]);

  async function deploy() {
    setDeploying(true);
    setDeployError(null);
    setResult(null);
    try {
      const archive = await packWithEntry(entry, source, others);
      const res = await api.functions.deploy(projectId, fn.slug, archive, { activate });
      setResult(res);
      if (res.version.status === 'READY') {
        setSaved(source);
        toast.success(`Version ${res.version.number} is ready`);
      } else {
        toast.error(`Version ${res.version.number} did not build`);
      }
      onDeployed();
    } catch (e: any) {
      setDeployError(e?.message || 'Deploy failed.');
    } finally {
      setDeploying(false);
    }
  }

  if (loading) return <Skeleton className="h-64 w-full" />;
  if (loadError) {
    return (
      <Alert variant="danger" title="Could not load the source." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
        {loadError}
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="fn-source">
          {entry}
          {dirty && <span className="ml-2 text-muted-foreground">(unsaved changes)</span>}
        </Label>
        <textarea
          id="fn-source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-describedby="fn-source-help"
          className="h-[28rem] w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-mono-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <p id="fn-source-help" className="text-sm text-muted-foreground">
          {others.length > 0
            ? `${others.length} other file${others.length === 1 ? '' : 's'} of this version are kept as they are. `
            : ''}
          Deploying builds a new version. For several files, use the command line.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Button onClick={() => void deploy()} disabled={deploying || source.trim() === ''}>
          {deploying ? <Loader2 className="animate-spin" aria-hidden /> : <Rocket aria-hidden />} Deploy
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} className="size-4 rounded border-input" />
          Make it the active version when the build succeeds
        </label>
      </div>
      <div aria-live="polite" className="flex flex-col gap-3">
        {deployError && (
          <Alert variant="danger" title="Deploy failed.">
            {deployError}
          </Alert>
        )}
        {result && (
          <div className="flex flex-col gap-2 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">Version {result.version.number}</span>
              <Badge variant={result.version.status === 'READY' ? 'success' : result.version.status === 'FAILED' ? 'danger' : 'info'}>
                {result.version.status === 'READY' ? 'Built' : result.version.status === 'FAILED' ? 'Build failed' : result.version.status}
              </Badge>
              {result.version.status === 'READY' && (
                <span className="text-sm text-muted-foreground">{result.version.active ? 'Active' : 'Not active'}</span>
              )}
            </div>
            <h3 className="text-sm font-medium">Build log</h3>
            <pre className="max-h-72 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-mono-sm whitespace-pre-wrap" tabIndex={0} aria-label="Build log">
              {result.version.buildLog?.trim() || 'The build printed nothing.'}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
