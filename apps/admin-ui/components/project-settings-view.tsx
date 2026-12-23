'use client';

import { Badge } from '@/components/ui/badge';
import { useLiveArea } from '@/lib/use-live-refresh';
import { PageHeader } from '@/components/ui/page-header';
import { useLeaveGuard } from '@/lib/use-leave-guard';
import { MoveToTrashDialog, TRASH_RETENTION_HOURS } from '@/components/move-to-trash-dialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { z } from '@/lib/zod';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import {
  baseFor,
  changedSettings,
  describeFields,
  draftFromProject,
  keepMine,
  remoteChangedFields,
  syncWithProject,
  takeNewValues,
  type SettingsDraft,
} from '@/lib/project-settings-changes';
import type { AiProjectConfig, AiUsageSummary, DatabaseTlsStatus, NetworkRestriction, Project, ProjectDataAccess, ProjectFolder, ProjectTag, Team } from '@/lib/types';
import { DataAccessCheckboxes, DEFAULT_DATA_ACCESS } from '@/components/data-access-options';
import { useProject } from '@/contexts/project-context';
import { CustomDomainsCard } from '@/components/custom-domains-card';
import { FunctionsSettingsCard } from '@/components/functions/functions-settings-card';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { ArrowLeft, ArrowRightLeft, Check, Download, Fingerprint, FolderTree, Loader2, Lock, Network, Power, Rows3, Settings2, ShieldCheck, Sparkles, Trash2, TriangleAlert } from 'lucide-react';
import { IconTile } from '@/components/ui/icon-tile';
import { formatDateTime } from '@/lib/format';
import { AI_PLAN_REQUIRED } from '@/lib/ai-availability';
import { planNeededFor, planRowCeiling } from '@/lib/page-size';

const settingsFormSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200, 'Name is too long'),
  description: z
    .string()
    .max(8000, 'Description is too long')
    .transform((s) => (s.trim() === '' ? null : s)),
});

const NONE_FOLDER = '__none__';

