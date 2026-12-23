'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CheckCircle2, ExternalLink, GitBranch, GitCompare, Info, Loader2, Plus, RefreshCw, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import type { PreviewBranchListItem } from '@/lib/types';
import { branchRowState, branchSetupLabel, secondsSince } from '@/lib/branch-progress';
import { useProject } from '@/contexts/project-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/format';
import { BranchSchemaDiffDialog } from '@/components/branch-schema-diff-dialog';

/** Same rule the API enforces (CreatePreviewBranchDto). */
const BRANCH_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

function SyncChip({ item }: { item: PreviewBranchListItem }) {
  const state = branchRowState(item);
  if (state === 'setting-up') {
    return (
      <span className="inline-flex items-center gap-1 rounded-xs bg-info-subtle px-2 py-0.5 text-xs font-semibold text-info-text">
        <Loader2 className="h-3 w-3 animate-spin" /> Setting up
      </span>
    );
  }
  if (state === 'setup-failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-xs bg-danger-subtle px-2 py-0.5 text-xs font-semibold text-danger-text">
        <XCircle className="h-3 w-3" /> Setup failed
      </span>
    );
  }
  if (state === 'copying') {
    return (
      <span className="inline-flex items-center gap-1 rounded-xs bg-info-subtle px-2 py-0.5 text-xs font-semibold text-info-text">
        <Loader2 className="h-3 w-3 animate-spin" /> Copying
      </span>
    );
  }
  if (state === 'copy-failed') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-xs bg-danger-subtle px-2 py-0.5 text-xs font-semibold text-danger-text"
        title={item.syncError ?? undefined}
      >
        <XCircle className="h-3 w-3" /> Failed
      </span>
    );
  }
  if (state === 'partial') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-xs bg-warning-subtle px-2 py-0.5 text-xs font-semibold text-warning-text"
        title={item.syncError ?? undefined}
      >
        <CheckCircle2 className="h-3 w-3" /> Partial
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-xs bg-success-subtle px-2 py-0.5 text-xs font-semibold text-success-text"
      title={item.syncError ?? undefined}
    >
      <CheckCircle2 className="h-3 w-3" /> Ready
    </span>
  );
}

/**
 * Preview branches of a project: disposable child projects with their own
 * database, auth realm and keys, populated from this project's schema (and
 * optionally its rows). Used to try a migration or a feature against the real
 * structure without touching the project people depend on.
 */
