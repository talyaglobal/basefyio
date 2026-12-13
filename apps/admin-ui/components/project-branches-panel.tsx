'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CheckCircle2, ExternalLink, GitBranch, GitCompare, Info, Loader2, Plus, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import type { PreviewBranchListItem } from '@/lib/types';
import { branchProgressStep } from '@/lib/branch-progress';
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
  if (item.syncStatus === 'pending') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
        <Loader2 className="h-3 w-3 animate-spin" /> Copying
      </span>
    );
  }
  if (item.syncStatus === 'failed') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-700 dark:bg-red-900/40 dark:text-red-300"
        title={item.syncError ?? undefined}
      >
        <XCircle className="h-3 w-3" /> Failed
      </span>
    );
  }
  if (item.syncStatus === 'partial') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
        title={item.syncError ?? undefined}
      >
        <CheckCircle2 className="h-3 w-3" /> Partial
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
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
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState('');
  const [dataMode, setDataMode] = useState<'schema' | 'full'>('schema');
  const [creating, setCreating] = useState(false);
  // Seconds since "Create branch" was pressed; the dialog says what is happening meanwhile (#297).
  const [createElapsed, setCreateElapsed] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);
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
    } catch (err: any) {
      toast.error(err?.message || 'Could not load preview branches');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!project) return;
    if (unavailable) {
      setLoading(false);
      return;
    }
    void load();
  }, [project, unavailable, load]);

  // A branch is populated in the background; refresh until none is still copying.
  const anyPending = branches.some((b) => b.syncStatus === 'pending');
  useEffect(() => {
    if (!anyPending) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [anyPending, load]);

  const nameValid = BRANCH_NAME_PATTERN.test(name);

  function resetDialog() {
    setDialogOpen(false);
    setName('');
    setDataMode('schema');
  }

  async function createBranch() {
    if (!nameValid) return;
    setCreating(true);
    setCreateElapsed(0);
    const started = Date.now();
    const ticker = setInterval(() => setCreateElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    const branchName = name;
    try {
      // The request returns once the branch's database and auth exist (20 to 60 seconds);
      // only the copy itself runs in the background after that (#297).
      await api.projects.createBranch(projectId, { name: branchName, dataMode });
      toast.success(
        `Preview branch "${branchName}" created — copying ${dataMode === 'full' ? 'schema and data' : 'schema'} now`,
      );
      resetDialog();
      await load();
    } catch (err: any) {
      // A timeout or a gateway error does not mean the branch failed: the server may still be
      // creating it. Look for it every 5 s for up to 4 minutes before saying so (as the project
      // create dialog does).
      const uncertain = !err?.status || err.status >= 500;
      if (!uncertain) {
        toast.error(err?.message || 'Could not create the preview branch');
        return;
      }
      const loadingId = toast.loading(`Still creating "${branchName}", this can take a few minutes…`);
      for (let i = 0; i < 48; i++) {
        try {
          const list = await api.projects.listBranches(projectId);
          if (list.some((b) => b.branchName === branchName)) {
            setBranches(list);
            toast.success(`Preview branch "${branchName}" created (the server answered slowly)`, { id: loadingId });
            resetDialog();
            return;
          }
        } catch {
          /* keep looking */
        }
        await new Promise((r) => setTimeout(r, 5000));
      }
      toast.error(
        `Creating "${branchName}" is taking longer than expected. Refresh the list before trying again; it may still appear.`,
        { id: loadingId },
      );
    } finally {
      clearInterval(ticker);
      setCreating(false);
    }
  }

  async function deleteBranch(item: PreviewBranchListItem) {
    const ok = await confirmDialog({
      title: `Delete preview branch "${item.branchName}"?`,
      description:
        'The branch project, its database and its auth realm move to the trash and are purged after 24 hours. This project is not affected.',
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
      toast.success(`Preview branch "${resetBranch.branchName}" reset — copying from this project now`);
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
    <section className="rounded-xl border bg-card p-6 space-y-4">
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
              className="font-medium text-primary underline-offset-2 hover:underline"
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
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading branches…
            </div>
          ) : branches.length === 0 ? (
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
                  {branches.map((b) => (
                    <tr key={b.id} className="border-t align-top">
                      <td className="py-2 pr-3">
                        <p className="font-medium">{b.branchName}</p>
                        <p className="text-xs text-muted-foreground">{b.name}</p>
                        {b.syncStatus === 'failed' && b.syncError && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-red-700 dark:text-red-300">{b.syncError}</p>
                        )}
                        {b.syncStatus === 'partial' && b.syncError && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-amber-800 dark:text-amber-300">{b.syncError}</p>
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
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => router.push(`/dashboard/projects/${b.id}`)}
                          >
                            <ExternalLink className="mr-2 h-3.5 w-3.5" />
                            Open
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDiffBranch(b)}
                            disabled={b.syncStatus === 'pending' || b.status !== 'ACTIVE'}
                            title="Compare this branch's schema with this project"
                          >
                            <GitCompare className="mr-2 h-3.5 w-3.5" />
                            Diff
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setResetTyped('');
                              setResetBranch(b);
                            }}
                            disabled={b.syncStatus === 'pending' || deletingId === b.id}
                            title="Recreate this branch from this project's current schema"
                            aria-label={`Reset ${b.branchName} from this project`}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void deleteBranch(b)}
                            disabled={deletingId === b.id}
                            title="Move this branch to the trash"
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
                  ))}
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
                Setting up the new branch takes 20 to 60 seconds; keep this window open.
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
              Creates a separate project from {project?.name ?? 'this project'}. Setting up its database and
              authentication takes 20 to 60 seconds and this dialog waits for it; the copy of the
              {dataMode === 'full' ? ' schema and data' : ' schema'} then runs in the background and the branch shows
              &quot;Copying&quot; until it is ready.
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
              <p className={`text-xs ${name && !nameValid ? 'text-red-600' : 'text-muted-foreground'}`}>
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
            {creating && (
              <div
                className="space-y-1 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground"
                role="status"
                aria-live="polite"
                data-testid="create-branch-progress"
              >
                <p className="font-medium text-foreground">
                  {branchProgressStep(createElapsed)} ({createElapsed}s)
                </p>
                <p>
                  Keep this window open: the branch appears in the list as &quot;Copying&quot; when its database is
                  ready. Do not press Create again.
                </p>
              </div>
            )}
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
