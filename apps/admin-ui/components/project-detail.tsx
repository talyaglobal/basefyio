'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import {
  type Project,
  type GitHubCommit,
  type VercelDeployment,
  type GitHubIntegration,
  type VercelIntegration,
  type Team,
} from '@/lib/types';
import {
  loadStoredSupabaseImportLog,
  mergeSupabaseImportLogSources,
  shouldShowSupabaseImportLog,
} from '@/lib/import-log-storage';
import { Badge, StatusDot } from '@/components/ui/badge';
import { IconTile } from '@/components/ui/icon-tile';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import {
  Database, Github, Key, Shield, Trash2, Triangle,
  GitBranch, GitCommit, Circle, ExternalLink, ArrowRightLeft,
  RotateCcw,
  GitCompareArrows,
  Power,
  Moon,
  ChevronDown,
  Copy,
  MoreHorizontal,
} from 'lucide-react';
import { CreateProjectDialog } from '@/components/create-project-dialog-lazy';
import { ProjectAdvisorSection } from '@/components/project-advisor-section';
import { ProjectResourcesCard } from '@/components/project-resources-card';
import { ProjectUsage } from '@/components/usage/project-usage';
import { ProjectImportLogCard } from '@/components/project-import-log-card';
import { useProject } from '@/contexts/project-context';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { MoveToTrashDialog } from '@/components/move-to-trash-dialog';
import { cn, projectStatusBadgeClass } from '@/lib/utils';
import { formatDateTime } from '@/lib/format';
import { elapsed } from '@/lib/i18n/elapsed';
import { errorText } from '@/lib/i18n/error-text';
import { projectStatusText } from '@/lib/project-status';

const NAME_MAX = 200;

function deployStateColor(state: string) {
  switch (state) {
    case 'READY': return 'text-success-text';
    case 'ERROR': return 'text-danger-text';
    case 'BUILDING': return 'text-warning-text';
    case 'QUEUED': return 'text-info-text';
    default: return 'text-muted-foreground';
  }
}

// Three words for a project's life, the same ones everywhere: active,
// deactivated, deleted. Deactivated is a pause — the API stops answering and
// sign-in closes until it is activated again — and never a deletion.
type StatusChoice = 'ACTIVE' | 'PAUSED' | 'DELETE';

// What the badge offers when clicked. Every option maps to an action the
// projects list already had; the dialog only puts them where the status is.
// The words of an option are the messages of `projectsOverview.status.options.<value>`.
const STATUS_OPTIONS: Array<{ value: StatusChoice; icon: typeof Power; tone: string }> = [
  { value: 'ACTIVE', icon: Power, tone: 'text-success-text' },
  { value: 'PAUSED', icon: Moon, tone: 'text-muted-foreground' },
  { value: 'DELETE', icon: Trash2, tone: 'text-danger-text' },
];

interface ProjectDetailProps {
  project: Project;
}


/** `what` names the value: a group of `projectsOverview.copy`. */
function CopyValueButton({ value, what }: { value: string; what: 'databaseName' | 'host' | 'authRealm' | 'anonKey' }) {
  const t = useTranslations('projectsOverview.copy');
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
      title={t(`${what}.button`)}
      aria-label={t(`${what}.button`)}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          toast.success(t(`${what}.done`));
        } catch {
          toast.error(t('failed'));
        }
      }}
    >
      <Copy className="h-3.5 w-3.5" />
    </Button>
  );
}

