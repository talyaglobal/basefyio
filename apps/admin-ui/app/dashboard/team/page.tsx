'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { integrationErrorMessage } from '@/lib/oauth-errors';
import { PageHeader } from '@/components/ui/page-header';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { GitHubTokenConnect } from '@/components/github-token-connect';
import { TeamOAuthCompletion } from '@/components/team-oauth-completion';
import { getDisplayName } from '@/lib/display-name';
import { CONNECT_GITHUB_ASK_NOTE, GITHUB_INTEGRATION_ANCHOR, INTEGRATIONS_ANCHOR, RECONNECT_GITHUB_ASK_NOTE, canManageIntegrations, integrationAnchor } from '@/lib/integration-access';
import type { TeamMember, TeamInvite, PendingInvite, TeamGitHubStatus, TeamVercelStatus, TeamBuildfyioStatus, ProjectListItem } from '@/lib/types';
import { useActiveTeam, useOrgNoun, orgPath, billingPlansPath } from '@/lib/dashboard-context';
import { OrganizationChooser, OrganizationChoiceWait, useOrganizationChoice } from '@/components/organization-chooser';
import { ActiveTeamNote } from '@/components/active-team-note';
import { parseJwt, getAccessToken } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn, projectStatusBadgeClass, projectStatusLabel } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Clock,
  Crown,
  Github,
  Loader2,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  Shield,
  Trash2,
  Unplug,
  Users,
  X,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatDateTime } from '@/lib/format';

function VercelLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 76 65" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
      <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
    </svg>
  );
}

// ── Team Integrations Section ─────────────────────────────────

