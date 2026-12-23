'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CheckCircle2, FileCode, Loader2, XCircle } from 'lucide-react';
import { api, type RepoMigrationListing, type RepoMigrationRunResult } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';

const PATH_KEY = 'basefyio_repo_migrations_path';

function RunResults({ title, results }: { title: string; results: RepoMigrationRunResult[] }) {
  const t = useTranslations('migrationRepo');
  if (!results.length) return null;
  return (
    <div className="space-y-1 rounded-md border bg-muted/30 p-3 text-xs">
      <p className="font-medium">{title}</p>
      {results.map((r) => (
        <div key={r.name}>
          <p className="flex items-center gap-1.5 font-mono">
            {r.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-success-text" />
            ) : r.skipped ? (
              <span className="inline-block h-3.5 w-3.5 rounded-full border" />
            ) : (
              <XCircle className="h-3.5 w-3.5 text-danger-text" />
            )}
            {r.name}
            {r.skipped && <span className="font-sans text-muted-foreground">{t('notRun')}</span>}
            {typeof r.duration === 'number' && <span className="font-sans text-muted-foreground">{r.duration} ms</span>}
          </p>
          {r.error && <p className="ml-5 whitespace-pre-wrap text-danger-text">{r.error}</p>}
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
  const t = useTranslations('migrationRepo');
  const tErrors = useTranslations('errors');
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
      toast.error(errorText(err, tErrors, { fallback: t('listFailed') }));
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
      if (res.ok) toast.success(t('dryRunPassed'));
      else toast.error(t('dryRunFailedSee'));
    } catch (err: any) {
      setDryResults([]);
      setDryOkFor(null);
      toast.error(errorText(err, tErrors, { fallback: t('dryRunFailed') }));
    } finally {
      setRunning(null);
    }
  }

  async function apply() {
    if (!listing || dryOkFor !== selectionKey(selected)) return;
    const ok = await confirmDialog({
      title: t('confirmTitle', { count: selected.size }),
      description: t('confirmDescription'),
      confirmText: t('confirm'),
      destructive: true,
    });
    if (!ok) return;
    setRunning('apply');
    try {
      const res = await api.integrations.applyRepoMigrations(projectId, { path: listing.path, files: [...selected] });
      if (!res.dryRun.ok) {
        setDryResults(res.dryRun.results);
        setDryOkFor(null);
        toast.error(t('nothingApplied'));
      } else {
        setApplyResults(res.applied);
        if (res.ok) toast.success(t('appliedCount', { count: res.applied.length }));
        else toast.error(t('stopped'));
      }
      const fresh = await api.integrations.listRepoMigrations(projectId, listing.path);
      setListing(fresh);
      setSelected(new Set(fresh.files.filter((f) => !f.applied).map((f) => f.name)));
      setDryOkFor(null);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('applyFailed') }));
    } finally {
      setRunning(null);
    }
  }

  const canApply = !!listing && selected.size > 0 && dryOkFor === selectionKey(selected) && !running;

  return (
    <div className="space-y-3" data-tour="project-integrations-github-migrations">
      <div>
        <p className="text-xs font-medium text-muted-foreground">{t('title')}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('intro')}
        </p>
      </div>
      <div className="flex gap-2">
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="supabase/migrations"
          aria-label={t('folderLabel')}
          className="h-8 font-mono text-xs"
        />
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t('listFiles')}
        </Button>
      </div>

      {listing && (
        <>
          {listing.files.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('noFiles', { path: listing.path, ref: listing.ref })}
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
                        {t('applied', { date: formatDateTime(f.applied.appliedAt) })}
                        {f.applied.changedSince && (
                          <span className="ml-1 text-warning-text">
                            {t('changedSince')}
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
              {t('dryRunButton', { count: selected.size })}
            </Button>
            <Button size="sm" onClick={() => void apply()} disabled={!canApply}>
              {running === 'apply' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {t('apply')}
            </Button>
            <span className="text-xs text-muted-foreground">
              {t('pending', { pending: listing.pending, repo: listing.repo, ref: listing.ref })}
            </span>
          </div>
          <RunResults title={t('dryRunTitle')} results={dryResults} />
          <RunResults title={t('appliedTitle')} results={applyResults} />
        </>
      )}
    </div>
  );
}