export function ProjectSettingsView() {
  const router = useRouter();
  const { project, loading, refreshProject } = useProject();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [folders, setFolders] = useState<ProjectFolder[]>([]);
  const [allTags, setAllTags] = useState<ProjectTag[]>([]);
  const [loadMeta, setLoadMeta] = useState(true);
  const [saving, setSaving] = useState(false);
  /** Set when the server refused a save because another tab or member changed a field first. */
  const [conflict, setConflict] = useState<string | null>(null);

  /**
   * The project as this form last took it over. A live refresh swaps `project` under an open form;
   * fields the user has not edited follow it, edited ones keep the draft (#626).
   */
  const [loaded, setLoaded] = useState<Project | null>(null);
  const draftRef = useRef<SettingsDraft>({ name: '', description: '', folderId: null, tagIds: [] });
  draftRef.current = { name, description, folderId, tagIds };

  function applyDraft(d: SettingsDraft) {
    setName(d.name);
    setDescription(d.description);
    setFolderId(d.folderId);
    setTagIds(d.tagIds);
  }

  useEffect(() => {
    if (!project) return;
    if (!loaded || loaded.id !== project.id) {
      setConflict(null);
      setLoaded(project);
      applyDraft(draftFromProject(project));
      return;
    }
    const next = syncWithProject(loaded, project, draftRef.current);
    setLoaded(next.loaded);
    applyDraft(next.draft);
    // Only a new project object triggers a sync; `loaded` is what the sync produces.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  /** Fields another tab or member changed while this form holds an edit of the same field. */
  const elsewhere = project && loaded ? remoteChangedFields(loaded, project) : [];

  const loadFoldersTags = useCallback(async () => {
    if (!project?.teamId) return;
    setLoadMeta(true);
    try {
      const [f, t] = await Promise.all([
        api.folders.list(project.teamId),
        api.tags.list(project.teamId),
      ]);
      setFolders(f);
      setAllTags(t);
    } catch {
      toast.error('Could not load folders or tags');
    } finally {
      setLoadMeta(false);
    }
  }, [project?.teamId]);

  useEffect(() => {
    loadFoldersTags();
  }, [loadFoldersTags]);

  // True while the form differs from the saved project: Save is off otherwise, and leaving the
  // page asks first.
  const dirty = loaded
    ? Object.keys(
        changedSettings(loaded, {
          name: name.trim(),
          description: description.trim() === '' ? null : description,
          folderId,
          tagIds,
        }),
      ).length > 0
    : false;

  const confirmLeave = useLeaveGuard(dirty);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!project || !loaded) return;
    const parsed = settingsFormSchema.safeParse({ name, description });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === 'name') setNameError(issue.message);
      toast.error(issue?.message ?? 'Invalid form');
      return;
    }
    setNameError(null);
    setSaving(true);
    try {
      // Send only what this form changed, so a stale tab or another member's edit to
      // a field left alone here is never overwritten (feedback #145).
      const changes = changedSettings(loaded, {
        name: parsed.data.name,
        description: parsed.data.description ?? null,
        folderId,
        tagIds,
      });
      if (Object.keys(changes).length === 0) {
        toast.success('Nothing to save');
        return;
      }
      await api.projects.update(project.id, { ...changes, base: baseFor(loaded, changes) });
      setConflict(null);
      toast.success('Settings saved');
      await refreshProject?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save';
      if ((err as { status?: number }).status === 409 && (err as { code?: string }).code === 'PROJECT_EDIT_CONFLICT') {
        setConflict(msg);
        // Fetch what the other side saved; the draft stays and the notice below offers the choice (#626).
        void refreshProject?.();
      }
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  function toggleTag(id: string) {
    setTagIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  if (loading || !project) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Project settings"
        description="Everything about this project — details, organization, data limits, the team it belongs to, and its lifecycle. Connection strings and API keys stay on the Connection page."
      />

      <form onSubmit={handleSave} className="space-y-8">
        {conflict && elsewhere.length === 0 && (
          <div
            role="alert"
            data-testid="settings-conflict"
            className="flex flex-wrap items-center gap-3 rounded-md border border-warning-border bg-warning-subtle p-4 text-sm text-warning-text"
          >
            <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1">{conflict}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async () => {
                setConflict(null);
                await refreshProject?.();
              }}
            >
              Refresh
            </Button>
          </div>
        )}
        {elsewhere.length > 0 && project && loaded && (
          <div
            role="status"
            data-testid="settings-changed-elsewhere"
            className="flex flex-wrap items-center gap-3 rounded-md border border-warning-border bg-warning-subtle p-4 text-sm text-warning-text"
          >
            <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1">
              Changed elsewhere: {describeFields(elsewhere)}. Your unsaved edit is kept.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setConflict(null);
                setLoaded(keepMine(loaded, project, elsewhere));
              }}
            >
              Keep mine
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setConflict(null);
                const next = takeNewValues(loaded, project, draftRef.current, elsewhere);
                setLoaded(next.loaded);
                applyDraft(next.draft);
              }}
            >
              Use new
            </Button>
          </div>
        )}
        <section className="rounded-md border bg-card p-6 space-y-4" data-tour="project-settings-general">
          <h2 className="flex items-center gap-2.5 text-base font-semibold"><IconTile icon={Settings2} tone="brand" size="sm" />General</h2>
          <div className="space-y-2">
            <Label htmlFor="project-name">Project name</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (nameError) setNameError(null);
              }}
              autoComplete="off"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? 'project-name-error' : undefined}
            />
            {nameError && (
              <p id="project-name-error" className="text-xs text-destructive">
                {nameError}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="project-description">Description</Label>
            <Textarea
              id="project-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              placeholder="Optional"
              className="resize-y min-h-[100px]"
            />
          </div>
        </section>

        <section className="rounded-md border bg-card p-6 space-y-4" data-tour="project-settings-organization">
          <h2 className="flex items-center gap-2.5 text-base font-semibold"><IconTile icon={FolderTree} tone="gold" size="sm" />Organization</h2>
          {loadMeta ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading folders and tags…
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label>Folder</Label>
                <Select
                  value={folderId ?? NONE_FOLDER}
                  onValueChange={(v) => setFolderId(v === NONE_FOLDER ? null : v)}
                >
                  <SelectTrigger aria-label="Folder">
                    <SelectValue placeholder="No folder" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE_FOLDER}>No folder</SelectItem>
                    {folders.map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  <Link
                    href="/dashboard/projects"
                    className="text-link underline underline-offset-4"
                  >
                    Projects dashboard
                  </Link>
                  &nbsp;— create or rename folders and team tags.
                </p>
              </div>
              <div className="space-y-2">
                <Label>Tags</Label>
                {allTags.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No tags in this team yet.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {allTags.map((t) => {
                      const on = tagIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => toggleTag(t.id)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors',
                            on
                              ? 'border-primary bg-selected text-foreground'
                              : 'border-border bg-background hover:bg-accent',
                          )}
                        >
                          {on && <Check className="h-3.5 w-3.5 text-primary" />}
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: t.color }}
                          />
                          {t.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        <section className="rounded-md border bg-muted/30 p-6 space-y-3">
          <h2 className="flex items-center gap-2.5 text-base font-semibold"><IconTile icon={Fingerprint} tone="info" size="sm" />Project identifiers</h2>
          <p className="text-sm text-muted-foreground">
            Read-only. Use these in support tickets or when configuring CI.
          </p>
          <dl className="grid gap-2 text-sm sm:grid-cols-[120px_1fr] sm:items-baseline">
            <dt className="text-muted-foreground">Project ID</dt>
            <dd className="font-mono text-xs break-all">{project.id}</dd>
            <dt className="text-muted-foreground">Slug</dt>
            <dd className="font-mono text-xs break-all">{project.slug}</dd>
            <dt className="text-muted-foreground">Created</dt>
            <dd>{formatDateTime(project.createdAt)}</dd>
          </dl>
        </section>

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={saving || !dirty} data-tour="project-settings-save">
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save changes
          </Button>
        </div>
      </form>

      <DataAccessCard
        projectId={project.id}
        current={{
          dataApi: project.dataApiEnabled ?? DEFAULT_DATA_ACCESS.dataApi,
          autoGrantNewTables: project.autoGrantNewTables ?? DEFAULT_DATA_ACCESS.autoGrantNewTables,
          rlsOnNewTables: project.rlsOnNewTables ?? DEFAULT_DATA_ACCESS.rlsOnNewTables,
        }}
        onSaved={() => { void refreshProject?.(); }}
      />

      <MaxRowsCard
        projectId={project.id}
        teamId={project.teamId}
        current={project.maxRowsPerTable ?? 1000}
        onSaved={() => { void refreshProject?.(); }}
      />

      <RestValueFormatsCard projectId={project.id} />
      <RestCsvCard projectId={project.id} />

      <FunctionsSettingsCard projectId={project.id} />

      <AiProviderCard projectId={project.id} />
      <NetworkAccessCard projectId={project.id} />
      <DatabaseTlsCard projectId={project.id} />
      <CustomDomainsCard projectId={project.id} />

      <TransferTeamCard
        projectId={project.id}
        currentTeamId={project.teamId}
        onMoved={() => { void refreshProject?.(); }}
      />

      <InactivityPauseCard
        projectId={project.id}
        teamId={project.teamId}
        current={project.autoSleep ?? true}
        onSaved={() => { void refreshProject?.(); }}
      />

      <DangerZone
        projectId={project.id}
        projectName={project.name}
        canManage={project.canManage !== false}
        paused={project.status === 'PAUSED'}
        onActivated={() => refreshProject?.()}
        onDone={() => router.push('/dashboard/projects')}
      />
    </div>
  );
}

function TransferTeamCard({
  projectId,
  currentTeamId,
  onMoved,
}: {
  projectId: string;
  currentTeamId: string;
  onMoved: () => void;
}) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [target, setTarget] = useState('');
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    api.teams.list().then(setTeams).catch(() => setTeams([]));
  }, []);

  const others = teams.filter((t) => t.id !== currentTeamId);

  async function move() {
    if (!target) return;
    const dest = teams.find((t) => t.id === target);
    const ok = await confirmDialog({
      title: 'Move project to another team',
      description: `Move this project to "${dest?.name ?? 'the selected team'}"? Team members there will get access; only the current team owner can do this.`,
      confirmText: 'Move project',
    });
    if (!ok) return;
    setMoving(true);
    try {
      await api.projects.moveToTeam(projectId, target);
      toast.success('Project moved to the new team');
      setTarget('');
      onMoved();
    } catch (err: any) {
      toast.error(err.message || 'Failed to move project');
    } finally {
      setMoving(false);
    }
  }

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" data-tour="project-settings-team">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <ArrowRightLeft className="h-4 w-4 text-muted-foreground" /> Team
        </h2>
        <p className="text-sm text-muted-foreground">
          Move this project to another team you belong to. Its data, auth and storage move with it, and it takes one of that team's project slots.
        </p>
      </div>
      {others.length === 0 ? (
        <p className="text-sm text-muted-foreground">You have no other team to move this project to.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Select value={target} onValueChange={setTarget} disabled={moving}>
            <SelectTrigger aria-label="Move to team" className="w-64">
              <SelectValue placeholder="Select a team…" />
            </SelectTrigger>
            <SelectContent>
              {others.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="button" variant="outline" onClick={move} disabled={!target || moving}>
            {moving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Move
          </Button>
        </div>
      )}
    </section>
  );
}

