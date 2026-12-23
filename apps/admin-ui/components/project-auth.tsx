'use client';

import { copyText } from '@/lib/copy-text';
import { senderEmailError, smtpFieldErrors } from '@/lib/smtp-form';
import { useEscape } from '@/lib/keyboard';
import { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { latestRequest, uniqueById } from '@/lib/latest-request';
import { api } from '@/lib/api';
import { useLiveProjectRefresh } from '@/lib/use-live-refresh';
import type { RealmInfo, RealmUser, RealmUserDetail, RealmSession, RealmSessionFull, MfaUser, RealmPolicies, ProjectAuthConfig, AuthUsersTableStatus } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton, TableSkeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Bot,
  Check,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Info,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  RotateCcw,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Smartphone,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { formatDate, formatDateTime } from '@/lib/format';
import { hostedLoginInfo, type HostedLoginInfo } from '@/lib/hosted-login';
import { FormSelect } from '@/components/ui/form-select';

function fmtTs(ts?: number | null) {
  return ts ? formatDateTime(ts) : '—';
}
function fmtDateOnly(ts?: number | null) {
  return ts ? formatDate(ts) : '—';
}

interface ProjectAuthProps {
  projectId: string;
}

type TabId = 'users' | 'sessions' | 'mfa' | 'policies' | 'settings' | 'providers' | 'email';

export function ProjectAuth({ projectId }: ProjectAuthProps) {
  const [activeTab, setActiveTab] = useState<TabId>('users');
  const [realm, setRealm] = useState<RealmInfo | null>(null);
  const [users, setUsers] = useState<RealmUser[]>([]);
  const [config, setConfig] = useState<ProjectAuthConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [r, u, c] = await Promise.all([
        api.projects.realmInfo(projectId),
        api.projects.realmUsers(projectId, { max: USERS_PAGE }),
        api.projects.getAuthConfig(projectId),
      ]);
      setRealm(r);
      setUsers(u);
      setConfig(c);
      setLoadError(null);
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load authentication');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  const repairRealm = useCallback(async () => {
    setRepairing(true);
    try {
      const res = await api.projects.repairRealm(projectId).catch(async (err: any) => {
        if (err?.code !== 'realm_reset_required') throw err;
        const ok = await confirmDialog({
          title: 'Replace the authentication realm?',
          description:
            'The realm exists but does not work. Replacing it removes every user of this project: they have to sign up again. This cannot be undone. Your API keys stay the same.',
          confirmText: 'Replace and remove users',
          destructive: true,
        });
        return ok ? api.projects.repairRealm(projectId, { resetUsers: true }) : null;
      });
      if (!res) return;
      toast.success(res.message || 'Authentication repaired');
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'Repair failed');
    } finally {
      setRepairing(false);
    }
  }, [projectId, loadAll]);

  const [purging, setPurging] = useState(false);
  const purgeAnonymous = useCallback(async () => {
    setPurging(true);
    try {
      const preview = await api.projects.purgeAnonymousUsers(projectId, { olderThanDays: 30, dryRun: true });
      if (preview.matched === 0) {
        toast.info('No anonymous users older than 30 days');
        return;
      }
      const ok = await confirmDialog({
        title: 'Purge anonymous users',
        description: `Delete ${preview.matched} anonymous user${preview.matched === 1 ? '' : 's'} created more than 30 days ago? Their sessions have already expired. This cannot be undone.`,
        destructive: true,
      });
      if (!ok) return;
      const result = await api.projects.purgeAnonymousUsers(projectId, { olderThanDays: 30 });
      toast.success(`Deleted ${result.deleted} anonymous user${result.deleted === 1 ? '' : 's'}`);
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'Purge failed');
    } finally {
      setPurging(false);
    }
  }, [projectId, loadAll]);

  useLiveProjectRefresh(projectId, ['auth.'], loadAll);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  if (loading) {
    // The page's own shape while it loads: title, the three stat cards, the tabs and an
    // 8-row users table, so nothing moves when the realm and users arrive.
    return (
      <div className="space-y-6">
        <PageHeader title="Authentication" />
        <div className="grid gap-4 sm:grid-cols-3" aria-hidden>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex h-[108px] flex-col gap-3 rounded-lg border bg-card p-4">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-3 w-16" />
            </div>
          ))}
        </div>
        <div className="flex gap-4 border-b pb-3" aria-hidden>
          {[52, 64, 36, 56, 56, 64, 44].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: w }} />)}
        </div>
        <TableSkeleton rows={8} columns={6} label="Loading users…" />
      </div>
    );
  }

  if (loadError && !realm) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <div className="rounded-lg border border-danger/30 bg-danger/5 p-6 text-center">
          <ShieldCheck className="mx-auto mb-3 h-8 w-8 text-danger-text" />
          <h2 className="text-base font-semibold">Authentication service unavailable</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            This project&apos;s authentication could not be loaded. This is often
            temporary, so try again first. If it stays this way, repair it: your
            users are kept, and you are asked before anything is removed.
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <Button variant="outline" onClick={() => loadAll()} disabled={repairing}>
              Retry
            </Button>
            <Button onClick={repairRealm} disabled={repairing}>
              {repairing ? 'Repairing…' : 'Repair authentication'}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const tabs: { id: TabId; label: string; icon: React.ReactNode; tourAnchor?: string }[] = [
    { id: 'users', label: 'Users', icon: <Users className="h-3.5 w-3.5" /> },
    { id: 'sessions', label: 'Sessions', icon: <Monitor className="h-3.5 w-3.5" /> },
    { id: 'mfa', label: 'MFA', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    { id: 'policies', label: 'Policies', icon: <Lock className="h-3.5 w-3.5" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5" />, tourAnchor: 'project-auth-tab-settings' },
    { id: 'providers', label: 'Providers', icon: <KeyRound className="h-3.5 w-3.5" />, tourAnchor: 'project-auth-tab-providers' },
    { id: 'email', label: 'Email', icon: <Mail className="h-3.5 w-3.5" />, tourAnchor: 'project-auth-tab-email' },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Authentication"
        actions={
        <>
          <Button variant="outline" size="icon" onClick={loadAll} aria-label="Refresh" title="Refresh">
            <RefreshCw className="h-4 w-4" />
          </Button>
          {activeTab === 'users' && users.some((u) => u.isAnonymous) && (
            <Button variant="outline" onClick={purgeAnonymous} disabled={purging} title="Delete anonymous users created more than 30 days ago">
              <Trash2 className="mr-2 h-4 w-4" />
              {purging ? 'Purging…' : 'Purge anonymous'}
            </Button>
          )}
          {activeTab === 'users' && (
            <Button onClick={() => setDialogOpen(true)} data-tour="project-auth-add-user">
              <Plus className="mr-2 h-4 w-4" />
              Add User
            </Button>
          )}
        </>
        }
      />

      {/* Realm stats */}
      {realm && (
        <div className="basefyio-grid-row-hover grid gap-4 sm:grid-cols-3" data-tour="project-auth-stats">
          <div className="rounded-lg border bg-card p-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Shield className="h-4 w-4" />
              Realm
            </div>
            <p className="mt-1 break-all text-title-sm">{realm.name}</p>
            <Badge variant={realm.enabled ? 'default' : 'secondary'} className="mt-1">
              {realm.enabled ? 'Enabled' : 'Disabled'}
            </Badge>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Users className="h-4 w-4" />
              Users
            </div>
            <p className="mt-1 text-3xl font-semibold">{realm.userCount}</p>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <div className="text-sm text-muted-foreground">SDK Auth Endpoints</div>
            <div className="mt-2 space-y-1 text-sm">
              <p>Signup: <Badge variant="outline" className="ml-1 font-mono text-xs">POST /rest/v1/auth/signup</Badge></p>
              <p>Signin: <Badge variant="outline" className="ml-1 font-mono text-xs">POST /rest/v1/auth/signin</Badge></p>
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="overflow-x-auto border-b">
        <nav className="-mb-px flex min-w-max gap-4" data-tour="project-auth-tabs">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              data-tour={tab.tourAnchor}
              onClick={() => setActiveTab(tab.id)}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-1 pb-3 text-sm font-medium transition-colors ${
                activeTab === tab.id
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab content */}
      {activeTab === 'users' && (
        <UsersTab
          users={users}
          total={realm?.userCount ?? null}
          projectId={projectId}
          onRefresh={loadAll}
        />
      )}
      {activeTab === 'sessions' && <SessionsTab projectId={projectId} />}
      {activeTab === 'mfa' && <MfaTab projectId={projectId} />}
      {activeTab === 'policies' && <PoliciesTab projectId={projectId} />}
      {activeTab === 'settings' && config && (
        <SettingsTab projectId={projectId} config={config} onSaved={setConfig} />
      )}
      {activeTab === 'providers' && config && (
        <ProvidersTab projectId={projectId} config={config} onSaved={setConfig} />
      )}
      {activeTab === 'email' && config && (
        <EmailTab projectId={projectId} config={config} onSaved={setConfig} />
      )}

      <CreateUserDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        projectId={projectId}
        onCreated={loadAll}
      />
    </div>
  );
}

/* ────────────────────────────────────────────────────── Users Tab */
/** Users fetched per request; the sign-in server answers at most this many at a time. */
const USERS_PAGE = 100;

function UsersTab({
  users: firstPage,
  total,
  projectId,
  onRefresh,
}: {
  users: RealmUser[];
  total: number | null;
  projectId: string;
  onRefresh: () => void;
}) {
  // The search runs on the server, over every user of the project — not only the page shown.
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<RealmUser[] | null>(null);
  const [more, setMore] = useState<RealmUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [anonOnly, setAnonOnly] = useState(false);
  const term = query.trim();
  // Raised after an edit, so that the search is asked again.
  const [revision, setRevision] = useState(0);
  const [morePages] = useState(latestRequest);
  const [lastPageFull, setLastPageFull] = useState(true);

  useEffect(() => {
    // An answer for the next page of the old list must not end up under the new one.
    morePages.next();
    setLoadingMore(false);
    setLastPageFull(true);
    setMore([]);
    if (!term) {
      setResults(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      api.projects
        .realmUsers(projectId, { search: term, max: USERS_PAGE })
        .then((r) => {
          if (cancelled) return;
          setResults(r);
          setLastPageFull(r.length >= USERS_PAGE);
        })
        .catch((err: any) => !cancelled && toast.error(err?.message || 'Search failed'))
        .finally(() => !cancelled && setSearching(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [term, projectId, revision, morePages]);

  const base = term ? results ?? [] : firstPage;
  const all = uniqueById([...base, ...more]);
  const users = anonOnly ? all.filter((u) => u.isAnonymous) : all;
  const hasMore = term
    ? base.length > 0 && lastPageFull
    : total == null
      ? firstPage.length >= USERS_PAGE && lastPageFull
      : lastPageFull && all.length < total;

  async function loadMore() {
    const isNewest = morePages.next();
    setLoadingMore(true);
    try {
      const next = await api.projects.realmUsers(projectId, {
        search: term || undefined,
        first: all.length,
        max: USERS_PAGE,
      });
      if (!isNewest()) return;
      setMore((m) => [...m, ...next]);
      setLastPageFull(next.length >= USERS_PAGE);
    } catch (err: any) {
      if (isNewest()) toast.error(err?.message || 'Could not load more users');
    } finally {
      if (isNewest()) setLoadingMore(false);
    }
  }

  const [editingUser, setEditingUser] = useState<RealmUser | null>(null);
  const [resetingUser, setResetingUser] = useState<RealmUser | null>(null);
  const [viewingUser, setViewingUser] = useState<RealmUser | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  /** Takes a deleted user out of the search results and the further pages; the first page is loaded again. */
  function dropUser(userId: string) {
    const others = (list: RealmUser[]) => list.filter((u) => u.id !== userId);
    setResults((list) => list && others(list));
    setMore(others);
    onRefresh();
  }

  async function handleDelete(userId: string, email: string) {
    if (!(await confirmDialog({ title: 'Delete user', description: `Delete user "${email}"?`, destructive: true }))) return;
    try {
      await api.projects.deleteRealmUser(projectId, userId);
      toast.success('User deleted');
      dropUser(userId);
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  async function copyId(id: string) {
    if (!(await copyText(id))) return;
    setCopiedId(id);
    setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1500);
  }

  if (firstPage.length === 0 && !term) {
    return (
      <div className="flex h-40 flex-col items-center justify-center rounded-lg border border-dashed">
        <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-md text-brand-text" aria-hidden><Users className="h-6 w-6" /></span>
        <p className="font-medium">No users yet</p>
        <p className="text-sm text-muted-foreground">
          Users can sign up via SDK or be added manually above.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3" data-tour="project-auth-search">
        <div className="relative w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by e-mail, name or username"
            aria-label="Search users"
            className="pl-8"
          />
        </div>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={anonOnly} onChange={(e) => setAnonOnly(e.target.checked)} />
          Anonymous only
        </label>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {searching
            ? 'Searching…'
            : term
              ? `${users.length}${hasMore ? '+' : ''} matching`
              : total != null
                ? `Showing ${users.length} of ${total}`
                : `${users.length} users`}
        </span>
      </div>

      {term && !searching && users.length === 0 ? (
        <div className="rounded-md border px-4 py-8 text-center text-sm text-muted-foreground">
          No users match “{term}”.
        </div>
      ) : (
      <div className="rounded-md border overflow-x-auto">
        <table className="w-full text-sm">
          <thead data-tour="project-auth-user-list">
            <tr className="border-b bg-muted/50">
              <th className="px-4 py-2 text-left font-medium">User</th>
              <th className="px-4 py-2 text-left font-medium">UID</th>
              <th className="px-4 py-2 text-left font-medium">Phone</th>
              <th className="px-4 py-2 text-left font-medium">Confirmed</th>
              <th className="min-w-[120px] whitespace-nowrap px-4 py-2 text-left font-medium">Created</th>
              <th className="px-4 py-2 text-left font-medium">Status</th>
              <th className="sticky right-0 bg-muted px-4 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr
                key={u.id}
                className="border-b last:border-0 cursor-pointer hover:bg-muted/40"
                onClick={() => setViewingUser(u)}
              >
                <td className="px-4 py-2">
                  <div className="flex items-center gap-2 font-medium">
                    {u.email}
                    {u.isAnonymous && (
                      <Badge variant="outline" className="text-xs" title="Created by anonymous sign-in; no real email">
                        Anonymous
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {[u.firstName, u.lastName].filter(Boolean).join(' ') || '—'}
                  </div>
                </td>
                <td className="px-4 py-2">
                  <button
                    type="button"
                    className="flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground"
                    title="Copy user ID"
                    onClick={(e) => { e.stopPropagation(); copyId(u.id); }}
                  >
                    {u.id.slice(0, 8)}…
                    {copiedId === u.id ? <Check className="h-3 w-3 text-success-text" /> : <Copy className="h-3 w-3" />}
                  </button>
                </td>
                <td className="px-4 py-2 text-muted-foreground">{u.phoneNumber || '—'}</td>
                <td className="px-4 py-2">
                  {u.emailVerified ? (
                    <Badge variant="default" className="bg-success/15 text-success-text hover:bg-success/15">Confirmed</Badge>
                  ) : (
                    <Badge variant="secondary">Unconfirmed</Badge>
                  )}
                </td>
                <td className="min-w-[120px] whitespace-nowrap px-4 py-2 text-muted-foreground">{fmtDateOnly(u.createdTimestamp)}</td>
                <td className="px-4 py-2">
                  <Badge variant={u.enabled ? 'default' : 'secondary'}>
                    {u.enabled ? 'Active' : 'Disabled'}
                  </Badge>
                </td>
                <td className="sticky right-0 bg-card px-4 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-end gap-1">
                    <Button variant="ghost" size="icon" className="h-8 w-8" title="View details" onClick={() => setViewingUser(u)}>
                      <Eye className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" title="Edit user" onClick={() => setEditingUser(u)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    {!u.isAnonymous && (
                      <Button variant="ghost" size="icon" className="h-8 w-8" title="Reset password" onClick={() => setResetingUser(u)}>
                        <KeyRound className="h-4 w-4" />
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" title="Delete user" onClick={() => handleDelete(u.id, u.email)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}

      {hasMore && (
        <div className="mt-3 flex justify-center">
          <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      {viewingUser && (
        <UserDetailDrawer
          user={viewingUser}
          projectId={projectId}
          onClose={() => setViewingUser(null)}
          onEdit={() => { setEditingUser(viewingUser); setViewingUser(null); }}
          onReset={() => { setResetingUser(viewingUser); setViewingUser(null); }}
          onDeleted={() => { setViewingUser(null); dropUser(viewingUser.id); }}
        />
      )}

      {editingUser && (
        <EditUserDialog
          open={!!editingUser}
          user={editingUser}
          projectId={projectId}
          onOpenChange={(o) => { if (!o) setEditingUser(null); }}
          onSaved={() => { setEditingUser(null); setRevision((n) => n + 1); onRefresh(); }}
        />
      )}

      {resetingUser && (
        <ResetPasswordDialog
          open={!!resetingUser}
          user={resetingUser}
          projectId={projectId}
          onOpenChange={(o) => { if (!o) setResetingUser(null); }}
          onDone={() => setResetingUser(null)}
        />
      )}
    </>
  );
}

/* ──────────────────────────────────────────── User Detail Drawer */
function UserDetailDrawer({
  user,
  projectId,
  onClose,
  onEdit,
  onReset,
  onDeleted,
}: {
  user: RealmUser;
  projectId: string;
  onClose: () => void;
  onEdit: () => void;
  onReset: () => void;
  onDeleted: () => void;
}) {
  const [detail, setDetail] = useState<RealmUserDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDetail(await api.projects.realmUserDetail(projectId, user.id));
    } catch (err: any) {
      toast.error(err.message || 'Failed to load user');
    } finally {
      setLoading(false);
    }
  }, [projectId, user.id]);

  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<any>, ok: string) {
    setBusy(true);
    try { await fn(); toast.success(ok); await load(); }
    catch (err: any) { toast.error(err.message); }
    finally { setBusy(false); }
  }

  const sessions = detail?.sessions || [];

  const [confirming, setConfirming] = useState(false);
  // While the delete confirmation is open, Escape belongs to it, not to this panel.
  useEscape(onClose, !confirming);

  async function handleDeleteUser() {
    setConfirming(true);
    let ok = false;
    try {
      ok = await confirmDialog({ title: 'Delete user', description: `Delete user "${user.email}"?`, destructive: true });
    } finally {
      setConfirming(false);
    }
    if (!ok) return;
    setBusy(true);
    try {
      await api.projects.deleteRealmUser(projectId, user.id);
      toast.success('User deleted');
      // Close without refetching: the user no longer exists.
      onDeleted();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex justify-end" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative h-full w-full max-w-md overflow-y-auto border-l bg-background">
        <div className="flex items-center justify-between border-b px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{[user.firstName, user.lastName].filter(Boolean).join(' ') || user.email}</h2>
            <p className="truncate text-xs text-muted-foreground">{user.email}</p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
        </div>

        {loading || !detail ? (
          <div className="flex h-40 items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : (
          <div className="space-y-6 p-5">
            {/* Overview */}
            <section className="space-y-2 text-sm">
              <DetailRow label="User UID" value={
                <button type="button" className="flex items-center gap-1 font-mono text-xs hover:text-foreground"
                  onClick={() => void copyText(detail.id, 'Copied')}>
                  {detail.id} <Copy className="h-3 w-3" />
                </button>
              } />
              <DetailRow label="Email confirmed" value={detail.emailVerified
                ? <span className="text-success-text">Yes</span>
                : <span className="text-warning-text">No</span>} />
              <DetailRow label="Phone" value={detail.phoneNumber || '—'} />
              {detail.phoneNumber && (
                <DetailRow label="Phone verified" value={detail.phoneVerified
                  ? <span className="text-success-text">Yes</span>
                  : <span className="text-warning-text">No</span>} />
              )}
              <DetailRow label="Status" value={detail.enabled ? 'Active' : 'Disabled'} />
              <DetailRow label="Created" value={fmtTs(detail.createdTimestamp)} />
              <DetailRow label="Last signed in" value={fmtTs(detail.lastSignIn)} />
              <DetailRow label="Active sessions" value={String(detail.sessionCount)} />
            </section>

            {/* Providers */}
            <section>
              <h3 className="mb-2 text-xs font-semibold text-muted-foreground">Sign-in providers</h3>
              <div className="flex flex-wrap gap-2">
                {user.isAnonymous ? (
                  <Badge variant="secondary">Anonymous</Badge>
                ) : (
                  detail.providers.map((p) => (
                    <Badge key={p} variant="secondary" className="capitalize">{p}</Badge>
                  ))
                )}
              </div>
            </section>

            {/* Actions */}
            <section className="grid grid-cols-2 gap-2">
              <Button variant="outline" size="sm" onClick={onEdit}><Pencil className="mr-2 h-3.5 w-3.5" />Edit</Button>
              {user.isAnonymous ? (
                <p className="col-span-2 text-xs text-muted-foreground">Anonymous user: no real e-mail or password. Recovery and verification mails are unavailable until it is upgraded to a real account.</p>
              ) : (
                <>
                  <Button variant="outline" size="sm" onClick={onReset}><KeyRound className="mr-2 h-3.5 w-3.5" />Set password</Button>
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => act(() => api.projects.sendRealmUserRecovery(projectId, user.id), 'Recovery email sent')}>
                <Mail className="mr-2 h-3.5 w-3.5" />Send recovery
              </Button>
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => act(() => api.projects.sendRealmUserVerification(projectId, user.id), 'Verification email sent')}>
                <Mail className="mr-2 h-3.5 w-3.5" />Send verify
              </Button>
                </>
              )}
              {!user.isAnonymous && (
                <div className="col-span-2 space-y-1.5">
                  {detail?.mfa && (
                    <p className="text-xs text-muted-foreground" data-testid="mfa-state">
                      {detail.mfa.enrolled
                        ? 'MFA: set up'
                        : detail.mfa.enrollmentRequired
                          ? 'MFA: required, not set up yet. The user is asked at the next sign-in.'
                          : 'MFA: not set up, not required'}
                    </p>
                  )}
                  {detail?.mfa?.enrollmentRequired && !detail.mfa.enrolled ? (
                    <Button variant="outline" size="sm" className="w-full" disabled={busy}
                      onClick={() => act(() => api.projects.requireRealmUserMfa(projectId, user.id, false), 'MFA requirement removed')}>
                      <ShieldCheck className="mr-2 h-3.5 w-3.5" />Remove MFA requirement
                    </Button>
                  ) : !detail?.mfa?.enrolled ? (
                    <Button variant="outline" size="sm" className="w-full" disabled={busy}
                      onClick={() => act(() => api.projects.requireRealmUserMfa(projectId, user.id, true), 'User must set up MFA at next login')}>
                      <ShieldCheck className="mr-2 h-3.5 w-3.5" />Require MFA enrollment
                    </Button>
                  ) : null}
                </div>
              )}
            </section>

            {/* Sessions */}
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-muted-foreground">Sessions</h3>
                {sessions.length > 0 && (
                  <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy}
                    onClick={() => act(() => api.projects.logoutRealmUser(projectId, user.id), 'Signed out of all sessions')}>
                    <LogOut className="mr-1 h-3.5 w-3.5" />Sign out all
                  </Button>
                )}
              </div>
              {sessions.length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">No active sessions</p>
              ) : (
                <div className="space-y-2">
                  {sessions.map((s: RealmSession) => (
                    <div key={s.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-medium">
                          <Globe className="h-3.5 w-3.5 text-muted-foreground" />{s.ipAddress || 'unknown IP'}
                          {s.location && <span className="font-normal text-muted-foreground">· {s.location}</span>}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
                          <Monitor className="h-3 w-3" />
                          {(s.clients || []).join(', ') || '—'} · last {fmtTs(s.lastAccess)}
                        </div>
                      </div>
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy}
                        onClick={async () => {
                          const ok = await confirmDialog({
                            title: 'Revoke session',
                            description: `Sign ${user.email ? `"${user.email}"` : 'this user'} out of this session? Its refresh token stops working at once.`,
                            destructive: true,
                          });
                          if (ok) await act(() => api.projects.revokeRealmUserSession(projectId, user.id, s.id), 'Session revoked');
                        }}>
                        Revoke
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Danger */}
            <section className="border-t pt-4">
              <Button variant="destructive" size="sm" className="w-full" disabled={busy}
                onClick={handleDeleteUser}>
                <Trash2 className="mr-2 h-3.5 w-3.5" />Delete user
              </Button>
            </section>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}

/* ──────────────────────────────────────────────────────── Sessions Tab */
function SessionsTab({ projectId }: { projectId: string }) {
  const [sessions, setSessions] = useState<RealmSessionFull[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setSessions(await api.projects.realmSessions(projectId)); }
    catch (err: any) { toast.error(err.message); }
    finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  async function revoke(id: string, who?: string) {
    const ok = await confirmDialog({
      title: 'Revoke session',
      description: `Sign ${who ? `"${who}"` : 'this user'} out of this session? Its refresh token stops working at once.`,
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try { await api.projects.revokeRealmSession(projectId, id); toast.success('Session revoked'); await load(); }
    catch (err: any) { toast.error(err.message); }
    finally { setBusy(false); }
  }

  if (loading) {
    return <div className="flex h-32 items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" /></div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{sessions.length} active session{sessions.length === 1 ? '' : 's'} across all users</p>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="mr-2 h-3.5 w-3.5" />Refresh</Button>
      </div>
      {sessions.length === 0 ? (
        <div className="flex h-40 flex-col items-center justify-center rounded-lg border border-dashed">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-md text-brand-text" aria-hidden><Monitor className="h-6 w-6" /></span>
          <p className="font-medium">No active sessions</p>
        </div>
      ) : (
        <div className="rounded-md border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-4 py-2 text-left font-medium">User</th>
                <th className="px-4 py-2 text-left font-medium">IP</th>
                <th className="px-4 py-2 text-left font-medium">Location</th>
                <th className="px-4 py-2 text-left font-medium">Clients</th>
                <th className="px-4 py-2 text-left font-medium">Started</th>
                <th className="px-4 py-2 text-left font-medium">Last access</th>
                <th className="sticky right-0 bg-muted px-4 py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="px-4 py-2 font-medium">{s.username || s.userId || '—'}</td>
                  <td className="px-4 py-2 text-muted-foreground">{s.ipAddress || '—'}</td>
                  <td className="px-4 py-2 text-muted-foreground">{s.location || '—'}</td>
                  <td className="px-4 py-2 text-muted-foreground">{(s.clients || []).join(', ') || '—'}</td>
                  <td className="px-4 py-2 text-muted-foreground">{fmtTs(s.start)}</td>
                  <td className="px-4 py-2 text-muted-foreground">{fmtTs(s.lastAccess)}</td>
                  <td className="sticky right-0 bg-card px-4 py-2 text-right">
                    <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy} onClick={() => revoke(s.id, s.username || s.userId || undefined)}>Revoke</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ──────────────────────────────────────────────────────── MFA Tab */
function MfaTab({ projectId }: { projectId: string }) {
  const [users, setUsers] = useState<MfaUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setUsers(await api.projects.realmMfaUsers(projectId)); }
    catch (err: any) { toast.error(err.message); }
    finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  async function removeFactor(userId: string, credentialId: string, email: string, source?: string) {
    if (!(await confirmDialog({ title: 'Reset MFA', description: `Remove this MFA factor for "${email}"? They will need to re-enroll.`, destructive: true }))) return;
    setBusy(true);
    try {
      if (source === 'basefyio') await api.projects.removeRealmUserAppMfa(projectId, userId);
      else await api.projects.removeRealmUserMfa(projectId, userId, credentialId);
      toast.success('MFA factor removed');
      await load();
    }
    catch (err: any) { toast.error(err.message); }
    finally { setBusy(false); }
  }

  if (loading) {
    return <div className="flex h-32 items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" /></div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 rounded-lg border border-info-border bg-info-subtle p-4 text-sm text-info-text">
        <Info className="h-4 w-4 shrink-0" />
        <p>Users with an enrolled MFA factor: authenticator apps enrolled through the SDK (client.auth.enrollMfa) and factors set up in the hosted login (authenticator app / security key). Removing a factor forces re-enrollment on next login.</p>
      </div>
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{users.length} user{users.length === 1 ? '' : 's'} with MFA</p>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="mr-2 h-3.5 w-3.5" />Refresh</Button>
      </div>
      {users.length === 0 ? (
        <div className="flex h-40 flex-col items-center justify-center rounded-lg border border-dashed">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-md text-brand-text" aria-hidden><ShieldCheck className="h-6 w-6" /></span>
          <p className="font-medium">No users have MFA enrolled</p>
        </div>
      ) : (
        <div className="space-y-3">
          {users.map((u) => (
            <div key={u.id} className="rounded-lg border p-4">
              <div className="mb-2 font-medium">{u.email} <span className="text-xs text-muted-foreground">{[u.firstName, u.lastName].filter(Boolean).join(' ')}</span></div>
              <div className="space-y-2">
                {u.factors.map((f) => (
                  <div key={f.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">{f.type}</Badge>
                      <Badge variant="outline" className="text-xs">{f.source === 'basefyio' ? 'SDK' : 'Hosted login'}</Badge>
                      <span className="text-muted-foreground">{f.userLabel || ''} {f.createdDate ? `· enrolled ${fmtDateOnly(f.createdDate)}` : ''}</span>
                    </div>
                    <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy} onClick={() => removeFactor(u.id, f.id, u.email, f.source)}>Remove</Button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ──────────────────────────────────────────────────────── Policies Tab */
function PoliciesTab({ projectId }: { projectId: string }) {
  const [pol, setPol] = useState<RealmPolicies | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.projects.getAuthPolicies(projectId)
      .then((p) => setPol({ ...p, password: { ...p.password, minLength: p.password.minLength || 6 } }))
      .catch((err) => toast.error(err.message))
      .finally(() => setLoading(false));
  }, [projectId]);

  const policyProblem = pol ? (
    pol.password.minLength < 6 || pol.password.minLength > 128 ||
    pol.password.historyCount < 0 || pol.password.historyCount > 24 ||
    pol.password.expiryDays < 0 || pol.password.expiryDays > 3650 ||
    (pol.bruteForceProtected && (
      pol.failureFactor < 1 || pol.failureFactor > 100 ||
      pol.waitIncrementSeconds < 0 || pol.waitIncrementSeconds > 86400 ||
      pol.maxFailureWaitSeconds < 0 || pol.maxFailureWaitSeconds > 86400
    ))
  ) : false;

  async function save() {
    if (!pol || policyProblem) return;
    setSaving(true);
    try {
      const updated = await api.projects.updateAuthPolicies(projectId, {
        bruteForceProtected: pol.bruteForceProtected,
        permanentLockout: pol.permanentLockout,
        failureFactor: pol.failureFactor,
        waitIncrementSeconds: pol.waitIncrementSeconds,
        maxFailureWaitSeconds: pol.maxFailureWaitSeconds,
        password: pol.password,
        ...(pol.revokeRefreshToken !== undefined ? { revokeRefreshToken: pol.revokeRefreshToken } : {}),
      });
      setPol(updated);
      toast.success('Policies saved');
    } catch (err: any) { toast.error(err.message); }
    finally { setSaving(false); }
  }

  if (loading || !pol) {
    return <div className="flex h-32 items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" /></div>;
  }

  const set = (patch: Partial<RealmPolicies>) => setPol({ ...pol, ...patch });
  const setPw = (patch: Partial<RealmPolicies['password']>) => setPol({ ...pol, password: { ...pol.password, ...patch } });

  return (
    <div className="space-y-6">
      {/* Brute force */}
      <div className="rounded-lg border p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold">Brute-force protection</h3>
            <p className="text-xs text-muted-foreground">Temporarily lock accounts after repeated failed logins.</p>
          </div>
          <Toggle label="Brute-force protection" checked={pol.bruteForceProtected} onChange={(v) => set({ bruteForceProtected: v })} />
        </div>
        {pol.bruteForceProtected && (
          <div className="grid gap-4 sm:grid-cols-2">
            <NumField label="Max login failures" min={1} max={100} value={pol.failureFactor} onChange={(v) => set({ failureFactor: v })} />
            <NumField label="Wait increment (seconds)" min={0} max={86400} value={pol.waitIncrementSeconds} onChange={(v) => set({ waitIncrementSeconds: v })} />
            <NumField label="Max wait (seconds)" min={0} max={86400} value={pol.maxFailureWaitSeconds} onChange={(v) => set({ maxFailureWaitSeconds: v })} />
            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <span className="text-sm">Permanent lockout</span>
              <Toggle label="Permanent lockout" checked={pol.permanentLockout} onChange={(v) => set({ permanentLockout: v })} />
            </div>
          </div>
        )}
      </div>

      {/* Refresh token rotation */}
      {pol.revokeRefreshToken !== undefined && (
        <div className="rounded-lg border p-6 space-y-2">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold">Single-use refresh tokens</h3>
              <p className="text-xs text-muted-foreground">
                Each refresh token works once; a token that was already used is refused, so a stolen token stops
                working after the next refresh. Off by default. Before you turn it on, make sure your app refreshes
                from one place at a time: two tabs or requests refreshing with the same token at once will sign one
                of them out.
              </p>
            </div>
            <Toggle label="Single-use refresh tokens" checked={pol.revokeRefreshToken} onChange={(v) => set({ revokeRefreshToken: v })} />
          </div>
        </div>
      )}

      {/* Password policy */}
      <div className="rounded-lg border p-6 space-y-4">
        <div>
          <h3 className="text-sm font-semibold">Password policy</h3>
          <p className="text-xs text-muted-foreground">Complexity rules enforced when users set a password.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <NumField label="Minimum length (6-128)" min={6} max={128} value={pol.password.minLength} onChange={(v) => setPw({ minLength: v })} />
          <NumField label="Password history (remembered)" min={0} max={24} value={pol.password.historyCount} onChange={(v) => setPw({ historyCount: v })} />
          <NumField label="Expiry (days, 0 = never)" min={0} max={3650} value={pol.password.expiryDays} onChange={(v) => setPw({ expiryDays: v })} />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <CheckRow label="Require uppercase letter" checked={pol.password.requireUppercase} onChange={(v) => setPw({ requireUppercase: v })} />
          <CheckRow label="Require lowercase letter" checked={pol.password.requireLowercase} onChange={(v) => setPw({ requireLowercase: v })} />
          <CheckRow label="Require digit" checked={pol.password.requireDigits} onChange={(v) => setPw({ requireDigits: v })} />
          <CheckRow label="Require special character" checked={pol.password.requireSpecial} onChange={(v) => setPw({ requireSpecial: v })} />
        </div>
      </div>

      <Button onClick={save} disabled={saving || policyProblem}>{saving ? 'Saving…' : 'Save policies'}</Button>
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${checked ? 'bg-primary' : 'bg-input'}`}
    >
      <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background transition-transform ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
    </button>
  );
}

function NumField({ label, value, onChange, min, max }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  const bad = (min != null && value < min) || (max != null && value > max) || !Number.isInteger(value);
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input type="number" value={value} min={min} max={max} aria-invalid={bad} className={bad ? 'border-destructive' : undefined}
        onChange={(e) => onChange(Number(e.target.value) || 0)} />
      {bad && <p className="text-xs text-destructive">Enter a whole number{min != null && max != null ? ` between ${min} and ${max}` : ''}.</p>}
    </div>
  );
}

function CheckRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4" />
    </label>
  );
}

/* ────────────────────────────────────────────────────── Providers Tab */
type ProviderId =
  | 'google'
  | 'microsoft'
  | 'apple'
  | 'github'
  | 'gitlab'
  | 'linkedin'
  | 'facebook'
  | 'twitter';

const PROVIDER_DEFS: { id: ProviderId; label: string; iconText: string }[] = [
  { id: 'google', label: 'Google', iconText: 'G' },
  { id: 'microsoft', label: 'Microsoft', iconText: 'M' },
  { id: 'apple', label: 'Apple', iconText: 'A' },
  { id: 'github', label: 'GitHub', iconText: 'GH' },
  { id: 'gitlab', label: 'GitLab', iconText: 'GL' },
  { id: 'linkedin', label: 'LinkedIn', iconText: 'in' },
  { id: 'facebook', label: 'Facebook', iconText: 'f' },
  { id: 'twitter', label: 'Twitter', iconText: 'X' },
];

function ProviderLogo({ provider }: { provider: ProviderId }) {
  if (provider === 'google') {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
        <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.5 14.7 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"/>
      </svg>
    );
  }
  if (provider === 'microsoft') {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
        <rect x="2" y="2" width="9" height="9" fill="#F25022" />
        <rect x="13" y="2" width="9" height="9" fill="#7FBA00" />
        <rect x="2" y="13" width="9" height="9" fill="#00A4EF" />
        <rect x="13" y="13" width="9" height="9" fill="#FFB900" />
      </svg>
    );
  }
  if (provider === 'apple') {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5 fill-foreground" aria-hidden="true">
        <path d="M16.7 12.8c0-2 1.6-3 1.7-3.1-1-1.4-2.4-1.6-2.9-1.7-1.2-.1-2.3.7-2.9.7-.6 0-1.4-.7-2.4-.7-1.2 0-2.3.7-2.9 1.7-1.3 2.1-.3 5.3.9 7 .6.8 1.3 1.7 2.2 1.6.9 0 1.2-.6 2.3-.6s1.4.6 2.3.6c1 0 1.6-.8 2.2-1.6.7-1 1-1.9 1-1.9-.1 0-1.6-.6-1.6-2zM14.8 6.8c.5-.6.9-1.4.8-2.3-.7 0-1.6.5-2.1 1-.5.6-.9 1.4-.8 2.2.8.1 1.6-.4 2.1-.9z" />
      </svg>
    );
  }
  if (provider === 'github') {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5 fill-foreground" aria-hidden="true">
        <path d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.8c-2.9.6-3.5-1.2-3.5-1.2-.5-1.2-1.2-1.5-1.2-1.5-1-.7.1-.7.1-.7 1 .1 1.6 1.1 1.6 1.1 1 .1 1.8-.7 2.2-1-.8-.1-1.6-.4-2.2-1-.5-.5-.9-1.3-.9-2.7 0-1 .3-1.8.9-2.4-.1-.2-.4-1.1.1-2.3 0 0 .8-.3 2.5 1a8.5 8.5 0 0 1 4.6 0c1.7-1.3 2.5-1 2.5-1 .5 1.2.2 2.1.1 2.3.6.6.9 1.3.9 2.4 0 1.4-.5 2.2-1 2.7-.6.6-1.4.9-2.2 1v2.6c0 .2.2.6.7.5A10 10 0 0 0 12 2z" />
      </svg>
    );
  }
  if (provider === 'gitlab') {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
        <path fill="#FC6D26" d="M12 21.5l3.7-11.3H8.3L12 21.5z" />
        <path fill="#E24329" d="M12 21.5L8.3 10.2H3.1L12 21.5z" />
        <path fill="#FC6D26" d="M3.1 10.2l-1.1 3.3c-.1.2 0 .4.1.5L12 21.5 3.1 10.2z" />
        <path fill="#FCA326" d="M3.1 10.2h5.2L6 3.2c-.1-.3-.5-.3-.6 0l-2.3 7z" />
        <path fill="#E24329" d="M12 21.5l3.7-11.3h5.2L12 21.5z" />
        <path fill="#FC6D26" d="M20.9 10.2l1.1 3.3c.1.2 0 .4-.1.5L12 21.5l8.9-11.3z" />
        <path fill="#FCA326" d="M20.9 10.2h-5.2L18 3.2c.1-.3.5-.3.6 0l2.3 7z" />
      </svg>
    );
  }
  if (provider === 'linkedin') {
    return (
      <div className="flex h-5 w-5 items-center justify-center rounded-sm bg-[#0A66C2] text-xs font-semibold text-white">
        in
      </div>
    );
  }
  if (provider === 'facebook') {
    return (
      <div className="flex h-5 w-5 items-center justify-center rounded-sm bg-[#1877F2] text-xs font-semibold text-white">
        f
      </div>
    );
  }
  return (
    <div className="flex h-5 w-5 items-center justify-center rounded-sm bg-black text-xs font-semibold text-white">
      X
    </div>
  );
}

function ProvidersTab({
  projectId,
  config,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const [callbackUrls, setCallbackUrls] = useState<Record<string, string>>({});
  // alias → whether the identity provider trusts the address it hands over.
  const [trustEmail, setTrustEmail] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.projects.getProviders(projectId).then((data) => {
      setCallbackUrls(data.callbackUrls);
      const trust: Record<string, boolean> = {};
      for (const p of data.providers || []) {
        if (p && typeof p.alias === 'string') trust[p.alias] = p.trustEmailChoice !== 'off';
      }
      setTrustEmail(trust);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, [projectId]);

  if (loading) {
    return (
      <div className="flex h-32 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 rounded-lg border border-info-border bg-info-subtle p-4 text-sm text-info-text">
        <Info className="h-4 w-4 shrink-0" />
        <p>Configure sign-in providers for your app. Users can sign in with enabled providers via basefyio Auth SDK.</p>
      </div>

      <RedirectUrlsCard projectId={projectId} config={config} onSaved={onSaved} />

      {PROVIDER_DEFS.map((p) => (
        <ProviderCard
          key={p.id}
          projectId={projectId}
          provider={p.id}
          label={p.label}
          icon={<ProviderLogo provider={p.id} />}
          enabled={Boolean((config as any)[`${p.id}Enabled`])}
          clientId={String((config as any)[`${p.id}ClientId`] || '')}
          hasSecret={Boolean((config as any)[`${p.id}ClientSecret`])}
          callbackUrl={callbackUrls[p.id] || ''}
          trustEmail={trustEmail[p.id] ?? true}
          onSaved={onSaved}
        />
      ))}
    </div>
  );
}

function RedirectUrlsCard({
  projectId,
  config,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const [urls, setUrls] = useState<string[]>(config.redirectUrls ?? []);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(next: string[]) {
    setSaving(true);
    try {
      const updated = await api.projects.updateAuthConfig(projectId, { redirectUrls: next });
      setUrls(updated.redirectUrls ?? next);
      onSaved(updated);
      toast.success('Redirect URLs saved');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  function add() {
    let value = draft.trim();
    while (value.endsWith('/')) value = value.slice(0, -1);
    if (!value) return;
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('scheme');
      if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        toast.error('Use https. Plain http is only allowed for localhost, because the tokens travel in the URL.');
        return;
      }
    } catch {
      toast.error('Enter a full http(s) URL, e.g. https://app.example.com/auth/callback');
      return;
    }
    if (urls.includes(value)) {
      setDraft('');
      return;
    }
    setDraft('');
    void save([...urls, value]);
  }

  return (
    <div className="rounded-lg border p-6 space-y-4">
      <div className="flex items-center gap-3">
        <Globe className="h-5 w-5 text-muted-foreground" />
        <div>
          <h3 className="text-sm font-semibold">Redirect URLs</h3>
          <p className="text-xs text-muted-foreground">
            Where a social sign-in may send the browser back to. Pass one as{' '}
            <code className="font-mono">redirect_to</code>{' '}
            and the tokens arrive in that URL&apos;s fragment.
          </p>
        </div>
      </div>

      {urls.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          None yet — without one, sign-in can only return to a path on the API host,
          which is no use to an app on its own domain.
        </p>
      ) : (
        <ul className="space-y-2">
          {urls.map((url) => (
            <li key={url} className="flex items-center gap-2">
              <Input value={url} readOnly className="font-mono text-xs bg-muted" />
              <Button
                variant="outline"
                size="icon"
                className="shrink-0"
                disabled={saving}
                onClick={() => void save(urls.filter((u) => u !== url))}
                aria-label={`Remove ${url}`}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          placeholder="https://app.example.com/auth/callback"
          className="font-mono text-xs"
        />
        <Button variant="outline" className="shrink-0" disabled={saving} onClick={add}>
          <Plus className="mr-1 h-4 w-4" /> Add
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        A URL also covers the paths under it, so{' '}
        <code className="font-mono">https://app.example.com</code>{' '}
        allows any callback on that origin. Anything not listed falls back to the API host.
      </p>
    </div>
  );
}

function ProviderCard({
  projectId,
  provider,
  label,
  icon,
  enabled,
  clientId: initialClientId,
  hasSecret,
  callbackUrl,
  trustEmail: initialTrustEmail,
  onSaved,
}: {
  projectId: string;
  provider: ProviderId;
  label: string;
  icon: React.ReactNode;
  enabled: boolean;
  clientId: string;
  hasSecret: boolean;
  callbackUrl: string;
  trustEmail: boolean;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const [isEnabled, setIsEnabled] = useState(enabled);
  const [trustEmail, setTrustEmail] = useState(initialTrustEmail);
  const [clientId, setClientId] = useState(initialClientId);
  const [clientSecret, setClientSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  async function handleSave() {
    setSaving(true);
    try {
      const payload: { clientId: string; clientSecret?: string; enabled: boolean; trustEmail?: boolean } = {
        clientId,
        enabled: isEnabled,
        ...(isEnabled ? { trustEmail } : {}),
      };
      if (clientSecret) payload.clientSecret = clientSecret;
      const updated = await api.projects.saveProvider(projectId, provider, payload);
      onSaved(updated);
      setClientSecret('');
      toast.success(`${label} provider ${isEnabled ? 'enabled' : 'disabled'}`);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function copyCallback() {
    if (!(await copyText(callbackUrl))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="rounded-lg border p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          {icon}
          <div>
            <h3 className="text-sm font-semibold">{label}</h3>
            <p className="text-xs text-muted-foreground">Allow users to sign in with {label}</p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isEnabled}
          aria-label={`Enable ${label} sign-in`}
          onClick={() => setIsEnabled(!isEnabled)}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
            isEnabled ? 'bg-primary' : 'bg-input'
          }`}
        >
          <span className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-background transition-transform ${isEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
        </button>
      </div>

      {isEnabled && (
        <div className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label>Callback URL</Label>
            <div className="flex gap-2">
              <Input value={callbackUrl} readOnly className="font-mono text-xs bg-muted" />
              <Button variant="outline" size="icon" className="shrink-0" onClick={copyCallback} aria-label="Copy callback URL">
                {copied ? <Check className="h-4 w-4 text-success-text" /> : <Copy className="h-4 w-4" />}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Add this URL to your {label} OAuth app&apos;s authorized redirect URIs.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Client ID</Label>
              <Input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder={`${label} Client ID`}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Client Secret</Label>
              <Input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={hasSecret ? '••••••••  (saved)' : 'Enter client secret'}
              />
            </div>
          </div>

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4"
              checked={trustEmail}
              onChange={(e) => setTrustEmail(e.target.checked)}
            />
            <span>
              <span className="font-medium">Trust the e-mail address from {label}</span>
              <span className="block text-xs text-muted-foreground">
                Users who sign in with {label} get <code>email_verified: true</code> without a verification
                mail. {label} only shares addresses it has verified. Turn off to require your own verification.
              </span>
            </span>
          </label>

          <Button onClick={handleSave} disabled={saving || !clientId}>
            {saving ? 'Saving...' : `Save ${label} Settings`}
          </Button>
        </div>
      )}

      {!isEnabled && enabled && (
        <div className="pt-2">
          <Button variant="outline" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving...' : `Disable ${label}`}
          </Button>
        </div>
      )}
    </div>
  );
}

/* ────────────────────────────────────────────────────── Settings Tab */
function SettingsTab({
  projectId,
  config,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const [selfSignup, setSelfSignup] = useState(config.allowSignup);
  const [emailVerification, setEmailVerification] = useState(config.requireEmailVerify);
  const [minPwLen, setMinPwLen] = useState(String(config.minPasswordLength));
  // Empty = signed in until sign-out (stored as 0).
  const [tokenExpiry, setTokenExpiry] = useState(config.tokenExpirySeconds ? String(config.tokenExpirySeconds) : '');
  const [allowAnonymous, setAllowAnonymous] = useState(config.allowAnonymous ?? false);
  const [enforceMfa, setEnforceMfa] = useState(config.mfaEnforceEnrollment ?? false);
  const [saving, setSaving] = useState(false);

  const minPwNum = Number(minPwLen);
  const minPwError = !/^\d+$/.test(minPwLen.trim()) || minPwNum < 6 || minPwNum > 128
    ? 'Enter a whole number between 6 and 128.' : null;
  const expiryEmpty = tokenExpiry.trim() === '';
  const expiryNum = expiryEmpty ? 0 : Number(tokenExpiry);
  const expiryError = !expiryEmpty && (!/^\d+$/.test(tokenExpiry.trim()) || expiryNum < 300 || expiryNum > 2000000000)
    ? 'Leave empty to stay signed in until sign-out, or enter at least 300 seconds.' : null;

  async function handleSave() {
    if (minPwError || expiryError) return;
    setSaving(true);
    try {
      const updated = await api.projects.updateAuthConfig(projectId, {
        allowSignup: selfSignup,
        requireEmailVerify: emailVerification,
        minPasswordLength: minPwNum,
        tokenExpirySeconds: expiryNum,
        allowAnonymous,
        mfaEnforceEnrollment: enforceMfa,
      });
      onSaved(updated);
      toast.success('Settings saved');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <KeyRound className="h-4 w-4 text-muted-foreground" />
          Registration
        </h3>
        <ToggleSetting
          label="Allow self-signup"
          description="Users can create accounts via SDK (client.auth.signUp)"
          checked={selfSignup}
          onChange={setSelfSignup}
        />
        <ToggleSetting
          label="Allow anonymous sign-in"
          description="client.auth.signInAnonymously() creates a temporary user whose tokens carry is_anonymous: true (readable in policies through auth.jwt()). It can be turned into a real account later with upgradeAnonymous(), keeping the same user id. Off by default."
          checked={allowAnonymous}
          onChange={setAllowAnonymous}
        />
        <p className="text-xs text-muted-foreground">Saved with “Save Settings” at the bottom of this page.</p>
      </div>

      <BotProtectionCard projectId={projectId} config={config} onSaved={onSaved} />

      <HostedLoginCard projectId={projectId} />

      <PasskeysCard projectId={projectId} config={config} onSaved={onSaved} />

      <AuthUsersTableCard projectId={projectId} />

      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="h-4 w-4 text-muted-foreground" />
          Multi-factor authentication
        </h3>
        <ToggleSetting
          label="Enforce MFA enrollment at sign-in"
          description="Users you marked with “Require MFA enrollment” get no session until they enroll an authenticator app through the SDK (an enrollment challenge is returned instead). Off: they sign in and the response carries mfaEnrollmentRequired for your app to prompt."
          checked={enforceMfa}
          onChange={setEnforceMfa}
        />
      </div>

      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Mail className="h-4 w-4 text-muted-foreground" />
          Email Verification
        </h3>
        <ToggleSetting
          label="Send an email verification code at sign-up"
          description="Mail a 6-digit code when users sign up through the SDK or the API. Users can still sign in; emailVerified stays false until they enter the code. Sign-ups on the hosted login page do not get the code: send them one with verify-email/resend (resendVerification in the SDK)."
          checked={emailVerification}
          onChange={setEmailVerification}
        />
      </div>

      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Shield className="h-4 w-4 text-muted-foreground" />
          Password Policy
        </h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Minimum length</Label>
            <Input type="number" value={minPwLen} onChange={(e) => setMinPwLen(e.target.value)} min={6} max={128}
              aria-invalid={!!minPwError} className={minPwError ? 'border-destructive' : undefined} />
            {minPwError && <p className="text-xs text-destructive">{minPwError}</p>}
          </div>
          <div className="space-y-1.5">
            <Label>Token expiry (seconds)</Label>
            <Input type="number" value={tokenExpiry} onChange={(e) => setTokenExpiry(e.target.value)} min={300}
              placeholder="Empty: until sign-out"
              aria-invalid={!!expiryError} className={expiryError ? 'border-destructive' : undefined} />
            {expiryError ? (
              <p className="text-xs text-destructive">{expiryError}</p>
            ) : expiryEmpty ? (
              <p className="text-xs text-muted-foreground">Users stay signed in until they sign out. Access tokens renew in the background every hour.</p>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 rounded-lg border border-info-border bg-info-subtle p-4 text-sm text-info-text">
        <Info className="h-4 w-4 shrink-0" />
        <p>Settings are saved per-project. Changes will take effect immediately for new auth requests.</p>
      </div>

      <Button onClick={handleSave} disabled={saving || !!minPwError || !!expiryError}>
        {saving ? 'Saving...' : 'Save Settings'}
      </Button>
    </div>
  );
}

/** Per-project CAPTCHA (Cloudflare Turnstile or hCaptcha) with the owner's own keys. Saved on its own. */
function BotProtectionCard({
  projectId,
  config,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const [enabled, setEnabled] = useState(config.captchaEnabled ?? false);
  const [provider, setProvider] = useState<'turnstile' | 'hcaptcha'>(config.captchaProvider ?? 'turnstile');
  const [siteKey, setSiteKey] = useState(config.captchaSiteKey ?? '');
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const secretSet = !!config.captchaSecretKeySet;
  const missingSecret = enabled && !secretSet && !secret.trim();

  async function save(body: Record<string, unknown>, ok: string) {
    setSaving(true);
    try {
      const updated = await api.projects.updateAuthConfig(projectId, body);
      onSaved(updated);
      setSecret('');
      setEnabled(updated.captchaEnabled ?? false);
      toast.success(ok);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border p-6 space-y-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Bot className="h-4 w-4 text-muted-foreground" />
        Bot protection
      </h3>
      <ToggleSetting
        label="Require a CAPTCHA"
        description="When on, sign-up, sign-in, anonymous sign-in, magic link, password reset and verification resend are refused unless the request carries a captchaToken your app got from the widget (SDK: captchaToken option; supabase-js: options.captchaToken). If the provider cannot be reached, these requests are refused too. Off by default."
        checked={enabled}
        onChange={setEnabled}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="captcha-provider">Provider</Label>
          <FormSelect id="captcha-provider"
            className="h-9 w-full"
            value={provider}
            onChange={(e) => setProvider(e.target.value as 'turnstile' | 'hcaptcha')}
>
            <option value="turnstile">Cloudflare Turnstile</option>
            <option value="hcaptcha">hCaptcha</option>
          </FormSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="captcha-site-key">Site key (public)</Label>
          <Input id="captcha-site-key" value={siteKey} onChange={(e) => setSiteKey(e.target.value)} placeholder="Used by your app's widget" autoComplete="off" />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="captcha-secret">Secret key</Label>
          <Input id="captcha-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password"
            placeholder={secretSet ? 'Set. Leave empty to keep it, or paste a new one' : 'Paste the secret key from your provider'}
            aria-invalid={missingSecret} className={missingSecret ? 'border-destructive' : undefined} />
          <p className="text-xs text-muted-foreground">
            {secretSet ? 'A secret key is stored (encrypted). It is never shown again.' : 'Stored encrypted and never shown again.'}
          </p>
          {missingSecret && <p className="text-xs text-destructive">A secret key is needed to turn this on.</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={saving || missingSecret}
          onClick={() => save({
            captchaEnabled: enabled,
            captchaProvider: provider,
            captchaSiteKey: siteKey.trim() || null,
            ...(secret.trim() ? { captchaSecretKey: secret.trim() } : {}),
          }, 'Bot protection saved')}>
          {saving ? 'Saving...' : 'Save bot protection'}
        </Button>
        {secretSet && (
          <Button size="sm" variant="outline" disabled={saving}
            onClick={() => save({ captchaSecretKey: null }, 'Secret key removed; bot protection is off')}>
            Remove secret key
          </Button>
        )}
        <span className="text-xs text-muted-foreground">Saves the bot protection settings above only.</span>
      </div>
    </div>
  );
}

/**
 * Where the hosted login page is (#365): passkeys, authenticator-app setup and social sign-in
 * run there, and nothing else in the dashboard said where "there" was.
 */
function HostedLoginCard({ projectId }: { projectId: string }) {
  const [info, setInfo] = useState<HostedLoginInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    api.projects
      .connect(projectId)
      .then((conn) => {
        if (alive) setInfo(hostedLoginInfo(conn));
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [projectId]);

  async function copy(value: string, what: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${what} copied`);
    } catch {
      toast.error('Could not copy. Select the text and copy it instead.');
    }
  }

  const rows: { label: string; value: string }[] = info
    ? [
        { label: 'Hosted login page', value: info.pageBase },
        { label: 'Start a passkey sign-in', value: info.startUrl('passkey') },
      ]
    : [];

  return (
    <div className="rounded-lg border p-6 space-y-4" data-testid="hosted-login-card">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Globe className="h-4 w-4 text-muted-foreground" />
        Hosted login page
      </h3>
      <p className="text-xs text-muted-foreground">
        Social sign-in, passkeys and authenticator-app (MFA) setup run on this project&apos;s hosted login page,
        served by basefyio{info ? <> on <code className="font-mono">{info.host}</code></> : null}. Your app does not
        link to a fixed page: it starts one sign-in with the SDK (
        <code className="font-mono">bf.auth.signInWithPasskey()</code>,{' '}
        <code className="font-mono">registerPasskey()</code>,{' '}
        <code className="font-mono">signInWithProvider(&apos;google&apos;)</code>) or with{' '}
        <code className="font-mono">GET …/auth/signin/&lt;provider&gt;?redirect_to=&lt;your URL&gt;</code> and the anon
        key, which answers the page&apos;s address for that attempt. Afterwards the browser returns to{' '}
        <code className="font-mono">redirect_to</code>, which must be listed under Providers → Redirect URLs. A passkey
        belongs to the login page&apos;s host name, so it works there and not on your own domain.
      </p>
      {failed && <p className="text-xs text-muted-foreground">The address could not be loaded. Reload the page to try again.</p>}
      {rows.map((row) => (
        <div key={row.label} className="space-y-1">
          <Label className="text-xs">{row.label}</Label>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-xs" title={row.value}>
              {row.value}
            </code>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label={`Copy ${row.label.toLowerCase()}`}
              onClick={() => void copy(row.value, row.label)}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Passkey sign-in through the project's hosted login page. Saved on its own; the realm changes first. */
function PasskeysCard({
  projectId,
  config,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const saved = config.passkeyEnabled ?? false;
  const [enabled, setEnabled] = useState(saved);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const updated = await api.projects.updateAuthConfig(projectId, { passkeyEnabled: enabled });
      onSaved(updated);
      setEnabled(updated.passkeyEnabled ?? false);
      toast.success(updated.passkeyEnabled ? 'Passkeys are on' : 'Passkeys are off');
    } catch (err: any) {
      setEnabled(saved);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border p-6 space-y-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <KeyRound className="h-4 w-4 text-muted-foreground" />
        Passkeys
      </h3>
      <ToggleSetting
        label="Allow sign-in with a passkey"
        description="Users register and use passkeys on this project's hosted login page (SDK: signInWithPasskey, registerPasskey), not in a sign-in form on your own site. A passkey belongs to the hostname of that login page, the platform's sign-in hostname, so it cannot be used on your own domain. Password and social sign-in keep working. Turning this off restores the previous login flow; registered passkeys are kept. Off by default."
        checked={enabled}
        onChange={setEnabled}
      />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={saving || enabled === saved} onClick={save}>
          {saving ? 'Saving...' : 'Save passkeys'}
        </Button>
      </div>
    </div>
  );
}

/** The read-only `auth.users` copy of the end users in the project database. Saved on its own. */
function AuthUsersTableCard({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<AuthUsersTableStatus | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    api.projects
      .getAuthUsersTable(projectId)
      .then((s) => {
        if (!alive) return;
        setStatus(s);
        setEnabled(s.enabled);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [projectId]);

  async function save() {
    setSaving(true);
    try {
      const updated = await api.projects.setAuthUsersTable(projectId, enabled);
      setStatus(updated);
      setEnabled(updated.enabled);
      toast.success(updated.enabled ? 'The auth.users table is on' : 'The auth.users table is off');
    } catch (err: any) {
      setEnabled(status?.enabled ?? false);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border p-6 space-y-4" data-testid="auth-users-table-card">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Users className="h-4 w-4 text-muted-foreground" />
        auth.users table
      </h3>
      {failed ? (
        <p className="text-xs text-muted-foreground">This setting could not be loaded. Reload the page to try again.</p>
      ) : !status ? (
        <p className="text-xs text-muted-foreground">Loading...</p>
      ) : (
        <>
          <ToggleSetting
            label="Keep a copy of your users in the database"
            description="Creates auth.users in this project's database and keeps it in step with your users, so foreign keys and sign-up triggers that reference it work. Treat it as read-only: manage users here or through the SDK. The anon and authenticated roles cannot read it. Turning this off stops the updates and keeps the table and its rows. Off by default."
            checked={enabled}
            onChange={setEnabled}
          />
          {status.enabled && status.rows !== null && (
            <p className="text-xs text-muted-foreground">
              {status.rows} {status.rows === 1 ? 'row' : 'rows'}
              {status.syncedAt ? `, last full copy ${formatDateTime(status.syncedAt)}` : ''}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={saving || enabled === status.enabled} onClick={save}>
              {saving ? 'Saving...' : 'Save users table'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/* ────────────────────────────────────────────────────── Email Tab */
function EmailTab({
  projectId,
  config,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const [provider, setProvider] = useState(config.emailProvider || (config.smtpHost ? 'smtp' : ''));
  const [smtpHost, setSmtpHost] = useState(config.smtpHost || '');
  const [smtpPort, setSmtpPort] = useState(String(config.smtpPort || 587));
  const [smtpUser, setSmtpUser] = useState(config.smtpUser || '');
  // A field's message shows once it has been left, never on a form the user has not touched.
  const [smtpTouched, setSmtpTouched] = useState<Partial<Record<'host' | 'port' | 'user' | 'pass', boolean>>>({});
  const [smtpPass, setSmtpPass] = useState('');
  const [senderEmail, setSenderEmail] = useState(config.senderEmail || '');
  const [senderName, setSenderName] = useState(config.senderName || '');
  const [resendApiKey, setResendApiKey] = useState('');
  const [tsmartsendApiKey, setTsmartsendApiKey] = useState('');
  const [sendgridApiKey, setSendgridApiKey] = useState('');
  const [sesAccessKey, setSesAccessKey] = useState('');
  const [sesSecretKey, setSesSecretKey] = useState('');
  const [sesRegion, setSesRegion] = useState(config.sesRegion || 'us-east-1');
  const [saving, setSaving] = useState(false);
  const smtpErrors = smtpFieldErrors({ host: smtpHost, port: smtpPort, user: smtpUser, pass: smtpPass, hasSavedPass: !!config.smtpPass });
  const [senderTouched, setSenderTouched] = useState(false);
  const senderError = senderEmailError(senderEmail);
  const smtpInvalid = (provider === 'smtp' && Object.keys(smtpErrors).length > 0) || (!!provider && !!senderError);

  const [editingTemplate, setEditingTemplate] = useState<{
    key: string;
    label: string;
  } | null>(null);

  type TemplateKey = 'verify' | 'reset' | 'welcome' | 'invite' | 'magic_link' | 'change_email' | 'reauth';
  type SubjectField = keyof ProjectAuthConfig & `${string}Subject`;
  type BodyField = keyof ProjectAuthConfig & `${string}Body`;

  const templates: {
    key: TemplateKey;
    name: string;
    description: string;
    subjectField: SubjectField;
    bodyField: BodyField;
    defaultSubject: string;
    defaultBody: string;
    variables: string[];
  }[] = [
    {
      key: 'verify',
      name: 'Confirm Sign Up',
      description: 'Sent when a user signs up to confirm their email address.',
      subjectField: 'verifyEmailSubject',
      bodyField: 'verifyEmailBody',
      defaultSubject: '[{{project_name}}] Verify your email',
      defaultBody: `<h2>Verify your email</h2>
<p>You signed up for <strong>{{project_name}}</strong>. Your verification code is:</p>
<h1 style="letter-spacing:6px;text-align:center;color:#2563eb;font-family:monospace;">{{otp}}</h1>
<p style="text-align:center;font-size:13px;color:#94a3b8;">Or <a href="{{verify_url}}">click here</a> to verify directly.</p>
<p style="font-size:13px;color:#94a3b8;">This code expires in 24 hours.</p>`,
      variables: ['{{otp}}', '{{project_name}}', '{{verify_url}}', '{{email}}'],
    },
    {
      key: 'invite',
      name: 'Invite User',
      description: 'Invite users who don\'t yet have an account to sign up.',
      subjectField: 'inviteUserSubject',
      bodyField: 'inviteUserBody',
      defaultSubject: "You've been invited to {{project_name}}",
      defaultBody: `<h2>You've been invited!</h2>
<p>You've been invited to join <strong>{{project_name}}</strong>. Click the button below to create your account.</p>
<p style="text-align:center;"><a href="{{invite_url}}" style="display:inline-block;background:#2563eb;color:#fff;padding:14px 36px;border-radius:10px;text-decoration:none;font-weight:600;">Accept Invitation</a></p>
<p style="font-size:13px;color:#94a3b8;">If you weren't expecting this, you can safely ignore this email.</p>`,
      variables: ['{{project_name}}', '{{invite_url}}', '{{email}}'],
    },
    {
      key: 'magic_link',
      name: 'Magic Link',
      description: 'Allow users to sign in via a one-time link sent to their email.',
      subjectField: 'magicLinkSubject',
      bodyField: 'magicLinkBody',
      defaultSubject: 'Sign in to {{project_name}}',
      defaultBody: `<h2>Sign in to {{project_name}}</h2>
<p>Click the button below to sign in. No password needed!</p>
<p style="text-align:center;"><a href="{{magic_link_url}}" style="display:inline-block;background:#2563eb;color:#fff;padding:14px 36px;border-radius:10px;text-decoration:none;font-weight:600;">Sign In</a></p>
<h1 style="letter-spacing:6px;text-align:center;color:#2563eb;font-family:monospace;">{{otp}}</h1>
<p style="font-size:13px;color:#94a3b8;">This link expires in 10 minutes.</p>`,
      variables: ['{{otp}}', '{{project_name}}', '{{magic_link_url}}', '{{email}}'],
    },
    {
      key: 'change_email',
      name: 'Change Email Address',
      description: 'Ask users to verify their new email address after changing it.',
      subjectField: 'changeEmailSubject',
      bodyField: 'changeEmailBody',
      defaultSubject: '[{{project_name}}] Confirm your new email',
      defaultBody: `<h2>Confirm your new email</h2>
<p>You requested to change your email on <strong>{{project_name}}</strong> to <strong>{{new_email}}</strong>.</p>
<h1 style="letter-spacing:6px;text-align:center;color:#2563eb;font-family:monospace;">{{otp}}</h1>
<p style="text-align:center;"><a href="{{confirm_url}}" style="display:inline-block;background:#2563eb;color:#fff;padding:14px 36px;border-radius:10px;text-decoration:none;font-weight:600;">Confirm Email Change</a></p>
<p style="font-size:13px;color:#94a3b8;">This code expires in 1 hour.</p>`,
      variables: ['{{otp}}', '{{project_name}}', '{{confirm_url}}', '{{email}}', '{{new_email}}'],
    },
    {
      key: 'reset',
      name: 'Reset Password',
      description: 'Allow users to reset their password if they forget it.',
      subjectField: 'resetPasswordSubject',
      bodyField: 'resetPasswordBody',
      defaultSubject: '[{{project_name}}] Reset your password',
      defaultBody: `<h2>Reset your password</h2>
<p>We received a password reset request for your <strong>{{project_name}}</strong> account ({{email}}).</p>
<h1 style="letter-spacing:6px;text-align:center;color:#2563eb;font-family:monospace;">{{otp}}</h1>
<p style="font-size:13px;color:#94a3b8;">Enter this code in the app to set a new password. This code expires in 1 hour.</p>`,
      variables: ['{{otp}}', '{{project_name}}', '{{email}}'],
    },
    {
      key: 'reauth',
      name: 'Reauthentication',
      description: 'Ask users to re-authenticate before performing a sensitive action.',
      subjectField: 'reauthSubject',
      bodyField: 'reauthBody',
      defaultSubject: '[{{project_name}}] Confirm your identity',
      defaultBody: `<h2>Confirm your identity</h2>
<p>A sensitive action was requested on your <strong>{{project_name}}</strong> account ({{email}}).</p>
<h1 style="letter-spacing:6px;text-align:center;color:#2563eb;font-family:monospace;">{{otp}}</h1>
<p style="font-size:13px;color:#94a3b8;">This code expires in 10 minutes. If you didn't initiate this, secure your account immediately.</p>`,
      variables: ['{{otp}}', '{{project_name}}', '{{email}}'],
    },
    {
      key: 'welcome',
      name: 'Welcome Email',
      description: 'Sent after email verification is completed.',
      subjectField: 'welcomeSubject',
      bodyField: 'welcomeBody',
      defaultSubject: 'Welcome to {{project_name}}!',
      defaultBody: `<h2>Welcome to {{project_name}}!</h2>
<p>Your email has been verified and your account is now fully active.</p>
<p>You can start using <strong>{{project_name}}</strong> right away.</p>
<p style="font-size:13px;color:#94a3b8;">If you have any questions, reach out to the {{project_name}} team.</p>`,
      variables: ['{{project_name}}', '{{email}}'],
    },
  ];

  return (
    <div className="space-y-6">
      {/* Email Provider */}
      <div className="rounded-lg border p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Server className="h-4 w-4 text-muted-foreground" />
            Email Provider
          </h3>
          <Badge variant="secondary">Optional</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          By default, emails are sent via basefyio&apos;s built-in email service.
          Configure a custom provider to send emails from your own domain.
        </p>

        <div className="space-y-1.5">
          <Label>Provider</Label>
          <FormSelect aria-label="Provider"
            className="h-9 w-full"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
>
            <option value="">Platform Default (basefyio)</option>
            <option value="smtp">Custom SMTP</option>
            <option value="tsmartsend">Email API</option>
            {config.emailProvider === 'resend' && <option value="resend">Resend (current)</option>}
            <option value="sendgrid">SendGrid</option>
            <option value="ses">Amazon SES</option>
            <option value="none">None — my app sends the e-mails</option>
          </FormSelect>
        </div>

        {provider === 'none' && (
          <p className="text-sm text-muted-foreground">
            No auth e-mail is sent for this project: verification, password reset, magic link, invitation,
            e-mail change and welcome mails are all skipped. Create the links and codes on your server with
            the service key (<code className="text-xs">POST /api/auth/v1/admin/generate_link</code>) and send
            them with your own mailer.
          </p>
        )}

        {provider === 'smtp' && (
          <div className="grid gap-4 sm:grid-cols-2">
            {([
              { key: 'host', label: 'SMTP Host', placeholder: 'smtp.example.com', value: smtpHost, set: setSmtpHost, type: 'text' },
              { key: 'port', label: 'SMTP Port', placeholder: '587', value: smtpPort, set: setSmtpPort, type: 'text' },
              { key: 'user', label: 'Username', placeholder: 'user@example.com', value: smtpUser, set: setSmtpUser, type: 'text' },
              {
                key: 'pass',
                label: 'Password',
                placeholder: config.smtpPass ? '••••••••  (saved)' : 'Enter password',
                value: smtpPass,
                set: setSmtpPass,
                type: 'password',
              },
            ] as const).map((f) => {
              const error = smtpTouched[f.key] ? smtpErrors[f.key] : undefined;
              return (
                <div key={f.key} className="space-y-1.5">
                  <Label htmlFor={`smtp-${f.key}`}>
                    {f.label}
                    <span className="ml-0.5 text-destructive" aria-hidden>*</span>
                  </Label>
                  <Input
                    id={`smtp-${f.key}`}
                    type={f.type}
                    placeholder={f.placeholder}
                    value={f.value}
                    onChange={(e) => f.set(e.target.value)}
                    onBlur={() => setSmtpTouched((t) => ({ ...t, [f.key]: true }))}
                    required
                    aria-required
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `smtp-${f.key}-error` : undefined}
                  />
                  {error && (
                    <p id={`smtp-${f.key}-error`} className="text-xs text-destructive">
                      {error}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {provider === 'tsmartsend' && (
          <div className="space-y-1.5">
            <Label>Email API Key</Label>
            <Input type="password" placeholder={config.tsmartsendApiKey ? '••••••••  (saved)' : 'ts_xxxx...'} value={tsmartsendApiKey} onChange={(e) => setTsmartsendApiKey(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              No mail service project yet?{' '}
              <a href="https://app.tsmartsend.com/signup" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Create one</a>
              , copy its API key here, and verify the domain of your sender address there: mail from an unverified domain is refused.
            </p>
          </div>
        )}

        {provider === 'resend' && (
          <div className="space-y-1.5">
            <Label>Resend API Key</Label>
            <Input type="password" placeholder={config.resendApiKey ? '••••••••  (saved)' : 're_xxxx...'} value={resendApiKey} onChange={(e) => setResendApiKey(e.target.value)} />
            <p className="text-xs text-muted-foreground">Get your API key from <a href="https://resend.com/api-keys" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">resend.com/api-keys</a></p>
          </div>
        )}

        {provider === 'sendgrid' && (
          <div className="space-y-1.5">
            <Label>SendGrid API Key</Label>
            <Input type="password" placeholder={config.sendgridApiKey ? '••••••••  (saved)' : 'SG.xxxx...'} value={sendgridApiKey} onChange={(e) => setSendgridApiKey(e.target.value)} />
            <p className="text-xs text-muted-foreground">Get your API key from <a href="https://app.sendgrid.com/settings/api_keys" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">SendGrid Settings</a></p>
          </div>
        )}

        {provider === 'ses' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Access Key</Label>
              <Input type="password" placeholder={config.sesAccessKey ? '••••••••  (saved)' : 'AKIA...'} value={sesAccessKey} onChange={(e) => setSesAccessKey(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Secret Key</Label>
              <Input type="password" placeholder={config.sesSecretKey ? '••••••••  (saved)' : 'Enter secret key'} value={sesSecretKey} onChange={(e) => setSesSecretKey(e.target.value)} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Region</Label>
              <FormSelect aria-label="Region"
                className="h-9 w-full"
                value={sesRegion}
                onChange={(e) => setSesRegion(e.target.value)}
>
                <option value="us-east-1">US East (N. Virginia)</option>
                <option value="us-east-2">US East (Ohio)</option>
                <option value="us-west-2">US West (Oregon)</option>
                <option value="eu-west-1">EU (Ireland)</option>
                <option value="eu-central-1">EU (Frankfurt)</option>
                <option value="ap-south-1">Asia Pacific (Mumbai)</option>
                <option value="ap-southeast-1">Asia Pacific (Singapore)</option>
                <option value="ap-southeast-2">Asia Pacific (Sydney)</option>
                <option value="ap-northeast-1">Asia Pacific (Tokyo)</option>
              </FormSelect>
            </div>
          </div>
        )}

        {(provider || config.emailProvider) && (
          <>
            {provider && <div className="grid gap-4 sm:grid-cols-2 pt-2 border-t">
              <div className="space-y-1.5">
                <Label htmlFor="sender-email">Sender Email</Label>
                <Input
                  id="sender-email"
                  type="email"
                  placeholder="noreply@yourapp.com"
                  value={senderEmail}
                  onChange={(e) => setSenderEmail(e.target.value)}
                  onBlur={() => setSenderTouched(true)}
                  aria-invalid={senderTouched && senderError ? true : undefined}
                  aria-describedby={senderTouched && senderError ? 'sender-email-error' : undefined}
                />
                {senderTouched && senderError && (
                  <p id="sender-email-error" className="text-xs text-destructive">
                    {senderError}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>Sender Name</Label>
                <Input placeholder="My App" value={senderName} onChange={(e) => setSenderName(e.target.value)} />
              </div>
            </div>}

            <Button
              disabled={saving || smtpInvalid}
              onClick={async () => {
                if (smtpInvalid) return;
                setSaving(true);
                try {
                  const payload: Record<string, any> = {
                    emailProvider: provider || null,
                    senderEmail: senderEmail || null,
                    senderName: senderName || null,
                  };
                  if (provider === 'smtp') {
                    payload.smtpHost = smtpHost || null;
                    payload.smtpPort = parseInt(smtpPort, 10) || 587;
                    payload.smtpUser = smtpUser || null;
                    if (smtpPass) payload.smtpPass = smtpPass;
                  }
                  if (provider === 'resend' && resendApiKey) payload.resendApiKey = resendApiKey;
                  if (provider === 'tsmartsend' && tsmartsendApiKey) payload.tsmartsendApiKey = tsmartsendApiKey;
                  if (provider === 'sendgrid' && sendgridApiKey) payload.sendgridApiKey = sendgridApiKey;
                  if (provider === 'ses') {
                    if (sesAccessKey) payload.sesAccessKey = sesAccessKey;
                    if (sesSecretKey) payload.sesSecretKey = sesSecretKey;
                    payload.sesRegion = sesRegion;
                  }
                  const updated = await api.projects.updateAuthConfig(projectId, payload);
                  onSaved(updated);
                  setSmtpPass(''); setResendApiKey(''); setSendgridApiKey('');
                  setSesAccessKey(''); setSesSecretKey('');
                  toast.success('Email provider settings saved');
                } catch (err: any) {
                  toast.error(err.message);
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? 'Saving...' : 'Save Email Settings'}
            </Button>
            {smtpInvalid && (
              <p className="text-xs text-muted-foreground">Fill in the fields marked * and fix any highlighted field to save the e-mail settings.</p>
            )}
          </>
        )}

        {!provider && (
          <div className="flex items-center gap-2 rounded-lg border border-info-border bg-info-subtle p-3 text-sm text-info-text">
            <Info className="h-4 w-4 shrink-0" />
            <p>Emails are sent using basefyio&apos;s built-in service. Select a provider above to use your own.</p>
          </div>
        )}
      </div>

      {/* Email Templates */}
      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Mail className="h-4 w-4 text-muted-foreground" />
          Email Templates
        </h3>
        <p className="text-sm text-muted-foreground">
          Customize the emails sent to your project&apos;s users. Use variables: <code className="rounded bg-muted px-1 text-xs">{'{{otp}}'}</code> <code className="rounded bg-muted px-1 text-xs">{'{{project_name}}'}</code> <code className="rounded bg-muted px-1 text-xs">{'{{verify_url}}'}</code> <code className="rounded bg-muted px-1 text-xs">{'{{email}}'}</code>
        </p>

        <div className="space-y-3">
          {templates.map((t) => (
            <div key={t.key} className="flex items-center justify-between rounded-md border p-4">
              <div className="flex-1 min-w-0 mr-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium">{t.name}</p>
                  {config[t.subjectField] && (
                    <Badge variant="outline" className="text-xs">Customized</Badge>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{t.description}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setEditingTemplate({ key: t.key, label: t.name })}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" />
                Customize
              </Button>
            </div>
          ))}
        </div>
      </div>

      {/* SDK Usage Example */}
      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Info className="h-4 w-4 text-muted-foreground" />
          SDK Usage
        </h3>
        <SdkCodeBlock />
      </div>

      {editingTemplate && (() => {
        const tpl = templates.find((t) => t.key === editingTemplate.key)!;
        return (
          <TemplateEditorDialog
            projectId={projectId}
            config={config}
            templateLabel={editingTemplate.label}
            subjectField={tpl.subjectField}
            bodyField={tpl.bodyField}
            defaultSubject={tpl.defaultSubject}
            defaultBody={tpl.defaultBody}
            variables={tpl.variables}
            onClose={() => setEditingTemplate(null)}
            onSaved={onSaved}
          />
        );
      })()}
    </div>
  );
}

/* ────────────────────────────────────────────────────── Template Editor Dialog */
function TemplateEditorDialog({
  projectId,
  config,
  templateLabel,
  subjectField,
  bodyField,
  defaultSubject,
  defaultBody,
  variables,
  onClose,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  templateLabel: string;
  subjectField: keyof ProjectAuthConfig;
  bodyField: keyof ProjectAuthConfig;
  defaultSubject: string;
  defaultBody: string;
  variables: string[];
  onClose: () => void;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const [subject, setSubject] = useState(
    (config[subjectField] as string | null) || defaultSubject,
  );
  const [body, setBody] = useState(
    (config[bodyField] as string | null) || defaultBody,
  );
  const [saving, setSaving] = useState(false);
  const [showPreview, setShowPreview] = useState(false);

  const previewVars: Record<string, string> = {
    '{{otp}}': '482917',
    '{{project_name}}': 'My App',
    '{{verify_url}}': 'https://api.basefyio.com/rest/v1/auth/verify-email-callback?otp=482917',
    '{{email}}': 'user@example.com',
    '{{invite_url}}': 'https://api.basefyio.com/rest/v1/auth/invite-callback?otp=482917',
    '{{magic_link_url}}': 'https://api.basefyio.com/rest/v1/auth/magic-link-callback?otp=482917',
    '{{confirm_url}}': 'https://api.basefyio.com/rest/v1/auth/change-email-callback?otp=482917',
    '{{new_email}}': 'newemail@example.com',
  };

  function applyVars(text: string) {
    return Object.entries(previewVars).reduce((s, [k, v]) => s.replaceAll(k, v), text);
  }

  /** Strip dangerous HTML for the preview: scripts, event handlers, javascript: URIs */
  function sanitizeHtmlPreview(html: string): string {
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<script[^>]*>/gi, '')
      .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]*)/gi, '')
      .replace(/javascript\s*:/gi, 'blocked:');
  }

  async function handleSave() {
    setSaving(true);
    try {
      const payload: Record<string, string | null> = {};
      payload[subjectField as string] = subject || null;
      payload[bodyField as string] = body || null;
      const updated = await api.projects.updateAuthConfig(projectId, payload);
      onSaved(updated);
      toast.success(`${templateLabel} template saved`);
      onClose();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Customize {templateLabel} Template</DialogTitle>
          <DialogDescription>
            Available variables:{' '}
            {variables.map((v, i) => (
              <span key={v}>
                <code className="rounded bg-muted px-1 text-xs">{v}</code>
                {i < variables.length - 1 && ' '}
              </span>
            ))}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Subject</Label>
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={defaultSubject}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>Body (HTML)</Label>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowPreview(!showPreview)}
                className="h-7 text-xs"
              >
                <Eye className="mr-1 h-3 w-3" />
                {showPreview ? 'Edit' : 'Preview'}
              </Button>
            </div>

            {showPreview ? (
              <div className="rounded-md border bg-background p-4 min-h-[200px]">
                <p className="mb-2 text-xs font-medium text-muted-foreground">Subject: {applyVars(subject)}</p>
                {/* Isolated, script-less frame: the email renders on its own white page, not with the app theme. */}
                <iframe
                  title="Email preview"
                  sandbox=""
                  className="h-[360px] w-full border-t bg-background pt-2"
                  srcDoc={`<!doctype html><meta charset="utf-8"><body style="margin:8px;background:#fff;color:#111;font:14px/1.5 system-ui,sans-serif">${sanitizeHtmlPreview(applyVars(body))}`}
                />
              </div>
            ) : (
              <Textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="<h2>Your HTML template here...</h2>"
                className="min-h-[200px] font-mono text-xs"
              />
            )}
          </div>
        </div>

        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="ghost" size="sm" onClick={() => { setSubject(defaultSubject); setBody(defaultBody); }} className="mr-auto">
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
            Reset to Default
          </Button>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? 'Saving...' : 'Save Template'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ────────────────────────────────────────────────────── Helpers */

function ToggleSetting({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
          checked ? 'bg-primary' : 'bg-input'
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-background transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

function SdkCodeBlock() {
  const [copied, setCopied] = useState(false);

  const code = `import { createClient } from 'basefyio-js'

const client = createClient({
  projectId: 'YOUR_PROJECT_ID',
  apiKey: 'YOUR_ANON_KEY',
})

// Sign up
const { data, error } = await client.auth.signUp({
  email: 'user@example.com',
  password: 'securepass',
})

// Verify email (6-digit OTP from email)
await client.auth.verifyEmail('123456')

// Sign in
await client.auth.signIn({
  email: 'user@example.com',
  password: 'securepass',
})

// Magic link (passwordless)
await client.auth.sendMagicLink('user@example.com')
await client.auth.verifyMagicLink('123456')

// Change email
await client.auth.changeEmail('new@example.com')
await client.auth.confirmChangeEmail('123456')

// Forgot password
await client.auth.forgotPassword('user@example.com')

// Reset password
await client.auth.resetPassword('123456', 'newSecurePass')

// Reauthentication (for sensitive actions)
await client.auth.requestReauth()
await client.auth.verifyReauth('123456')

// OAuth sign in (Google, GitHub)
await client.auth.signInWithProvider('google', {
  redirectTo: window.location.origin,
})

// Handle OAuth callback (on redirect page)
client.auth.handleProviderCallback()

// Invite user (requires service_role key)
await client.auth.inviteUser('newuser@example.com')

// Get current user
const { data: user } = await client.auth.getUser()`;

  async function handleCopy() {
    if (!(await copyText(code))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copied ? 'Copied' : 'Copy code'}
        className="absolute right-3 top-3 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
      >
        {copied ? <Check className="h-4 w-4 text-success-text" /> : <Copy className="h-4 w-4" />}
      </button>
      <pre className="overflow-x-auto rounded-lg bg-muted/50 p-4 text-sm">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/* ────────────────────────────────────────────────────── Edit User Dialog */
function EditUserDialog({
  open,
  user,
  projectId,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  user: RealmUser;
  projectId: string;
  onOpenChange: (o: boolean) => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    firstName: user.firstName || '',
    lastName: user.lastName || '',
    email: user.email || '',
    enabled: user.enabled ?? true,
    phoneNumber: user.phoneNumber || '',
    phoneVerified: user.phoneVerified ?? false,
  });
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api.projects.updateRealmUser(projectId, user.id, form);
      toast.success('User updated');
      onSaved();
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
          <DialogTitle>Edit User</DialogTitle>
          <DialogDescription>
            Update user details for <span className="font-medium">{user.email}</span>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="eu-first">First Name</Label>
              <Input
                id="eu-first"
                value={form.firstName}
                onChange={(e) => setForm((p) => ({ ...p, firstName: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eu-last">Last Name</Label>
              <Input
                id="eu-last"
                value={form.lastName}
                onChange={(e) => setForm((p) => ({ ...p, lastName: e.target.value }))}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="eu-email">Email *</Label>
            <Input
              id="eu-email"
              type="email"
              value={form.email}
              onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="eu-phone">Phone</Label>
              <Input
                id="eu-phone"
                value={form.phoneNumber}
                onChange={(e) => setForm((p) => ({ ...p, phoneNumber: e.target.value }))}
                placeholder="+1 555 0100"
              />
            </div>
            <label className="flex items-end justify-between gap-2 pb-1">
              <span className="text-sm">Phone verified</span>
              <input
                type="checkbox"
                checked={form.phoneVerified}
                onChange={(e) => setForm((p) => ({ ...p, phoneVerified: e.target.checked }))}
                className="h-4 w-4"
              />
            </label>
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">Account Status</p>
              <p className="text-xs text-muted-foreground">Enable or disable this user account</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.enabled}
              aria-label="Account enabled"
              onClick={() => setForm((p) => ({ ...p, enabled: !p.enabled }))}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                form.enabled ? 'bg-primary' : 'bg-input'
              }`}
            >
              <span className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-background transition-transform ${form.enabled ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Changes'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ────────────────────────────────────────────────────── Reset Password Dialog */
function ResetPasswordDialog({
  open,
  user,
  projectId,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  user: RealmUser;
  projectId: string;
  onOpenChange: (o: boolean) => void;
  onDone: () => void;
}) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 6) {
      toast.error('Password must be at least 6 characters');
      return;
    }
    setSaving(true);
    try {
      await api.projects.resetRealmUserPassword(projectId, user.id, password);
      toast.success('Password reset successfully');
      setPassword('');
      onDone();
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
          <DialogTitle>Reset Password</DialogTitle>
          <DialogDescription>
            Set a new password for <span className="font-medium">{user.email}</span>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="rp-pass">New Password *</Label>
            <div className="relative">
              <Input
                id="rp-pass"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                placeholder="Min. 6 characters"
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Resetting...' : 'Reset Password'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ────────────────────────────────────────────────────── Create User Dialog */
function CreateUserDialog({
  open,
  onOpenChange,
  projectId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  onCreated: () => void;
}) {
  const [form, setForm] = useState({
    email: '',
    password: '',
    firstName: '',
    lastName: '',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  useEffect(() => {
    if (!open) setErrors({});
  }, [open]);

  function update(field: string, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Inline errors and focus, as in the create-table dialog, instead of the browser's own bubble.
    const next = {
      email: !form.email.trim()
        ? 'Email is required'
        : /^[^\s@]+@[^\s@]+$/.test(form.email.trim()) ? undefined : 'Enter a valid email address',
      password: !form.password
        ? 'Password is required'
        : form.password.length < 6 ? 'Password must be at least 6 characters' : undefined,
    };
    setErrors(next);
    if (next.email || next.password) {
      document.getElementById(next.email ? 'cu-email' : 'cu-pass')?.focus();
      return;
    }
    setSaving(true);
    try {
      await api.projects.createRealmUser(projectId, form);
      toast.success('User created');
      setForm({ email: '', password: '', firstName: '', lastName: '' });
      onOpenChange(false);
      onCreated();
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
          <DialogTitle>Create User</DialogTitle>
          <DialogDescription>
            Add a new user to this project&apos;s auth realm.
            The user will have emailVerified: true (admin-created).
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cu-first">First Name</Label>
              <Input id="cu-first" value={form.firstName} onChange={(e) => update('firstName', e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cu-last">Last Name</Label>
              <Input id="cu-last" value={form.lastName} onChange={(e) => update('lastName', e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cu-email">Email *</Label>
            <Input id="cu-email" type="email" value={form.email} onChange={(e) => update('email', e.target.value)} required
              aria-invalid={!!errors.email} aria-describedby={errors.email ? 'cu-email-error' : undefined}
              className={errors.email ? 'border-destructive' : undefined} />
            {errors.email && <p id="cu-email-error" role="alert" className="text-xs text-destructive">{errors.email}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cu-pass">Password *</Label>
            <div className="relative">
              <Input
                id="cu-pass"
                type={showPassword ? 'text' : 'password'}
                value={form.password}
                onChange={(e) => update('password', e.target.value)}
                required
                minLength={6}
                aria-invalid={!!errors.password}
                aria-describedby={errors.password ? 'cu-pass-error' : undefined}
                className={errors.password ? 'border-destructive pr-10' : 'pr-10'}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {errors.password && <p id="cu-pass-error" role="alert" className="text-xs text-destructive">{errors.password}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Creating...' : 'Create User'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
