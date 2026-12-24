'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { PageHeader } from '@/components/ui/page-header';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { parseJwt, getAccessToken } from '@/lib/auth';
import {
  GITHUB_INTEGRATION_ANCHOR,
  INTEGRATIONS_ANCHOR,
  canManageIntegrations,
} from '@/lib/integration-access';
import { orgPath, useActiveTeam } from '@/lib/dashboard-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { RepoMigrationsPanel } from '@/components/repo-migrations-panel';
import {
  Github,
  ExternalLink,
  Loader2,
  CheckCircle2,
  Unplug,
  GitCommit,
  GitBranch,
  Triangle,
  Circle,
  RefreshCw,
  ArrowLeft,
  Link2,
  Settings,
  Upload,
  Rocket,
  KeyRound,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type {
  BuildfyioDeployment,
  BuildfyioIntegration,
  BuildfyioOrg,
  BuildfyioProject,
  GitHubIntegration,
  GitHubCommit,
  GitHubRepo,
  GitHubBranch,
  TeamBuildfyioStatus,
  TeamGitHubStatus,
  TeamVercelStatus,
  VercelIntegration,
  VercelDeployment,
  VercelProject as VercelProjectType,
} from '@/lib/types';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

function VercelLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 76 65" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
      <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
    </svg>
  );
}

function deployStateColor(state: string) {
  switch (state) {
    case 'READY': return 'text-success-text';
    case 'ERROR': return 'text-danger-text';
    case 'BUILDING': return 'text-warning-text';
    case 'QUEUED': return 'text-info-text';
    case 'CANCELED': return 'text-muted-foreground';
    default: return 'text-muted-foreground';
  }
}

function deployStateBadge(state: string) {
  switch (state) {
    case 'READY': return 'default';
    case 'ERROR': return 'destructive';
    default: return 'secondary';
  }
}

function buildfyioStatusColor(status: string) {
  switch (status) {
    case 'ready': return 'text-success-text';
    case 'failed': return 'text-danger-text';
    case 'building':
    case 'deploying': return 'text-warning-text';
    case 'queued': return 'text-info-text';
    case 'cancelled': return 'text-muted-foreground';
    default: return 'text-muted-foreground';
  }
}

function buildfyioStatusBadge(status: string) {
  switch (status) {
    case 'ready': return 'default';
    case 'failed': return 'destructive';
    default: return 'secondary';
  }
}

