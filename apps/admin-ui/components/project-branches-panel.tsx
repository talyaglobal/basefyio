'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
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
import { errorText } from '@/lib/i18n/error-text';
import { BranchSchemaDiffDialog } from '@/components/branch-schema-diff-dialog';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

/** Same rule the API enforces (CreatePreviewBranchDto). */
const BRANCH_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

function SyncChip({ item }: { item: PreviewBranchListItem }) {
  const t = useTranslations('branches.chip');
  const state = branchRowState(item);
  const texts = useServerTexts(Boolean(item.syncError));
  const reason = item.syncError ? texts.text(item.syncError, item.syncErrorCode) : undefined;
  if (state === 'setting-up') {
    return (
      <span className="inline-flex items-center gap-1 rounded-xs bg-info-subtle px-2 py-0.5 text-xs font-semibold text-info-text">
        <Loader2 className="h-3 w-3 animate-spin" /> {t('settingUp')}
      </span>
    );
  }
  if (state === 'setup-failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-xs bg-danger-subtle px-2 py-0.5 text-xs font-semibold text-danger-text">
        <XCircle className="h-3 w-3" /> {t('setupFailed')}
      </span>
    );
  }
  if (state === 'copying') {
    return (
      <span className="inline-flex items-center gap-1 rounded-xs bg-info-subtle px-2 py-0.5 text-xs font-semibold text-info-text">
        <Loader2 className="h-3 w-3 animate-spin" /> {t('copying')}
      </span>
    );
  }
  if (state === 'copy-failed') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-xs bg-danger-subtle px-2 py-0.5 text-xs font-semibold text-danger-text"
        title={reason}
      >
        <XCircle className="h-3 w-3" /> {t('failed')}
      </span>
    );
  }
  if (state === 'partial') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-xs bg-warning-subtle px-2 py-0.5 text-xs font-semibold text-warning-text"
        title={reason}
      >
        <CheckCircle2 className="h-3 w-3" /> {t('partial')}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-xs bg-success-subtle px-2 py-0.5 text-xs font-semibold text-success-text"
      title={reason}
    >
      <CheckCircle2 className="h-3 w-3" /> {t('ready')}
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
  const t = useTranslations('branches');
  const tErrors = useTranslations('errors');
  const texts = useServerTexts();
  const tProgress = useTranslations('branches.progress');
  const router = useRouter();
  const { project } = useProject();
  const [branches, setBranches] = useState<PreviewBranchListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ failure: unknown } | null>(null);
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
    } catch (err) {
      // Said in the panel, not as a toast: this runs every five seconds while a branch is set up.
      setLoadError({ failure: err });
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
      toast.success(t('messages.creating', { name: branchName }));
      resetDialog();
      await load();
    } catch (err: any) {
      const uncertain = !err?.status || err.status >= 500;
      if (!uncertain) {
        toast.error(errorText(err, tErrors, { fallback: t('messages.createFailed') }));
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
      if (found) toast.success(t('messages.accepted', { name: branchName }));
      else if (found === null) toast.error(t('messages.unknown', { name: branchName }));
      else
        toast.error(
          t('messages.notListed', {
            name: branchName,
            reason: errorText(err, tErrors, { fallback: t('messages.noResponse') }),
          }),
        );
    } finally {
      setCreating(false);
    }
  }

  async function retryBranch(item: PreviewBranchListItem) {
    setRetryingId(item.id);
    try {
      await api.projects.retryBranch(projectId, item.id);
      toast.success(t('messages.retrying', { name: item.branchName }));
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('messages.retryFailed') }));
    } finally {
      setRetryingId(null);
      await load();
    }
  }

  async function deleteBranch(item: PreviewBranchListItem) {
    const ok = await confirmDialog({
      title: t('delete.title', { name: item.branchName }),
      description: branchRowState(item) === 'setup-failed' ? t('delete.setupFailed') : t('delete.description'),
      confirmText: t('delete.confirm'),
      destructive: true,
    });
    if (!ok) return;
    setDeletingId(item.id);
    try {
      await api.projects.deleteBranch(projectId, item.id);
      toast.success(t('messages.movedToTrash', { name: item.branchName }));
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('messages.deleteFailed') }));
    } finally {
      setDeletingId(null);
    }
  }

  async function confirmReset() {
    if (!resetBranch || resetTyped.trim() !== resetBranch.branchName) return;
    setResetting(true);
    try {
      await api.projects.resetBranch(projectId, resetBranch.id, resetTyped.trim());
      toast.success(t('messages.reset', { name: resetBranch.branchName }));
      setResetBranch(null);
      setResetTyped('');
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('messages.resetFailed') }));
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
            <GitBranch className="h-4 w-4" /> {t('panel.title')}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t('panel.intro')}
          </p>
        </div>
        {!unavailable && (
          <Button size="sm" onClick={() => setDialogOpen(true)} disabled={!project} data-tour="project-branches-new">
            <Plus className="mr-2 h-4 w-4" />
            {t('panel.new')}
          </Button>
        )}
      </div>

      {isBranch && project?.previewBranch && (
        <div className="flex items-start gap-3 rounded-lg border p-3 text-sm" data-tour="project-branches-unavailable">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p>
            {t.rich('panel.isBranch', {
              name: project.previewBranch.parentName ?? t('panel.itsParent'),
              parent: (words) => (
                <Link
                  href={`/dashboard/projects/${project.previewBranch!.parentProjectId}/branches`}
                  className="font-medium text-link underline-offset-2 hover:underline"
                >
                  {words}
                </Link>
              ),
            })}
          </p>
        </div>
      )}

      {!isBranch && isNoSql && (
        <div className="flex items-start gap-3 rounded-lg border p-3 text-sm" data-tour="project-branches-unavailable">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p>{t('panel.postgresOnly')}</p>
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
                {t(branches.length > 0 ? 'panel.stale' : 'panel.notLoaded', {
                  error: errorText(loadError.failure, tErrors, { fallback: t('panel.loadFailed') }),
                })}
              </p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                <RefreshCw className="mr-2 h-3.5 w-3.5" /> {t('panel.tryAgain')}
              </Button>
            </div>
          )}
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {t('panel.loading')}
            </div>
          ) : branches.length === 0 && loadError ? null : branches.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground" data-tour="project-branches-list">
              {t('panel.empty')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground" data-tour="project-branches-list">
                  <tr>
                    <th className="py-2 pr-3 font-medium">{t('panel.columns.branch')}</th>
                    <th className="py-2 pr-3 font-medium">{t('panel.columns.copied')}</th>
                    <th className="py-2 pr-3 font-medium">{t('panel.columns.status')}</th>
                    <th className="py-2 pr-3 font-medium">{t('panel.columns.created')}</th>
                    <th className="py-2 font-medium"><span className="sr-only">{t('panel.columns.actions')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => {
                    const state = branchRowState(b);
                    const syncError = b.syncError && texts.text(b.syncError, b.syncErrorCode);
                    const setupError = b.setup?.error ? texts.text(b.setup.error, b.setup.errorCode) : syncError;
                    return (
                    <tr key={b.id} className="border-t align-top">
                      <td className="py-2 pr-3">
                        <p className="font-medium">{b.branchName}</p>
                        <p className="text-xs text-muted-foreground">{b.name}</p>
                        {state === 'setting-up' && (
                          <p className="mt-1 text-xs text-muted-foreground" data-testid="branch-setup-progress">
                            {branchSetupLabel(b.setup?.steps, secondsSince(b.setup?.startedAt ?? b.createdAt, now), tProgress)}
                          </p>
                        )}
                        {state === 'setup-failed' && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-danger-text">
                            {t('panel.setupFailed', { error: setupError || t('panel.setupFailedNoReason') })}
                          </p>
                        )}
                        {state === 'copy-failed' && syncError && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-danger-text">
                            {t('panel.copyFailed', { error: syncError })}
                          </p>
                        )}
                        {b.syncStatus === 'partial' && b.syncError && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-warning-text">{syncError}</p>
                        )}
                        {b.syncStatus === 'ready' && b.syncError && !/^pg_restore ignored \d+ error/.test(b.syncError) && (
                          <p className="mt-1 min-w-[16rem] max-w-md break-words text-xs text-muted-foreground">{syncError}</p>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-xs">{t(b.dataMode === 'full' ? 'panel.dataMode.full' : 'panel.dataMode.schema')}</td>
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
                              title={t('panel.retryTitle')}
                            >
                              {retryingId === b.id ? (
                                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                              )}
                              {t('panel.retry')}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => router.push(`/dashboard/projects/${b.id}`)}
                            disabled={state === 'setting-up' || state === 'setup-failed'}
                          >
                            <ExternalLink className="mr-2 h-3.5 w-3.5" />
                            {t('panel.open')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDiffBranch(b)}
                            disabled={state === 'copying' || b.status !== 'ACTIVE'}
                            title={t('panel.diffTitle')}
                          >
                            <GitCompare className="mr-2 h-3.5 w-3.5" />
                            {t('panel.diff')}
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
                              title={t('panel.resetTitle')}
                              aria-label={t('panel.resetLabel', { name: b.branchName })}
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
                                ? t('panel.deleteWhenSetUp')
                                : state === 'setup-failed'
                                  ? t('panel.removeFailed')
                                  : t('panel.moveToTrash')
                            }
                            aria-label={t('panel.deleteLabel', { name: b.branchName })}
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
            {t('panel.limits')}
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
            <DialogTitle>{t('reset.title', { name: resetBranch?.branchName ?? '' })}</DialogTitle>
            <DialogDescription>
              {t('reset.description', {
                mode: resetBranch?.dataMode === 'full' ? 'full' : 'schema',
                project: project?.name ?? t('reset.thisProject'),
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="branch-reset-confirm">
              {t.rich('reset.typeToConfirm', {
                name: () => <span className="font-semibold">{resetBranch?.branchName}</span>,
              })}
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
                {t('reset.moving')}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetBranch(null)} disabled={resetting}>
              {t('reset.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmReset()}
              disabled={resetting || resetTyped.trim() !== resetBranch?.branchName}
            >
              {resetting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('reset.resetting')}
                </>
              ) : (
                t('reset.confirm')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialogOpen} onOpenChange={(open) => !creating && setDialogOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('create.title')}</DialogTitle>
            <DialogDescription>
              {t('create.description', { mode: dataMode, project: project?.name ?? t('reset.thisProject') })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="branch-name">{t('create.name')}</Label>
              <Input
                id="branch-name"
                value={name}
                onChange={(e) => setName(e.target.value.toLowerCase())}
                placeholder="pr-42"
                maxLength={40}
                autoFocus
              />
              <p className={`text-xs ${name && !nameValid ? 'text-danger-text' : 'text-muted-foreground'}`}>
                {t('create.nameRule')}
              </p>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('create.whatToCopy')}</legend>
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm">
                <input
                  type="radio"
                  name="branch-data-mode"
                  className="mt-1"
                  checked={dataMode === 'schema'}
                  onChange={() => setDataMode('schema')}
                />
                <span>
                  <span className="font-medium">{t('create.schemaOnly')}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t('create.schemaOnlyHint')}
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
                  <span className="font-medium">{t('create.schemaAndData')}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t('create.schemaAndDataHint')}
                  </span>
                </span>
              </label>
            </fieldset>
            <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
              {t('create.notCopied')}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={creating}>
              {t('create.cancel')}
            </Button>
            <Button onClick={() => void createBranch()} disabled={!nameValid || creating}>
              {creating ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('create.creating')}
                </>
              ) : (
                t('create.confirm')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
