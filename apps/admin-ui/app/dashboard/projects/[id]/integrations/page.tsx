'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { PageHeader } from '@/components/ui/page-header';
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { parseJwt, getAccessToken } from '@/lib/auth';
import {
  CONNECT_GITHUB_ASK_NOTE,
  GITHUB_INTEGRATION_ANCHOR,
  INTEGRATIONS_ANCHOR,
  RECONNECT_GITHUB_ASK_NOTE,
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

function timeAgo(dateStr: string) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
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
function statusUnread(service: string, setStatus: (status: { connected: false }) => void) {
  setStatus({ connected: false });
  toast.error(`The ${service} connection could not be read. Reload the page before you connect again.`);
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
  const [repoError, setRepoError] = useState('');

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
      if (!silent) statusUnread('GitHub', setStatus);
    } finally {
      setLoading(false);
    }
  }

  async function loadTeamRepos(opts?: { silent?: boolean }) {
    if (!teamGitHub?.connected) return;
    setFetchingRepos(true);
    setRepoError('');
    try {
      const r = await api.teamIntegrations.listGitHubRepos(teamId);
      setRepos(r);
    } catch (err: any) {
      // Auto-load (page mount) must not spam a toast; the message stays
      // visible in the card instead. A toast only on an explicit user action.
      setRepoError(err?.message || 'Failed to load repositories');
      if (!opts?.silent) {
        toast.error(err.message || 'Failed to load repositories');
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
      toast.success(`Connected to ${repo.full_name}`);
      setRepos([]);
      setSelectedRepo('');
      setChanging(false);
      await loadStatus();
    } catch (err: any) {
      toast.error(err.message);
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
      toast.success('GitHub disconnected');
    } catch (err: any) {
      toast.error(err.message);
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
            <Github className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-semibold">GitHub</h2>
              {useTeamToken && (
                <Badge variant="outline" className="text-xs h-4 border-success text-success-text">
                  <Link2 className="h-2.5 w-2.5 mr-1" />
                  Team
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {status?.connected ? `${status.owner}/${status.repo}` : 'Not connected'}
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
              View
            </a>
            {useTeamToken && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleStartChange}
                className="h-8"
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1" />
                Change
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
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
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
            Cancel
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
                {branches.length} branches
              </span>
            )}
          </div>

          {commits.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                Recent Commits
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
                <span>Using team GitHub connection (<strong>{teamGitHub?.login}</strong>)</span>
              </div>

              {repoError && (
                <p className="text-xs text-danger-text">{repoError}</p>
              )}

              {fetchingRepos && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading repositories...
                </div>
              )}

              {repos.length > 0 && (
                <>
                  <div className="space-y-2">
                    <Label>Repository</Label>
                    <Combobox
                      options={repos.map((r): ComboboxOption => ({
                        value: r.full_name,
                        label: r.full_name,
                        description: r.private ? 'Private' : 'Public',
                      }))}
                      value={selectedRepo}
                      onValueChange={setSelectedRepo}
                      placeholder="Select a repository"
                      searchPlaceholder="Search repositories..."
                      emptyText="No repositories found."
                    />
                  </div>

                  {selectedRepo && (
                    <>
                      <div className="space-y-2">
                        <Label>Branch</Label>
                        {fetchingBranches ? (
                          <div className="flex h-10 items-center gap-2 rounded-md border border-input px-3 text-sm text-muted-foreground">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Loading branches...
                          </div>
                        ) : repoBranches.length > 0 ? (
                          <Combobox
                            options={repoBranches.map((b): ComboboxOption => ({
                              value: b.name,
                              label: b.name,
                              description: b.protected ? 'Protected' : undefined,
                            }))}
                            value={selectedBranch}
                            onValueChange={setSelectedBranch}
                            placeholder="Select a branch"
                            searchPlaceholder="Search branches..."
                            emptyText="No branches found."
                          />
                        ) : (
                          <Input
                            value={selectedBranch}
                            onChange={(e) => setSelectedBranch(e.target.value)}
                            placeholder="main"
                          />
                        )}
                      </div>

                      <Button
                        onClick={handleConnect}
                        disabled={!selectedRepo || connecting || fetchingBranches}
                        className="w-full"
                      >
                        {connecting ? (
                          <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{changing ? 'Switching...' : 'Connecting...'}</>
                        ) : (
                          <><Github className="h-4 w-4 mr-2" />{changing ? 'Switch Repository' : 'Connect Repository'}</>
                        )}
                      </Button>
                    </>
                  )}
                </>
              )}

              {changing && (
                <p className="text-xs text-muted-foreground text-center">
                  Currently connected to <span className="font-medium">{status?.owner}/{status?.repo}</span>. Select a new repository to switch.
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
                  {tokenExpired ? 'GitHub connection expired' : 'GitHub not connected'}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {tokenExpired
                    ? 'GitHub rejected the organization connection. It has to be reconnected before repositories can be linked.'
                    : 'Connect GitHub at the team level to link repositories to this project.'}
                </p>
              </div>
              {canManage ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openTeamIntegrations(GITHUB_INTEGRATION_ANCHOR)}
                >
                  <Settings className="h-3.5 w-3.5 mr-1.5" />
                  {tokenExpired ? 'Reconnect GitHub' : 'Connect GitHub in organization settings'}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground max-w-xs">{tokenExpired ? RECONNECT_GITHUB_ASK_NOTE : CONNECT_GITHUB_ASK_NOTE}</p>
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
      if (!silent) statusUnread('Vercel', setStatus);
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
        toast.error(err.message || 'Failed to load Vercel projects');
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
      toast.success(`Connected to ${proj?.name || selectedProject}`);
      setProjects([]);
      setSelectedProject('');
      setChanging(false);
      await loadStatus();
      setShowEnvModal(true);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setConnecting(false);
    }
  }

  async function handleSyncEnv() {
    setSyncingEnv(true);
    try {
      const result = await api.integrations.syncVercelEnv(projectId);
      toast.success(
        `Environment variables synced: ${result.created} created, ${result.updated} updated`,
      );
      if (result.notice) toast.info(result.notice);
      setShowEnvModal(false);
    } catch (err: any) {
      toast.error(err.message || 'Failed to sync environment variables');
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
      toast.success('Vercel disconnected');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setDisconnecting(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-md border bg-card p-6">
        <div className="flex items-center gap-3">
          <Triangle className="h-5 w-5" />
          <span className="font-semibold">Vercel</span>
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
              <h2 className="font-semibold">Vercel</h2>
              {useTeamToken && (
                <Badge variant="outline" className="text-xs h-4 border-success text-success-text">
                  <Link2 className="h-2.5 w-2.5 mr-1" />
                  Team
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {status?.connected ? (status.projectName || status.projectId) : 'Not connected'}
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
                View
              </a>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowEnvModal(true)}
              className="h-8"
            >
              <Upload className="h-3.5 w-3.5 mr-1" />
              Sync Env
            </Button>
            {useTeamToken && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleStartChange}
                className="h-8"
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1" />
                Change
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
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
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
            Cancel
          </Button>
        )}
      </div>

      <Separator />

      {status?.connected && !changing ? (
        <div className="p-6 pt-4 space-y-4">
          {deployments.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                Recent Deployments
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
                          {d.commitMessage || 'No commit message'}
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
            <p className="text-sm text-muted-foreground text-center py-4">No deployments found</p>
          )}
        </div>
      ) : (
        <div className="p-6 pt-4 space-y-4">
          {useTeamToken ? (
            <>
              <div className="rounded-lg border border-success-border bg-success-subtle/50 px-3 py-2 flex items-center gap-2 text-xs text-success-text">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                Using team Vercel connection (<strong>{teamVercel?.user}</strong>)
              </div>

              {fetchingProjects && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading projects...
                </div>
              )}

              {projects.length > 0 && (
                <>
                  <div className="space-y-2">
                    <Label>Project</Label>
                    <Combobox
                      options={projects.map((p): ComboboxOption => ({
                        value: p.id,
                        label: p.name,
                        description: p.framework || undefined,
                      }))}
                      value={selectedProject}
                      onValueChange={setSelectedProject}
                      placeholder="Select a project"
                      searchPlaceholder="Search projects..."
                      emptyText="No projects found."
                    />
                  </div>

                  <Button
                    onClick={handleConnect}
                    disabled={!selectedProject || connecting}
                    className="w-full"
                  >
                    {connecting ? (
                      <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{changing ? 'Switching...' : 'Connecting...'}</>
                    ) : (
                      <><VercelLogo className="h-3.5 w-3.5 mr-2" />{changing ? 'Switch Project' : 'Connect Project'}</>
                    )}
                  </Button>
                </>
              )}

              {changing && (
                <p className="text-xs text-muted-foreground text-center">
                  Currently connected to <span className="font-medium">{status?.projectName || status?.projectId}</span>. Select a new project to switch.
                </p>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <div className="rounded-full bg-muted p-3">
                <VercelLogo className="h-6 w-6 text-muted-foreground" />
              </div>
              <div>
                <p className="text-sm font-medium">Vercel not connected</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Connect Vercel at the team level to link projects to deployments.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => openTeamIntegrations(INTEGRATIONS_ANCHOR)}
              >
                <Settings className="h-3.5 w-3.5 mr-1.5" />
                Connect Vercel in organization settings
              </Button>
            </div>
          )}
        </div>
      )}

      <Dialog open={showEnvModal} onOpenChange={setShowEnvModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save Environment Variables</DialogTitle>
            <DialogDescription>
              Would you like to sync your basefyio project&apos;s environment variables
              to the connected Vercel project? This will create or update the following
              variables for all environments (production, preview, development):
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
            Sensitive values (service key, database credentials) are stored as encrypted environment variables on Vercel.
          </p>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="ghost"
              onClick={() => setShowEnvModal(false)}
              disabled={syncingEnv}
            >
              Skip
            </Button>
            <Button onClick={handleSyncEnv} disabled={syncingEnv}>
              {syncingEnv ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Syncing...</>
              ) : (
                <><Upload className="h-4 w-4 mr-2" />Sync Variables</>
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
  const [listError, setListError] = useState('');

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
      if (!silent) statusUnread('Buildfyio', setStatus);
    } finally {
      setLoading(false);
    }
  }

  function resetPicker() {
    setOrgs([]);
    setSelectedOrg('');
    setProjects([]);
    setSelectedProject('');
    setListError('');
  }

  /** Without a typed token the server uses the project's stored token, then the team's. */
  async function loadProjects(orgId?: string) {
    setFetchingProjects(true);
    setListError('');
    try {
      const res = await api.integrations.listBuildfyioProjects(projectId, {
        token: teamMode ? undefined : token.trim() || undefined,
        orgId,
      });
      setOrgs(res.orgs);
      setSelectedOrg(res.orgId || '');
      setProjects(res.projects);
      setSelectedProject('');
      if (res.orgs.length === 0) setListError('This token has no Buildfyio workspace.');
    } catch (err: any) {
      setProjects([]);
      setListError(err?.message || 'Failed to load Buildfyio projects');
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
      toast.success(`Connected to ${proj?.name || selectedProject}`);
      setToken('');
      resetPicker();
      setChanging(false);
      await loadStatus();
      setShowEnvModal(true);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setConnecting(false);
    }
  }

  async function handleSyncEnv() {
    setSyncingEnv(true);
    try {
      const result = await api.integrations.syncBuildfyioEnv(projectId);
      toast.success(
        `Environment variables synced: ${result.created} created, ${result.updated} updated`,
      );
      if (result.notice) toast.info(result.notice);
      setShowEnvModal(false);
    } catch (err: any) {
      toast.error(err.message || 'Failed to sync environment variables');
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
      toast.success('Buildfyio disconnected');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setDisconnecting(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-md border bg-card p-6">
        <div className="flex items-center gap-3">
          <Rocket className="h-5 w-5" />
          <span className="font-semibold">Buildfyio</span>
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
            <h2 className="font-semibold">Buildfyio</h2>
            <p className="text-xs text-muted-foreground">
              {status?.connected ? (status.projectName || status.projectId) : 'Not connected'}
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
                View
              </a>
            )}
            <Button variant="ghost" size="sm" onClick={() => setShowEnvModal(true)} className="h-8">
              <Upload className="h-3.5 w-3.5 mr-1" />
              Sync Env
            </Button>
            <Button variant="ghost" size="sm" onClick={handleStartChange} className="h-8">
              <RefreshCw className="h-3.5 w-3.5 mr-1" />
              Change
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="text-danger-text hover:text-danger-text hover:bg-danger-subtle h-8"
            >
              <Unplug className="h-3.5 w-3.5 mr-1" />
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
            </Button>
          </div>
        )}
        {changing && (
          <Button variant="ghost" size="sm" onClick={() => setChanging(false)} className="h-8">
            <ArrowLeft className="h-3.5 w-3.5 mr-1" />
            Cancel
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
                Using your team&apos;s Buildfyio connection
                {teamBuildfyio?.user && <> (<strong>{teamBuildfyio.user}</strong>)</>}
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
                Recent Deployments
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
                        <p className="text-sm truncate">{d.commitMessage || 'No commit message'}</p>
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
            <p className="text-sm text-muted-foreground text-center py-4">No deployments found</p>
          )}
        </div>
      ) : (
        <div className="p-6 pt-4 space-y-4">
          {!changing && teamMode && (
            <div className="space-y-2">
              <div className="rounded-lg border border-success-border bg-success-subtle/50 px-3 py-2 flex items-center gap-2 text-xs text-success-text">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Using your team&apos;s Buildfyio connection
                  {teamBuildfyio?.user && <> (<strong>{teamBuildfyio.user}</strong>)</>}
                </span>
              </div>
              {fetchingProjects && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading projects...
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
                Use a project API token instead
              </button>
            </div>
          )}

          {!changing && !teamMode && (
            <div className="space-y-2">
              <Label htmlFor="buildfyio-token">Buildfyio API token</Label>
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
                  placeholder="bfy_..."
                />
                <Button
                  variant="outline"
                  onClick={() => loadProjects()}
                  disabled={!token.trim() || fetchingProjects}
                  className="shrink-0"
                >
                  {fetchingProjects ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4 mr-1.5" />}
                  {fetchingProjects ? '' : 'Load projects'}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Create a token in Buildfyio under Settings &rarr; API tokens with the <code>read</code> and{' '}
                <code>env:write</code> permissions. It is stored encrypted and never shown again.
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
                  Use your team&apos;s Buildfyio connection instead
                </button>
              )}
            </div>
          )}

          {listError && <p className="text-xs text-danger-text">{listError}</p>}

          {changing && fetchingProjects && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading projects...
            </div>
          )}

          {orgs.length > 1 && (
            <div className="space-y-2">
              <Label>Workspace</Label>
              <Combobox
                options={orgs.map((o): ComboboxOption => ({ value: o.id, label: o.name, description: o.slug }))}
                value={selectedOrg}
                onValueChange={(v) => {
                  if (v && v !== selectedOrg) loadProjects(v);
                }}
                placeholder="Select a workspace"
                searchPlaceholder="Search workspaces..."
                emptyText="No workspaces found."
              />
            </div>
          )}

          {orgs.length > 0 && !fetchingProjects && (
            projects.length > 0 ? (
              <>
                <div className="space-y-2">
                  <Label>Project</Label>
                  <Combobox
                    options={projects.map((p): ComboboxOption => ({
                      value: p.id,
                      label: p.name,
                      description: p.framework || p.gitRepoFullName || undefined,
                    }))}
                    value={selectedProject}
                    onValueChange={setSelectedProject}
                    placeholder="Select a project"
                    searchPlaceholder="Search projects..."
                    emptyText="No projects found."
                  />
                </div>
                <Button
                  onClick={handleConnect}
                  disabled={!selectedProject || connecting}
                  className="w-full"
                >
                  {connecting ? (
                    <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{changing ? 'Switching...' : 'Connecting...'}</>
                  ) : (
                    <><Rocket className="h-4 w-4 mr-2" />{changing ? 'Switch Project' : 'Connect Project'}</>
                  )}
                </Button>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">This workspace has no projects yet.</p>
            )
          )}

          {changing && (
            <p className="text-xs text-muted-foreground text-center">
              Currently connected to <span className="font-medium">{status?.projectName || status?.projectId}</span>. Select a new project to switch.
            </p>
          )}

          {!changing && orgs.length === 0 && !listError && (
            <p className="text-xs text-muted-foreground">
              Link a Buildfyio project to see its deployments and push this project&apos;s environment variables to it.
            </p>
          )}
        </div>
      )}

      <Dialog open={showEnvModal} onOpenChange={setShowEnvModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save Environment Variables</DialogTitle>
            <DialogDescription>
              Would you like to sync your basefyio project&apos;s environment variables
              to the connected Buildfyio project? This will create or update the following
              variables for all environments (production, preview, development):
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
            The service key and the database URLs are saved as secret variables on Buildfyio.
          </p>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="ghost" onClick={() => setShowEnvModal(false)} disabled={syncingEnv}>
              Skip
            </Button>
            <Button onClick={handleSyncEnv} disabled={syncingEnv}>
              {syncingEnv ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Syncing...</>
              ) : (
                <><Upload className="h-4 w-4 mr-2" />Sync Variables</>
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
      <PageHeader title="Integrations" description="Connect your project to external services." />

      {/* Team integration status banner */}
      {!loadingTeam && activeTeamId && (
        <div className="rounded-lg border bg-muted/30 px-4 py-3 flex items-center justify-between gap-3" data-tour="project-integrations-status">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-sm font-medium text-muted-foreground">Team connections:</span>
            <div className="flex items-center gap-2">
              <div className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-xs border ${teamGitHub?.connected && teamGitHub.expired ? 'border-warning text-warning-text' : teamGitHub?.connected ? 'border-success text-success-text bg-success-subtle' : 'border-muted-foreground/30 text-muted-foreground'}`}>
                <Github className="h-3 w-3" />
                {teamGitHub?.connected ? (teamGitHub.expired ? `${teamGitHub.login} (expired)` : teamGitHub.login) : 'GitHub not connected'}
              </div>
              <div className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-xs border ${teamVercel?.connected ? 'border-success text-success-text bg-success-subtle' : 'border-muted-foreground/30 text-muted-foreground'}`}>
                <VercelLogo className="h-3 w-3" />
                {teamVercel?.connected ? teamVercel.user : 'Vercel not connected'}
              </div>
              <div className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-xs border ${teamBuildfyio?.connected ? 'border-success text-success-text bg-success-subtle' : 'border-muted-foreground/30 text-muted-foreground'}`}>
                <Rocket className="h-3 w-3" />
                {teamBuildfyio?.connected
                  ? teamBuildfyio.user || 'Buildfyio connected'
                  : teamBuildfyio?.reason === 'reconnect_required'
                    ? 'Buildfyio needs a reconnect'
                    : 'Buildfyio not connected'}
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
            Manage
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
