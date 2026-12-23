'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeft, Download, Loader2, Minimize2, PackageCheck, Play, Trash2 } from 'lucide-react';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { PageHeader } from '@/components/ui/page-header';
import { api, REQUEST_TIMED_OUT_MESSAGE } from '@/lib/api';
import { answerWasLost } from '@/lib/transient-read';
import { useProject } from '@/contexts/project-context';
import { useLiveProjectRefresh, useLiveArea } from '@/lib/use-live-refresh';
import type { BackupHealth, CloudBackupItem, ExportJobProgressEvent, ExportJobResult, Team } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useExportProgress } from '@/lib/export-progress-context';
import { ProjectPitrPanel } from '@/components/project-pitr-panel';
import { ProjectBackupHealthPanel } from '@/components/project-backup-health-panel';
import { formatDateTime } from '@/lib/format';

/** Human-readable byte size (small backups would round to "0.00 MB" otherwise). */
function fmtBytes(bytes: number): string {
  if (!bytes || bytes < 1) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** i;
  return `${val.toFixed(val >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function ProjectExportPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { project } = useProject();
  const {
    activeExports,
    startTracking,
    dismiss,
    setModalShowingExport,
    setOnReopenModal,
  } = useExportProgress();
  const [starting, setStarting] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [waitingWarning, setWaitingWarning] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [cloudBackups, setCloudBackups] = useState<CloudBackupItem[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [health, setHealth] = useState<BackupHealth | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<CloudBackupItem | null>(null);
  const [restoreMode, setRestoreMode] = useState<'existing' | 'new'>('new');
  const [newRestoreName, setNewRestoreName] = useState('');
  // Where a restore as a new project goes (#9): the teams the person belongs to, the active one first.
  const [restoreTeams, setRestoreTeams] = useState<Team[]>([]);
  const [restoreTeamId, setRestoreTeamId] = useState('');
  const [confirmName, setConfirmName] = useState('');
  // Overwriting is destructive: the user must type the project's exact name.
  const overwriteConfirmed = !!project?.name && confirmName.trim() === project.name;
  const [options, setOptions] = useState({
    includeDatabase: true,
    includeAuth: true,
    includeStorage: true,
    includeConfig: true,
  });

  const currentProjectExports = useMemo(
    () => activeExports.filter((x) => x.projectId === id),
    [activeExports, id],
  );
  const queuedExports = useMemo(
    () => activeExports.filter((x) => x.status === 'running'),
    [activeExports],
  );
  const selectedExport = useMemo(
    () =>
      currentProjectExports.find((x) => x.jobId === selectedJobId) ||
      currentProjectExports[0] ||
      null,
    [currentProjectExports, selectedJobId],
  );
  const progress = selectedExport?.progress ?? null;
  const failed = selectedExport?.status === 'failed' ? selectedExport.error || 'Export failed' : null;
  const result = selectedExport?.result ?? null;
  const jobState = selectedExport?.state ?? null;

  const progressPercent = useMemo(
    () => Math.max(0, Math.min(100, progress?.percent ?? 0)),
    [progress?.percent],
  );

  async function handleStartExport() {
    if (!options.includeDatabase && !options.includeAuth && !options.includeStorage && !options.includeConfig) {
      toast.error('Select at least one export section');
      return;
    }
    setStarting(true);
    try {
      const projectInfo = await api.projects.get(id).catch(() => null);
      const res = await api.projects.startExport(id, options);
      startTracking(
        res.jobId,
        id,
        projectInfo?.name || `Project ${id.slice(0, 8)}`,
        () => {
          void loadCloudBackups();
        },
      );
      setSelectedJobId(res.jobId);
      setExportModalOpen(true);
      setModalShowingExport(true);
      toast.success('Export started');
    } catch (err: any) {
      toast.error(err.message || 'Failed to start export');
    } finally {
      setStarting(false);
    }
  }

  async function handleDownload() {
    if (!selectedExport?.jobId) return;
    setDownloading(true);
    try {
      const { blob, filename } = await api.projects.downloadExport(id, selectedExport.jobId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('Download started');
    } catch (err: any) {
      toast.error(err.message || 'Failed to download export');
    } finally {
      setDownloading(false);
    }
  }

  const [backupBusyKey, setBackupBusyKey] = useState<string | null>(null);

  async function downloadBackup(b: CloudBackupItem) {
    setBackupBusyKey(b.objectKey);
    try {
      const { blob, filename } = await api.projects.downloadCloudBackup(id, b.objectKey, b.kind === 'auto' ? 'auto' : 'manual');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(err.message || 'Failed to download the backup');
    } finally {
      setBackupBusyKey(null);
    }
  }

  async function deleteBackup(b: CloudBackupItem) {
    const ok = await confirmDialog({
      title: 'Delete this export',
      description: `Delete "${b.filename}" from cloud backups? It cannot be restored afterwards. Nightly backups are not affected.`,
      confirmText: 'Delete export',
      destructive: true,
    });
    if (!ok) return;
    setBackupBusyKey(b.objectKey);
    try {
      await api.projects.deleteCloudBackup(id, b.objectKey);
      setCloudBackups((prev) => prev.filter((x) => x.objectKey !== b.objectKey));
      toast.success('Export deleted');
    } catch (err: any) {
      toast.error(err.message || 'Failed to delete the export');
    } finally {
      setBackupBusyKey(null);
    }
  }

  async function loadCloudBackups() {
    setLoadingBackups(true);
    try {
      const backups = await api.projects.listCloudBackups(id);
      setCloudBackups(backups);
    } catch (err: any) {
      toast.error(err.message || 'Failed to load cloud backups');
    } finally {
      setLoadingBackups(false);
    }
  }

  async function handleRestoreFromCloud(
    objectKey: string,
    mode: 'existing' | 'new',
    newProjectName?: string,
    kind?: 'manual' | 'auto',
    targetTeamId?: string,
  ) {
    setRestoringKey(objectKey);
    // A restore takes from seconds to minutes: say so the whole time (#299, #318).
    const progress = toast.loading(
      mode === 'existing'
        ? 'Restoring the backup into this project: saving a copy of the current database first…'
        : 'Restoring the backup as a new project…',
    );
    let teamId: string | null = null;
    let knownIds: Set<string> | null = null;
    try {
      teamId = (mode === 'new' && targetTeamId) || (await api.teams.getActive()).teamId;
      const baselineImportId = mode === 'existing' ? await latestRestoreLogId() : null;
      if (mode === 'new') {
        // The projects that exist now, so a restore that outlives the request can still be found (#412).
        knownIds = new Set((await api.projects.list(teamId).catch(() => [])).map((p) => p.id));
      }
      const request = api.projects.restoreCloudBackup(id, {
        objectKey,
        teamId,
        nameMode: mode,
        newProjectName,
        existingProjectId: mode === 'existing' ? id : undefined,
        kind,
      });
      let result: { project: { id: string; name: string }; rollbackCopy?: string | null; warnings?: string[] };
      if (mode === 'existing') {
        // The answer of a long request can be lost on its way back (gateway, proxy), which left this toast
        // spinning for good (#529). The server logs "project.zip_imported" as its last step, so that entry
        // ends the wait too.
        const stop = { done: false };
        const finished = await Promise.race([
          request.then((r) => ({ result: r })),
          waitForRestoreLogged(baselineImportId, progress, stop).then((logged) => (logged ? { result: null } : new Promise<never>(() => {}))),
        ]).finally(() => {
          stop.done = true;
        });
        request.catch(() => {});
        result = finished.result ?? { project: { id, name: 'this project' }, rollbackCopy: null, warnings: [] };
        if (!finished.result) {
          result.warnings = ['Open the project activity log to see any warnings from the restore.'];
        }
      } else {
        result = await request;
      }
      toast.success(`Backup restored: ${result.project.name}`, {
        id: progress,
        description: [
          result.rollbackCopy ? 'The previous database is saved in Cloud Backups for 24 hours.' : null,
          ...(result.warnings ?? []),
        ]
          .filter(Boolean)
          .join(' '),
        duration: 15000,
      });
      if (mode === 'existing') void loadCloudBackups();
      router.push(`/dashboard/projects/${result.project.id}`);
    } catch (err: any) {
      // A timeout or a gateway error does not mean the restore failed: the server keeps going.
      // Say so instead of inviting a second restore, and watch for the new project (#412).
      const stillRunning =
        err?.message === REQUEST_TIMED_OUT_MESSAGE || answerWasLost(err);
      if (stillRunning && mode === 'new' && teamId && knownIds) {
        toast.loading('The restore is still running on the server. Do not start it again: the new project opens here when it is ready.', {
          id: progress,
        });
        const created = await waitForNewProject(teamId, knownIds, newProjectName?.trim() || null);
        if (created) {
          toast.success(`Backup restored: ${created.name}`, { id: progress, duration: 15000 });
          router.push(`/dashboard/projects/${created.id}`);
        } else {
          toast.info('The restore has not finished yet. It will appear under Projects when it does; do not start it again.', {
            id: progress,
            duration: 30000,
          });
        }
      } else if (stillRunning && mode === 'existing') {
        toast.info('The restore is still running on the server. Reload this page in a few minutes; do not start it again.', {
          id: progress,
          duration: 30000,
        });
      } else {
        toast.error(err.message || 'Cloud restore failed', { id: progress });
      }
    } finally {
      setRestoringKey(null);
    }
  }

  /** The newest "project.zip_imported" activity entry of this project (a finished restore), or null. */
  async function latestRestoreLogId(): Promise<string | null> {
    try {
      const page = await api.projects.listActivity(id, { kind: 'project.zip_imported', limit: 1 });
      return page.items[0]?.id ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Resolves true once a restore finished after `baselineId` shows in the activity log (checked every 10 s,
   * up to 20 minutes), false when `stop.done` is set first. Tells the person it is still running meanwhile.
   */
  async function waitForRestoreLogged(
    baselineId: string | null,
    toastId: string | number,
    stop: { done: boolean },
  ): Promise<boolean> {
    const startedAt = Date.now();
    const deadline = startedAt + 20 * 60_000;
    while (!stop.done && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10_000));
      if (stop.done) return false;
      const latest = await latestRestoreLogId();
      if (latest && latest !== baselineId) return true;
      if (Date.now() - startedAt > 60_000) {
        toast.loading('Still restoring the backup. Large backups take several minutes: keep this page open and do not start it again.', {
          id: toastId,
        });
      }
    }
    return false;
  }

  /** Polls the team's projects for one that was not there before, for up to 15 minutes. */
  async function waitForNewProject(
    teamId: string,
    knownIds: Set<string>,
    wanted: string | null,
  ): Promise<{ id: string; name: string } | null> {
    const deadline = Date.now() + 15 * 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10_000));
      const projects = await api.projects.list(teamId).catch(() => null);
      const created = projects?.find(
        (p) => !knownIds.has(p.id) && p.status === 'ACTIVE' && (!wanted || p.name.startsWith(wanted)),
      );
      if (created) return { id: created.id, name: created.name };
    }
    return null;
  }

  async function loadHealth() {
    setLoadingHealth(true);
    try {
      setHealth(await api.projects.backupHealth(id));
    } catch {
      // The health card renders its own "unknown" state; the archive list is unaffected.
      setHealth(null);
    } finally {
      setLoadingHealth(false);
    }
  }

  function refreshBackups() {
    void loadCloudBackups();
    void loadHealth();
  }

  // Only backup and export events reload this page's backup data (#34); 'project.' matched every project edit.
  useLiveProjectRefresh(id, ['project_export.', 'project_backup', 'project.zip_imported'], refreshBackups);
  useLiveArea({ project: id }, ['backups', 'export', 'pitr'], refreshBackups);

  useEffect(() => {
    refreshBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  function openRestoreDialog(backup: CloudBackupItem) {
    setRestoreTarget(backup);
    setRestoreMode('new');
    setNewRestoreName('');
    setConfirmName('');
    setRestoreTeamId('');
    setRestoreDialogOpen(true);
    void loadRestoreTeams();
  }

  async function loadRestoreTeams() {
    try {
      const [teams, active] = await Promise.all([api.teams.list(), api.teams.getActive().catch(() => null)]);
      const ordered = [...teams].sort((a, b) => Number(b.id === active?.teamId) - Number(a.id === active?.teamId));
      setRestoreTeams(ordered);
      setRestoreTeamId((current) => current || active?.teamId || ordered[0]?.id || '');
    } catch {
      // Without the list the restore goes to the active team, as before.
      setRestoreTeams([]);
    }
  }

  async function submitRestore() {
    if (!restoreTarget) return;
    if (restoreMode === 'existing' && !overwriteConfirmed) {
      toast.error('Type the project name to confirm the overwrite');
      return;
    }
    if (restoreMode === 'new' && !newRestoreName.trim()) {
      toast.error('Please enter a new project name');
      return;
    }
    setRestoreDialogOpen(false);
    await handleRestoreFromCloud(
      restoreTarget.objectKey,
      restoreMode,
      restoreMode === 'new' ? newRestoreName.trim() : undefined,
      restoreTarget.kind,
      restoreMode === 'new' && restoreTeamId ? restoreTeamId : undefined,
    );
  }

  useEffect(() => {
    if (!selectedExport) return;
    setWaitingWarning(false);
    if (selectedExport.state !== 'waiting' && selectedExport.state !== 'delayed') return;
    const timer = setTimeout(() => setWaitingWarning(true), 20_000);
    return () => clearTimeout(timer);
  }, [selectedExport?.jobId, selectedExport?.state]);

  useEffect(() => {
    const reopen = () => {
      const current = activeExports.find((x) => x.projectId === id && x.status === 'running');
      if (current) {
        setSelectedJobId(current.jobId);
        setExportModalOpen(true);
        setModalShowingExport(true);
      }
    };
    setOnReopenModal(reopen);
    return () => {
      setOnReopenModal(null);
      setModalShowingExport(false);
    };
  }, [activeExports, id, setModalShowingExport, setOnReopenModal]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Backup & Export"
        description="Download a full backup package including database, auth, storage, and config."
      />

      <ProjectPitrPanel projectId={id} />

      <ProjectBackupHealthPanel
        projectId={id}
        health={health}
        loading={loadingHealth}
        onRefresh={loadHealth}
        hasBackup={cloudBackups.some((b) => b.kind !== 'manual')}
      />

      <section className="rounded-md border bg-card p-6 space-y-4">
        <h2 className="text-base font-semibold">Export options</h2>
        <div className="grid gap-3 sm:grid-cols-2" data-tour="project-backup-export-options">
          {[
            ['includeDatabase', 'Database (pg_dump)'],
            ['includeAuth', 'Auth users and realm'],
            ['includeStorage', 'Storage buckets and files (stored inside the archive)'],
            ['includeConfig', 'Project metadata and config'],
          ].map(([key, label]) => (
            <label
              key={key}
              className="flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-sm hover:bg-accent/55 dark:hover:bg-accent/30 transition-colors"
            >
              <input
                type="checkbox"
                className="h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-primary"
                checked={options[key as keyof typeof options]}
                onChange={(e) =>
                  setOptions((prev) => ({
                    ...prev,
                    [key]: e.target.checked,
                  }))
                }
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <Button onClick={handleStartExport} disabled={starting} data-tour="project-backup-start-export">
          {starting ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Play className="mr-2 h-4 w-4" />
          )}
          {starting ? 'Starting...' : 'Start Export'}
        </Button>
        <p className="text-xs text-muted-foreground">
          The export window shows its progress and a Download ZIP button when the archive is
          ready. The finished archive is also listed under Cloud Backups &amp; Restore below, where
          you can download it again later.
        </p>
      </section>

      {queuedExports.length > 0 && (
        <section className="rounded-md border bg-card p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">Active export queue</h2>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (selectedExport?.jobId) setSelectedJobId(selectedExport.jobId);
                else if (queuedExports[0]) setSelectedJobId(queuedExports[0].jobId);
                setExportModalOpen(true);
                setModalShowingExport(true);
              }}
            >
              Open Status Modal
            </Button>
          </div>
          <div className="space-y-2">
            {queuedExports.map((q) => (
              <button
                key={q.jobId}
                type="button"
                className="flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left hover:bg-accent"
                onClick={() => {
                  setSelectedJobId(q.jobId);
                  setExportModalOpen(true);
                  setModalShowingExport(true);
                }}
              >
                <span className="truncate text-sm font-medium">{q.projectName}</span>
                <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                  {q.progress?.percent ?? 0}%
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="rounded-md border bg-card p-6 space-y-4">
        <div className="flex items-center justify-between" data-tour="project-backup-cloud">
          <h2 className="text-base font-semibold">Cloud Backups & Restore</h2>
          <Button variant="outline" size="sm" onClick={loadCloudBackups} disabled={loadingBackups}>
            {loadingBackups ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Refresh'}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          A manual export is kept for 24 hours and then removed automatically; download it before then.
          Daily backups are kept for 14 days.
        </p>
        <div className="space-y-2">
          {cloudBackups.length === 0 && (
            <p className="text-sm text-muted-foreground">No cloud backups found for this project.</p>
          )}
          {cloudBackups.map((b) => {
            const copy = health?.offsite.copies[b.objectKey];
            const verdict = health?.verifications.find(
              (v) => v.backupObjectKey === b.objectKey && v.status !== 'RUNNING',
            );
            return (
            <div key={b.objectKey} className="flex items-center justify-between rounded-lg border p-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 truncate text-sm font-medium">
                  <span className="truncate">{b.filename}</span>
                  {b.kind === 'auto' && (
                    <span className="shrink-0 rounded-xs bg-info-subtle px-2 py-0.5 text-xs font-semibold text-info-text">
                      Auto
                    </span>
                  )}
                  {b.encrypted && (
                    <span
                      className="shrink-0 rounded-xs bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground"
                      title="Stored encrypted at rest; restore decrypts it"
                    >
                      Encrypted
                    </span>
                  )}
                  {copy?.status === 'UPLOADED' && (
                    <span
                      className="shrink-0 rounded-xs bg-success-subtle px-2 py-0.5 text-xs font-semibold text-success-text"
                      title={`Copied off-site ${formatDateTime(copy.createdAt)}${copy.encrypted ? ' (encrypted)' : ''}`}
                    >
                      Off-site
                    </span>
                  )}
                  {verdict?.status === 'PASSED' && (
                    <span
                      className="shrink-0 rounded-xs bg-success-subtle px-2 py-0.5 text-xs font-semibold text-success-text"
                      title={`Restored cleanly in a throwaway database ${formatDateTime(verdict.finishedAt ?? verdict.startedAt)}`}
                    >
                      Verified
                    </span>
                  )}
                  {verdict?.status === 'FAILED' && (
                    <span
                      className="shrink-0 rounded-xs bg-danger-subtle px-2 py-0.5 text-xs font-semibold text-danger-text"
                      title={verdict.error ?? 'Restore verification failed'}
                    >
                      Verification failed
                    </span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {fmtBytes(b.size)} •{' '}
                  <span title={b.takenAt && b.takenAt !== b.lastModified ? `Stored ${formatDateTime(b.lastModified)}` : undefined}>
                    taken {formatDateTime(b.takenAt ?? b.lastModified)}
                  </span>
                  {b.kind === 'auto' && ' • daily backup, kept 14 days'}
                  {b.kind !== 'auto' && ' • manual export, kept 24 hours'}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void downloadBackup(b)}
                disabled={backupBusyKey === b.objectKey}
                aria-label={`Download ${b.filename}`}
              >
                <Download className="h-4 w-4" />
              </Button>
              {b.kind !== 'auto' && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void deleteBackup(b)}
                  disabled={backupBusyKey === b.objectKey}
                  aria-label={`Delete ${b.filename}`}
                >
                  <Trash2 className="h-4 w-4 text-danger-text" />
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => openRestoreDialog(b)}
                disabled={restoringKey === b.objectKey}
              >
                {restoringKey === b.objectKey ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Restoring...
                  </>
                ) : (
                  'Restore'
                )}
              </Button>
              </div>
            </div>
            );
          })}
        </div>
      </section>

      <Dialog
        open={exportModalOpen && (!!selectedExport || queuedExports.length > 0)}
        onOpenChange={(open) => {
          setExportModalOpen(open);
          setModalShowingExport(open);
        }}
      >
        <DialogContent className="max-w-2xl" hideClose>
          <DialogHeader>
            <div className="flex items-center justify-between gap-2">
              <div>
                <DialogTitle>Export Status</DialogTitle>
                <DialogDescription>
                  Track running exports. You can minimize and reopen anytime.
                </DialogDescription>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => {
                  setExportModalOpen(false);
                  setModalShowingExport(false);
                }}
                title="Minimize"
              >
                <Minimize2 className="h-4 w-4" />
              </Button>
            </div>
          </DialogHeader>

          <div className="space-y-4">
            {queuedExports.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-muted-foreground">Queue Projects</p>
                <div className="space-y-1.5">
                  {queuedExports.map((q) => (
                    <button
                      key={q.jobId}
                      type="button"
                      className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm ${
                        selectedExport?.jobId === q.jobId ? 'border-primary bg-selected' : 'hover:bg-accent'
                      }`}
                      onClick={() => setSelectedJobId(q.jobId)}
                    >
                      <span className="truncate font-medium">{q.projectName}</span>
                      <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                        {q.progress?.percent ?? 0}%
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {selectedExport && (
              <div className="space-y-3 rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">{selectedExport.projectName}</p>
                  <p className="text-xs text-muted-foreground">State: {jobState || 'waiting'}</p>
                </div>

                {waitingWarning && (jobState === 'waiting' || jobState === 'delayed') && (
                  <div className="rounded-md border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                    Export is still waiting in queue. Worker may be busy or unavailable.
                  </div>
                )}
                {failed && (
                  <div className="rounded-md border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text">
                    Export failed: {failed}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-colors duration-300"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">
                      {failed || progress?.detail || 'Waiting...'}
                    </span>
                    <span className="font-medium tabular-nums">{progressPercent}%</span>
                  </div>
                </div>

                {result && (
                  <div className="flex items-center justify-between rounded-lg border bg-muted/30 p-3">
                    <div className="flex items-center gap-2 text-sm">
                      <PackageCheck className="h-4 w-4 text-success-text" />
                      <div>
                        <div>Archive ready: {result.filename}</div>
                        {result.storage && (
                          <div className="text-xs text-muted-foreground">
                            {result.storage.skipped
                              ? `Storage was not included: ${result.storage.skipped}`
                              : `Storage: ${result.storage.objects} file${result.storage.objects === 1 ? '' : 's'} in ${result.storage.buckets} bucket${result.storage.buckets === 1 ? '' : 's'} (${fmtBytes(result.storage.bytes)})`}
                          </div>
                        )}
                        {!!result.storage?.missing && (
                          <div className="text-xs text-warning-text">
                            {`${result.storage.missing} file${result.storage.missing === 1 ? '' : 's'} could not be read. The archive lists them in storage/not-exported.json.`}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button onClick={handleDownload} disabled={downloading}>
                        {downloading ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                          <Download className="mr-2 h-4 w-4" />
                        )}
                        {downloading ? 'Preparing...' : 'Download ZIP'}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => {
                          dismiss(selectedExport.jobId);
                          setExportModalOpen(false);
                          setModalShowingExport(false);
                        }}
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={restoreDialogOpen} onOpenChange={setRestoreDialogOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Restore Backup</DialogTitle>
            <DialogDescription>
              Choose how this backup should be restored.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
              <input
                type="radio"
                name="restore-mode"
                className="mt-1 h-4 w-4 accent-primary"
                checked={restoreMode === 'existing'}
                onChange={() => setRestoreMode('existing')}
              />
              <div>
                <p className="text-sm font-medium">Overwrite current project</p>
                <p className="text-xs text-muted-foreground">
                  Returns this project&apos;s database to the backup: tables, views and sequences that are not in
                  the backup are removed, and table privileges come back as they were. A copy of the current
                  database is saved to Cloud Backups first.
                </p>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
              <input
                type="radio"
                name="restore-mode"
                className="mt-1 h-4 w-4 accent-primary"
                checked={restoreMode === 'new'}
                onChange={() => setRestoreMode('new')}
              />
              <div className="w-full">
                <p className="text-sm font-medium">Restore as new project</p>
                <p className="text-xs text-muted-foreground">
                  Creates a new project with a custom name (counts against your plan project limit). Table
                  privileges, row-level security, Data access settings and realtime switches come along; user
                  passwords and flows do not.
                </p>
                {restoreMode === 'new' && (
                  <input
                    className="mt-2 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30"
                    placeholder="New project name"
                    value={newRestoreName}
                    onChange={(e) => setNewRestoreName(e.target.value)}
                  />
                )}
                {restoreMode === 'new' && restoreTeams.length > 0 && (
                  <div className="mt-2">
                    <label htmlFor="restore-team" className="text-xs font-medium">
                      Team
                    </label>
                    <Select value={restoreTeamId} onValueChange={setRestoreTeamId}>
                      <SelectTrigger id="restore-team" className="mt-1">
                        <SelectValue placeholder="Select a team" />
                      </SelectTrigger>
                      <SelectContent>
                        {restoreTeams.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                            {t.plan?.displayName ? ` (${t.plan.displayName})` : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="mt-1 text-xs text-muted-foreground">
                      The new project counts against this team&apos;s plan project limit.
                    </p>
                  </div>
                )}
              </div>
            </label>

            {restoreMode === 'existing' && (
              <div className="space-y-2 rounded-md border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                <p>
                  This replaces all data in <span className="font-semibold">{project?.name}</span>. Type its name to confirm.
                </p>
                <input
                  className="w-full rounded-md border bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/30"
                  placeholder={project?.name}
                  value={confirmName}
                  onChange={(e) => setConfirmName(e.target.value)}
                  aria-label="Type the project name to confirm"
                  autoComplete="off"
                />
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setRestoreDialogOpen(false);
                  setRestoreTarget(null);
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={() => void submitRestore()}
                disabled={
                  !!restoringKey ||
                  (restoreMode === 'existing' && !overwriteConfirmed) ||
                  (restoreMode === 'new' && !newRestoreName.trim())
                }
              >
                {restoringKey ? 'Restoring...' : 'Restore'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