function safeHostname(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function useTimeAgo() {
  const t = useTranslations('integrations.time');
  return (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return t('justNow');
    if (mins < 60) return t('minutes', { count: mins, shown: String(mins) });
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return t('hours', { count: hrs, shown: String(hrs) });
    const days = Math.floor(hrs / 24);
    return t('days', { count: days, shown: String(days) });
  };
}

/**
 * Opens the integrations of the project's own organization, at the given section. The project may
 * belong to another organization than the one picked in the top bar, or none may be picked (#380).
 */
function useOpenTeamIntegrations(teamId: string | null) {
  const router = useRouter();
  const { teams, features, setViewTeamId } = useActiveTeam();
  return (anchor: string) => {
    const team = teams.find((t) => t.id === teamId);
    if (team) setViewTeamId(team.id);
    const page = team && features.organizations_ui ? orgPath(team, '/members') : '/dashboard/team';
    router.push(`${page}#${anchor}`);
  };
}

// ── GitHub Card ──────────────────────────────────

/** The connection could not be read: say so, or "not connected" would invite to connect it a second time. */
function statusUnread(
  service: string,
  setStatus: (status: { connected: false }) => void,
  t: Translator<'integrations.card'>,
) {
  setStatus({ connected: false });
  toast.error(t('unread', { service }));
}

function GitHubCard({
  projectId,
  teamId,
  teamGitHub,
  canManage,
}: {
  projectId: string;
  teamId: string;
  teamGitHub: TeamGitHubStatus | null;
  canManage: boolean;
}) {
  const t = useTranslations('integrations.github');
  const tCard = useTranslations('integrations.card');
  const tErrors = useTranslations('errors');
  const timeAgo = useTimeAgo();
  const openTeamIntegrations = useOpenTeamIntegrations(teamId);
  const [status, setStatus] = useState<GitHubIntegration | null>(null);
  const [commits, setCommits] = useState<GitHubCommit[]>([]);
  const [branches, setBranches] = useState<GitHubBranch[]>([]);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [changing, setChanging] = useState(false);

  const [repos, setRepos] = useState<GitHubRepo[]>([]);
  const [selectedRepo, setSelectedRepo] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('');
  const [repoBranches, setRepoBranches] = useState<GitHubBranch[]>([]);
  const [fetchingRepos, setFetchingRepos] = useState(false);
  const [fetchingBranches, setFetchingBranches] = useState(false);

  const useTeamToken = !!(teamGitHub?.connected) && !teamGitHub?.expired;
  const tokenExpired = !!(teamGitHub?.connected && teamGitHub.expired);
  const [repoError, setRepoError] = useState<unknown>(null);

  useEffect(() => {
    loadStatus();
  }, [projectId]);

  useEffect(() => {
    if (!changing && status?.connected) return;
    if (!useTeamToken) return;
    if (repos.length > 0) return;
    loadTeamRepos({ silent: true });
  }, [changing, useTeamToken]);

  useEffect(() => {
    if (!selectedRepo) {
      setRepoBranches([]);
      setSelectedBranch('');
      return;
    }
    if (!useTeamToken) return;
    const repo = repos.find((r) => r.full_name === selectedRepo);
    if (!repo) return;

    let cancelled = false;
    setFetchingBranches(true);
    api.teamIntegrations
      .listGitHubBranches(teamId, repo.owner, repo.name)
      .then((b) => {
        if (cancelled) return;
        setRepoBranches(b);
        setSelectedBranch(repo.default_branch || 'main');
      })
      .catch(() => {
        if (cancelled) return;
        setRepoBranches([]);
        setSelectedBranch(repo.default_branch || 'main');
      })
      .finally(() => {
        if (!cancelled) setFetchingBranches(false);
      });
    return () => { cancelled = true; };
  }, [selectedRepo]);

  useLiveArea({ project: projectId }, ['integrations'], () => loadStatus(true));

  async function loadStatus(silent = false) {
    if (!silent) setLoading(true);
    try {
      const s = await api.integrations.getGitHub(projectId);
      setStatus(s);
      if (s.connected) {
        // GitHub may refuse a list (a rate limit, for example) while the connection itself is fine.
        const [c, b] = await Promise.allSettled([
          api.integrations.getGitHubCommits(projectId),
          api.integrations.getGitHubBranches(projectId),
        ]);
        if (c.status === 'fulfilled') setCommits(c.value);
        if (b.status === 'fulfilled') setBranches(b.value);
      }
    } catch {
      if (!silent) statusUnread('GitHub', setStatus, tCard);
    } finally {
      setLoading(false);
    }
  }

  async function loadTeamRepos(opts?: { silent?: boolean }) {
    if (!teamGitHub?.connected) return;
    setFetchingRepos(true);
    setRepoError(null);
    try {
      const r = await api.teamIntegrations.listGitHubRepos(teamId);
      setRepos(r);
    } catch (err: any) {
      // Auto-load (page mount) must not spam a toast; the message stays
      // visible in the card instead. A toast only on an explicit user action.
      setRepoError(err ?? {});
      if (!opts?.silent) {
        toast.error(errorText(err, tErrors, { fallback: t('loadReposFailed') }));
      }
    } finally {
      setFetchingRepos(false);
    }
  }

  async function handleConnect() {
    if (!selectedRepo) return;
    const repo = repos.find((r) => r.full_name === selectedRepo);
    if (!repo) return;
    setConnecting(true);
    try {
      await api.integrations.connectGitHub(projectId, {
        token: '',
        owner: repo.owner,
        repo: repo.name,
        branch: selectedBranch || repo.default_branch,
        useTeamToken: true,
        teamId,
      });
      toast.success(tCard('connectedTo', { name: repo.full_name }));
      setRepos([]);
      setSelectedRepo('');
      setChanging(false);
      await loadStatus();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setConnecting(false);
    }
  }

  function handleStartChange() {
    setChanging(true);
    setRepos([]);
    setSelectedRepo('');
    setSelectedBranch('');
    setRepoBranches([]);
    if (useTeamToken) loadTeamRepos();
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      await api.integrations.disconnectGitHub(projectId);
      setStatus({ connected: false });
      setCommits([]);
      setBranches([]);
      toast.success(tCard('disconnected', { service: 'GitHub' }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setDisconnecting(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-md border bg-card p-6">
        <div className="flex items-center gap-3">
          <Github className="h-5 w-5" />
          <span className="font-semibold">GitHub</span>
        </div>
        <div className="mt-4 flex justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-md border bg-card" data-tour="project-integrations-github">
      <div className="flex items-center justify-between p-6 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-subtle">
            <Github className="h-5 w-5 text-foreground" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-semibold">GitHub</h2>
              {useTeamToken && (
                <Badge variant="outline" className="text-xs h-4 border-success text-success-text">
                  <Link2 className="h-2.5 w-2.5 mr-1" />
                  {tCard('team')}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {status?.connected ? `${status.owner}/${status.repo}` : tCard('notConnected')}
            </p>
          </div>
        </div>
        {status?.connected && !changing && (
          <div className="flex items-center gap-2">
            <a
              href={status.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              <ExternalLink className="h-3 w-3" />
              {tCard('view')}
            </a>
            {useTeamToken && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleStartChange}
                className="h-8"
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1" />
                {tCard('change')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="text-danger-text hover:text-danger-text hover:bg-danger-subtle h-8"
            >
              <Unplug className="h-3.5 w-3.5 mr-1" />
              {disconnecting ? tCard('disconnecting') : tCard('disconnect')}
            </Button>
          </div>
        )}
        {changing && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setChanging(false)}
            className="h-8"
          >
            <ArrowLeft className="h-3.5 w-3.5 mr-1" />
            {tCard('cancel')}
          </Button>
        )}
      </div>

      <Separator />

      {status?.connected && !changing ? (
        <div className="p-6 pt-4 space-y-4">
          <div className="flex items-center gap-4 text-sm">
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <GitBranch className="h-3.5 w-3.5" />
              <span>{status.branch}</span>
            </div>
            {branches.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {t('branches', { count: branches.length, shown: String(branches.length) })}
              </span>
            )}
          </div>

          {commits.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                {t('recentCommits')}
              </p>
              <div className="space-y-1">
                {commits.slice(0, 5).map((c) => (
                  <a
                    key={c.sha}
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-start gap-3 rounded-lg p-2 -mx-2 hover:bg-muted/50 transition-colors"
                  >
                    {c.authorAvatar ? (
                      <img
                        src={c.authorAvatar}
                        alt={c.author}
                        className="h-6 w-6 rounded-full mt-0.5 shrink-0"
                      />
                    ) : (
                      <div className="h-6 w-6 rounded-full bg-muted flex items-center justify-center mt-0.5 shrink-0">
                        <GitCommit className="h-3 w-3 text-muted-foreground" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm truncate">{c.message}</p>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                        <span>{c.author}</span>
                        <span>&middot;</span>
                        <span>{timeAgo(c.date)}</span>
                        <span className="font-mono text-xs">{c.sha.slice(0, 7)}</span>
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )}

          <Separator />
          <RepoMigrationsPanel projectId={projectId} />
        </div>
      ) : (
        <div className="p-6 pt-4 space-y-4">
          {useTeamToken ? (
            <>
              <div className="rounded-lg border border-success-border bg-success-subtle/50 px-3 py-2 flex items-center gap-2 text-xs text-success-text">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{t.rich('usingTeam', { strong: (chunks) => <strong>{chunks}</strong>, login: teamGitHub?.login ?? '' })}</span>
              </div>

              {repoError !== null && (
                <p className="text-xs text-danger-text">{errorText(repoError, tErrors, { fallback: t('loadReposFailed') })}</p>
              )}

              {fetchingRepos && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('loadingRepos')}
                </div>
              )}

              {repos.length > 0 && (
                <>
                  <div className="space-y-2">
                    <Label>{t('repositoryLabel')}</Label>
                    <Combobox
                      options={repos.map((r): ComboboxOption => ({
                        value: r.full_name,
                        label: r.full_name,
                        description: r.private ? t('private') : t('public'),
                      }))}
                      value={selectedRepo}
                      onValueChange={setSelectedRepo}
                      placeholder={t('repositoryPlaceholder')}
                      searchPlaceholder={t('repositorySearch')}
                      emptyText={t('repositoryEmpty')}
                    />
                  </div>

                  {selectedRepo && (
                    <>
                      <div className="space-y-2">
                        <Label>{t('branchLabel')}</Label>
                        {fetchingBranches ? (
                          <div className="flex h-10 items-center gap-2 rounded-md border border-input px-3 text-sm text-muted-foreground">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {t('loadingBranches')}
                          </div>
                        ) : repoBranches.length > 0 ? (
                          <Combobox
                            options={repoBranches.map((b): ComboboxOption => ({
                              value: b.name,
                              label: b.name,
                              description: b.protected ? t('protected') : undefined,
                            }))}
                            value={selectedBranch}
                            onValueChange={setSelectedBranch}
                            placeholder={t('branchPlaceholder')}
                            searchPlaceholder={t('branchSearch')}
                            emptyText={t('branchEmpty')}
                          />
                        ) : (
                          <Input
                            value={selectedBranch}
                            onChange={(e) => setSelectedBranch(e.target.value)}
                            placeholder="main" // i18n-lint-disable-line -- a branch name
                          />
                        )}
                      </div>

                      <Button
                        onClick={handleConnect}
                        disabled={!selectedRepo || connecting || fetchingBranches}
                        className="w-full"
                      >
                        {connecting ? (
                          <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{changing ? tCard('switching') : tCard('connecting')}</>
                        ) : (
                          <><Github className="h-4 w-4 mr-2" />{changing ? t('switchRepository') : t('connectRepository')}</>
                        )}
                      </Button>
                    </>
                  )}
                </>
              )}

              {changing && (
                <p className="text-xs text-muted-foreground text-center">
                  {t.rich('currentRepository', {
                    strong: (chunks) => <span className="font-medium">{chunks}</span>,
                    name: `${status?.owner}/${status?.repo}`,
                  })}
                </p>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <div className="rounded-full bg-muted p-3">
                <Github className="h-6 w-6 text-muted-foreground" />
              </div>
              <div>
                <p className="text-sm font-medium">
                  {tokenExpired ? t('expiredTitle') : t('notConnectedTitle')}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {tokenExpired
                    ? t('expiredText')
                    : t('notConnectedText')}
                </p>
              </div>
              {canManage ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-8 max-w-full whitespace-normal"
                  onClick={() => openTeamIntegrations(GITHUB_INTEGRATION_ANCHOR)}
                >
                  <Settings className="h-3.5 w-3.5 mr-1.5" />
                  {tokenExpired ? t('reconnect') : t('connectInSettings')}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground max-w-xs">{tokenExpired ? t('askReconnect') : t('askConnect')}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Vercel Card ──────────────────────────────────

function VercelCard({
  projectId,
  teamId,
  teamVercel,
}: {
  projectId: string;
  teamId: string;
  teamVercel: TeamVercelStatus | null;
}) {
  const t = useTranslations('integrations.vercel');
  const serverTexts = useServerTexts();
  const tCard = useTranslations('integrations.card');
  const tEnv = useTranslations('integrations.env');
  const tErrors = useTranslations('errors');
  const timeAgo = useTimeAgo();
  const openTeamIntegrations = useOpenTeamIntegrations(teamId);
  const [status, setStatus] = useState<VercelIntegration | null>(null);
  const [deployments, setDeployments] = useState<VercelDeployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [changing, setChanging] = useState(false);

  const [projects, setProjects] = useState<VercelProjectType[]>([]);
  const [selectedProject, setSelectedProject] = useState('');
  const [fetchingProjects, setFetchingProjects] = useState(false);

  const [showEnvModal, setShowEnvModal] = useState(false);
  const [syncingEnv, setSyncingEnv] = useState(false);

  const useTeamToken = !!(teamVercel?.connected);

  useEffect(() => {
    loadStatus();
  }, [projectId]);

  useEffect(() => {
    if (!changing && status?.connected) return;
    if (!useTeamToken) return;
    if (projects.length > 0) return;
    loadTeamProjects({ silent: true });
  }, [changing, useTeamToken]);

  useLiveArea({ project: projectId }, ['integrations'], () => loadStatus(true));

  async function loadStatus(silent = false) {
    if (!silent) setLoading(true);
    try {
      const s = await api.integrations.getVercel(projectId);
      setStatus(s);
      if (s.connected) {
        const d = await api.integrations.getVercelDeployments(projectId).catch(() => null);
        if (d) setDeployments(d);
      }
    } catch {
      if (!silent) statusUnread('Vercel', setStatus, tCard);
    } finally {
      setLoading(false);
    }
  }

  async function loadTeamProjects(opts?: { silent?: boolean }) {
    if (!teamVercel?.connected) return;
    setFetchingProjects(true);
    try {
      const p = await api.teamIntegrations.listVercelProjects(teamId);
      setProjects(p);
    } catch (err: any) {
      // Auto-load (page mount) must not spam a toast — e.g. an expired team
      // Vercel token. Surface it only on an explicit user action.
      if (opts?.silent) {
        console.warn('Vercel projects load failed:', err?.message);
      } else {
        toast.error(errorText(err, tErrors, { fallback: t('loadProjectsFailed') }));
      }
    } finally {
      setFetchingProjects(false);
    }
  }

  async function handleConnect() {
    if (!selectedProject) return;
    setConnecting(true);
    try {
      await api.integrations.connectVercel(projectId, {
        token: '',
        projectId: selectedProject,
        useTeamToken: true,
        sourceTeamId: teamId,
      });
      const proj = projects.find((p) => p.id === selectedProject);
      toast.success(tCard('connectedTo', { name: proj?.name || selectedProject }));
      setProjects([]);
      setSelectedProject('');
      setChanging(false);
      await loadStatus();
      setShowEnvModal(true);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setConnecting(false);
    }
  }

  async function handleSyncEnv() {
    setSyncingEnv(true);
    try {
      const result = await api.integrations.syncVercelEnv(projectId);
      toast.success(
        tEnv('synced', { created: String(result.created), updated: String(result.updated) }),
      );
      if (result.notice) toast.info(serverTexts.text(result.notice, result.noticeCode));
      setShowEnvModal(false);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tEnv('syncFailed') }));
    } finally {
      setSyncingEnv(false);
    }
  }

  function handleStartChange() {
    setChanging(true);
    setProjects([]);
    setSelectedProject('');
    if (useTeamToken) loadTeamProjects();
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      await api.integrations.disconnectVercel(projectId);
      setStatus({ connected: false });
      setDeployments([]);
      toast.success(tCard('disconnected', { service: 'Vercel' }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setDisconnecting(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-md border bg-card p-6">
        <div className="flex items-center gap-3">
          <Triangle className="h-5 w-5" />
          <span className="font-semibold">Vercel{/* i18n-lint-disable-line -- a product name */}</span>
        </div>
        <div className="mt-4 flex justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-md border bg-card" data-tour="project-integrations-vercel">
      <div className="flex items-center justify-between p-6 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-black">
            <VercelLogo className="h-4 w-4 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-semibold">Vercel{/* i18n-lint-disable-line -- a product name */}</h2>
              {useTeamToken && (
                <Badge variant="outline" className="text-xs h-4 border-success text-success-text">
                  <Link2 className="h-2.5 w-2.5 mr-1" />
                  {tCard('team')}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {status?.connected ? (status.projectName || status.projectId) : tCard('notConnected')}
            </p>
          </div>
        </div>
        {status?.connected && !changing && (
          <div className="flex items-center gap-2">
            {status.projectUrl && (
              <a
                href={status.projectUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                <ExternalLink className="h-3 w-3" />
                {tCard('view')}
              </a>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowEnvModal(true)}
              className="h-8"
            >
              <Upload className="h-3.5 w-3.5 mr-1" />
              {tCard('syncEnv')}
            </Button>
            {useTeamToken && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleStartChange}
                className="h-8"
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1" />
                {tCard('change')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="text-danger-text hover:text-danger-text hover:bg-danger-subtle h-8"
            >
              <Unplug className="h-3.5 w-3.5 mr-1" />
              {disconnecting ? tCard('disconnecting') : tCard('disconnect')}
            </Button>
          </div>
        )}
        {changing && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setChanging(false)}
            className="h-8"
          >
            <ArrowLeft className="h-3.5 w-3.5 mr-1" />
            {tCard('cancel')}
          </Button>
        )}
      </div>

      <Separator />

      {status?.connected && !changing ? (
        <div className="p-6 pt-4 space-y-4">
          {deployments.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                {tCard('recentDeployments')}
              </p>
              <div className="space-y-1">
                {deployments.slice(0, 5).map((d) => (
                  <a
                    key={d.id}
                    href={d.url || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`flex items-start gap-3 rounded-lg p-2 -mx-2 transition-colors ${d.url ? 'hover:bg-muted/50 cursor-pointer' : 'cursor-default'}`}
                  >
                    <Circle className={`h-3 w-3 mt-1.5 shrink-0 fill-current ${deployStateColor(d.state)}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="text-sm truncate">
                          {d.commitMessage || tCard('noCommitMessage')}
                        </p>
                        <Badge variant={deployStateBadge(d.state) as any} className="text-xs h-4 shrink-0">
                          {d.state}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                        {d.branch && <span>{d.branch}</span>}
                        {d.branch && <span>&middot;</span>}
                        <span>{timeAgo(d.createdAt)}</span>
                        {d.url && (
                          <>
                            <span>&middot;</span>
                            <span className="hover:underline">
                              {new URL(d.url).hostname}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-4">{tCard('noDeployments')}</p>
          )}
        </div>
      ) : (
        <div className="p-6 pt-4 space-y-4">
          {useTeamToken ? (
            <>
              <div className="rounded-lg border border-success-border bg-success-subtle/50 px-3 py-2 flex items-center gap-2 text-xs text-success-text">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {t.rich('usingTeam', { strong: (chunks) => <strong>{chunks}</strong>, user: teamVercel?.user ?? '' })}
              </div>

              {fetchingProjects && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {tCard('loadingProjects')}
                </div>
              )}

              {projects.length > 0 && (
                <>
                  <div className="space-y-2">
                    <Label>{tCard('projectLabel')}</Label>
                    <Combobox
                      options={projects.map((p): ComboboxOption => ({
                        value: p.id,
                        label: p.name,
                        description: p.framework || undefined,
                      }))}
                      value={selectedProject}
                      onValueChange={setSelectedProject}
                      placeholder={tCard('projectPlaceholder')}
                      searchPlaceholder={tCard('projectSearch')}
                      emptyText={tCard('projectEmpty')}
                    />
                  </div>

                  <Button
                    onClick={handleConnect}
                    disabled={!selectedProject || connecting}
                    className="w-full"
                  >
                    {connecting ? (
                      <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{changing ? tCard('switching') : tCard('connecting')}</>
                    ) : (
                      <><VercelLogo className="h-3.5 w-3.5 mr-2" />{changing ? tCard('switchProject') : tCard('connectProject')}</>
                    )}
                  </Button>
                </>
              )}

              {changing && (
                <p className="text-xs text-muted-foreground text-center">
                  {tCard.rich('currentProject', {
                    strong: (chunks) => <span className="font-medium">{chunks}</span>,
                    name: status?.projectName || status?.projectId || '',
                  })}
                </p>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <div className="rounded-full bg-muted p-3">
                <VercelLogo className="h-6 w-6 text-muted-foreground" />
              </div>
              <div>
                <p className="text-sm font-medium">{t('notConnectedTitle')}</p>
                <p className="text-xs text-muted-foreground mt-1">
                  {t('notConnectedText')}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-auto min-h-8 max-w-full whitespace-normal"
                onClick={() => openTeamIntegrations(INTEGRATIONS_ANCHOR)}
              >
                <Settings className="h-3.5 w-3.5 mr-1.5" />
                {t('connectInSettings')}
              </Button>
            </div>
          )}
        </div>
      )}

      <Dialog open={showEnvModal} onOpenChange={setShowEnvModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tEnv('title')}</DialogTitle>
            <DialogDescription>
              {tEnv('vercel')}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border bg-muted/30 px-4 py-3 text-sm font-mono space-y-1">
            <p>NEXT_PUBLIC_BASEFYIO_URL</p>
            <p>NEXT_PUBLIC_BASEFYIO_ANON_KEY</p>
            <p className="text-warning-text">BASEFYIO_SERVICE_ROLE_KEY</p>
            <p>DATABASE_URL</p>
            <p>DIRECT_URL</p>
            <p>PROJECT_ID</p>
          </div>
          <p className="text-xs text-muted-foreground">
            {tEnv('vercelStorage')}
          </p>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="ghost"
              onClick={() => setShowEnvModal(false)}
              disabled={syncingEnv}
            >
              {tEnv('skip')}
            </Button>
            <Button onClick={handleSyncEnv} disabled={syncingEnv}>
              {syncingEnv ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{tEnv('syncing')}</>
              ) : (
                <><Upload className="h-4 w-4 mr-2" />{tEnv('sync')}</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Buildfyio Card ───────────────────────────────
// A project's own API token, or its team's Buildfyio connection when it has none (the
// project token wins). A typed token is sent once, stored encrypted on the server and
// never read back; the team token never reaches the browser.

function BuildfyioCard({
  projectId,
  teamBuildfyio,
}: {
  projectId: string;
  teamBuildfyio: TeamBuildfyioStatus | null;
}) {
  const t = useTranslations('integrations.buildfyio');
  const serverTexts = useServerTexts();
  const tCard = useTranslations('integrations.card');
  const tEnv = useTranslations('integrations.env');
  const tErrors = useTranslations('errors');
  const timeAgo = useTimeAgo();
  const [status, setStatus] = useState<BuildfyioIntegration | null>(null);
  const [deployments, setDeployments] = useState<BuildfyioDeployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [changing, setChanging] = useState(false);

  const [token, setToken] = useState('');
  const [orgs, setOrgs] = useState<BuildfyioOrg[]>([]);
  const [selectedOrg, setSelectedOrg] = useState('');
  const [projects, setProjects] = useState<BuildfyioProject[]>([]);
  const [selectedProject, setSelectedProject] = useState('');
  const [fetchingProjects, setFetchingProjects] = useState(false);
  const [listError, setListError] = useState<{ error: unknown } | 'noWorkspace' | null>(null);

  const [showEnvModal, setShowEnvModal] = useState(false);
  const [syncingEnv, setSyncingEnv] = useState(false);

  // With a team connection the picker uses it unless the user chooses a project token.
  const [useOwnToken, setUseOwnToken] = useState(false);
  const teamMode = !!teamBuildfyio?.connected && !useOwnToken;

  useEffect(() => {
    loadStatus();
  }, [projectId]);

  useEffect(() => {
    if (!loading && !status?.connected && !changing && teamMode) loadProjects();
  }, [loading, status?.connected, changing, teamMode]);

  useLiveArea({ project: projectId }, ['integrations'], () => loadStatus(true));

  async function loadStatus(silent = false) {
    if (!silent) setLoading(true);
    try {
      const s = await api.integrations.getBuildfyio(projectId);
      setStatus(s);
      if (s.connected) {
        const d = await api.integrations.getBuildfyioDeployments(projectId).catch(() => null);
        if (d) setDeployments(d);
      }
    } catch {
      if (!silent) statusUnread('Buildfyio', setStatus, tCard);
    } finally {
      setLoading(false);
    }
  }

  function resetPicker() {
    setOrgs([]);
    setSelectedOrg('');
    setProjects([]);
    setSelectedProject('');
    setListError(null);
  }

  /** Without a typed token the server uses the project's stored token, then the team's. */
  async function loadProjects(orgId?: string) {
    setFetchingProjects(true);
    setListError(null);
    try {
      const res = await api.integrations.listBuildfyioProjects(projectId, {
        token: teamMode ? undefined : token.trim() || undefined,
        orgId,
      });
      setOrgs(res.orgs);
      setSelectedOrg(res.orgId || '');
      setProjects(res.projects);
      setSelectedProject('');
      if (res.orgs.length === 0) setListError('noWorkspace');
    } catch (err: any) {
      setProjects([]);
      setListError({ error: err });
    } finally {
      setFetchingProjects(false);
    }
  }

  async function handleConnect() {
    if (!selectedOrg || !selectedProject) return;
    setConnecting(true);
    try {
      await api.integrations.connectBuildfyio(projectId, {
        token: teamMode ? undefined : token.trim() || undefined,
        orgId: selectedOrg,
        projectId: selectedProject,
      });
      const proj = projects.find((p) => p.id === selectedProject);
      toast.success(tCard('connectedTo', { name: proj?.name || selectedProject }));
      setToken('');
      resetPicker();
      setChanging(false);
      await loadStatus();
      setShowEnvModal(true);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setConnecting(false);
    }
  }

  async function handleSyncEnv() {
    setSyncingEnv(true);
    try {
      const result = await api.integrations.syncBuildfyioEnv(projectId);
      toast.success(
        tEnv('synced', { created: String(result.created), updated: String(result.updated) }),
      );
      if (result.notice) toast.info(serverTexts.text(result.notice, result.noticeCode));
      setShowEnvModal(false);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tEnv('syncFailed') }));
    } finally {
      setSyncingEnv(false);
    }
  }

  function handleStartChange() {
    setChanging(true);
    setToken('');
    resetPicker();
    loadProjects(status?.orgId);
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      await api.integrations.disconnectBuildfyio(projectId);
      setStatus({ connected: false });
      setDeployments([]);
      toast.success(tCard('disconnected', { service: 'Buildfyio' }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setDisconnecting(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-md border bg-card p-6">
        <div className="flex items-center gap-3">
          <Rocket className="h-5 w-5" />
          <span className="font-semibold">Buildfyio{/* i18n-lint-disable-line -- a product name */}</span>
        </div>
        <div className="mt-4 flex justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-md border bg-card" data-tour="project-integrations-buildfyio">
      <div className="flex items-center justify-between p-6 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary">
            <Rocket className="h-5 w-5 text-white" />
          </div>
          <div>
            <h2 className="font-semibold">Buildfyio{/* i18n-lint-disable-line -- a product name */}</h2>
            <p className="text-xs text-muted-foreground">
              {status?.connected ? (status.projectName || status.projectId) : tCard('notConnected')}
            </p>
          </div>
        </div>
        {status?.connected && !changing && (
          <div className="flex items-center gap-2">
            {status.dashboardUrl && (
              <a
                href={status.dashboardUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                <ExternalLink className="h-3 w-3" />
                {tCard('view')}
              </a>
            )}
            <Button variant="ghost" size="sm" onClick={() => setShowEnvModal(true)} className="h-8">
              <Upload className="h-3.5 w-3.5 mr-1" />
              {tCard('syncEnv')}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleStartChange} className="h-8">
              <RefreshCw className="h-3.5 w-3.5 mr-1" />
              {tCard('change')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="text-danger-text hover:text-danger-text hover:bg-danger-subtle h-8"
            >
              <Unplug className="h-3.5 w-3.5 mr-1" />
              {disconnecting ? tCard('disconnecting') : tCard('disconnect')}
            </Button>
          </div>
        )}
        {changing && (
          <Button variant="ghost" size="sm" onClick={() => setChanging(false)} className="h-8">
            <ArrowLeft className="h-3.5 w-3.5 mr-1" />
            {tCard('cancel')}
          </Button>
        )}
      </div>

      <Separator />

      {status?.connected && !changing ? (
        <div className="p-6 pt-4 space-y-4">
          {status.tokenSource === 'team' && (
            <div className="rounded-lg border border-success-border bg-success-subtle/50 px-3 py-2 flex items-center gap-2 text-xs text-success-text">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>
                {teamBuildfyio?.user
                  ? t.rich('usingTeamAs', { strong: (chunks) => <strong>{chunks}</strong>, user: teamBuildfyio.user })
                  : t('usingTeam')}
              </span>
            </div>
          )}
          {status.gitRepoFullName && (
            <div className="flex items-center gap-4 text-sm text-muted-foreground">
              <div className="flex items-center gap-1.5">
                <Github className="h-3.5 w-3.5" />
                <span>{status.gitRepoFullName}</span>
              </div>
              {status.productionBranch && (
                <div className="flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>{status.productionBranch}</span>
                </div>
              )}
            </div>
          )}
          {deployments.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                {tCard('recentDeployments')}
              </p>
              <div className="space-y-1">
                {deployments.slice(0, 5).map((d) => (
                  <a
                    key={d.id}
                    href={d.url || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`flex items-start gap-3 rounded-lg p-2 -mx-2 transition-colors ${d.url ? 'hover:bg-muted/50 cursor-pointer' : 'cursor-default'}`}
                  >
                    <Circle className={`h-3 w-3 mt-1.5 shrink-0 fill-current ${buildfyioStatusColor(d.status)}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="text-sm truncate">{d.commitMessage || tCard('noCommitMessage')}</p>
                        <Badge variant={buildfyioStatusBadge(d.status) as any} className="text-xs h-4 shrink-0">
                          {d.status}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                        {d.env && <span>{d.env}</span>}
                        {d.branch && <><span>&middot;</span><span>{d.branch}</span></>}
                        <span>&middot;</span>
                        <span>{timeAgo(d.createdAt)}</span>
                        {d.url && (
                          <>
                            <span>&middot;</span>
                            <span className="hover:underline">{safeHostname(d.url)}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-4">{tCard('noDeployments')}</p>
          )}
        </div>
      ) : (
        <div className="p-6 pt-4 space-y-4">
          {!changing && teamMode && (
            <div className="space-y-2">
              <div className="rounded-lg border border-success-border bg-success-subtle/50 px-3 py-2 flex items-center gap-2 text-xs text-success-text">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {teamBuildfyio?.user
                    ? t.rich('usingTeamAs', { strong: (chunks) => <strong>{chunks}</strong>, user: teamBuildfyio.user })
                    : t('usingTeam')}
                </span>
              </div>
              {fetchingProjects && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {tCard('loadingProjects')}
                </div>
              )}
              <button
                type="button"
                className="text-xs text-muted-foreground underline-offset-2 hover:underline hover:text-foreground"
                onClick={() => {
                  setUseOwnToken(true);
                  resetPicker();
                }}
              >
                {t('useOwnToken')}
              </button>
            </div>
          )}

          {!changing && !teamMode && (
            <div className="space-y-2">
              <Label htmlFor="buildfyio-token">{t('tokenLabel')}</Label>
              <div className="flex gap-2">
                <Input
                  id="buildfyio-token"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    resetPicker();
                  }}
                  placeholder="bfy_..." // i18n-lint-disable-line -- the shape of a token
                />
                <Button
                  variant="outline"
                  onClick={() => loadProjects()}
                  disabled={!token.trim() || fetchingProjects}
                  className="shrink-0"
                >
                  {fetchingProjects ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4 mr-1.5" />}
                  {fetchingProjects ? '' : t('loadProjects')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {t.rich('tokenHelp', {
                  code: (chunks) => <code>{chunks}</code>,
                  read: 'read',
                  write: 'env:write',
                })}
              </p>
              {teamBuildfyio?.connected && (
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline-offset-2 hover:underline hover:text-foreground"
                  onClick={() => {
                    setUseOwnToken(false);
                    setToken('');
                    resetPicker();
                  }}
                >
                  {t('useTeam')}
                </button>
              )}
            </div>
          )}

          {listError && (
            <p className="text-xs text-danger-text">
              {listError === 'noWorkspace'
                ? t('noWorkspace')
                : errorText(listError.error, tErrors, { fallback: t('loadProjectsFailed') })}
            </p>
          )}

          {changing && fetchingProjects && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {tCard('loadingProjects')}
            </div>
          )}

          {orgs.length > 1 && (
            <div className="space-y-2">
              <Label>{t('workspaceLabel')}</Label>
              <Combobox
                options={orgs.map((o): ComboboxOption => ({ value: o.id, label: o.name, description: o.slug }))}
                value={selectedOrg}
                onValueChange={(v) => {
                  if (v && v !== selectedOrg) loadProjects(v);
                }}
                placeholder={t('workspacePlaceholder')}
                searchPlaceholder={t('workspaceSearch')}
                emptyText={t('workspaceEmpty')}
              />
            </div>
          )}

          {orgs.length > 0 && !fetchingProjects && (
            projects.length > 0 ? (
              <>
                <div className="space-y-2">
                  <Label>{tCard('projectLabel')}</Label>
                  <Combobox
                    options={projects.map((p): ComboboxOption => ({
                      value: p.id,
                      label: p.name,
                      description: p.framework || p.gitRepoFullName || undefined,
                    }))}
                    value={selectedProject}
                    onValueChange={setSelectedProject}
                    placeholder={tCard('projectPlaceholder')}
                    searchPlaceholder={tCard('projectSearch')}
                    emptyText={tCard('projectEmpty')}
                  />
                </div>
                <Button
                  onClick={handleConnect}
                  disabled={!selectedProject || connecting}
                  className="w-full"
                >
                  {connecting ? (
                    <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{changing ? tCard('switching') : tCard('connecting')}</>
                  ) : (
                    <><Rocket className="h-4 w-4 mr-2" />{changing ? tCard('switchProject') : tCard('connectProject')}</>
                  )}
                </Button>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">{t('noProjects')}</p>
            )
          )}

          {changing && (
            <p className="text-xs text-muted-foreground text-center">
              {tCard.rich('currentProject', {
                strong: (chunks) => <span className="font-medium">{chunks}</span>,
                name: status?.projectName || status?.projectId || '',
              })}
            </p>
          )}

          {!changing && orgs.length === 0 && !listError && (
            <p className="text-xs text-muted-foreground">
              {t('hint')}
            </p>
          )}
        </div>
      )}

      <Dialog open={showEnvModal} onOpenChange={setShowEnvModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tEnv('title')}</DialogTitle>
            <DialogDescription>
              {tEnv('buildfyio')}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border bg-muted/30 px-4 py-3 text-sm font-mono space-y-1">
            <p>NEXT_PUBLIC_BASEFYIO_URL</p>
            <p>NEXT_PUBLIC_BASEFYIO_ANON_KEY</p>
            <p className="text-warning-text">BASEFYIO_SERVICE_ROLE_KEY</p>
            <p>DATABASE_URL</p>
            <p>DIRECT_URL</p>
            <p>PROJECT_ID</p>
          </div>
          <p className="text-xs text-muted-foreground">
            {tEnv('buildfyioStorage')}
          </p>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="ghost" onClick={() => setShowEnvModal(false)} disabled={syncingEnv}>
              {tEnv('skip')}
            </Button>
            <Button onClick={handleSyncEnv} disabled={syncingEnv}>
              {syncingEnv ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{tEnv('syncing')}</>
              ) : (
                <><Upload className="h-4 w-4 mr-2" />{tEnv('sync')}</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Main Page ──────────────────────────────────────────────────

export default function IntegrationsPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('integrations.page');
  const { activeTeamId } = useActiveTeam();
  // The team connection belongs to the project's own team, which can differ
  // from the team currently selected in the dashboard switcher.
  const [projectTeamId, setProjectTeamId] = useState<string | null>(null);
  const [teamGitHub, setTeamGitHub] = useState<TeamGitHubStatus | null>(null);
  const [teamVercel, setTeamVercel] = useState<TeamVercelStatus | null>(null);
  const [teamBuildfyio, setTeamBuildfyio] = useState<TeamBuildfyioStatus | null>(null);
  const [loadingTeam, setLoadingTeam] = useState(true);
  // Defaults to true so a failed lookup never hides the button from a manager.
  const [canManageTeamIntegrations, setCanManageTeamIntegrations] = useState(true);

  useEffect(() => {
    let cancelled = false;
    api.projects
      .get(id)
      .then((p) => {
        if (!cancelled) setProjectTeamId(p.teamId || activeTeamId || null);
      })
      .catch(() => {
        if (!cancelled) setProjectTeamId(activeTeamId || null);
      });
    return () => {
      cancelled = true;
    };
  }, [id, activeTeamId]);

  const effectiveTeamId = projectTeamId;
  const openTeamIntegrations = useOpenTeamIntegrations(effectiveTeamId);

  useEffect(() => {
    if (!effectiveTeamId) return;
    setLoadingTeam(true);
    Promise.all([
      api.teamIntegrations.getGitHubStatus(effectiveTeamId),
      api.teamIntegrations.getVercelStatus(effectiveTeamId),
      api.teamIntegrations
        .getBuildfyioStatus(effectiveTeamId)
        .catch((): TeamBuildfyioStatus => ({ connected: false })),
    ])
      .then(([gh, vc, bf]) => {
        setTeamGitHub(gh);
        setTeamVercel(vc);
        setTeamBuildfyio(bf);
      })
      .catch(() => {
        setTeamGitHub({ connected: false, oauthConfigured: false });
        setTeamVercel({ connected: false, oauthConfigured: false });
        setTeamBuildfyio({ connected: false });
      })
      .finally(() => setLoadingTeam(false));
  }, [effectiveTeamId]);

  useEffect(() => {
    if (!effectiveTeamId) return;
    let cancelled = false;
    const userId = parseJwt(getAccessToken() ?? '')?.sub ?? '';
    Promise.all([api.teams.listMembers(effectiveTeamId), api.teams.getRolePermissions(effectiveTeamId)])
      .then(([members, perms]) => {
        const role = members.find((m) => m.id === userId)?.role;
        if (!cancelled && role) setCanManageTeamIntegrations(canManageIntegrations(role, perms));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveTeamId]);

  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />

      {/* Team integration status banner */}
      {!loadingTeam && activeTeamId && (
        <div className="rounded-lg border bg-muted/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3" data-tour="project-integrations-status">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-sm font-medium text-muted-foreground">{t('teamConnections')}</span>
            <div className="flex flex-wrap items-center gap-2">
              <div className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-xs border ${teamGitHub?.connected && teamGitHub.expired ? 'border-warning text-warning-text' : teamGitHub?.connected ? 'border-success text-success-text bg-success-subtle' : 'border-muted-foreground/30 text-muted-foreground'}`}>
                <Github className="h-3 w-3" />
                {teamGitHub?.connected ? (teamGitHub.expired ? t('expired', { login: teamGitHub.login ?? '' }) : teamGitHub.login) : t('githubNotConnected')}
              </div>
              <div className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-xs border ${teamVercel?.connected ? 'border-success text-success-text bg-success-subtle' : 'border-muted-foreground/30 text-muted-foreground'}`}>
                <VercelLogo className="h-3 w-3" />
                {teamVercel?.connected ? teamVercel.user : t('vercelNotConnected')}
              </div>
              <div className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-xs border ${teamBuildfyio?.connected ? 'border-success text-success-text bg-success-subtle' : 'border-muted-foreground/30 text-muted-foreground'}`}>
                <Rocket className="h-3 w-3" />
                {teamBuildfyio?.connected
                  ? teamBuildfyio.user || t('buildfyioConnected')
                  : teamBuildfyio?.reason === 'reconnect_required'
                    ? t('buildfyioReconnect')
                    : t('buildfyioNotConnected')}
              </div>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs shrink-0"
            onClick={() => openTeamIntegrations(GITHUB_INTEGRATION_ANCHOR)}
            data-tour="project-integrations-manage"
          >
            <Settings className="h-3 w-3 mr-1" />
            {t('manage')}
          </Button>
        </div>
      )}

      {loadingTeam ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="basefyio-grid-row-hover grid gap-6 lg:grid-cols-2">
          <GitHubCard
            projectId={id}
            teamId={effectiveTeamId || ''}
            teamGitHub={teamGitHub}
            canManage={canManageTeamIntegrations}
          />
          <VercelCard
            projectId={id}
            teamId={effectiveTeamId || ''}
            teamVercel={teamVercel}
          />
          <BuildfyioCard projectId={id} teamBuildfyio={teamBuildfyio} />
        </div>
      )}
    </div>
  );
}