function DangerZone({
  projectId,
  projectName,
  canManage,
  paused,
  onActivated,
  onDone,
}: {
  projectId: string;
  projectName: string;
  canManage: boolean;
  paused: boolean;
  onActivated: () => void | Promise<void>;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState<null | 'activate' | 'deactivate' | 'delete'>(null);

  async function activate() {
    setBusy('activate');
    try {
      const res = await api.projects.reactivate(projectId);
      await onActivated();
      toast.success(res?.message || 'Project is active again');
    } catch (err: any) {
      toast.error(err.message || 'Failed to activate the project');
    } finally {
      setBusy(null);
    }
  }

  async function deactivate() {
    const ok = await confirmDialog({
      title: 'Deactivate project',
      description:
        'The project is frozen: it stops answering requests and its users cannot sign in. Nothing is deleted, however long it stays deactivated. It no longer counts toward your project limit; activating it again needs a free slot on your plan.',
      confirmText: 'Deactivate',
      destructive: true,
      requireText: projectName,
    });
    if (!ok) return;
    setBusy('deactivate');
    try {
      await api.projects.deactivate(projectId);
      toast.success('Project deactivated');
      onDone();
    } catch (err: any) {
      toast.error(err.message || 'Failed to deactivate project');
    } finally {
      setBusy(null);
    }
  }

  // The same dialog as the Overview and the Projects list (#28).
  const [trashOpen, setTrashOpen] = useState(false);
  const remove = () => setTrashOpen(true);

  return (
    <section className="space-y-4 rounded-md border border-destructive/30 bg-destructive/[0.03] p-6" data-tour="project-settings-danger">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-destructive">
          <TriangleAlert className="h-4 w-4" /> Danger zone
        </h2>
        <p className="text-sm text-muted-foreground">
          Freeze this project or delete it; either frees its plan slot.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-lg border bg-background p-4">
        <div className="min-w-0">
          <p className="text-sm font-medium">{paused ? 'Activate project' : 'Deactivate project'}</p>
          <p className="text-xs text-muted-foreground">
            {paused
              ? 'This project is deactivated. Activate it to let it answer requests again.'
              : 'Freeze it. Nothing is deleted and its plan slot is freed; activating it again needs a free slot.'}
          </p>
        </div>
        <Button type="button" variant="outline" onClick={paused ? activate : deactivate} disabled={busy !== null || !canManage} title={canManage ? undefined : 'This action needs the Owner or Admin role, or being the project creator.'} className="shrink-0">
          {busy === 'deactivate' || busy === 'activate' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Power className="mr-2 h-4 w-4" />}
          {paused ? 'Activate' : 'Deactivate'}
        </Button>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-lg border border-destructive/40 bg-background p-4">
        <div className="min-w-0">
          <p className="text-sm font-medium">Delete project</p>
          <p className="text-xs text-muted-foreground">
            Move to trash. Permanently removed after {TRASH_RETENTION_HOURS} hours.
          </p>
        </div>
        <Button type="button" variant="destructive" onClick={remove} disabled={busy !== null || !canManage} title={canManage ? undefined : 'This action needs the Owner or Admin role, or being the project creator.'} className="shrink-0">
          <Trash2 className="mr-2 h-4 w-4" />
          Delete
        </Button>
      </div>
      <MoveToTrashDialog
        project={{ id: projectId, name: projectName }}
        open={trashOpen}
        onOpenChange={setTrashOpen}
        onMoved={() => onDone()}
      />
    </section>
  );
}

const ROW_LIMIT_OPTIONS = [1000, 10000, 100000];

/**
 * Settings → Data access: the same three switches as the New project dialog. Each change is
 * saved on its own; the API applies the matching default privileges or event trigger to
 * the project database before it stores the setting.
 */
function DataAccessCard({
  projectId,
  current,
  onSaved,
}: {
  projectId: string;
  current: ProjectDataAccess;
  onSaved: () => void;
}) {
  const [value, setValue] = useState<ProjectDataAccess>(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setValue(current);
    // The object is rebuilt on every render; compare its fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.dataApi, current.autoGrantNewTables, current.rlsOnNewTables]);

  async function change(key: keyof ProjectDataAccess, checked: boolean) {
    if (key === 'dataApi' && !checked) {
      const ok = await confirmDialog({
        title: 'Turn off the Data API?',
        description:
          'Apps that read or write this project over REST with its API keys will get 403 until you turn it back on.',
        confirmText: 'Turn off',
        destructive: true,
      });
      if (!ok) return;
    }
    const previous = value;
    setValue({ ...value, [key]: checked });
    setSaving(true);
    setError(null);
    try {
      const saved = await api.projects.updateDataAccess(projectId, { [key]: checked });
      setValue(saved);
      toast.success('Data access settings saved');
      onSaved();
    } catch (err: any) {
      setValue(previous);
      // Inline as well as a toast: the switch flips back, so the reason has to stay on screen.
      const message = err.message || 'Failed to update data access settings';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 rounded-md border bg-card p-6" data-tour="project-settings-data-access">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          Data access
          {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </h2>
        <p className="text-sm text-muted-foreground">
          How the project API keys reach your tables. Changes apply to tables created from now on.
        </p>
      </div>
      <DataAccessCheckboxes
        idPrefix="settings-data-access"
        value={value}
        disabled={saving}
        onChange={(key, checked) => void change(key, checked)}
      />
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/30 px-3 py-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          Tighten table grants: the anon and authenticated roles lose the table privileges row-level security does not
          govern (emptying a table, references, triggers), on existing tables and new ones. Reading and writing rows
          through the API keys keeps working.
        </p>
        <Button size="sm" variant="outline" disabled={saving} onClick={() => void tighten()}>
          Tighten table grants
        </Button>
      </div>
    </section>
  );

  async function tighten() {
    const ok = await confirmDialog({
      title: 'Tighten table grants?',
      description:
        'anon and authenticated keep SELECT, INSERT, UPDATE and DELETE on your tables (row-level security still applies) and lose the privileges it does not govern. The change applies to existing tables and new ones; you can grant them back with SQL.',
      confirmText: 'Tighten',
    });
    if (!ok) return;
    setSaving(true);
    setError(null);
    try {
      await api.projects.tightenDataAccess(projectId);
      toast.success('Table grants tightened');
      onSaved();
    } catch (err: any) {
      const message = err.message || 'Failed to tighten table grants';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }
}

function MaxRowsCard({
  projectId,
  teamId,
  current,
  onSaved,
}: {
  projectId: string;
  teamId?: string;
  current: number;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(String(current));
  const [saving, setSaving] = useState(false);
  // Sizes above the plan's ceiling are listed but locked, with the plan they need (feedback #588).
  const [ceiling, setCeiling] = useState<number | null>(null);

  useEffect(() => {
    setValue(String(current));
  }, [current]);

  useEffect(() => {
    if (!teamId) return;
    let alive = true;
    api.billing
      .subscription(teamId)
      .then((s: any) => {
        const plan = s?.plan;
        if (alive) setCeiling(planRowCeiling(plan?.name, plan?.features?.enterprise === true));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [teamId]);

  async function save(next: string) {
    const n = Number(next);
    setSaving(true);
    try {
      await api.projects.setMaxRowsPerTable(projectId, n);
      toast.success(`Page size set to ${n.toLocaleString('en-US')} rows per page`);
      onSaved();
    } catch (err: any) {
      // Plan-gated failures come back as a clear "upgrade your plan" message.
      toast.error(err.message || 'Failed to update the page size');
      setValue(String(current));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" data-tour="project-settings-rows">
      <div>
        <h2 className="flex items-center gap-2.5 text-lg font-semibold"><IconTile icon={Rows3} tone="brand" size="sm" />Data editor page size</h2>
        <p className="text-sm text-muted-foreground">
          The largest page the Data editor can load. The editor starts at 50 rows per page and lets
          you pick any size up to this setting from the footer. It does not limit how many rows a table
          can hold, and the REST API keeps its own ceiling of 1,000 rows per request. The plan sets
          the largest page: Pro up to 10,000, Enterprise up to 100,000, every other plan 1,000.
        </p>
      </div>
      <div className="flex items-center gap-3">
        <Select
          value={value}
          onValueChange={(v) => {
            setValue(v);
            void save(v);
          }}
          disabled={saving}
        >
          <SelectTrigger aria-label="Data editor page size" className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROW_LIMIT_OPTIONS.map((n) => (
              <SelectItem key={n} value={String(n)} disabled={ceiling !== null && n > ceiling}>
                {n.toLocaleString('en-US')} rows per page
                {ceiling !== null && n > ceiling ? ` (needs ${planNeededFor(n)})` : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
      </div>
    </section>
  );
}

/** Why one allowed-address entry is invalid, or null when it is a valid IPv4/IPv6 address or CIDR range. */
function cidrEntryProblem(entry: string): string | null {
  const [addr, prefix, extra] = entry.split('/');
  if (extra !== undefined) return 'has more than one "/"';
  const isV4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(addr);
  const isV6 = !isV4 && addr.includes(':') && /^[0-9a-fA-F:.]+$/.test(addr);
  if (isV4) {
    if (addr.split('.').some((o) => Number(o) > 255)) return 'is not a valid IPv4 address';
  } else if (!isV6) {
    return 'is not an IP address or range';
  }
  if (prefix !== undefined) {
    const n = Number(prefix);
    const max = isV4 ? 32 : 128;
    if (!/^\d{1,3}$/.test(prefix) || n > max) return `has an invalid prefix (use 0 to ${max})`;
  }
  return null;
}

/** Who may open a direct database connection to this project, and whether it must use TLS. */
/** #442: numeric and date values in REST answers as PostgREST writes them. Off by default. */
function RestValueFormatsCard({ projectId }: { projectId: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.projects
      .restValueFormats(projectId)
      .then((r) => setOn(r.postgrestTypes))
      .catch(() => setOn(null));
  }, [projectId]);

  async function change(checked: boolean) {
    const ok = await confirmDialog({
      title: checked ? 'Use PostgREST value formats?' : 'Go back to the default value formats?',
      description:
        'Every app that reads this project over the REST API receives the new format at once. Check the code that parses numeric and date columns first.',
      confirmText: checked ? 'Turn on' : 'Turn off',
    });
    if (!ok) return;
    setSaving(true);
    try {
      const saved = await api.projects.updateRestValueFormats(projectId, checked);
      setOn(saved.postgrestTypes);
      toast.success('REST value formats saved');
    } catch (err: any) {
      toast.error(err?.message || 'Could not save REST value formats');
    } finally {
      setSaving(false);
    }
  }

  if (on === null) return null;

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" data-tour="project-settings-rest-value-formats">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          REST value formats
          {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </h2>
        <p className="text-sm text-muted-foreground">
          When on, the REST API returns <code>numeric</code> as a JSON number and <code>date</code>,{' '}
          <code>timestamp</code> and <code>timestamptz</code> as the text PostgREST writes (for example{' '}
          <code>2026-12-13</code> and <code>2026-12-13T10:00:00+00:00</code>). Off keeps the default output.
        </p>
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="rest-postgrest-types">PostgREST value formats</Label>
        <Switch
          id="rest-postgrest-types"
          checked={on}
          onCheckedChange={(v) => void change(v)}
          disabled={saving}
          aria-label="PostgREST value formats"
        />
      </div>
    </section>
  );
}

/** #622: spreadsheet formulas in REST `Accept: text/csv` answers. Off by default. */
function RestCsvCard({ projectId }: { projectId: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.projects
      .restCsv(projectId)
      .then((r) => setOn(r.formulaGuard))
      .catch(() => setOn(null));
  }, [projectId]);

  async function change(checked: boolean) {
    setSaving(true);
    try {
      const saved = await api.projects.updateRestCsv(projectId, checked);
      setOn(saved.formulaGuard);
      toast.success('CSV formula protection saved');
    } catch (err: any) {
      toast.error(err?.message || 'Could not save CSV formula protection');
    } finally {
      setSaving(false);
    }
  }

  if (on === null) return null;

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" data-tour="project-settings-rest-csv">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          CSV formula protection
          {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </h2>
        <p className="text-sm text-muted-foreground">
          A spreadsheet can run a value that starts with <code>=</code>, <code>+</code>, <code>-</code> or{' '}
          <code>@</code> as a formula. When on, the REST API&apos;s <code>text/csv</code> answers put a{' '}
          <code>&apos;</code> in front of such text values. Off returns values exactly as stored, which programs
          that read the CSV usually expect.
        </p>
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="rest-csv-formula-guard">Neutralise formulas in REST CSV</Label>
        <Switch
          id="rest-csv-formula-guard"
          checked={on}
          onCheckedChange={(v) => void change(v)}
          disabled={saving}
          aria-label="Neutralise formulas in REST CSV"
        />
      </div>
    </section>
  );
}

function NetworkAccessCard({ projectId }: { projectId: string }) {
  const [rule, setRule] = useState<NetworkRestriction | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [tlsRequired, setTlsRequired] = useState(false);
  const [ranges, setRanges] = useState('');
  const [saving, setSaving] = useState(false);
  const [unread, setUnread] = useState(false);

  useEffect(() => {
    api.networkRestrictions
      .get(projectId)
      .then((r) => {
        setRule(r);
        setEnabled(r.enabled);
        setTlsRequired(r.tlsRequired);
        setRanges(r.allowedCidrs.join('\n'));
      })
      .catch(() => setUnread(true));
  }, [projectId]);

  const list = () =>
    ranges
      .split(/[\s,]+/)
      .map((r) => r.trim())
      .filter(Boolean);

  const rangeProblems = list()
    .map((entry, i) => ({ entry, problem: cidrEntryProblem(entry), i }))
    .filter((r) => r.problem !== null);

  async function save(confirmLockout = false) {
    if (rangeProblems.length > 0) {
      toast.error('Fix the highlighted addresses before saving');
      return;
    }
    setSaving(true);
    try {
      const saved = await api.networkRestrictions.set(projectId, {
        enabled,
        allowedCidrs: list(),
        // While the platform enforces TLS the switch is not shown, so no value is sent and the stored one stays.
        ...(rule?.tlsEnforcedByPlatform ? {} : { tlsRequired }),
        ...(confirmLockout ? { confirmLockout: true } : {}),
      });
      setRule(saved);
      setRanges(saved.allowedCidrs.join('\n'));
      toast.success('Network access saved');
    } catch (err: any) {
      if (!confirmLockout && /lock yourself out/i.test(err?.message ?? '')) {
        setSaving(false);
        const ok = await confirmDialog({
          title: 'Lock yourself out?',
          description: err.message,
          confirmText: 'Save anyway',
          destructive: true,
        });
        if (ok) await save(true);
        return;
      }
      toast.error(err?.message || 'Could not save network access');
    } finally {
      setSaving(false);
    }
  }

  if (!rule) {
    if (!unread) return null;
    return (
      <section className="space-y-2 rounded-md border bg-card p-6">
        <h2 className="flex items-center gap-2.5 text-lg font-semibold"><IconTile icon={Network} tone="success" size="sm" />Network access</h2>
        <p role="alert" className="text-sm text-muted-foreground">
          The network access settings could not be loaded. Nothing was changed; reload the page to try again.
        </p>
      </section>
    );
  }
  // The address list only blocks anyone once the platform sees each client's real address; until then it is
  // stored and validated but changes nothing. The switch stays usable so a saved setting can still be turned off.
  const addressListNotEnforced = !rule.enforced || !rule.clientAddressesVerified;

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" data-tour="project-settings-network">
      <div>
        <h2 className="flex items-center gap-2.5 text-lg font-semibold"><IconTile icon={Network} tone="success" size="sm" />Network access</h2>
        <p className="text-sm text-muted-foreground">
          Two separate settings for direct database connections to this project: which addresses may connect, and
          whether the connection must be encrypted. The dashboard, the API and the platform&apos;s own access are
          never blocked by these rules.
        </p>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="net-enabled">Only allow listed addresses</Label>
          {addressListNotEnforced && <Badge variant="warning">Not enforced yet</Badge>}
        </div>
        <Switch id="net-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={saving} aria-label="Only allow listed addresses" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="net-ranges">Allowed addresses</Label>
        <Textarea
          id="net-ranges"
          value={ranges}
          onChange={(e) => setRanges(e.target.value)}
          placeholder={'203.0.113.7\n198.51.100.0/24'}
          rows={4}
          disabled={saving || (!enabled && rangeProblems.length === 0)}
        />
        <p className="text-xs text-muted-foreground">
          One IPv4 or IPv6 address or range (CIDR) per line, up to {rule.maxCidrs}. Leave empty to allow every address.
        </p>
        {rangeProblems.length > 0 && (
          <ul className="space-y-0.5 text-xs text-danger-text" role="alert">
            {rangeProblems.map((r) => (
              <li key={`${r.i}-${r.entry}`}>
                Entry {r.i + 1} (&quot;{r.entry}&quot;) {r.problem}.
              </li>
            ))}
          </ul>
        )}
      </div>
      {rule.tlsEnforcedByPlatform ? (
        <div className="space-y-1" data-testid="net-tls-enforced">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Lock className="h-4 w-4 text-success-text" aria-hidden="true" />
            TLS: Enforced
          </p>
          <p className="text-xs text-muted-foreground">
            Unencrypted connections are refused for every project, and this cannot be switched off.
          </p>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="net-tls">Require TLS</Label>
          <Switch id="net-tls" checked={tlsRequired} onCheckedChange={setTlsRequired} disabled={saving} aria-label="Require TLS" />
        </div>
      )}
      {!rule.enforced && (
        <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          {rule.tlsEnforcedByPlatform
            ? 'The address list is saved, but the database pooler is not applying it yet on this installation.'
            : 'These settings are saved, but the database pooler is not applying them yet on this installation.'}
        </p>
      )}
      {rule.enforced && addressListNotEnforced && (
        <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="net-list-not-enforced">
          The address list is not enforced yet: the pooler does not see the real address of each client, so it cannot
          tell clients apart and blocks no one. You can save a list, but it has no effect until this is switched on.
          {rule.tlsEnforcedByPlatform || tlsRequired ? ' The TLS requirement is enforced.' : ''}
        </p>
      )}
      <Button onClick={() => void save()} disabled={saving}>
        {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
        Save network access
      </Button>
    </section>
  );
}

/**
 * The project's database CA: what to download to verify the server, and when it ends. Shown only while the API
 * says the project has its certificate; with the feature off, or the certificate not issued yet, nothing renders.
 */
function DatabaseTlsCard({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<DatabaseTlsStatus | null>(null);

  useEffect(() => {
    let live = true;
    api.databaseTls.get(projectId).then((s) => { if (live) setStatus(s); }).catch(() => { if (live) setStatus(null); });
    return () => { live = false; };
  }, [projectId]);

  if (!status?.available || !status.caDownloadUrl) return null;

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" data-testid="database-tls-card" aria-labelledby="database-tls-title">
      <div>
        <h2 id="database-tls-title" className="flex items-center gap-2.5 text-lg font-semibold"><IconTile icon={ShieldCheck} tone="success" size="sm" />Database TLS</h2>
        <p className="text-sm text-muted-foreground">
          This project has its own certificate authority (CA). Download it and connect with{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-xs">sslmode=verify-full</code> so your client checks it
          is talking to this project&apos;s database. Ready-to-use strings are on the{' '}
          <Link href={`/dashboard/projects/${projectId}/connect`} className="underline underline-offset-2">Connection page</Link>.
        </p>
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[200px_1fr]">
        {status.host ? (
          <>
            <dt className="text-muted-foreground">Database host</dt>
            <dd className="min-w-0 break-all"><code className="text-xs sm:text-sm">{status.host}</code></dd>
          </>
        ) : null}
        {status.caFingerprintSha256 ? (
          <>
            <dt className="text-muted-foreground">CA fingerprint (SHA-256)</dt>
            <dd className="min-w-0 break-all" data-testid="settings-ca-fingerprint"><code className="text-xs">{status.caFingerprintSha256}</code></dd>
          </>
        ) : null}
        {status.caExpiresAt ? (
          <>
            <dt className="text-muted-foreground">CA valid until</dt>
            <dd>{formatDateTime(status.caExpiresAt)}</dd>
          </>
        ) : null}
        {status.serverCertificateExpiresAt ? (
          <>
            <dt className="text-muted-foreground">Server certificate valid until</dt>
            <dd>
              {formatDateTime(status.serverCertificateExpiresAt)}
              <span className="block text-xs text-muted-foreground">It is renewed automatically under the same CA, so nothing changes for your clients.</span>
            </dd>
          </>
        ) : null}
      </dl>
      <Button asChild variant="outline" className="gap-2">
        <a href={status.caDownloadUrl} download={status.rootCertFile}>
          <Download className="h-4 w-4" aria-hidden="true" />
          Download CA certificate
        </a>
      </Button>
    </section>
  );
}

const AI_PROVIDER_LABELS: Record<'openai' | 'gemini' | 'claude', string> = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  claude: 'Anthropic Claude',
};

/** Bring-your-own AI key: the project's assistant chats use this key and its bill instead of the platform's. */
function AiProviderCard({ projectId }: { projectId: string }) {
  const [config, setConfig] = useState<AiProjectConfig | null>(null);
  const [provider, setProvider] = useState<'openai' | 'gemini' | 'claude'>('openai');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const edited = useRef(false);
  // The platform assistant (and its monthly quota) exists on Pro and above only (feedback #601).
  const [planBlocked, setPlanBlocked] = useState(false);

  useEffect(() => {
    // Only shown while metering is on; a failure just hides the line.
    api.ai.getUsage(projectId).then(setUsage).catch(() => setUsage(null));
    api.ai
      .availability(projectId)
      .then((a) => setPlanBlocked(!a.available && a.code === AI_PLAN_REQUIRED))
      .catch(() => setPlanBlocked(false));
  }, [projectId]);

  const load = useCallback(async () => {
    try {
      const c = await api.ai.getConfig(projectId);
      setConfig(c);
      // A live update must not replace what is being typed.
      if (edited.current) return;
      if (c.provider) setProvider(c.provider);
      setModel(c.model ?? '');
    } catch {
      // Keep what is on screen: a failed refresh does not mean the key is gone.
    }
  }, [projectId]);
  useLiveArea({ project: projectId }, ['ai-config'], load);

  useEffect(() => {
    void load();
  }, [load]);

  /** A key and a model belong to one provider: neither may be sent to the next one. */
  function chooseProvider(next: 'openai' | 'gemini' | 'claude') {
    edited.current = true;
    setProvider(next);
    setApiKey('');
    setModel(config?.provider === next ? config.model ?? '' : '');
  }

  async function save() {
    setSaving(true);
    try {
      const c = await api.ai.setConfig(projectId, {
        provider,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
      });
      edited.current = false;
      setConfig(c);
      setApiKey('');
      toast.success(`${AI_PROVIDER_LABELS[provider]} key saved`);
    } catch (err: any) {
      toast.error(err.message || 'Could not save the key');
    } finally {
      setSaving(false);
    }
  }

  async function testKey() {
    setTesting(true);
    try {
      const r = await api.ai.testConfig(projectId, {
        provider,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
      });
      toast.success(`${AI_PROVIDER_LABELS[provider]} accepted the key (model ${r.model})`);
    } catch (err: any) {
      toast.error(err.message || 'The key test failed');
    } finally {
      setTesting(false);
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Remove the AI key?',
      description: "The assistant goes back to the platform's model and your plan's limits. Your provider account is not touched.",
      confirmText: 'Remove key',
      destructive: true,
    });
    if (!ok) return;
    setSaving(true);
    try {
      setConfig(await api.ai.removeConfig(projectId));
      edited.current = false;
      setApiKey('');
      setModel('');
      toast.success('AI key removed');
    } catch (err: any) {
      toast.error(err.message || 'Could not remove the key');
    } finally {
      setSaving(false);
    }
  }

  const defaultModel = config?.defaultModels?.[provider] ?? '';

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" data-tour="project-settings-ai">
      <div>
        <h2 className="flex items-center gap-2.5 text-lg font-semibold"><IconTile icon={Sparkles} tone="gold" size="sm" />AI assistant provider</h2>
        <p className="text-sm text-muted-foreground">
          Use your own OpenAI, Google Gemini or Anthropic Claude key for this project&apos;s assistant. Requests go to
          your provider account and are billed there; the key is stored encrypted and is never shown again. Without a
          key the assistant uses the platform&apos;s model on Pro and above. This key is used for the assistant only; it does
          not apply to embeddings.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="ai-provider">Provider</Label>
          <Select value={provider} onValueChange={(v) => chooseProvider(v as 'openai' | 'gemini' | 'claude')} disabled={saving}>
            <SelectTrigger id="ai-provider" aria-label="AI provider">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(AI_PROVIDER_LABELS) as Array<keyof typeof AI_PROVIDER_LABELS>).map((p) => (
                <SelectItem key={p} value={p}>
                  {AI_PROVIDER_LABELS[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ai-key">API key</Label>
          <Input
            id="ai-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => { edited.current = true; setApiKey(e.target.value); }}
            placeholder={config?.configured && config.provider === provider ? `Saved (${config.keyHint}) — type to replace` : 'Paste your key'}
            disabled={saving}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ai-model">Model (optional)</Label>
          <Input id="ai-model" list="ai-model-options" value={model} onChange={(e) => { edited.current = true; setModel(e.target.value); }} placeholder={defaultModel} disabled={saving} />
          <datalist id="ai-model-options">
            {(config?.suggestedModels?.[provider] ?? []).map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={saving || testing || (!apiKey.trim() && !(config?.configured && config.provider === provider))}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {config?.configured ? 'Update key' : 'Save key'}
        </Button>
        <Button variant="outline" onClick={testKey} disabled={saving || testing || (!apiKey.trim() && !(config?.configured && config.provider === provider))}>
          {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Test connection
        </Button>
        {config?.configured && (
          <Button variant="outline" onClick={remove} disabled={saving}>
            Remove key
          </Button>
        )}
        {config?.configured && (
          <span className="text-sm text-muted-foreground">
            Using {config.provider ? AI_PROVIDER_LABELS[config.provider] : ''} ({config.keyHint})
          </span>
        )}
      </div>
      {usage?.enabled && !config?.configured && !planBlocked && (
        <p className="text-sm text-muted-foreground" data-testid="ai-platform-usage">
          Platform AI this month ({usage.month}): ${usage.billedUsd.toFixed(2)} of ${usage.capUsd.toFixed(2)} used across{' '}
          {usage.calls} {usage.calls === 1 ? 'call' : 'calls'}. At the limit the assistant stops until next month; add your
          own key above to continue without a limit.
        </p>
      )}
    </section>
  );
}

/**
 * Deliberately low-key, and shown only to grandfathered/legacy organizations:
 * a collapsed line at the bottom of Settings. Free projects always pause and
 * paid projects never do, so nobody else has a switch to look at.
 */
function InactivityPauseCard({
  projectId,
  teamId,
  current,
  onSaved,
}: {
  projectId: string;
  teamId: string;
  current: boolean;
  onSaved: () => void;
}) {
  const [eligible, setEligible] = useState(false);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  useEffect(() => setValue(current), [current]);
  useEffect(() => {
    let alive = true;
    api.billing
      .subscription(teamId)
      .then((s: any) => {
        const plan = s?.plan;
        if (alive) setEligible(plan?.name === 'legacy' || plan?.features?.grandfathered === true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [teamId]);

  if (!eligible) return null;

  async function toggle(next: boolean) {
    const previous = value;
    setValue(next);
    setSaving(true);
    try {
      await api.projects.setAutoSleep(projectId, next);
      toast.success('Saved');
      onSaved();
    } catch (err: any) {
      setValue(previous);
      toast.error(err.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="rounded-lg border bg-card px-6 py-3 text-sm">
      <summary className="cursor-pointer text-muted-foreground">Inactivity</summary>
      <label className="mt-3 flex items-center justify-between gap-4">
        <span className="min-w-0">
          <span className="block font-medium">Pause when idle</span>
          <span className="block text-xs text-muted-foreground">
            A project with no requests for a while is paused; data is kept and one click wakes it.
          </span>
        </span>
        <input
          type="checkbox"
          checked={value}
          disabled={saving}
          onChange={(e) => void toggle(e.target.checked)}
          className="h-4 w-4 shrink-0"
        />
      </label>
    </details>
  );
}