export function ProjectDetail({ project }: ProjectDetailProps) {
  const t = useTranslations('projectsOverview');
  const tErrors = useTranslations('errors');
  const tState = useTranslations('common.projectState');
  const format = useFormatter();
  const timeAgo = (date: string) => elapsed(format, date, Date.now(), { justNow: t('cards.justNow') });
  const router = useRouter();
  const { refreshProject } = useProject();

  const [commits, setCommits] = useState<GitHubCommit[]>([]);
  const [deployments, setDeployments] = useState<VercelDeployment[]>([]);
  const [githubStatus, setGithubStatus] = useState<GitHubIntegration | null>(null);
  const [vercelStatus, setVercelStatus] = useState<VercelIntegration | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [moveTeamOpen, setMoveTeamOpen] = useState(false);
  const [selectedTeam, setSelectedTeam] = useState<Team | null>(null);
  const [movingTeam, setMovingTeam] = useState(false);
  const [reimportOpen, setReimportOpen] = useState(false);
  const [reimportMode, setReimportMode] = useState<'full' | 'sync'>('full');
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // The status badge is a control: clicking it opens this dialog, and the
  // choice — activate, deactivate or delete — is always the customer's.
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [statusChoice, setStatusChoice] = useState<StatusChoice>('ACTIVE');
  const [statusSaving, setStatusSaving] = useState(false);
  const openStatusDialog = () => {
    setStatusChoice(project.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE');
    setStatusDialogOpen(true);
  };
  const applyStatus = async () => {
    if (statusChoice === 'DELETE') {
      // The existing deletion flow, with its reason and typed-name guard.
      setStatusDialogOpen(false);
      setDeleteDialogOpen(true);
      return;
    }
    setStatusSaving(true);
    try {
      if (statusChoice === 'ACTIVE') {
        const res = await api.projects.reactivate(project.id);
        toast.success(res?.authRecreated ? tState('authRecreated') : t('status.activated'));
      } else {
        await api.projects.sleep(project.id);
        toast.success(t('status.deactivated'));
      }
      setStatusDialogOpen(false);
      await refreshProject?.();
    } catch (err: unknown) {
      toast.error(errorText(err, tErrors, { fallback: t('status.failed') }));
    } finally {
      setStatusSaving(false);
    }
  };
  const [nameEditing, setNameEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(project.name);
  const [nameSaving, setNameSaving] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const ignoreNameBlurRef = useRef(false);

  useEffect(() => {
    if (!nameEditing) {
      setNameDraft(project.name);
    }
  }, [project.name, nameEditing]);

  useLayoutEffect(() => {
    if (nameEditing && nameInputRef.current) {
      nameInputRef.current.focus();
      nameInputRef.current.select();
    }
  }, [nameEditing]);

  useEffect(() => {
    api.teams.list().then(setTeams).catch(() => {});
  }, []);

  async function saveProjectName() {
    if (nameSaving) return;
    const next = nameDraft.trim();
    if (!next) {
      toast.error(t('name.required'));
      setNameDraft(project.name);
      return;
    }
    if (next.length > NAME_MAX) {
      toast.error(t('name.tooLong', { max: NAME_MAX }));
      return;
    }
    if (next === project.name) {
      setNameEditing(false);
      return;
    }
    setNameSaving(true);
    try {
      await api.projects.update(project.id, { name: next });
      toast.success(t('name.renamed'));
      setNameEditing(false);
      await refreshProject?.();
    } catch (err: unknown) {
      toast.error(errorText(err, tErrors, { fallback: t('name.renameFailed') }));
      setNameDraft(project.name);
    } finally {
      setNameSaving(false);
    }
  }

  const loadIntegrationTiles = useCallback(() => {
    if (project.github?.connected) {
      api.integrations.getGitHub(project.id)
        .then((s) => setGithubStatus(s))
        .catch(() => {});
      api.integrations.getGitHubCommits(project.id)
        .then((c) => setCommits(c.slice(0, 3)))
        .catch(() => {});
    }
    if (project.vercel?.connected) {
      api.integrations.getVercel(project.id)
        .then((s) => setVercelStatus(s))
        .catch(() => {});
      api.integrations.getVercelDeployments(project.id)
        .then((d) => setDeployments(d.slice(0, 3)))
        .catch(() => {});
    }
  }, [project.id, project.github?.connected, project.vercel?.connected]);
  useEffect(() => { loadIntegrationTiles(); }, [loadIntegrationTiles]);
  useLiveArea({ project: project.id }, ['integrations'], loadIntegrationTiles);

  async function handleMoveToTeam() {
    if (!selectedTeam) return;
    setMovingTeam(true);
    try {
      await api.projects.moveToTeam(project.id, selectedTeam.id);
      toast.success(t('moveToTeam.moved', { name: project.name, team: selectedTeam.name }));
      router.push('/dashboard/projects');
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('moveToTeam.failed') }));
    } finally {
      setMovingTeam(false);
    }
  }

  const otherTeams = teams.filter((team) => team.id !== project.teamId);

  const gh = githubStatus?.connected ? githubStatus : project.github;
  const vc = vercelStatus?.connected ? vercelStatus : project.vercel;
  const vercelDashboardUrl = vercelStatus?.dashboardUrl || null;
  const importLog = mergeSupabaseImportLogSources(
    project.supabaseImportLog,
    loadStoredSupabaseImportLog(project.id),
  );
  const importLogFromBrowser =
    (project.supabaseImportLog === null || project.supabaseImportLog === undefined) &&
    importLog !== null;
  const reimportSource =
    project.importSource === 'SUPABASE'
      ? 'supabase'
      : project.importSource === 'ZIP'
        ? 'zip'
        : null;
  const reimportLabel =
    reimportSource === 'zip' ? t('actions.reimportZip') : t('actions.reimportSupabase');

  return (
    <div className="space-y-5">
      {/* One row: the name takes the free space, the actions stay on the right. When the row is too
          narrow (the AI panel docked beside it) the actions wrap below the name instead of
          squeezing the name down to one letter. */}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-[10rem] flex-1 basis-[14rem]">
          {nameEditing ? (
            <Input
              ref={nameInputRef}
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              disabled={nameSaving}
              onBlur={() => {
                if (ignoreNameBlurRef.current) {
                  ignoreNameBlurRef.current = false;
                  return;
                }
                void saveProjectName();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void saveProjectName();
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  ignoreNameBlurRef.current = true;
                  setNameDraft(project.name);
                  setNameEditing(false);
                }
              }}
              className="h-10 max-w-xl font-display text-title-lg tracking-normal"
              aria-label={t('name.label')}
              autoComplete="off"
            />
          ) : (
            <div className="group relative w-full min-w-0">
              <h1 className="min-w-0 font-display text-title-lg tracking-normal text-foreground">
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(project.name);
                    setNameEditing(true);
                  }}
                  className={cn(
                    'block max-w-full break-words text-left',
                    'rounded-md px-1 -mx-1',
                    'transition-colors hover:bg-accent/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  )}
                  title={t('name.rename')}
                  data-tour="project-overview-name"
                >
                  {project.name}
                </button>
              </h1>
              <span
                className="pointer-events-none absolute -top-7 left-0 whitespace-nowrap rounded-md border border-border bg-muted/95 px-2 py-0.5 text-xs font-medium text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100"
                aria-hidden
              >
                {t('name.rename')}
              </span>
            </div>
          )}
          {project.description && (
            <p className="mt-1 text-body-sm text-muted-foreground">{project.description}</p>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            {t('created', { date: formatDateTime(project.createdAt) })}
          </p>
          {project.previewBranch && (
            <Link
              href={`/dashboard/projects/${project.previewBranch.parentProjectId}`}
              title={t('previewBranch.hint', { branch: project.previewBranch.branchName })}
              className="mt-2 inline-flex items-center gap-1 rounded-xs border border-info-border bg-info-subtle px-2.5 py-0.5 text-xs font-semibold text-info-text transition-colors hover:bg-info-subtle"
            >
              <GitBranch className="h-3 w-3" />
              {project.previewBranch.parentName == null
                ? t('previewBranch.ofAnother')
                : t('previewBranch.of', { parent: project.previewBranch.parentName })}
            </Link>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={openStatusDialog}
            title={t('actions.changeStatus')}
            data-tour="project-overview-status"
            className="rounded-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Badge
              variant="secondary"
              className={cn(projectStatusBadgeClass(project.status), 'h-6 cursor-pointer gap-1.5 px-2 pr-1.5')}
            >
              <StatusDot />
              {projectStatusText(project.status, tState)}
              <ChevronDown className="h-3 w-3" />
            </Badge>
          </button>
          {reimportSource === 'supabase' && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setReimportMode('sync');
                setReimportOpen(true);
              }}
              title={t('actions.syncHint')}
            >
              <GitCompareArrows className="mr-2 h-4 w-4 max-sm:mr-0" />
              <span className="max-sm:sr-only">{t('actions.sync')}</span>
            </Button>
          )}
          {/* Non-modal: the items open dialogs, which then own focus and the page. */}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="h-8 w-8" aria-label={t('actions.menuLabel')} title={t('actions.menuTitle')}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {otherTeams.length > 0 && (
                <DropdownMenuItem onSelect={() => setMoveTeamOpen(true)}>
                  <ArrowRightLeft className="mr-2 h-4 w-4" />
                  {t('actions.moveToTeam')}
                </DropdownMenuItem>
              )}
              {reimportSource && (
                <DropdownMenuItem
                  onSelect={() => {
                    setReimportMode('full');
                    setReimportOpen(true);
                  }}
                >
                  <RotateCcw className="mr-2 h-4 w-4" />
                  {reimportLabel}
                </DropdownMenuItem>
              )}
              {(otherTeams.length > 0 || reimportSource) && <DropdownMenuSeparator />}
              <DropdownMenuItem
                onSelect={() => {
                  // Opens the status dialog with the change preselected; nothing happens before Apply.
                  setStatusChoice(project.status === 'PAUSED' ? 'ACTIVE' : 'PAUSED');
                  setStatusDialogOpen(true);
                }}
              >
                <Power className="mr-2 h-4 w-4" />
                {project.status === 'PAUSED' ? t('actions.activate') : t('actions.deactivate')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <Separator />

      <ProjectAdvisorSection
        project={project}
        importLog={importLog}
        githubIntegration={gh ?? undefined}
        vercelIntegration={vc ?? undefined}
      />

      <ProjectResourcesCard projectId={project.id} host={project.dbHost} port={project.dbPort} />

      <ProjectUsage projectId={project.id} />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-md border bg-card p-4" data-tour="project-overview-database">
          <div className="flex items-center gap-2.5 text-body-sm font-medium text-foreground">
            <IconTile icon={Database} tone="brand" size="sm" />
            {t('cards.database')}
          </div>
          <div className="mt-3 flex items-center gap-1">
            <p className="min-w-0 flex-1 truncate font-mono text-sm" title={project.dbName}>{project.dbName}</p>
            <CopyValueButton value={project.dbName} what="databaseName" />
          </div>
          <div className="mt-1 flex items-center gap-1">
            <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {project.dbHost}:{project.dbPort}
            </p>
            <CopyValueButton value={`${project.dbHost}:${project.dbPort}`} what="host" />
          </div>
        </div>

        <div className="rounded-md border bg-card p-4">
          <div className="flex items-center gap-2.5 text-body-sm font-medium text-foreground">
            <IconTile icon={Shield} tone="success" size="sm" />
            {t('cards.authRealm')}
          </div>
          <div className="mt-3 flex items-center gap-1">
            <p className="min-w-0 flex-1 truncate font-mono text-sm" title={project.keycloakRealm}>{project.keycloakRealm}</p>
            <CopyValueButton value={project.keycloakRealm} what="authRealm" />
          </div>
        </div>

        <div className="rounded-md border bg-card p-4" data-tour="project-overview-anon-key">
          <div className="flex items-center gap-2.5 text-body-sm font-medium text-foreground">
            <IconTile icon={Key} tone="gold" size="sm" />
            {t('cards.anonKey')}
          </div>
          <div className="mt-3 flex items-center gap-1">
            <p className="min-w-0 flex-1 truncate font-mono text-sm" title={project.anonKey}>
              {project.anonKey}
            </p>
            <CopyValueButton value={project.anonKey} what="anonKey" />
          </div>
        </div>

        {project.github?.connected && (
          <div className="rounded-md border bg-card p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5 text-body-sm font-medium text-foreground">
                <IconTile icon={Github} tone="neutral" size="sm" />
                GitHub
              </div>
              {gh?.repoUrl && (
                <a
                  href={gh.repoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted-foreground hover:text-foreground transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
            {gh?.owner && gh?.repo ? (
              <a
                href={gh.repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 block text-sm font-medium hover:underline"
              >
                {gh.owner}/{gh.repo}
              </a>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">{t('cards.loading')}</p>
            )}
            {gh?.branch && (
              <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <GitBranch className="h-3 w-3" />
                {gh.branch}
              </div>
            )}

            {commits.length > 0 && (
              <div className="mt-3 space-y-1.5 border-t pt-3">
                <p className="text-xs font-medium text-muted-foreground">
                  {t('cards.commits')}
                </p>
                {commits.map((c) => (
                  <a
                    key={c.sha}
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-start gap-2 rounded p-1 -mx-1 hover:bg-muted/50 transition-colors"
                  >
                    <GitCommit className="h-3 w-3 mt-0.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs truncate">{c.message}</p>
                      <p className="text-xs text-muted-foreground">
                        {c.author} &middot; {timeAgo(c.date)}
                      </p>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}

        {project.vercel?.connected && (
          <div className="rounded-md border bg-card p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5 text-body-sm font-medium text-foreground">
                <IconTile icon={Triangle} tone="neutral" size="sm" />
                {/* i18n-lint-disable-next-line -- the name of a company */}
                Vercel
              </div>
              {vercelDashboardUrl && (
                <a
                  href={vercelDashboardUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted-foreground hover:text-foreground transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
            {vc?.projectName ? (
              <a
                href={vercelDashboardUrl || vc.projectUrl || '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 block text-sm font-medium hover:underline"
              >
                {vc.projectName}
              </a>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">{t('cards.loading')}</p>
            )}
            {vc?.projectUrl && (
              <a
                href={vc.projectUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 block text-xs text-muted-foreground hover:underline truncate"
              >
                {vc.projectUrl}
              </a>
            )}

            {deployments.length > 0 && (
              <div className="mt-3 space-y-1.5 border-t pt-3">
                <p className="text-xs font-medium text-muted-foreground">
                  {t('cards.deployments')}
                </p>
                {deployments.map((d) => (
                  <a
                    key={d.id}
                    href={d.url || vercelDashboardUrl || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-start gap-2 rounded p-1 -mx-1 hover:bg-muted/50 transition-colors"
                  >
                    <Circle className={`h-2.5 w-2.5 mt-1 shrink-0 fill-current ${deployStateColor(d.state)}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs truncate">
                        {d.commitMessage || t('cards.noCommitMessage')}
                      </p>
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Badge
                          variant={d.state === 'READY' ? 'default' : d.state === 'ERROR' ? 'destructive' : 'secondary'}
                          className="text-xs h-3.5 px-1"
                        >
                          {d.state}
                        </Badge>
                        {d.branch && <span>{d.branch}</span>}
                        <span>{timeAgo(d.createdAt)}</span>
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}

        {importLog && shouldShowSupabaseImportLog(importLog) && (
          <div className="min-w-0 md:col-span-3">
            <ProjectImportLogCard
              importLog={importLog}
              importLogFromBrowser={importLogFromBrowser}
              onReimport={() => setReimportOpen(true)}
              projectId={project.id}
              projectName={project.name}
            />
          </div>
        )}
      </div>

      {/* Move to Team Dialog */}
      <Dialog open={moveTeamOpen} onOpenChange={setMoveTeamOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('moveToTeam.title')}</DialogTitle>
            <DialogDescription>
              {t.rich('moveToTeam.description', { name: project.name, strong: (words) => <strong>{words}</strong> })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2 max-h-64 overflow-y-auto">
            {otherTeams.map((team) => (
              <button
                key={team.id}
                onClick={() => setSelectedTeam(team)}
                className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors hover:bg-accent ${selectedTeam?.id === team.id ? 'border-primary bg-selected font-medium' : 'border-transparent'}`}
              >
                <span className="h-8 w-8 rounded-full border bg-muted flex items-center justify-center text-foreground text-xs font-semibold shrink-0">
                  {team.name.charAt(0).toUpperCase()}
                </span>
                <span className="flex-1 text-left truncate">{team.name}</span>
                {selectedTeam?.id === team.id && (
                  <span className="text-primary text-xs">✓</span>
                )}
              </button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setMoveTeamOpen(false); setSelectedTeam(null); }}>
              {t('moveToTeam.cancel')}
            </Button>
            <Button
              onClick={handleMoveToTeam}
              disabled={!selectedTeam || movingTeam}
            >
              <ArrowRightLeft className="mr-2 h-4 w-4" />
              {movingTeam ? t('moveToTeam.moving') : t('moveToTeam.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={statusDialogOpen}
        onOpenChange={(open) => {
          if (!statusSaving) setStatusDialogOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('status.title')}</DialogTitle>
            <DialogDescription>
              {t('status.description', { status: project.status, name: project.name })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {STATUS_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const current = opt.value === project.status;
              const selected = statusChoice === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStatusChoice(opt.value)}
                  disabled={current || statusSaving}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors',
                    selected ? 'border-primary bg-selected' : 'hover:bg-accent',
                    current && 'cursor-default opacity-60',
                  )}
                >
                  <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', opt.tone)} />
                  <span>
                    <span className="block text-sm font-medium">
                      {t(`status.options.${opt.value}.label`)}
                      {current && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">{t('status.current')}</span>
                      )}
                    </span>
                    <span className="block text-xs text-muted-foreground">{t(`status.options.${opt.value}.hint`)}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusDialogOpen(false)} disabled={statusSaving}>
              {t('status.cancel')}
            </Button>
            <Button
              variant={statusChoice === 'DELETE' ? 'destructive' : 'default'}
              onClick={applyStatus}
              disabled={statusSaving || statusChoice === project.status}
            >
              {statusSaving ? t('status.applying') : statusChoice === 'DELETE' ? t('status.continueToDelete') : t('status.apply')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MoveToTrashDialog
        project={{ id: project.id, name: project.name }}
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        onMoved={() => router.push('/dashboard/projects')}
      />

      <CreateProjectDialog
        open={reimportOpen}
        onOpenChange={setReimportOpen}
        onCreated={() => router.refresh()}
        teamId={project.teamId}
        reimportSource={reimportSource}
        reimportMode={reimportMode}
        reimportTarget={
          reimportOpen && reimportSource
            ? { projectId: project.id, projectName: project.name }
            : null
        }
      />
    </div>
  );
}