function TeamIntegrationsSection({ teamId, canManage, pageReady, refreshKey }: { teamId: string; canManage: boolean; pageReady: boolean; refreshKey?: number }) {
  const [githubStatus, setGithubStatus] = useState<TeamGitHubStatus | null>(null);
  const [vercelStatus, setVercelStatus] = useState<TeamVercelStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectingGitHub, setConnectingGitHub] = useState(false);
  const [connectingVercel, setConnectingVercel] = useState(false);
  const [disconnectingGitHub, setDisconnectingGitHub] = useState(false);
  const [disconnectingVercel, setDisconnectingVercel] = useState(false);
  const [buildfyioStatus, setBuildfyioStatus] = useState<TeamBuildfyioStatus | null>(null);
  const [buildfyioToken, setBuildfyioToken] = useState('');
  const [connectingBuildfyio, setConnectingBuildfyio] = useState(false);
  const [redirectingBuildfyio, setRedirectingBuildfyio] = useState(false);
  const [disconnectingBuildfyio, setDisconnectingBuildfyio] = useState(false);

  async function loadStatuses() {
    setLoading(true);
    try {
      const [gh, vc, bf] = await Promise.all([
        api.teamIntegrations.getGitHubStatus(teamId),
        api.teamIntegrations.getVercelStatus(teamId),
        api.teamIntegrations.getBuildfyioStatus(teamId).catch(() => ({ connected: false }) as TeamBuildfyioStatus),
      ]);
      setGithubStatus(gh);
      setVercelStatus(vc);
      setBuildfyioStatus(bf);
    } catch (err: any) {
      toast.error('Failed to load integration status');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadStatuses();
  }, [teamId, refreshKey]);

  // …#integrations and …#integrations-github: the section mounts after the page, so the browser's
  // own hash scroll misses it. Wait for the members above it too, or they push it out of view.
  const landed = useRef(false);
  useEffect(() => {
    if (loading || !pageReady || landed.current) return;
    const anchor = integrationAnchor(window.location.hash);
    if (!anchor) return;
    landed.current = true;
    document.getElementById(anchor)?.scrollIntoView({ block: 'start' });
  }, [loading, pageReady]);

  async function handleConnectGitHub() {
    setConnectingGitHub(true);
    try {
      const { url } = await api.teamIntegrations.getGitHubConnectUrl(teamId);
      window.location.href = url;
    } catch (err: any) {
      toast.error(err.message || 'Failed to start GitHub connection');
      setConnectingGitHub(false);
    }
  }

  async function handleDisconnectGitHub() {
    if (!(await confirmDialog({ title: 'Disconnect GitHub', description: 'Disconnect GitHub from this team? Project integrations using this connection may stop working.', confirmText: 'Disconnect', destructive: true }))) return;
    setDisconnectingGitHub(true);
    try {
      await api.teamIntegrations.disconnectGitHub(teamId);
      toast.success('GitHub disconnected');
      loadStatuses();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setDisconnectingGitHub(false);
    }
  }

  async function handleConnectVercel() {
    setConnectingVercel(true);
    try {
      const { url } = await api.teamIntegrations.getVercelConnectUrl(teamId);
      window.location.href = url;
    } catch (err: any) {
      toast.error(err.message || 'Failed to start Vercel connection');
      setConnectingVercel(false);
    }
  }

  async function handleDisconnectVercel() {
    if (!(await confirmDialog({ title: 'Disconnect Vercel', description: 'Disconnect Vercel from this team? Project integrations using this connection may stop working.', confirmText: 'Disconnect', destructive: true }))) return;
    setDisconnectingVercel(true);
    try {
      await api.teamIntegrations.disconnectVercel(teamId);
      toast.success('Vercel disconnected');
      loadStatuses();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setDisconnectingVercel(false);
    }
  }

  /** "Connect with Buildfyio": a full-page redirect to the Buildfyio sign-in and consent screen. */
  async function handleConnectBuildfyioOAuth() {
    setRedirectingBuildfyio(true);
    try {
      const { url } = await api.teamIntegrations.getBuildfyioConnectUrl(teamId);
      window.location.href = url;
    } catch (err: any) {
      toast.error(err.message || 'Failed to start Buildfyio connection');
      setRedirectingBuildfyio(false);
    }
  }

  async function handleConnectBuildfyio() {
    const token = buildfyioToken.trim();
    if (!token) return;
    setConnectingBuildfyio(true);
    try {
      const res = await api.teamIntegrations.connectBuildfyio(teamId, token);
      setBuildfyioToken('');
      toast.success(res.user ? `Buildfyio connected as ${res.user}` : 'Buildfyio connected');
      loadStatuses();
    } catch (err: any) {
      toast.error(err.message || 'Failed to connect Buildfyio');
    } finally {
      setConnectingBuildfyio(false);
    }
  }

  async function handleDisconnectBuildfyio() {
    if (!(await confirmDialog({ title: 'Disconnect Buildfyio', description: "Disconnect Buildfyio from this team? Projects linked through the team connection stop working until they are reconnected; projects with their own Buildfyio token are not affected.", confirmText: 'Disconnect', destructive: true }))) return;
    setDisconnectingBuildfyio(true);
    try {
      await api.teamIntegrations.disconnectBuildfyio(teamId);
      toast.success('Buildfyio disconnected');
      loadStatuses();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setDisconnectingBuildfyio(false);
    }
  }

  const buildfyioReconnect = !buildfyioStatus?.connected && buildfyioStatus?.reason === 'reconnect_required';
  const buildfyioOAuth = !!buildfyioStatus?.oauthConfigured;

  // The pasted-token form: the only way in when OAuth is not configured, else behind a disclosure.
  const buildfyioTokenForm = (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        handleConnectBuildfyio();
      }}
    >
      <Label htmlFor="team-buildfyio-token" className="text-xs">Buildfyio API token</Label>
      <div className="flex gap-2">
        <Input
          id="team-buildfyio-token"
          type="password"
          autoComplete="off"
          value={buildfyioToken}
          onChange={(e) => setBuildfyioToken(e.target.value)}
          placeholder="bfy_..."
          className="h-8"
        />
        <Button
          type="submit"
          size="sm"
          variant={buildfyioOAuth ? 'outline' : 'default'}
          className={buildfyioOAuth ? 'shrink-0' : 'shrink-0 bg-primary hover:bg-primary/90 text-primary-foreground'}
          disabled={!buildfyioToken.trim() || connectingBuildfyio}
        >
          {connectingBuildfyio ? (
            <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />Connecting...</>
          ) : (
            <><Rocket className="h-3.5 w-3.5 mr-2" />Connect</>
          )}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Create a token in Buildfyio under Settings &rarr; API tokens with the <code>read</code> and{' '}
        <code>env:write</code> permissions. It is stored encrypted and never shown again.
      </p>
    </form>
  );

  return (
    <div id={INTEGRATIONS_ANCHOR} className="space-y-4 scroll-mt-4" data-tour="team-integrations">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Integrations</h2>
          <p className="text-sm text-muted-foreground">
            Connect GitHub, Vercel and Buildfyio at the team level. Projects can then use these connections without individual tokens.
          </p>
        </div>
        <Button variant="outline" size="icon" onClick={loadStatuses} disabled={loading} aria-label="Refresh integrations" title="Refresh integrations">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {loading ? (
        <div className="flex h-32 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="basefyio-grid-row-hover grid gap-4 sm:grid-cols-2">
          {/* GitHub Card */}
          <div id={GITHUB_INTEGRATION_ANCHOR} className="rounded-md border bg-card p-5 space-y-4 scroll-mt-20">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-subtle shrink-0">
                <Github className="h-5 w-5 text-white" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">GitHub</span>
                  {githubStatus?.connected && githubStatus.expired ? (
                    <Badge variant="warning" className="text-xs h-4">Expired</Badge>
                  ) : githubStatus?.connected ? (
                    <Badge variant="success" className="text-xs h-4">Connected</Badge>
                  ) : (
                    <Badge variant="secondary" className="text-xs h-4">Not connected</Badge>
                  )}
                </div>
                {githubStatus?.connected && githubStatus.login && (
                  <p className="text-xs text-muted-foreground truncate flex items-center gap-1.5 mt-0.5">
                    {githubStatus.avatarUrl && (
                      <img src={githubStatus.avatarUrl} alt="" className="h-4 w-4 rounded-full" />
                    )}
                    {githubStatus.login}
                  </p>
                )}
              </div>
            </div>

            {canManage && (githubStatus?.connected && !githubStatus.expired ? (
              <Button
                variant="outline"
                size="sm"
                className="w-full text-danger-text hover:text-danger-text hover:bg-danger-subtle border-danger-border"
                onClick={handleDisconnectGitHub}
                disabled={disconnectingGitHub}
              >
                <Unplug className="h-3.5 w-3.5 mr-2" />
                {disconnectingGitHub ? 'Disconnecting...' : 'Disconnect GitHub'}
              </Button>
            ) : (
              <Button
                className="w-full bg-subtle hover:bg-subtle text-foreground"
                size="sm"
                onClick={handleConnectGitHub}
                disabled={connectingGitHub}
              >
                {connectingGitHub ? (
                  <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />Redirecting...</>
                ) : (
                  <><Github className="h-3.5 w-3.5 mr-2" />{githubStatus?.expired ? 'Reconnect with GitHub' : 'Connect with GitHub'}</>
                )}
              </Button>
            ))}
            {canManage && (!githubStatus?.connected || githubStatus.expired) && (
              <GitHubTokenConnect teamId={teamId} onConnected={loadStatuses} />
            )}
            {pageReady && !canManage && (!githubStatus?.connected || githubStatus.expired) && (
              <p className="text-xs text-muted-foreground">{githubStatus?.expired ? RECONNECT_GITHUB_ASK_NOTE : CONNECT_GITHUB_ASK_NOTE}</p>
            )}
          </div>

          {/* Vercel Card */}
          <div className="rounded-md border bg-card p-5 space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-black shrink-0">
                <VercelLogo className="h-4 w-4 text-white" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">Vercel</span>
                  {vercelStatus?.connected ? (
                    <Badge variant="success" className="text-xs h-4">Connected</Badge>
                  ) : (
                    <Badge variant="secondary" className="text-xs h-4">Not connected</Badge>
                  )}
                </div>
                {vercelStatus?.connected && vercelStatus.user && (
                  <p className="text-xs text-muted-foreground truncate mt-0.5">
                    {vercelStatus.user}
                    {vercelStatus.teamId && (
                      <span className="ml-1 font-mono text-xs">({vercelStatus.teamId})</span>
                    )}
                  </p>
                )}
              </div>
            </div>

            {canManage && (vercelStatus?.connected ? (
              <Button
                variant="outline"
                size="sm"
                className="w-full text-danger-text hover:text-danger-text hover:bg-danger-subtle border-danger-border"
                onClick={handleDisconnectVercel}
                disabled={disconnectingVercel}
              >
                <Unplug className="h-3.5 w-3.5 mr-2" />
                {disconnectingVercel ? 'Disconnecting...' : 'Disconnect Vercel'}
              </Button>
            ) : (
              <Button
                className="w-full"
                size="sm"
                onClick={handleConnectVercel}
                disabled={connectingVercel}
              >
                {connectingVercel ? (
                  <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />Redirecting...</>
                ) : (
                  <><VercelLogo className="h-3.5 w-3.5 mr-2" />Connect with Vercel</>
                )}
              </Button>
            ))}
          </div>

          {/* Buildfyio Card */}
          <div className="rounded-md border bg-card p-5 space-y-4" data-tour="team-integrations-buildfyio">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary shrink-0">
                <Rocket className="h-5 w-5 text-white" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">Buildfyio</span>
                  {buildfyioStatus?.connected ? (
                    <Badge variant="success" className="text-xs h-4">Connected</Badge>
                  ) : buildfyioReconnect ? (
                    <Badge variant="warning" className="text-xs h-4">Reconnect needed</Badge>
                  ) : (
                    <Badge variant="secondary" className="text-xs h-4">Not connected</Badge>
                  )}
                </div>
                {(buildfyioStatus?.connected || buildfyioReconnect) && buildfyioStatus?.user && (
                  <p className="text-xs text-muted-foreground truncate mt-0.5">{buildfyioStatus.user}</p>
                )}
                {buildfyioStatus?.connected && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {buildfyioStatus.method === 'oauth' ? 'Connected with OAuth' : 'Connected with an API token'}
                  </p>
                )}
              </div>
            </div>

            {canManage && (buildfyioStatus?.connected ? (
              <Button
                variant="outline"
                size="sm"
                className="w-full text-danger-text hover:text-danger-text hover:bg-danger-subtle border-danger-border"
                onClick={handleDisconnectBuildfyio}
                disabled={disconnectingBuildfyio}
              >
                <Unplug className="h-3.5 w-3.5 mr-2" />
                {disconnectingBuildfyio ? 'Disconnecting...' : 'Disconnect Buildfyio'}
              </Button>
            ) : buildfyioOAuth ? (
              <div className="space-y-3">
                {buildfyioReconnect && (
                  <p className="text-xs text-muted-foreground">
                    Buildfyio ended this connection (it was revoked or not used for 30 days). Sign in again to restore it.
                  </p>
                )}
                <Button
                  className="w-full bg-primary hover:bg-primary/90 text-primary-foreground"
                  size="sm"
                  onClick={handleConnectBuildfyioOAuth}
                  disabled={redirectingBuildfyio}
                >
                  {redirectingBuildfyio ? (
                    <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />Redirecting...</>
                  ) : (
                    <><Rocket className="h-3.5 w-3.5 mr-2" />{buildfyioReconnect ? 'Reconnect with Buildfyio' : 'Connect with Buildfyio'}</>
                  )}
                </Button>
                <details className="group">
                  <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                    Use an API token instead
                  </summary>
                  <div className="pt-2">
                    {buildfyioTokenForm}
                  </div>
                </details>
                {buildfyioReconnect && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full text-xs text-muted-foreground"
                    onClick={handleDisconnectBuildfyio}
                    disabled={disconnectingBuildfyio}
                  >
                    {disconnectingBuildfyio ? 'Removing...' : 'Remove this connection'}
                  </Button>
                )}
              </div>
            ) : (
              buildfyioTokenForm
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────

/**
 * The old team address (organization pages off) asks which team first under "All teams", like the
 * organization pages do; with the organization pages on it forwards to them and their layout asks.
 */
export default function TeamSettingsPage() {
  const pathname = usePathname() ?? '';
  const { on: orgUi } = useOrgNoun();
  const choice = useOrganizationChoice();
  if (pathname === '/dashboard/team' && !orgUi) {
    if (choice === 'choose') return <OrganizationChooser section="organization" />;
    if (choice === 'wait') return <OrganizationChoiceWait />;
  }
  return <TeamSettingsContent />;
}

function TeamSettingsContent() {
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const searchParams = useSearchParams();
  const { activeTeamId, setActiveTeamId, viewTeamId, refreshTeams, refreshKey, teams: allTeams, featuresLoaded } = useActiveTeam();
  const { on: orgUi, org, noun, lower } = useOrgNoun();
  const currentUserId = parseJwt(getAccessToken() ?? '')?.sub ?? '';

  // Once the organization pages are on, /dashboard/team is the old address of
  // the active organization's members page: forward there, query string,
  // hash and all (the same component also renders under /dashboard/org/…/members).
  useEffect(() => {
    if (!orgUi || !featuresLoaded || pathname !== '/dashboard/team') return;
    const team = allTeams.find((t) => t.id === activeTeamId);
    if (!team?.publicId) return;
    router.replace(orgPath(team, '/members') + window.location.search + window.location.hash);
  }, [orgUi, featuresLoaded, pathname, allTeams, activeTeamId, router]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const loadSeq = useRef(0);
  const [teamProjects, setTeamProjects] = useState<ProjectListItem[]>([]);
  const [userProjectsDialog, setUserProjectsDialog] = useState<{ userId: string; name: string } | null>(null);
  /** Map of memberId → [{teamName, role}] for "All Teams" view */
  const [memberTeamRoles, setMemberTeamRoles] = useState<Record<string, { teamName: string; role: string }[]>>({});
  const [pendingInvites, setPendingInvites] = useState<PendingInvite[]>([]);
  // Plan member limit, read so a full team says so before the invite dialog (not after Send).
  const [memberQuota, setMemberQuota] = useState<{ count: number; max: number | null; plan: string } | null>(null);
  const [myInvites, setMyInvites] = useState<TeamInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [reinvitingInviteId, setReinvitingInviteId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Team name editing — owner only
  const [teamName, setTeamName] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [savingName, setSavingName] = useState(false);

  // Transfer ownership
  const [transferTarget, setTransferTarget] = useState<TeamMember | null>(null);
  const [transferring, setTransferring] = useState(false);

  // Role permissions
  type RolePerms = Record<string, boolean>;
  const [rolePermissions, setRolePermissions] = useState<Record<string, RolePerms> | null>(null);
  const [draftPermissions, setDraftPermissions] = useState<Record<string, RolePerms> | null>(null);
  const [savingPermissions, setSavingPermissions] = useState(false);
  const permsDirty = !!(rolePermissions && draftPermissions && JSON.stringify(rolePermissions) !== JSON.stringify(draftPermissions));

  const currentUserRole = members.find((m) => m.id === currentUserId)?.role;
  const currentUserIsOwner = currentUserRole === 'OWNER';

  function hasPermission(perm: string): boolean {
    if (currentUserIsOwner) return true;
    if (!currentUserRole || !rolePermissions) return false;
    return rolePermissions[currentUserRole]?.[perm] ?? false;
  }

  // Handle OAuth callback query params
  useEffect(() => {
    const githubConnected = searchParams.get('github_connected');
    const githubError = searchParams.get('github_error');
    const vercelConnected = searchParams.get('vercel_connected');
    const vercelError = searchParams.get('vercel_error');
    const buildfyioConnected = searchParams.get('buildfyio_connected');
    const buildfyioError = searchParams.get('buildfyio_error');

    const report = (provider: 'GitHub' | 'Vercel' | 'Buildfyio', code: string) => {
      const { message, cancelled } = integrationErrorMessage(provider, code);
      if (cancelled) toast.info(message);
      else toast.error(message);
    };
    if (githubConnected === '1') {
      toast.success('GitHub connected successfully!');
      router.replace('/dashboard/team#integrations');
    } else if (githubError) {
      report('GitHub', githubError);
      router.replace('/dashboard/team#integrations');
    } else if (vercelConnected === '1') {
      toast.success('Vercel connected successfully!');
      router.replace('/dashboard/team#integrations');
    } else if (vercelError) {
      report('Vercel', vercelError);
      router.replace('/dashboard/team#integrations');
    } else if (buildfyioConnected === '1') {
      toast.success('Buildfyio connected successfully!');
      router.replace('/dashboard/team#integrations');
    } else if (buildfyioError) {
      report('Buildfyio', buildfyioError);
      router.replace('/dashboard/team#integrations');
    }
  }, [searchParams]);

  async function loadAll() {
    // Guard against out-of-order responses: loadAll fires on mount (activeTeamId
    // briefly unresolved → falls back to the first team) and again once the real
    // activeTeamId resolves. If the first (fallback) call's response arrives last
    // it would overwrite the correct members with stale/empty data — the
    // "members empty until I switch teams" bug. Only the latest call may commit.
    const seq = ++loadSeq.current;
    const stillCurrent = () => seq === loadSeq.current;
    setLoading(true);
    try {
      const allTeams = await api.teams.list();

      // The dashboard's active team can be briefly unresolved on first paint, or
      // empty in the "All Teams" view — fall back to the first (personal) team so
      // the Members list isn't stuck empty.
      const teamId = activeTeamId || allTeams[0]?.id;
      if (!teamId) {
        if (stillCurrent()) setMembers([]);
        return;
      }

      // Build member-team-roles map from all teams
      const roleMap: Record<string, { teamName: string; role: string }[]> = {};
      const allTeamMembers = await Promise.all(
        allTeams.map((t) =>
          api.teams.listMembers(t.id)
            .then((ms) => ms.map((m) => ({ ...m, _teamName: t.name, _teamRole: m.role })))
            .catch(() => []),
        ),
      );
      for (const chunk of allTeamMembers) {
        for (const m of chunk) {
          if (!roleMap[m.id]) roleMap[m.id] = [];
          roleMap[m.id].push({ teamName: (m as any)._teamName, role: (m as any)._teamRole });
        }
      }
      if (stillCurrent()) setMemberTeamRoles(roleMap);

      const [m, pi, mi, rp, projects] = await Promise.all([
        api.teams.listMembers(teamId),
        api.teams.listTeamInvites(teamId),
        api.teams.myInvites(),
        api.teams.getRolePermissions(teamId),
        api.projects.list(teamId, { sizes: false }),
      ]);
      if (!stillCurrent()) return; // a newer load superseded this one
      setMembers(m);
      Promise.all([api.billing.subscription(teamId), api.billing.usage(teamId)])
        .then(([sub, usage]) => {
          if (!stillCurrent()) return;
          const max = sub?.plan?.maxTeamMembers;
          setMemberQuota({
            count: Number(usage?.memberCount ?? m.length),
            max: typeof max === 'number' ? max : null,
            plan: String(sub?.plan?.displayName ?? ''),
          });
        })
        .catch(() => {
          if (stillCurrent()) setMemberQuota(null);
        });
      setTeamProjects(projects);
      // The sizes are slow to measure on a large account; the page does not wait for them.
      api.projects.list(teamId).then((sized) => { if (stillCurrent()) setTeamProjects(sized); }).catch(() => {});
      setPendingInvites(pi);
      setMyInvites(mi);
      setRolePermissions(rp);
      setDraftPermissions(rp);
      const current = allTeams.find((t) => t.id === teamId);
      if (current) setTeamName(current.name);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      if (stillCurrent()) setLoading(false);
    }
  }

  function cancelEditName() {
    setTeamName(allTeams.find((t) => t.id === activeTeamId)?.name ?? teamName);
    setEditingName(false);
  }

  async function handleLeaveTeam() {
    if (!activeTeamId) return;
    if (!(await confirmDialog({ title: `Leave ${lower}`, description: `Leave this ${lower}? You lose access to its projects until someone invites you again.`, confirmText: 'Leave', destructive: true }))) return;
    try {
      await api.teams.leave(activeTeamId);
      const teams = await api.teams.list();
      if (teams[0]) {
        await api.teams.setActive(teams[0].id);
        setActiveTeamId(teams[0].id);
      }
      refreshTeams();
      toast.success(`You left the ${lower}`);
      router.push('/dashboard/projects');
    } catch (err: any) {
      toast.error(err.message || 'Failed to leave');
    }
  }

  async function handleSaveTeamName() {
    if (!activeTeamId || !teamName.trim()) return;
    setSavingName(true);
    try {
      await api.teams.updateTeam(activeTeamId, teamName.trim());
      toast.success(`${noun} name updated`);
      setEditingName(false);
      refreshTeams();
    } catch (err: any) {
      toast.error(err.message || 'Failed to update team name');
    } finally {
      setSavingName(false);
    }
  }

  // The people, the name and the rights of the organization shown before must not stay under
  // this one while its own are loading, or when they cannot be loaded.
  useEffect(() => {
    setMembers([]);
    setPendingInvites([]);
    setMemberQuota(null);
    setTeamProjects([]);
    setRolePermissions(null);
    setDraftPermissions(null);
    setTransferTarget(null);
    setEditingName(false);
  }, [activeTeamId]);

  useEffect(() => {
    loadAll();
  }, [activeTeamId, refreshKey]);

  async function handleTransferOwnership() {
    if (!activeTeamId || !transferTarget) return;
    setTransferring(true);
    try {
      await api.teams.transferOwnership(activeTeamId, transferTarget.id);
      toast.success(`Ownership transferred to ${getDisplayName(transferTarget)}`);
      setTransferTarget(null);
      loadAll();
      refreshTeams();
    } catch (err: any) {
      toast.error(err.message || 'Failed to transfer ownership');
    } finally {
      setTransferring(false);
    }
  }

  async function handleDeleteTeam() {
    if (!activeTeamId) return;
    const name = allTeams.find((t) => t.id === activeTeamId)?.name;
    if (
      !(await confirmDialog({
        title: `Delete ${lower}`,
        description: `Delete ${name ? `"${name}"` : `this ${lower}`}? It must not have projects. This action cannot be undone.`,
        confirmText: `Delete ${lower}`,
        destructive: true,
      }))
    ) {
      return;
    }

    try {
      const deletedId = activeTeamId;
      await api.teams.deleteTeam(deletedId);
      const teams = await api.teams.list();
      if (teams.length > 0) {
        const nextTeamId = teams[0].id;
        await api.teams.setActive(nextTeamId);
        setActiveTeamId(nextTeamId);
      } else {
        setActiveTeamId('');
      }
      refreshTeams();
      toast.success(`${noun} deleted`);
      router.push('/dashboard/projects');
    } catch (err: any) {
      toast.error(err.message || 'Failed to delete team');
    }
  }

  async function handleRemove(userId: string, displayName: string) {
    if (!activeTeamId) return;
    if (!(await confirmDialog({ title: 'Remove member', description: `Remove "${displayName}" from this team?`, confirmText: 'Remove', destructive: true }))) return;
    try {
      await api.teams.removeMember(activeTeamId, userId);
      toast.success(`${displayName} removed`);
      loadAll();
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  async function handleCancelInvite(inviteId: string) {
    if (!activeTeamId) return;
    try {
      await api.teams.cancelInvite(activeTeamId, inviteId);
      toast.success('Invite cancelled');
      loadAll();
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  async function handleReInvite(inviteId: string) {
    if (!activeTeamId) return;
    setReinvitingInviteId(inviteId);
    try {
      const res = await api.teams.reInvite(activeTeamId, inviteId);
      toast.success(res.message || 'Reminder email sent');
      // The sent time and the validity window moved: show the new ones.
      const seq = loadSeq.current;
      api.teams
        .listTeamInvites(activeTeamId)
        .then((pi) => {
          if (seq === loadSeq.current) setPendingInvites(pi);
        })
        .catch(() => {});
    } catch (err: any) {
      toast.error(err.message || 'Failed to send reminder email');
    } finally {
      setReinvitingInviteId(null);
    }
  }

  async function handleAccept(inviteId: string) {
    try {
      await api.teams.acceptInvite(inviteId);
      toast.success('Invite accepted');
      loadAll();
      refreshTeams();
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  async function handleDecline(inviteId: string) {
    try {
      await api.teams.declineInvite(inviteId);
      toast.success('Invite declined');
      loadAll();
      refreshTeams();
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  // The tour points at the role menu of the first member the owner can change.
  const firstRoleMemberId = currentUserIsOwner
    ? members.find((x) => x.role !== 'OWNER' && x.id !== currentUserId)?.id
    : undefined;

  return (
    <div className="space-y-6">
      <TeamOAuthCompletion />
      <PageHeader
        title={orgUi ? 'Members & roles' : 'Team Settings'}
        description={<ActiveTeamNote org={org} />}
        actions={
          <>
          <Button variant="outline" size="icon" onClick={loadAll} aria-label="Refresh" title="Refresh">
            <RefreshCw className="h-4 w-4" />
          </Button>
          {hasPermission('canInviteMembers') && (
            <div className="flex items-center gap-2">
              {memberQuota && memberQuota.max !== null && (
                <span
                  className={`text-xs tabular-nums ${memberQuota.count >= memberQuota.max ? 'text-warning-text' : 'text-muted-foreground'}`}
                  title={memberQuota.plan ? `${memberQuota.plan} plan member limit` : 'Plan member limit'}
                >
                  {memberQuota.count}/{memberQuota.max} members
                  {memberQuota.count >= memberQuota.max && (
                    <>
                      {' '}
                      <Link href={billingPlansPath(allTeams.find((t) => t.id === activeTeamId))} className="underline">Upgrade</Link>
                    </>
                  )}
                </span>
              )}
              <Button
                onClick={() => setDialogOpen(true)}
                disabled={!!memberQuota && memberQuota.max !== null && memberQuota.count >= memberQuota.max}
                title={memberQuota && memberQuota.max !== null && memberQuota.count >= memberQuota.max ? 'Member limit reached: upgrade the plan to invite more people' : undefined}
                data-tour="team-invite"
              >
                <Plus className="mr-2 h-4 w-4" />
                Invite
              </Button>
            </div>
          )}
          </>
        }
      />

      {/* Incoming invites */}
      {myInvites.length > 0 && (
        <div className="rounded-lg border border-info-border bg-info-subtle p-4" data-tour="team-my-invites">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
            <Mail className="h-4 w-4 text-muted-foreground" />
            Pending Invites ({myInvites.length})
          </h2>
          <div className="space-y-2">
            {myInvites.map((inv) => (
              <div
                key={inv.id}
                className="flex items-center justify-between rounded-md border bg-card p-3"
              >
                <div>
                  <p className="text-sm font-medium">{inv.organization || inv.teamName}</p>
                  <p className="text-xs text-muted-foreground">
                    Invited by {inv.invitedByFullName || inv.invitedBy}
                    {inv.invitedByEmail ? ` (${inv.invitedByEmail})` : ''}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Invite email: {inv.invitedEmail || 'N/A'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Invite date: {formatDateTime(inv.createdAt)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Valid until:{' '}
                    {inv.expiresAt
                      ? formatDateTime(inv.expiresAt)
                      : 'N/A'}
                  </p>
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant="default"
                    className="h-8"
                    onClick={() => handleAccept(inv.id)}
                  >
                    <Check className="mr-1 h-3.5 w-3.5" />
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8"
                    onClick={() => handleDecline(inv.id)}
                  >
                    <X className="mr-1 h-3.5 w-3.5" />
                    Decline
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Team Name — owner or users with canRenameTeam */}
      {hasPermission('canRenameTeam') && (
        <div className="rounded-lg border bg-card p-4 space-y-3" data-tour="team-name">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold">{noun} Name</h2>
              <p className="text-xs text-muted-foreground">Only the {lower} owner, or roles allowed to rename it below, can change this.</p>
            </div>
            {!editingName && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditingName(true)}
              >
                <Pencil className="mr-1.5 h-3.5 w-3.5" />
                Edit
              </Button>
            )}
          </div>

          {editingName ? (
            <div className="flex items-center gap-2">
              <Input
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveTeamName();
                  if (e.key === 'Escape') cancelEditName();
                }}
                maxLength={60}
                autoFocus
                className="h-9 text-sm"
              />
              <Button
                size="sm"
                onClick={handleSaveTeamName}
                disabled={savingName || !teamName.trim()}
                aria-label="Save name"
                title="Save name"
              >
                {savingName ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={cancelEditName}
                disabled={savingName}
                aria-label="Cancel editing"
                title="Cancel editing"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : (
            <p className="text-sm font-medium">{teamName}</p>
          )}
          {currentUserIsOwner && !allTeams.find((t) => t.id === activeTeamId)?.isPersonal && (
            <div className="pt-2">
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDeleteTeam}
                disabled={members.length === 0}
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                Delete {noun}
              </Button>
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      ) : (
        <>
          {/* Members */}
          <div className="rounded-md border bg-card overflow-hidden">
            <div className="border-b bg-muted/40 px-4 py-2.5 flex items-center gap-2" data-tour="team-members">
              <Users className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-sm font-medium">Members</span>
              <span className="ml-auto text-xs text-muted-foreground">{members.length} member{members.length !== 1 ? 's' : ''}</span>
            </div>

            <div className="divide-y">
              {members.map((m) => {
                const displayName = getDisplayName(m);
                const initials = m.firstName && m.lastName
                  ? `${m.firstName[0]}${m.lastName[0]}`.toUpperCase()
                  : displayName.slice(0, 2).toUpperCase();
                const isOwner = m.role === 'OWNER';
                const isAdmin = m.role === 'ADMIN';
                const currentUserIsOwner = members.some((x) => x.id === currentUserId && x.role === 'OWNER');

                return (
                  <div key={m.id} className="flex items-center gap-3 px-4 py-3">
                    {/* Avatar with optional crown */}
                    <div className="relative shrink-0">
                      <div className="h-10 w-10 rounded-full overflow-hidden ring-2 ring-border">
                        {m.avatarUrl ? (
                          <img src={m.avatarUrl} alt={displayName} className="h-full w-full object-cover" />
                        ) : (
                          <div className="h-full w-full bg-muted flex items-center justify-center text-xs font-semibold text-primary">
                            {initials}
                          </div>
                        )}
                      </div>
                      {isOwner && (
                        <div className="absolute -top-1.5 left-1/2 -translate-x-1/2">
                          <Crown className="h-3.5 w-3.5 text-warning-text" fill="currentColor" />
                        </div>
                      )}
                    </div>

                    {/* Name + email */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium truncate">{displayName}</span>
                        {isOwner && (
                          <Badge className="text-xs h-4 px-1.5 bg-warning-subtle text-warning-text border-warning-border">
                            Owner
                          </Badge>
                        )}
                        {isAdmin && (
                          <Badge className="text-xs h-4 px-1.5 bg-info-subtle text-info-text border-border">
                            Admin
                          </Badge>
                        )}
                        {m.id === currentUserId && (
                          <Badge variant="outline" className="text-xs h-4 px-1.5">
                            You
                          </Badge>
                        )}
                        {(() => {
                          const count = teamProjects.filter((p) => p.createdBy === m.id).length;
                          if (count === 0) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => setUserProjectsDialog({ userId: m.id, name: displayName })}
                              className="inline-flex items-center gap-1 rounded-xs bg-selected px-2 py-0.5 text-xs font-semibold text-primary hover:bg-primary/20 transition-colors cursor-pointer"
                            >
                              {count} project{count !== 1 ? 's' : ''}
                            </button>
                          );
                        })()}
                      </div>
                      <div className="flex items-center gap-1 flex-wrap">
                        <p className="text-xs text-muted-foreground truncate">{m.email}</p>
                        {memberTeamRoles[m.id]?.length > 0 && (
                          <span className="text-xs text-muted-foreground/60">·</span>
                        )}
                        {memberTeamRoles[m.id]?.map((tr) => (
                          <span
                            key={tr.teamName}
                            className={`inline-flex items-center rounded-xs px-1.5 py-0 text-xs font-medium border ${
                              tr.role === 'OWNER'
                                ? 'bg-warning-subtle text-warning-text border-warning-border'
                                : tr.role === 'ADMIN'
                                ? 'bg-info-subtle text-info-text border-border'
                                : 'bg-muted text-muted-foreground border-border'
                            }`}
                          >
                            {tr.teamName}: {tr.role.charAt(0) + tr.role.slice(1).toLowerCase()}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Actions for non-owner members */}
                    {!isOwner && m.id !== currentUserId && (currentUserIsOwner || hasPermission('canRemoveMembers')) && (
                      <div className="flex items-center gap-1 shrink-0">
                        {/* Role change dropdown — owner only */}
                        {currentUserIsOwner && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-xs gap-1"
                                data-tour={m.id === firstRoleMemberId ? 'team-member-role' : undefined}
                              >
                                {isAdmin ? (
                                  <><Shield className="h-3 w-3" />Admin</>
                                ) : (
                                  <><Users className="h-3 w-3" />Member</>
                                )}
                                <ChevronDown className="h-3 w-3" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onClick={async () => {
                                  try {
                                    await api.teams.updateMemberRole(activeTeamId!, m.id, 'ADMIN');
                                    toast.success(`${displayName} is now an Admin`);
                                    loadAll();
                                  } catch (err: any) {
                                    toast.error(err.message);
                                  }
                                }}
                                disabled={isAdmin}
                              >
                                <Shield className="h-3.5 w-3.5 mr-2" />
                                Admin
                                {isAdmin && <Check className="h-3.5 w-3.5 ml-auto" />}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={async () => {
                                  try {
                                    await api.teams.updateMemberRole(activeTeamId!, m.id, 'MEMBER');
                                    toast.success(`${displayName} is now a Member`);
                                    loadAll();
                                  } catch (err: any) {
                                    toast.error(err.message);
                                  }
                                }}
                                disabled={m.role === 'MEMBER'}
                              >
                                <Users className="h-3.5 w-3.5 mr-2" />
                                Member
                                {m.role === 'MEMBER' && <Check className="h-3.5 w-3.5 ml-auto" />}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                        {/* Transfer ownership — owner only */}
                        {currentUserIsOwner && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-muted-foreground hover:text-warning-text"
                            title="Transfer ownership to this member"
                            aria-label="Transfer ownership to this member"
                            onClick={() => setTransferTarget(m)}
                          >
                            <Crown className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {/* Remove member — permission based */}
                        {hasPermission('canRemoveMembers') && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive/60 hover:text-destructive"
                            onClick={() => handleRemove(m.id, displayName)}
                            aria-label={`Remove ${displayName}`}
                            title={`Remove ${displayName}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Pending invites */}
              {pendingInvites.map((inv) => {
                const isEmailOnly = !inv.invitedUser.id;
                return (
                  <div key={inv.id} className="flex items-center gap-3 px-4 py-3 bg-muted/20">
                    {/* Placeholder avatar */}
                    <div className="relative shrink-0">
                      <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center ring-2 ring-border ring-dashed">
                        <Clock className="h-4 w-4 text-muted-foreground" />
                      </div>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-muted-foreground truncate">
                          {inv.invitedUser.email || inv.invitedEmail}
                        </span>
                        {inv.expired ? (
                          <Badge variant="destructive" className="text-xs h-4 px-1.5">Expired</Badge>
                        ) : (
                          <Badge variant="outline" className="text-xs h-4 px-1.5">Pending</Badge>
                        )}
                        {isEmailOnly && (
                          <Badge variant="secondary" className="text-xs h-4 px-1.5">Not registered</Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {inv.expired
                          ? 'Invite expired. Re-invite to send a new one.'
                          : inv.createdAt
                            ? `Invite sent ${formatDateTime(inv.createdAt)}${inv.expiresAt ? ` · valid until ${formatDateTime(inv.expiresAt)}` : ''}`
                            : 'Invite sent'}
                      </p>
                    </div>

                    {hasPermission('canInviteMembers') && (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8"
                        disabled={reinvitingInviteId === inv.id}
                        onClick={() => handleReInvite(inv.id)}
                        title="Send reminder email"
                      >
                        {reinvitingInviteId === inv.id ? (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Mail className="mr-1 h-3.5 w-3.5" />
                        )}
                        Re-invite
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0 text-destructive/60 hover:text-destructive"
                        onClick={() => handleCancelInvite(inv.id)}
                        title="Cancel invite"
                        aria-label="Cancel invite"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {currentUserRole && !currentUserIsOwner && (
            <div className="flex items-center justify-between rounded-lg border p-4">
              <p className="text-xs text-muted-foreground">Leave this {lower}. An owner can invite you again.</p>
              <Button variant="outline" size="sm" onClick={handleLeaveTeam}>Leave {lower}</Button>
            </div>
          )}
        </>
      )}

      <Separator />

      {/* Role Permissions Matrix — owner only */}
      {currentUserIsOwner && activeTeamId && draftPermissions && (
        <div className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold">Role Permissions</h2>
            <p className="text-sm text-muted-foreground">
              Configure what each role can do in this {lower}. Only the {lower} owner can change these settings.
            </p>
          </div>

          <div className="rounded-md border bg-card overflow-hidden" data-tour="team-permissions">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="text-left px-4 py-2.5 font-medium">Permission</th>
                  <th className="text-center px-4 py-2.5 font-medium w-24">
                    <div className="flex items-center justify-center gap-1.5">
                      <Crown className="h-3 w-3 text-warning-text" />
                      Owner
                    </div>
                  </th>
                  <th className="text-center px-4 py-2.5 font-medium w-24">
                    <div className="flex items-center justify-center gap-1.5">
                      <Shield className="h-3 w-3 text-muted-foreground" />
                      Admin
                    </div>
                  </th>
                  <th className="text-center px-4 py-2.5 font-medium w-24">
                    <div className="flex items-center justify-center gap-1.5">
                      <Users className="h-3 w-3 text-muted-foreground" />
                      Member
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {([
                  { key: '', label: `${noun} Settings`, isHeader: true },
                  { key: 'canRenameTeam', label: `Rename ${lower}` },
                  { key: 'canInviteMembers', label: 'Invite & re-invite members' },
                  { key: 'canRemoveMembers', label: 'Remove members' },
                  { key: 'canManageIntegrations', label: 'Manage integrations' },
                  { key: '', label: 'Projects', isHeader: true },
                  { key: 'canCreateProjects', label: 'Create projects' },
                  { key: 'canDeleteProjects', label: 'Delete projects' },
                  { key: 'canRestoreProjects', label: 'Restore deleted projects' },
                  { key: 'canMoveProjects', label: orgUi ? 'Move projects between organizations' : 'Move projects between teams' },
                  { key: '', label: 'Database', isHeader: true },
                  { key: 'canResetDbPassword', label: 'Reset database password' },
                  { key: '', label: 'Billing', isHeader: true },
                  { key: 'canViewBilling', label: 'View billing & invoices' },
                  { key: 'canManageBilling', label: 'Manage plans & payments' },
                ] as Array<{ key: string; label: string; isHeader?: boolean }>).map(({ key, label, isHeader }) => (
                  isHeader ? (
                    <tr key={label} className="bg-muted/20">
                      <td colSpan={4} className="px-4 py-2 text-xs font-semibold text-muted-foreground">{label}</td>
                    </tr>
                  ) : (
                    <tr key={key}>
                      <td className="px-4 py-2.5 pl-6">{label}</td>
                      <td className="text-center px-4 py-2.5">
                        <Check className="h-4 w-4 text-success-text mx-auto" aria-label={`${label}: Owner (always allowed)`} role="img" />
                      </td>
                      {(['ADMIN', 'MEMBER'] as const).map((role) => (
                        <td key={role} className="text-center px-4 py-2.5">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={!!draftPermissions[role]?.[key]}
                            aria-label={`${label}: ${role === 'ADMIN' ? 'Admin' : 'Member'}`}
                            className="mx-auto flex items-center justify-center"
                            onClick={() => {
                              setDraftPermissions((prev) => prev ? {
                                ...prev,
                                [role]: { ...prev[role], [key]: !prev[role][key] },
                              } : prev);
                            }}
                          >
                            {draftPermissions[role]?.[key] ? (
                              <Check className="h-4 w-4 text-success-text" />
                            ) : (
                              <X className="h-4 w-4 text-muted-foreground/30" />
                            )}
                          </button>
                        </td>
                      ))}
                    </tr>
                  )
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={!permsDirty || savingPermissions}
              onClick={async () => {
                if (!activeTeamId || !draftPermissions || !rolePermissions) return;
                setSavingPermissions(true);
                try {
                  for (const role of ['ADMIN', 'MEMBER'] as const) {
                    const draft = draftPermissions[role];
                    const saved = rolePermissions[role];
                    if (JSON.stringify(draft) !== JSON.stringify(saved)) {
                      await api.teams.updateRolePermissions(activeTeamId, role, draft);
                    }
                  }
                  setRolePermissions({ ...draftPermissions });
                  toast.success('Permissions saved');
                } catch (err: any) {
                  toast.error(err.message);
                } finally {
                  setSavingPermissions(false);
                }
              }}
            >
              {savingPermissions ? (
                <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />Saving...</>
              ) : (
                <><Save className="h-3.5 w-3.5 mr-2" />Save Changes</>
              )}
            </Button>
          </div>
        </div>
      )}

      <Separator />

      {/* Integrations Section */}
      {activeTeamId && (
        <TeamIntegrationsSection
          key={activeTeamId}
          teamId={activeTeamId}
          canManage={canManageIntegrations(currentUserRole, rolePermissions)}
          pageReady={!loading}
          refreshKey={refreshKey}
        />
      )}

      {activeTeamId && (
        <InviteDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          teamId={activeTeamId}
          onInvited={loadAll}
        />
      )}

      {/* User Projects Dialog */}
      <Dialog open={!!userProjectsDialog} onOpenChange={(o) => { if (!o) setUserProjectsDialog(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Projects created by {userProjectsDialog?.name}</DialogTitle>
            <DialogDescription>
              {teamProjects.filter((p) => p.createdBy === userProjectsDialog?.userId).length} project(s) in this team
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 overflow-y-auto divide-y">
            {teamProjects
              .filter((p) => p.createdBy === userProjectsDialog?.userId)
              .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setUserProjectsDialog(null);
                    router.push(`/dashboard/projects/${p.id}`);
                  }}
                  className="flex w-full items-center justify-between gap-3 px-2 py-3 text-left hover:bg-muted/50 rounded-lg transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{p.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(p.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                      {p.projectSizeBytes ? ` · ${(Number(p.projectSizeBytes) / 1024 / 1024).toFixed(1)} MB` : ''}
                    </p>
                  </div>
                  <Badge variant="secondary" className={cn('shrink-0 text-xs', projectStatusBadgeClass(p.status))}>
                    {projectStatusLabel(p.status).toUpperCase()}
                  </Badge>
                </button>
              ))}
            {teamProjects.filter((p) => p.createdBy === userProjectsDialog?.userId).length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">No projects found.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Transfer Ownership Confirmation */}
      <Dialog open={!!transferTarget} onOpenChange={(o) => { if (!o) setTransferTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Transfer Ownership</DialogTitle>
            <DialogDescription>
              Are you sure you want to transfer ownership to{' '}
              <strong>
                {transferTarget ? getDisplayName(transferTarget) : ''}
              </strong>?
              <br />
              <span className="text-destructive">You will become a regular member and lose owner privileges.</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTransferTarget(null)} disabled={transferring}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleTransferOwnership}
              disabled={transferring}
            >
              {transferring ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Transferring...</>
              ) : (
                <><Crown className="h-4 w-4 mr-2" />Transfer Ownership</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function InviteDialog({
  open,
  onOpenChange,
  teamId,
  onInvited,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  teamId: string;
  onInvited: () => void;
}) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!emailOk) return;
    setSaving(true);
    try {
      await api.teams.sendInvite(teamId, value.trim());
      toast.success('Invite sent');
      setValue('');
      onOpenChange(false);
      onInvited();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Invite Member</DialogTitle>
          <DialogDescription>
            Enter an email address. If they don't have an account yet,
            they'll receive an email to sign up and join your team.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="inv-user">Email</Label>
            <Input
              id="inv-user"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="user@example.com"
              type="email"
              required
              aria-invalid={value.trim() !== '' && !emailOk}
            />
            {value.trim() !== '' && !emailOk && (
              <p className="text-xs text-destructive">Enter a valid email address.</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !emailOk}>
              {saving ? 'Sending...' : 'Send Invite'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