export function ProjectBranchesPanel({ projectId }: { projectId: string }) {
  const router = useRouter();
  const { project } = useProject();
  const [branches, setBranches] = useState<PreviewBranchListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState('');
  const [dataMode, setDataMode] = useState<'schema' | 'full'>('schema');
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  // Clock for the "Setting up… 42s" rows; ticks only while a branch is being set up (#297).
  const [now, setNow] = useState(() => Date.now());
  // #178: read-only schema comparison and reset-from-parent.
  const [diffBranch, setDiffBranch] = useState<PreviewBranchListItem | null>(null);
  const [resetBranch, setResetBranch] = useState<PreviewBranchListItem | null>(null);
  const [resetTyped, setResetTyped] = useState('');
  const [resetting, setResetting] = useState(false);

  const isBranch = !!project?.previewBranch;
  const isNoSql = project?.databaseType === 'NOSQL';
  const unavailable = isBranch || isNoSql;

  const load = useCallback(async () => {
    try {
      setBranches(await api.projects.listBranches(projectId));
      setLoadError(null);
    } catch (err: any) {
      // Said in the panel, not as a toast: this runs every five seconds while a branch is set up.
      setLoadError(err?.message || 'Could not load preview branches');
    } finally {
      setLoading(false);
    }
  }, [projectId]);
  useLiveArea({ project: projectId }, ['branches'], load);

  useEffect(() => {
    if (!project) return;
    if (unavailable) {
      setLoading(false);
      return;
    }
    void load();
  }, [project, unavailable, load]);

  // A branch is set up and then populated in the background; refresh until none is busy.
  const anySettingUp = branches.some((b) => branchRowState(b) === 'setting-up');
  const anyBusy = anySettingUp || branches.some((b) => branchRowState(b) === 'copying');
  useEffect(() => {
    if (!anyBusy) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [anyBusy, load]);
  useEffect(() => {
    if (!anySettingUp) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anySettingUp]);

  const nameValid = BRANCH_NAME_PATTERN.test(name);

  function resetDialog() {
    setDialogOpen(false);
    setName('');
    setDataMode('schema');
  }

  async function createBranch() {
    if (!nameValid) return;
    setCreating(true);
    const branchName = name;
    try {
      // The API answers once the branch row exists; its database and auth are set up in the
      // background and the row in the list shows how far it got (#178, #297).
      await api.projects.createBranch(projectId, { name: branchName, dataMode });
      toast.success(`Creating preview branch "${branchName}". Its progress is shown in the list; you can leave this page.`);
      resetDialog();
      await load();
    } catch (err: any) {
      const uncertain = !err?.status || err.status >= 500;
      if (!uncertain) {
        toast.error(err?.message || 'Could not create the preview branch');
        return;
      }
      // No answer: the server may still have created the row. Close the dialog and say what the list shows.
      resetDialog();
      let found: boolean | null = null;
      try {
        const list = await api.projects.listBranches(projectId);
        setBranches(list);
        setLoadError(null);
        found = list.some((b) => b.branchName === branchName);
      } catch {
        /* the list is unknown: the message below must not claim the branch is missing */
      }
      if (found) toast.success(`Preview branch "${branchName}" was accepted; its progress is shown in the list.`);
      else if (found === null)
        toast.error(
          `The server did not answer while creating "${branchName}". It may exist already: check the list here before you try again.`,
        );
      else
        toast.error(
          `The server did not answer while creating "${branchName}" (${err?.message || 'no response'}). It is not in the list; try again.`,
        );
    } finally {
      setCreating(false);
    }
  }

  async function retryBranch(item: PreviewBranchListItem) {
    setRetryingId(item.id);
    try {
      await api.projects.retryBranch(projectId, item.id);
      toast.success(`Setting up "${item.branchName}" again. Its progress is shown in the list.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not retry the preview branch');
    } finally {
      setRetryingId(null);
      await load();
    }
  }

  async function deleteBranch(item: PreviewBranchListItem) {
    const ok = await confirmDialog({
      title: `Delete preview branch "${item.branchName}"?`,
      description:
        branchRowState(item) === 'setup-failed'
          ? 'Its setup failed, so it holds no data; it is removed at once. This project is not affected.'
          : 'The branch project, its database and its auth realm move to the trash and are purged after 24 hours. This project is not affected.',
      confirmText: 'Delete branch',
      destructive: true,
    });
    if (!ok) return;
    setDeletingId(item.id);
    try {
      await api.projects.deleteBranch(projectId, item.id);
      toast.success(`Preview branch "${item.branchName}" moved to trash`);
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not delete the preview branch');
    } finally {
      setDeletingId(null);
    }
  }

  async function confirmReset() {
    if (!resetBranch || resetTyped.trim() !== resetBranch.branchName) return;
    setResetting(true);
    try {
      await api.projects.resetBranch(projectId, resetBranch.id, resetTyped.trim());
      toast.success(`Preview branch "${resetBranch.branchName}" reset. The new one is being set up; its progress is shown in the list.`);
      setResetBranch(null);
      setResetTyped('');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not reset the preview branch');
      await load();
    } finally {
      setResetting(false);
    }
  }

  return (
    <section className="rounded-md border bg-card p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div data-tour={loading ? undefined : 'project-branches-intro'}>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <GitBranch className="h-4 w-4" /> Preview branches
          </h2>
          <p className="text-xs text-muted-foreground">
            A branch is a separate project with its own database, auth realm and API keys, created from this
            project&apos;s schema (and optionally its data). Try a migration or a feature there; this project is never
            touched.
          </p>
        </div>
        {!unavailable && (
          <Button size="sm" onClick={() => setDialogOpen(true)} disabled={!project} data-tour="project-branches-new">
            <Plus className="mr-2 h-4 w-4" />
            New branch
          </Button>
        )}
      </div>

      {isBranch && project?.previewBranch && (
        <div className="flex items-start gap-3 rounded-lg border p-3 text-sm" data-tour="project-branches-unavailable">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p>
            This project is itself a preview branch of{' '}
            <Link
              href={`/dashboard/projects/${project.previewBranch.parentProjectId}/branches`}
              className="font-medium text-link underline-offset-2 hover:underline"
            >
              {project.previewBranch.parentName ?? 'its parent'}
            </Link>
            . Branches are one level deep; create new branches from the parent project.
          </p>
        </div>
      )}

      {!isBranch && isNoSql && (
        <div className="flex items-start gap-3 rounded-lg border p-3 text-sm" data-tour="project-branches-unavailable">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p>Preview branches are available for PostgreSQL projects only.</p>
        </div>
      )}

      {!unavailable && (
        <>
          {!loading && loadError && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-subtle p-3 text-sm text-danger-text"
              role="alert"
            >
              <p>
                {branches.length > 0 ? 'The list below may be out of date. ' : 'The preview branches could not be loaded. '}
                {loadError}
              </p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                <RefreshCw className="mr-2 h-3.5 w-3.5" /> Try again
              </Button>
            </div>
          )}
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading branches…
            </div>
          ) : branches.length === 0 && loadError ? null : branches.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground" data-tour="project-branches-list">
              No preview branches yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground" data-tour="project-branches-list">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Branch</th>
                    <th className="py-2 pr-3 font-medium">Copied</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Created</th>
                    <th className="py-2 font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => {
                    const state = branchRowState(b);
                    const setupError = b.setup?.error ?? b.syncError;
                    return (
                    <tr key={b.id} className="border-t align-top">
                      <td className="py-2 pr-3">
                        <p className="font-medium">{b.branchName}</p>
                        <p className="text-xs text-muted-foreground">{b.name}</p>
                        {state === 'setting-up' && (
                          <p className="mt-1 text-xs text-muted-foreground" data-testid="branch-setup-progress">
                            {branchSetupLabel(b.setup?.steps, secondsSince(b.setup?.startedAt ?? b.createdAt, now))}
                          </p>
                        )}
                        {state === 'setup-failed' && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-danger-text">
                            {setupError || 'Setup failed.'} Retry sets it up again; Delete removes it.
                          </p>
                        )}
                        {state === 'copy-failed' && b.syncError && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-danger-text">
                            {b.syncError} Reset copies it again from this project.
                          </p>
                        )}
                        {b.syncStatus === 'partial' && b.syncError && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-warning-text">{b.syncError}</p>
                        )}
                        {b.syncStatus === 'ready' && b.syncError && !/^pg_restore ignored \d+ error/.test(b.syncError) && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-muted-foreground">{b.syncError}</p>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-xs">{b.dataMode === 'full' ? 'Schema + data' : 'Schema only'}</td>
                      <td className="py-2 pr-3">
                        <SyncChip item={b} />
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-xs">{formatDateTime(b.createdAt)}</td>
                      <td className="py-2">
                        <div className="flex justify-end gap-2">
                          {state === 'setup-failed' && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void retryBranch(b)}
                              disabled={retryingId === b.id || deletingId === b.id}
                              title="Set this branch up again with the same name and copy mode"
                            >
                              {retryingId === b.id ? (
                                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                              )}
                              Retry
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => router.push(`/dashboard/projects/${b.id}`)}
                            disabled={state === 'setting-up' || state === 'setup-failed'}
                          >
                            <ExternalLink className="mr-2 h-3.5 w-3.5" />
                            Open
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDiffBranch(b)}
                            disabled={state === 'copying' || b.status !== 'ACTIVE'}
                            title="Compare this branch's schema with this project"
                          >
                            <GitCompare className="mr-2 h-3.5 w-3.5" />
                            Diff
                          </Button>
                          {state !== 'setup-failed' && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setResetTyped('');
                                setResetBranch(b);
                              }}
                              disabled={state === 'setting-up' || state === 'copying' || deletingId === b.id}
                              title="Recreate this branch from this project's current schema"
                              aria-label={`Reset ${b.branchName} from this project`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void deleteBranch(b)}
                            disabled={deletingId === b.id || retryingId === b.id || state === 'setting-up'}
                            title={
                              state === 'setting-up'
                                ? 'Can be deleted once its setup has finished or failed'
                                : state === 'setup-failed'
                                  ? 'Remove this failed branch'
                                  : 'Move this branch to the trash'
                            }
                            aria-label={`Delete ${b.branchName}`}
                          >
                            {deletingId === b.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Branches do not count toward the plan&apos;s project limit; each project can keep a few live branches at a
            time. Deleting this project moves its branches to the trash too; restoring it does not bring them back.
          </p>
        </>
      )}

      <BranchSchemaDiffDialog
        projectId={projectId}
        branch={diffBranch}
        onOpenChange={(open) => !open && setDiffBranch(null)}
      />

      <Dialog open={!!resetBranch} onOpenChange={(open) => !resetting && !open && setResetBranch(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset &quot;{resetBranch?.branchName}&quot; from this project?</DialogTitle>
            <DialogDescription>
              The branch is recreated from {project?.name ?? 'this project'}&apos;s current
              {resetBranch?.dataMode === 'full' ? ' schema and data' : ' schema'}. Everything changed in the branch is
              lost. The current branch moves to the trash (restorable for 24 hours) and the new one gets its own URL and
              API keys. This project is only read.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="branch-reset-confirm">
              Type <span className="font-semibold">{resetBranch?.branchName}</span> to confirm.
            </Label>
            <Input
              id="branch-reset-confirm"
              value={resetTyped}
              onChange={(e) => setResetTyped(e.target.value)}
              autoComplete="off"
              autoFocus
            />
            {resetting && (
              <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
                Moving the branch to the trash and starting the new one…
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetBranch(null)} disabled={resetting}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmReset()}
              disabled={resetting || resetTyped.trim() !== resetBranch?.branchName}
            >
              {resetting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Resetting…
                </>
              ) : (
                'Reset branch'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialogOpen} onOpenChange={(open) => !creating && setDialogOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New preview branch</DialogTitle>
            <DialogDescription>
              Creates a separate project from {project?.name ?? 'this project'}. The dialog closes at once and the
              branch appears in the list as &quot;Setting up&quot; (its database and authentication, usually 20 to 60
              seconds), then &quot;Copying&quot; while the{dataMode === 'full' ? ' schema and data are' : ' schema is'}{' '}
              copied. A setup that does not finish within 5 minutes is marked failed, and you can retry or delete it.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="branch-name">Branch name</Label>
              <Input
                id="branch-name"
                value={name}
                onChange={(e) => setName(e.target.value.toLowerCase())}
                placeholder="pr-42"
                maxLength={40}
                autoFocus
              />
              <p className={`text-xs ${name && !nameValid ? 'text-danger-text' : 'text-muted-foreground'}`}>
                2-40 characters: lowercase letters, digits and hyphens, starting and ending with a letter or digit.
              </p>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">What to copy</legend>
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm">
                <input
                  type="radio"
                  name="branch-data-mode"
                  className="mt-1"
                  checked={dataMode === 'schema'}
                  onChange={() => setDataMode('schema')}
                />
                <span>
                  <span className="font-medium">Schema only</span>
                  <span className="block text-xs text-muted-foreground">
                    Tables, views, functions and policies, with no rows. Fast at any size.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm">
                <input
                  type="radio"
                  name="branch-data-mode"
                  className="mt-1"
                  checked={dataMode === 'full'}
                  onChange={() => setDataMode('full')}
                />
                <span>
                  <span className="font-medium">Schema and data</span>
                  <span className="block text-xs text-muted-foreground">
                    Every row as of now. Large databases are refused; branch schema-only instead.
                  </span>
                </span>
              </label>
            </fieldset>
            <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
              Not copied: auth users, storage files, flows and realtime settings. The branch starts with an empty auth
              realm and empty buckets, and gets its own API keys.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button onClick={() => void createBranch()} disabled={!nameValid || creating}>
              {creating ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Creating…
                </>
              ) : (
                'Create branch'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
