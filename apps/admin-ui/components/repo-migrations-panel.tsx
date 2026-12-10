'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, FileCode, Loader2, XCircle } from 'lucide-react';
import { api, type RepoMigrationListing, type RepoMigrationRunResult } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { formatDateTime } from '@/lib/format';

const PATH_KEY = 'basefyio_repo_migrations_path';

function RunResults({ title, results }: { title: string; results: RepoMigrationRunResult[] }) {
  if (!results.length) return null;
  return (
    <div className="space-y-1 rounded-md border bg-muted/30 p-3 text-xs">
      <p className="font-medium">{title}</p>
      {results.map((r) => (
        <div key={r.name}>
          <p className="flex items-center gap-1.5 font-mono">
            {r.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            ) : r.skipped ? (
              <span className="inline-block h-3.5 w-3.5 rounded-full border" />
            ) : (
              <XCircle className="h-3.5 w-3.5 text-red-600" />
            )}
            {r.name}
            {r.skipped && <span className="font-sans text-muted-foreground">not run</span>}
            {typeof r.duration === 'number' && <span className="font-sans text-muted-foreground">{r.duration} ms</span>}
          </p>
          {r.error && <p className="ml-5 whitespace-pre-wrap text-red-700 dark:text-red-300">{r.error}</p>}
        </div>
      ))}
    </div>
  );
}

/**
 * Migrations from the connected GitHub repository (#330). Lists the `.sql` files of a
 * folder in name order, dry-runs a selection (rolled back, nothing kept) and applies
 * it only on an explicit click after a clean dry run. Applied files are recorded and
 * shown; nothing runs on push or on its own.
 */
export function RepoMigrationsPanel({ projectId }: { projectId: string }) {
  const [path, setPath] = useState('supabase/migrations');
  useEffect(() => {
    const saved = window.localStorage.getItem(PATH_KEY);
    if (saved) setPath(saved);
  }, []);
  const [listing, setListing] = useState<RepoMigrationListing | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState<'dry' | 'apply' | null>(null);
  const [dryResults, setDryResults] = useState<RepoMigrationRunResult[]>([]);
  const [dryOkFor, setDryOkFor] = useState<string | null>(null);
  const [applyResults, setApplyResults] = useState<RepoMigrationRunResult[]>([]);

  const selectionKey = (s: Set<string>) => [...s].sort().join('\n');

  async function load() {
    setLoading(true);
    setDryResults([]);
    setApplyResults([]);
    setDryOkFor(null);
    try {
      const res = await api.integrations.listRepoMigrations(projectId, path.trim() || undefined);
      setListing(res);
      setPath(res.path);
      window.localStorage.setItem(PATH_KEY, res.path);
      setSelected(new Set(res.files.filter((f) => !f.applied).map((f) => f.name)));
    } catch (err: any) {
      setListing(null);
      toast.error(err?.message || 'Could not list the migration files');
    } finally {
      setLoading(false);
    }
  }

  function toggle(name: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
    setDryOkFor(null);
  }

  async function dryRun() {
    if (!listing || selected.size === 0) return;
    setRunning('dry');
    setApplyResults([]);
    try {
      const res = await api.integrations.dryRunRepoMigrations(projectId, { path: listing.path, files: [...selected] });
      setDryResults(res.results);
      setDryOkFor(res.ok ? selectionKey(selected) : null);
      if (res.ok) toast.success('Dry run passed; nothing was kept');
      else toast.error('Dry run failed; see the file that failed');
    } catch (err: any) {
      setDryResults([]);
      setDryOkFor(null);
      toast.error(err?.message || 'Dry run failed');
    } finally {
      setRunning(null);
    }
  }

  async function apply() {
    if (!listing || dryOkFor !== selectionKey(selected)) return;
    const ok = await confirmDialog({
      title: `Apply ${selected.size} migration file(s)?`,
      description: `They run in name order against this project's database, each in its own transaction, after one more dry run. A file that fails stops the run; the files before it stay applied.`,
      confirmText: 'Apply migrations',
      destructive: true,
    });
    if (!ok) return;
    setRunning('apply');
    try {
      const res = await api.integrations.applyRepoMigrations(projectId, { path: listing.path, files: [...selected] });
      if (!res.dryRun.ok) {
        setDryResults(res.dryRun.results);
        setDryOkFor(null);
        toast.error('The dry run failed this time; nothing was applied');
      } else {
        setApplyResults(res.applied);
        if (res.ok) toast.success(`Applied ${res.applied.length} migration file(s)`);
        else toast.error('A migration failed; the run stopped there');
      }
      const fresh = await api.integrations.listRepoMigrations(projectId, listing.path);
      setListing(fresh);
      setSelected(new Set(fresh.files.filter((f) => !f.applied).map((f) => f.name)));
      setDryOkFor(null);
    } catch (err: any) {
      toast.error(err?.message || 'Could not apply the migrations');
    } finally {
      setRunning(null);
    }
  }

  const canApply = !!listing && selected.size > 0 && dryOkFor === selectionKey(selected) && !running;

  return (
    <div className="space-y-3" data-tour="project-integrations-github-migrations">
      <div>
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Migrations from this repository</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Lists the .sql files of a folder in name order. Run a dry run first (rolled back, nothing kept), then apply.
          Nothing runs on its own.
        </p>
      </div>
      <div className="flex gap-2">
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="supabase/migrations"
          aria-label="Migrations folder in the repository"
          className="h-8 font-mono text-xs"
        />
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'List files'}
        </Button>
      </div>

      {listing && (
        <>
          {listing.files.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No .sql files in {listing.path} on {listing.ref}.
            </p>
          ) : (
            <div className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-2">
              {listing.files.map((f) => (
                <label key={f.path} className="flex items-start gap-2 rounded px-1 py-0.5 text-xs hover:bg-muted/50">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={selected.has(f.name)}
                    disabled={!!f.applied || !!running}
                    onChange={() => toggle(f.name)}
                  />
                  <FileCode className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="font-mono">{f.name}</span>{' '}
                    <span className="text-muted-foreground">{Math.max(1, Math.round(f.size / 1024))} KB</span>
                    {f.applied && (
                      <span className="block text-muted-foreground">
                        Applied {formatDateTime(f.applied.appliedAt)}
                        {f.applied.changedSince && (
                          <span className="ml-1 text-amber-700 dark:text-amber-300">
                            · the file changed in the repository since then
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void dryRun()} disabled={!selected.size || !!running}>
              {running === 'dry' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Dry run ({selected.size})
            </Button>
            <Button size="sm" onClick={() => void apply()} disabled={!canApply}>
              {running === 'apply' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Apply
            </Button>
            <span className="text-xs text-muted-foreground">
              {listing.pending} not applied · {listing.repo} @ {listing.ref}
            </span>
          </div>
          <RunResults title="Dry run (rolled back)" results={dryResults} />
          <RunResults title="Applied" results={applyResults} />
        </>
      )}
    </div>
  );
}
