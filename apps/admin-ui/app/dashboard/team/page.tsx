'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { useFormatter, useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { integrationErrorMessage } from '@/lib/oauth-errors';
import { PageHeader } from '@/components/ui/page-header';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { GitHubTokenConnect } from '@/components/github-token-connect';
import { TeamOAuthCompletion } from '@/components/team-oauth-completion';
import { getDisplayName } from '@/lib/display-name';
import { GITHUB_INTEGRATION_ANCHOR, INTEGRATIONS_ANCHOR, canManageIntegrations, integrationAnchor } from '@/lib/integration-access';
import type { TeamMember, TeamInvite, PendingInvite, TeamGitHubStatus, TeamVercelStatus, TeamBuildfyioStatus, ProjectListItem } from '@/lib/types';
import { useActiveTeam, useOrgNoun, orgPath, billingPlansPath } from '@/lib/dashboard-context';
import { OrganizationChooser, OrganizationChoiceWait, useOrganizationChoice } from '@/components/organization-chooser';
import { ActiveTeamNote } from '@/components/active-team-note';
import { parseJwt, getAccessToken } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { projectStatusText } from '@/lib/project-status';
import { cn, projectStatusBadgeClass } from '@/lib/utils';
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
import { formatDate, formatDateTime } from '@/lib/format';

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
  const t = useTranslations('team.integrations');
  const tPage = useTranslations('team.page');
  const tErrors = useTranslations('errors');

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
      toast.error(tPage('loadFailed'));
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
      toast.error(errorText(err, tErrors, { fallback: t('gitHubStartFailed') }));
      setConnectingGitHub(false);
    }
  }

  async function handleDisconnectGitHub() {
    if (!(await confirmDialog({ title: t('disconnectGitHub'), description: t('disconnectGitHubConfirm'), confirmText: t('disconnect'), destructive: true }))) return;
    setDisconnectingGitHub(true);
    try {
      await api.teamIntegrations.disconnectGitHub(teamId);
      toast.success(t('gitHubDisconnected'));
      loadStatuses();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
      toast.error(errorText(err, tErrors, { fallback: t('vercelStartFailed') }));
      setConnectingVercel(false);
    }
  }

  async function handleDisconnectVercel() {
    if (!(await confirmDialog({ title: t('disconnectVercel'), description: t('disconnectVercelConfirm'), confirmText: t('disconnect'), destructive: true }))) return;
    setDisconnectingVercel(true);
    try {
      await api.teamIntegrations.disconnectVercel(teamId);
      toast.success(t('vercelDisconnected'));
      loadStatuses();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
      toast.error(errorText(err, tErrors, { fallback: t('buildfyioStartFailed') }));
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
      toast.success(res.user ? t('buildfyioConnectedAs', { user: res.user }) : t('buildfyioConnected'));
      loadStatuses();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('buildfyioConnectFailed') }));
    } finally {
      setConnectingBuildfyio(false);
    }
  }

  async function handleDisconnectBuildfyio() {
    if (!(await confirmDialog({ title: t('disconnectBuildfyio'), description: t('disconnectBuildfyioConfirm'), confirmText: t('disconnect'), destructive: true }))) return;
    setDisconnectingBuildfyio(true);
    try {
      await api.teamIntegrations.disconnectBuildfyio(teamId);
      toast.success(t('buildfyioDisconnected'));
      loadStatuses();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
      <Label htmlFor="team-buildfyio-token" className="text-xs">{t('tokenLabel')}</Label>
      <div className="flex gap-2">
        <Input
          id="team-buildfyio-token"
          type="password"
          autoComplete="off"
          value={buildfyioToken}
          onChange={(e) => setBuildfyioToken(e.target.value)}
          // i18n-lint-disable-next-line -- the prefix of a token, not words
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
            <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />{t('connecting')}</>
          ) : (
            <><Rocket className="h-3.5 w-3.5 mr-2" />{t('connect')}</>
          )}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t.rich('tokenHelp', { readScope: 'read', writeScope: 'env:write', code: (words) => <code>{words}</code> })}
      </p>
    </form>
  );

  return (
    <div id={INTEGRATIONS_ANCHOR} className="space-y-4 scroll-mt-4" data-tour="team-integrations">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('description')}
          </p>
        </div>
        <Button variant="outline" size="icon" className="shrink-0" onClick={loadStatuses} disabled={loading} aria-label={t('refresh')} title={t('refresh')}>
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
                <Github className="h-5 w-5 text-foreground" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">GitHub</span>
                  {githubStatus?.connected && githubStatus.expired ? (
                    <Badge variant="warning" className="text-xs h-4">{t('expired')}</Badge>
                  ) : githubStatus?.connected ? (
                    <Badge variant="success" className="text-xs h-4">{t('connected')}</Badge>
                  ) : (
                    <Badge variant="secondary" className="text-xs h-4">{t('notConnected')}</Badge>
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
                {disconnectingGitHub ? t('disconnecting') : t('disconnectGitHub')}
              </Button>
            ) : (
              <Button
                className="w-full bg-subtle hover:bg-subtle text-foreground"
                size="sm"
                onClick={handleConnectGitHub}
                disabled={connectingGitHub}
              >
                {connectingGitHub ? (
                  <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />{t('redirecting')}</>
                ) : (
                  <><Github className="h-3.5 w-3.5 mr-2" />{githubStatus?.expired ? t('reconnectGitHub') : t('connectGitHub')}</>
                )}
              </Button>
            ))}
            {canManage && (!githubStatus?.connected || githubStatus.expired) && (
              <GitHubTokenConnect teamId={teamId} onConnected={loadStatuses} />
            )}
            {pageReady && !canManage && (!githubStatus?.connected || githubStatus.expired) && (
              <p className="text-xs text-muted-foreground">{githubStatus?.expired ? t('askReconnect') : t('askConnect')}</p>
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
                  {/* i18n-lint-disable-next-line -- a product name */}
                  <span className="font-semibold">Vercel</span>
                  {vercelStatus?.connected ? (
                    <Badge variant="success" className="text-xs h-4">{t('connected')}</Badge>
                  ) : (
                    <Badge variant="secondary" className="text-xs h-4">{t('notConnected')}</Badge>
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
                {disconnectingVercel ? t('disconnecting') : t('disconnectVercel')}
              </Button>
            ) : (
              <Button
                className="w-full"
                size="sm"
                onClick={handleConnectVercel}
                disabled={connectingVercel}
              >
                {connectingVercel ? (
                  <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />{t('redirecting')}</>
                ) : (
                  <><VercelLogo className="h-3.5 w-3.5 mr-2" />{t('connectVercel')}</>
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
                  {/* i18n-lint-disable-next-line -- a product name */}
                  <span className="font-semibold">Buildfyio</span>
                  {buildfyioStatus?.connected ? (
                    <Badge variant="success" className="text-xs h-4">{t('connected')}</Badge>
                  ) : buildfyioReconnect ? (
                    <Badge variant="warning" className="text-xs h-4">{t('reconnectNeeded')}</Badge>
                  ) : (
                    <Badge variant="secondary" className="text-xs h-4">{t('notConnected')}</Badge>
                  )}
                </div>
                {(buildfyioStatus?.connected || buildfyioReconnect) && buildfyioStatus?.user && (
                  <p className="text-xs text-muted-foreground truncate mt-0.5">{buildfyioStatus.user}</p>
                )}
                {buildfyioStatus?.connected && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {buildfyioStatus.method === 'oauth' ? t('connectedOAuth') : t('connectedToken')}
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
                {disconnectingBuildfyio ? t('disconnecting') : t('disconnectBuildfyio')}
              </Button>
            ) : buildfyioOAuth ? (
              <div className="space-y-3">
                {buildfyioReconnect && (
                  <p className="text-xs text-muted-foreground">
                    {t('buildfyioEnded')}
                  </p>
                )}
                <Button
                  className="w-full bg-primary hover:bg-primary/90 text-primary-foreground"
                  size="sm"
                  onClick={handleConnectBuildfyioOAuth}
                  disabled={redirectingBuildfyio}
                >
                  {redirectingBuildfyio ? (
                    <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />{t('redirecting')}</>
                  ) : (
                    <><Rocket className="h-3.5 w-3.5 mr-2" />{buildfyioReconnect ? t('reconnectBuildfyio') : t('connectBuildfyio')}</>
                  )}
                </Button>
                <details className="group">
                  <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                    {t('useToken')}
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
                    {disconnectingBuildfyio ? t('removing') : t('removeConnection')}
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
  const { on: orgUi, org } = useOrgNoun();
  const tPage = useTranslations('team.page');
  const tIncoming = useTranslations('team.incoming');
  const tName = useTranslations('team.name');
  const tDelete = useTranslations('team.delete');
  const tLeave = useTranslations('team.leave');
  const tMembers = useTranslations('team.members');
  const tRemove = useTranslations('team.remove');
  const tPending = useTranslations('team.pending');
  const tPermissions = useTranslations('team.permissions');
  const tProjects = useTranslations('team.projectsDialog');
  const tTransfer = useTranslations('team.transfer');
  const tIntegrations = useTranslations('team.integrations');
  const tIntegrationError = useTranslations('team.integrationError');
  const tRole = useTranslations('organizations.role');
  const tState = useTranslations('common.projectState');
  const tErrors = useTranslations('errors');
  const format = useFormatter();
  const currentUserId = parseJwt(getAccessToken() ?? '')?.sub ?? '';

  // Once the organization pages are on, /dashboard/team is the old address of
  // the active organization's members page: forward there, query string,
  // hash and all (the same component also renders under /dashboard/org/…/members).
  useEffect(() => {
    if (!orgUi || !featuresLoaded || pathname !== '/dashboard/team') return;
    const team = allTeams.find((item) => item.id === activeTeamId);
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
      const { key, reason, cancelled } = integrationErrorMessage(code);
      const message = tIntegrationError(key, { provider, reason });
      if (cancelled) toast.info(message);
      else toast.error(message);
    };
    if (githubConnected === '1') {
      toast.success(tIntegrations('connectedToast', { provider: 'GitHub' }));
      router.replace('/dashboard/team#integrations');
    } else if (githubError) {
      report('GitHub', githubError);
      router.replace('/dashboard/team#integrations');
    } else if (vercelConnected === '1') {
      toast.success(tIntegrations('connectedToast', { provider: 'Vercel' }));
      router.replace('/dashboard/team#integrations');
    } else if (vercelError) {
      report('Vercel', vercelError);
      router.replace('/dashboard/team#integrations');
    } else if (buildfyioConnected === '1') {
      toast.success(tIntegrations('connectedToast', { provider: 'Buildfyio' }));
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
      toast.error(errorText(err, tErrors));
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
    if (!(await confirmDialog({ title: tLeave('title', { org }), description: tLeave('description', { org }), confirmText: tLeave('confirm'), destructive: true }))) return;
    try {
      await api.teams.leave(activeTeamId);
      const teams = await api.teams.list();
      if (teams[0]) {
        await api.teams.setActive(teams[0].id);
        setActiveTeamId(teams[0].id);
      }
      refreshTeams();
      toast.success(tLeave('done', { org }));
      router.push('/dashboard/projects');
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tLeave('failed') }));
    }
  }

  async function handleSaveTeamName() {
    if (!activeTeamId || !teamName.trim()) return;
    setSavingName(true);
    try {
      await api.teams.updateTeam(activeTeamId, teamName.trim());
      toast.success(tName('updated', { org }));
      setEditingName(false);
      refreshTeams();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tName('updateFailed') }));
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
      toast.success(tTransfer('done', { name: getDisplayName(transferTarget) }));
      setTransferTarget(null);
      loadAll();
      refreshTeams();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tTransfer('failed') }));
    } finally {
      setTransferring(false);
    }
  }

  async function handleDeleteTeam() {
    if (!activeTeamId) return;
    const name = allTeams.find((t) => t.id === activeTeamId)?.name;
    if (
      !(await confirmDialog({
        title: tDelete('title', { org }),
        description: name ? tDelete('descriptionNamed', { name }) : tDelete('description', { org }),
        confirmText: tDelete('confirm', { org }),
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
      toast.success(tDelete('done', { org }));
      router.push('/dashboard/projects');
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tDelete('failed') }));
    }
  }

  async function handleRemove(userId: string, displayName: string) {
    if (!activeTeamId) return;
    if (!(await confirmDialog({ title: tRemove('title'), description: tRemove('description', { name: displayName }), confirmText: tRemove('confirm'), destructive: true }))) return;
    try {
      await api.teams.removeMember(activeTeamId, userId);
      toast.success(tRemove('done', { name: displayName }));
      loadAll();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    }
  }

  async function handleCancelInvite(inviteId: string) {
    if (!activeTeamId) return;
    try {
      await api.teams.cancelInvite(activeTeamId, inviteId);
      toast.success(tPending('cancelled'));
      loadAll();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    }
  }

  async function handleReInvite(inviteId: string) {
    if (!activeTeamId) return;
    setReinvitingInviteId(inviteId);
    try {
      await api.teams.reInvite(activeTeamId, inviteId);
      toast.success(tPending('reminderSent'));
      // The sent time and the validity window moved: show the new ones.
      const seq = loadSeq.current;
      api.teams
        .listTeamInvites(activeTeamId)
        .then((pi) => {
          if (seq === loadSeq.current) setPendingInvites(pi);
        })
        .catch(() => {});
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tPending('reminderFailed') }));
    } finally {
      setReinvitingInviteId(null);
    }
  }

  async function handleAccept(inviteId: string) {
    try {
      await api.teams.acceptInvite(inviteId);
      toast.success(tIncoming('accepted'));
      loadAll();
      refreshTeams();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    }
  }

  async function handleDecline(inviteId: string) {
    try {
      await api.teams.declineInvite(inviteId);
      toast.success(tIncoming('declined'));
      loadAll();
      refreshTeams();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
        title={orgUi ? tPage('titleOrg') : tPage('title')}
        description={<ActiveTeamNote org={org} />}
        actions={
          <>
          <Button variant="outline" size="icon" onClick={loadAll} aria-label={tPage('refresh')} title={tPage('refresh')}>
            <RefreshCw className="h-4 w-4" />
          </Button>
          {hasPermission('canInviteMembers') && (
            <div className="flex items-center gap-2">
              {memberQuota && memberQuota.max !== null && (
                <span
                  className={`text-xs tabular-nums ${memberQuota.count >= memberQuota.max ? 'text-warning-text' : 'text-muted-foreground'}`}
                  title={memberQuota.plan ? tPage('planLimitNamed', { plan: memberQuota.plan }) : tPage('planLimit')}
                >
                  {memberQuota.count >= memberQuota.max
                    ? tPage.rich('countFull', {
                        count: memberQuota.count,
                        max: memberQuota.max,
                        upgrade: (words) => (
                          <Link href={billingPlansPath(allTeams.find((t) => t.id === activeTeamId))} className="underline">{words}</Link>
                        ),
                      })
                    : tPage('count', { count: memberQuota.count, max: memberQuota.max })}
                </span>
              )}
              <Button
                onClick={() => setDialogOpen(true)}
                disabled={!!memberQuota && memberQuota.max !== null && memberQuota.count >= memberQuota.max}
                title={memberQuota && memberQuota.max !== null && memberQuota.count >= memberQuota.max ? tPage('limitReached') : undefined}
                data-tour="team-invite"
              >
                <Plus className="mr-2 h-4 w-4" />
                {tPage('invite')}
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
            {tIncoming('title', { count: myInvites.length })}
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
                    {inv.invitedByEmail
                      ? tIncoming('invitedByWithEmail', { name: inv.invitedByFullName || inv.invitedBy, email: inv.invitedByEmail })
                      : tIncoming('invitedBy', { name: inv.invitedByFullName || inv.invitedBy })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {tIncoming('email', { email: inv.invitedEmail || tIncoming('notAvailable') })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {tIncoming('date', { date: formatDateTime(inv.createdAt) })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {tIncoming('validUntil', { date: inv.expiresAt ? formatDateTime(inv.expiresAt) : tIncoming('notAvailable') })}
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
                    {tIncoming('accept')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8"
                    onClick={() => handleDecline(inv.id)}
                  >
                    <X className="mr-1 h-3.5 w-3.5" />
                    {tIncoming('decline')}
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
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">{tName('title', { org })}</h2>
              <p className="text-xs text-muted-foreground">{tName('hint', { org })}</p>
            </div>
            {!editingName && (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => setEditingName(true)}
              >
                <Pencil className="mr-1.5 h-3.5 w-3.5" />
                {tName('edit')}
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
                aria-label={tName('save')}
                title={tName('save')}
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
                aria-label={tName('cancel')}
                title={tName('cancel')}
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
                {tName('delete', { org })}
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
              <span className="text-sm font-medium">{tMembers('title')}</span>
              <span className="ml-auto text-xs text-muted-foreground">{tMembers('count', { count: members.length })}</span>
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
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="max-w-full truncate text-sm font-medium">{displayName}</span>
                        {isOwner && (
                          <Badge className="text-xs h-4 px-1.5 bg-warning-subtle text-warning-text border-warning-border">
                            {tRole('OWNER')}
                          </Badge>
                        )}
                        {isAdmin && (
                          <Badge className="text-xs h-4 px-1.5 bg-info-subtle text-info-text border-border">
                            {tRole('ADMIN')}
                          </Badge>
                        )}
                        {m.id === currentUserId && (
                          <Badge variant="outline" className="text-xs h-4 px-1.5">
                            {tMembers('you')}
                          </Badge>
                        )}
                        {(() => {
                          const count = teamProjects.filter((p) => p.createdBy === m.id).length;
                          if (count === 0) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => setUserProjectsDialog({ userId: m.id, name: displayName })}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-xs bg-selected px-2 py-0.5 text-xs font-semibold text-primary hover:bg-primary/20 transition-colors cursor-pointer"
                            >
                              {tMembers('projects', { count })}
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
                            {tMembers('teamRole', { team: tr.teamName, role: tRole(tr.role as TeamMember['role']) })}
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
                                  <><Shield className="h-3 w-3" />{tRole('ADMIN')}</>
                                ) : (
                                  <><Users className="h-3 w-3" />{tRole('MEMBER')}</>
                                )}
                                <ChevronDown className="h-3 w-3" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onClick={async () => {
                                  try {
                                    await api.teams.updateMemberRole(activeTeamId!, m.id, 'ADMIN');
                                    toast.success(tMembers('madeAdmin', { name: displayName }));
                                    loadAll();
                                  } catch (err: any) {
                                    toast.error(errorText(err, tErrors));
                                  }
                                }}
                                disabled={isAdmin}
                              >
                                <Shield className="h-3.5 w-3.5 mr-2" />
                                {tRole('ADMIN')}
                                {isAdmin && <Check className="h-3.5 w-3.5 ml-auto" />}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={async () => {
                                  try {
                                    await api.teams.updateMemberRole(activeTeamId!, m.id, 'MEMBER');
                                    toast.success(tMembers('madeMember', { name: displayName }));
                                    loadAll();
                                  } catch (err: any) {
                                    toast.error(errorText(err, tErrors));
                                  }
                                }}
                                disabled={m.role === 'MEMBER'}
                              >
                                <Users className="h-3.5 w-3.5 mr-2" />
                                {tRole('MEMBER')}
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
                            title={tMembers('transfer')}
                            aria-label={tMembers('transfer')}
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
                            aria-label={tMembers('remove', { name: displayName })}
                            title={tMembers('remove', { name: displayName })}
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
                          <Badge variant="destructive" className="text-xs h-4 px-1.5">{tPending('expired')}</Badge>
                        ) : (
                          <Badge variant="outline" className="text-xs h-4 px-1.5">{tPending('pending')}</Badge>
                        )}
                        {isEmailOnly && (
                          <Badge variant="secondary" className="text-xs h-4 px-1.5">{tPending('notRegistered')}</Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {inv.expired
                          ? tPending('expiredHint')
                          : !inv.createdAt
                            ? tPending('sent')
                            : inv.expiresAt
                              ? tPending('sentAtValidUntil', { date: formatDateTime(inv.createdAt), until: formatDateTime(inv.expiresAt) })
                              : tPending('sentAt', { date: formatDateTime(inv.createdAt) })}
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
                        title={tPending('remindTitle')}
                      >
                        {reinvitingInviteId === inv.id ? (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Mail className="mr-1 h-3.5 w-3.5" />
                        )}
                        {tPending('reinvite')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0 text-destructive/60 hover:text-destructive"
                        onClick={() => handleCancelInvite(inv.id)}
                        title={tPending('cancel')}
                        aria-label={tPending('cancel')}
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
              <p className="text-xs text-muted-foreground">{tLeave('hint', { org })}</p>
              <Button variant="outline" size="sm" onClick={handleLeaveTeam}>{tLeave('button', { org })}</Button>
            </div>
          )}
        </>
      )}

      <Separator />

      {/* Role Permissions Matrix — owner only */}
      {currentUserIsOwner && activeTeamId && draftPermissions && (
        <div className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold">{tPermissions('title')}</h2>
            <p className="text-sm text-muted-foreground">
              {tPermissions('description', { org })}
            </p>
          </div>

          <div className="relative overflow-x-auto rounded-md border bg-card" data-tour="team-permissions">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="min-w-40 text-left px-4 py-2.5 font-medium">{tPermissions('column')}</th>
                  <th className="w-24 whitespace-nowrap px-4 py-2.5 text-center font-medium">
                    <div className="flex items-center justify-center gap-1.5">
                      <Crown className="h-3 w-3 text-warning-text" />
                      {tRole('OWNER')}
                    </div>
                  </th>
                  <th className="w-24 whitespace-nowrap px-4 py-2.5 text-center font-medium">
                    <div className="flex items-center justify-center gap-1.5">
                      <Shield className="h-3 w-3 text-muted-foreground" />
                      {tRole('ADMIN')}
                    </div>
                  </th>
                  <th className="w-24 whitespace-nowrap px-4 py-2.5 text-center font-medium">
                    <div className="flex items-center justify-center gap-1.5">
                      <Users className="h-3 w-3 text-muted-foreground" />
                      {tRole('MEMBER')}
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {([
                  { key: 'settingsHeader', label: tPermissions('settings', { org }), isHeader: true },
                  { key: 'canRenameTeam', label: tPermissions('rename', { org }) },
                  { key: 'canInviteMembers', label: tPermissions('invite') },
                  { key: 'canRemoveMembers', label: tPermissions('removeMembers') },
                  { key: 'canManageIntegrations', label: tPermissions('integrations') },
                  { key: 'projectsHeader', label: tPermissions('projects'), isHeader: true },
                  { key: 'canCreateProjects', label: tPermissions('createProjects') },
                  { key: 'canDeleteProjects', label: tPermissions('deleteProjects') },
                  { key: 'canRestoreProjects', label: tPermissions('restoreProjects') },
                  { key: 'canMoveProjects', label: tPermissions('moveProjects', { org }) },
                  { key: 'databaseHeader', label: tPermissions('database'), isHeader: true },
                  { key: 'canResetDbPassword', label: tPermissions('resetPassword') },
                  { key: 'billingHeader', label: tPermissions('billing'), isHeader: true },
                  { key: 'canViewBilling', label: tPermissions('viewBilling') },
                  { key: 'canManageBilling', label: tPermissions('manageBilling') },
                ] as Array<{ key: string; label: string; isHeader?: boolean }>).map(({ key, label, isHeader }) => (
                  isHeader ? (
                    <tr key={key} className="bg-muted/20">
                      <td colSpan={4} className="px-4 py-2 text-xs font-semibold text-muted-foreground">{label}</td>
                    </tr>
                  ) : (
                    <tr key={key}>
                      <td className="px-4 py-2.5 pl-6">{label}</td>
                      <td className="text-center px-4 py-2.5">
                        <Check className="h-4 w-4 text-success-text mx-auto" aria-label={tPermissions('ownerAlways', { permission: label })} role="img" />
                      </td>
                      {(['ADMIN', 'MEMBER'] as const).map((role) => (
                        <td key={role} className="text-center px-4 py-2.5">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={!!draftPermissions[role]?.[key]}
                            aria-label={tPermissions('roleSwitch', { permission: label, role })}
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
                  toast.success(tPermissions('saved'));
                } catch (err: any) {
                  toast.error(errorText(err, tErrors));
                } finally {
                  setSavingPermissions(false);
                }
              }}
            >
              {savingPermissions ? (
                <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />{tPermissions('saving')}</>
              ) : (
                <><Save className="h-3.5 w-3.5 mr-2" />{tPermissions('save')}</>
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
            <DialogTitle>{tProjects('title', { name: userProjectsDialog?.name ?? '' })}</DialogTitle>
            <DialogDescription>
              {tProjects('count', { count: teamProjects.filter((p) => p.createdBy === userProjectsDialog?.userId).length })}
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
                      {formatDate(p.createdAt)}
                      {p.projectSizeBytes ? ` · ${tProjects('size', { size: format.number(Number(p.projectSizeBytes) / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }) })}` : ''}
                    </p>
                  </div>
                  <Badge variant="secondary" className={cn('shrink-0 text-xs', projectStatusBadgeClass(p.status))}>
                    {projectStatusText(p.status, tState)}
                  </Badge>
                </button>
              ))}
            {teamProjects.filter((p) => p.createdBy === userProjectsDialog?.userId).length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">{tProjects('empty')}</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Transfer Ownership Confirmation */}
      <Dialog open={!!transferTarget} onOpenChange={(o) => { if (!o) setTransferTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tTransfer('title')}</DialogTitle>
            <DialogDescription>
              {tTransfer.rich('confirm', {
                name: transferTarget ? getDisplayName(transferTarget) : '',
                strong: (words) => <strong>{words}</strong>,
              })}
              <br />
              <span className="text-destructive">{tTransfer('warning')}</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTransferTarget(null)} disabled={transferring}>
              {tTransfer('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={handleTransferOwnership}
              disabled={transferring}
            >
              {transferring ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{tTransfer('submitting')}</>
              ) : (
                <><Crown className="h-4 w-4 mr-2" />{tTransfer('submit')}</>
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
  const t = useTranslations('team.inviteDialog');
  const tErrors = useTranslations('errors');
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!emailOk) return;
    setSaving(true);
    try {
      await api.teams.sendInvite(teamId, value.trim());
      toast.success(t('sent'));
      setValue('');
      onOpenChange(false);
      onInvited();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {t('description')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="inv-user">{t('email')}</Label>
            <Input
              id="inv-user"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              // i18n-lint-disable-next-line -- a sample address
              placeholder="user@example.com"
              type="email"
              required
              aria-invalid={value.trim() !== '' && !emailOk}
            />
            {value.trim() !== '' && !emailOk && (
              <p className="text-xs text-destructive">{t('invalidEmail')}</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={saving || !emailOk}>
              {saving ? t('sending') : t('send')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
