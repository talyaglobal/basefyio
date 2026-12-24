'use client';

import { copyText } from '@/lib/copy-text';
import { senderEmailError, smtpFieldErrors } from '@/lib/smtp-form';
import { useEscape } from '@/lib/keyboard';
import { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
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
import { errorText } from '@/lib/i18n/error-text';
import { hostedLoginInfo, type HostedLoginInfo } from '@/lib/hosted-login';
import { FormSelect } from '@/components/ui/form-select';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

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
  const t = useTranslations('projectAuth.page');
  const serverTexts = useServerTexts();
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
  const [activeTab, setActiveTab] = useState<TabId>('users');
  const [realm, setRealm] = useState<RealmInfo | null>(null);
  const [users, setUsers] = useState<RealmUser[]>([]);
  const [config, setConfig] = useState<ProjectAuthConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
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
      setLoadError(false);
    } catch {
      setLoadError(true);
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
          title: t('repair.title'),
          description: t('repair.description'),
          confirmText: t('repair.confirm'),
          destructive: true,
        });
        return ok ? api.projects.repairRealm(projectId, { resetUsers: true }) : null;
      });
      if (!res) return;
      if (res.problems?.length) toast.warning(t('repair.withProblems', { problems: res.problems.map((p) => serverTexts.line(p, res.textCodes)).join('; ') }));
      else toast.success(t(res.previousRealm ? 'repair.replaced' : 'repair.done'));
      await loadAll();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('repair.failed') }));
    } finally {
      setRepairing(false);
    }
  }, [projectId, loadAll, t, tErrors]);

  const [purging, setPurging] = useState(false);
  const purgeAnonymous = useCallback(async () => {
    setPurging(true);
    try {
      const preview = await api.projects.purgeAnonymousUsers(projectId, { olderThanDays: 30, dryRun: true });
      if (preview.matched === 0) {
        toast.info(t('purge.none'));
        return;
      }
      const ok = await confirmDialog({
        title: t('purge.title'),
        description: t('purge.confirm', { count: preview.matched }),
        destructive: true,
      });
      if (!ok) return;
      const result = await api.projects.purgeAnonymousUsers(projectId, { olderThanDays: 30 });
      toast.success(t('purge.done', { count: result.deleted }));
      await loadAll();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('purge.failed') }));
    } finally {
      setPurging(false);
    }
  }, [projectId, loadAll, t, tErrors]);

  useLiveProjectRefresh(projectId, ['auth.'], loadAll);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  if (loading) {
    // The page's own shape while it loads: title, the three stat cards, the tabs and an
    // 8-row users table, so nothing moves when the realm and users arrive.
    return (
      <div className="space-y-6">
        <PageHeader title={t('title')} />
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
        <TableSkeleton rows={8} columns={6} label={t('loadingUsers')} />
      </div>
    );
  }

  if (loadError && !realm) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <div className="rounded-lg border border-danger/30 bg-danger/5 p-6 text-center">
          <ShieldCheck className="mx-auto mb-3 h-8 w-8 text-danger-text" />
          <h2 className="text-base font-semibold">{t('unavailable.title')}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('unavailable.text')}
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <Button variant="outline" onClick={() => loadAll()} disabled={repairing}>
              {t('unavailable.retry')}
            </Button>
            <Button onClick={repairRealm} disabled={repairing}>
              {repairing ? t('unavailable.repairing') : t('unavailable.repair')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const tabs: { id: TabId; icon: React.ReactNode; tourAnchor?: string }[] = [
    { id: 'users', icon: <Users className="h-3.5 w-3.5" /> },
    { id: 'sessions', icon: <Monitor className="h-3.5 w-3.5" /> },
    { id: 'mfa', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    { id: 'policies', icon: <Lock className="h-3.5 w-3.5" /> },
    { id: 'settings', icon: <Settings className="h-3.5 w-3.5" />, tourAnchor: 'project-auth-tab-settings' },
    { id: 'providers', icon: <KeyRound className="h-3.5 w-3.5" />, tourAnchor: 'project-auth-tab-providers' },
    { id: 'email', icon: <Mail className="h-3.5 w-3.5" />, tourAnchor: 'project-auth-tab-email' },
  ];

  const endpointBadge = (path: React.ReactNode) => <Badge variant="outline" className="ml-1 font-mono text-xs">{path}</Badge>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        actions={
        <>
          <Button variant="outline" size="icon" onClick={loadAll} aria-label={tShared('refresh')} title={tShared('refresh')}>
            <RefreshCw className="h-4 w-4" />
          </Button>
          {activeTab === 'users' && users.some((u) => u.isAnonymous) && (
            <Button variant="outline" onClick={purgeAnonymous} disabled={purging} title={t('purge.hint')}>
              <Trash2 className="mr-2 h-4 w-4" />
              {purging ? t('purge.busy') : t('purge.button')}
            </Button>
          )}
          {activeTab === 'users' && (
            <Button onClick={() => setDialogOpen(true)} data-tour="project-auth-add-user">
              <Plus className="mr-2 h-4 w-4" />
              {t('addUser')}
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
              {t('stats.realm')}
            </div>
            <p className="mt-1 break-all text-title-sm">{realm.name}</p>
            <Badge variant={realm.enabled ? 'default' : 'secondary'} className="mt-1">
              {realm.enabled ? t('stats.enabled') : t('stats.disabled')}
            </Badge>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Users className="h-4 w-4" />
              {t('stats.users')}
            </div>
            <p className="mt-1 text-3xl font-semibold">{realm.userCount}</p>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <div className="text-sm text-muted-foreground">{t('stats.endpoints')}</div>
            <div className="mt-2 space-y-1 text-sm">
              <p>{t.rich('stats.signup', { path: 'POST /rest/v1/auth/signup', endpoint: endpointBadge })}</p>
              <p>{t.rich('stats.signin', { path: 'POST /rest/v1/auth/signin', endpoint: endpointBadge })}</p>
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
              {t(`tabs.${tab.id}`)}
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
  const t = useTranslations('projectAuth.users');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
  // The effects read it here: a new `t` must not ask the server again.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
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
        .catch((err: any) => !cancelled && toast.error(errorText(err, text.current.tErrors, { fallback: text.current.t('searchFailed') })))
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
      if (isNewest()) toast.error(errorText(err, tErrors, { fallback: t('moreFailed') }));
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
    if (!(await confirmDialog({ title: tShared('delete'), description: tShared('deleteConfirm', { email }), destructive: true }))) return;
    try {
      await api.projects.deleteRealmUser(projectId, userId);
      toast.success(tShared('deleted'));
      dropUser(userId);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
        <p className="font-medium">{t('emptyTitle')}</p>
        <p className="text-sm text-muted-foreground">
          {t('emptyText')}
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
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchLabel')}
            className="pl-8"
          />
        </div>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={anonOnly} onChange={(e) => setAnonOnly(e.target.checked)} />
          {t('anonymousOnly')}
        </label>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {searching
            ? t('searching')
            : term
              ? t(hasMore ? 'matchingMore' : 'matching', { count: users.length })
              : total != null
                ? t('showing', { shown: users.length, total })
                : t('count', { count: users.length })}
        </span>
      </div>

      {term && !searching && users.length === 0 ? (
        <div className="rounded-md border px-4 py-8 text-center text-sm text-muted-foreground">
          {t('noMatch', { term })}
        </div>
      ) : (
      <div className="rounded-md border overflow-x-auto">
        <table className="w-full text-sm">
          <thead data-tour="project-auth-user-list">
            <tr className="border-b bg-muted/50">
              <th className="px-4 py-2 text-left font-medium">{t('column.user')}</th>
              <th className="px-4 py-2 text-left font-medium">{t('column.uid')}</th>
              {/* Phone and date fit from xl on; below it they are in the user's details, one click away. */}
              <th className="hidden px-4 py-2 text-left font-medium xl:table-cell">{t('column.phone')}</th>
              <th className="px-4 py-2 text-left font-medium">{t('column.confirmed')}</th>
              <th className="hidden min-w-[120px] whitespace-nowrap px-4 py-2 text-left font-medium xl:table-cell">{t('column.created')}</th>
              <th className="px-4 py-2 text-left font-medium">{t('column.status')}</th>
              <th className="sticky right-0 bg-muted px-4 py-2 text-right font-medium">{t('column.actions')}</th>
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
                    <span className="max-w-48 truncate xl:max-w-xs" title={u.email}>{u.email}</span>
                    {u.isAnonymous && (
                      <Badge variant="outline" className="text-xs" title={t('anonymousHint')}>
                        {tShared('anonymous')}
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
                    title={t('copyId')}
                    onClick={(e) => { e.stopPropagation(); copyId(u.id); }}
                  >
                    {u.id.slice(0, 8)}…
                    {copiedId === u.id ? <Check className="h-3 w-3 text-success-text" /> : <Copy className="h-3 w-3" />}
                  </button>
                </td>
                <td className="hidden px-4 py-2 text-muted-foreground xl:table-cell">{u.phoneNumber || '—'}</td>
                <td className="px-4 py-2">
                  {u.emailVerified ? (
                    <Badge variant="default" className="bg-success/15 text-success-text hover:bg-success/15">{t('confirmed')}</Badge>
                  ) : (
                    <Badge variant="secondary">{t('unconfirmed')}</Badge>
                  )}
                </td>
                <td className="hidden min-w-[120px] whitespace-nowrap px-4 py-2 text-muted-foreground xl:table-cell">{fmtDateOnly(u.createdTimestamp)}</td>
                <td className="px-4 py-2">
                  <Badge variant={u.enabled ? 'default' : 'secondary'}>
                    {u.enabled ? tShared('active') : tShared('disabled')}
                  </Badge>
                </td>
                <td className="sticky right-0 bg-card px-4 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-end gap-1">
                    <Button variant="ghost" size="icon" className="h-8 w-8" title={t('view')} onClick={() => setViewingUser(u)}>
                      <Eye className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" title={t('edit')} onClick={() => setEditingUser(u)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    {!u.isAnonymous && (
                      <Button variant="ghost" size="icon" className="h-8 w-8" title={t('resetPassword')} onClick={() => setResetingUser(u)}>
                        <KeyRound className="h-4 w-4" />
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" title={tShared('delete')} onClick={() => handleDelete(u.id, u.email)}>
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
            {loadingMore ? t('loading') : t('more')}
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
  const t = useTranslations('projectAuth.detail');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const [detail, setDetail] = useState<RealmUserDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDetail(await api.projects.realmUserDetail(projectId, user.id));
    } catch (err: any) {
      toast.error(errorText(err, text.current.tErrors, { fallback: text.current.t('loadFailed') }));
    } finally {
      setLoading(false);
    }
  }, [projectId, user.id]);

  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<any>, ok: string) {
    setBusy(true);
    try { await fn(); toast.success(ok); await load(); }
    catch (err: any) { toast.error(errorText(err, tErrors)); }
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
      ok = await confirmDialog({ title: tShared('delete'), description: tShared('deleteConfirm', { email: user.email }), destructive: true });
    } finally {
      setConfirming(false);
    }
    if (!ok) return;
    setBusy(true);
    try {
      await api.projects.deleteRealmUser(projectId, user.id);
      toast.success(tShared('deleted'));
      // Close without refetching: the user no longer exists.
      onDeleted();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose} aria-label={t('close')}><X className="h-4 w-4" /></Button>
        </div>

        {loading || !detail ? (
          <div className="flex h-40 items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : (
          <div className="space-y-6 p-5">
            {/* Overview */}
            <section className="space-y-2 text-sm">
              <DetailRow label={t('uid')} value={
                <button type="button" className="flex items-center gap-1 font-mono text-xs hover:text-foreground"
                  onClick={() => void copyText(detail.id, t('copied'))}>
                  {detail.id} <Copy className="h-3 w-3" />
                </button>
              } />
              <DetailRow label={t('emailConfirmed')} value={detail.emailVerified
                ? <span className="text-success-text">{t('yes')}</span>
                : <span className="text-warning-text">{t('no')}</span>} />
              <DetailRow label={t('phone')} value={detail.phoneNumber || '—'} />
              {detail.phoneNumber && (
                <DetailRow label={t('phoneVerified')} value={detail.phoneVerified
                  ? <span className="text-success-text">{t('yes')}</span>
                  : <span className="text-warning-text">{t('no')}</span>} />
              )}
              <DetailRow label={t('status')} value={detail.enabled ? tShared('active') : tShared('disabled')} />
              <DetailRow label={t('created')} value={fmtTs(detail.createdTimestamp)} />
              <DetailRow label={t('lastSignIn')} value={fmtTs(detail.lastSignIn)} />
              <DetailRow label={t('activeSessions')} value={String(detail.sessionCount)} />
            </section>

            {/* Providers */}
            <section>
              <h3 className="mb-2 text-xs font-semibold text-muted-foreground">{t('providers')}</h3>
              <div className="flex flex-wrap gap-2">
                {user.isAnonymous ? (
                  <Badge variant="secondary">{tShared('anonymous')}</Badge>
                ) : (
                  detail.providers.map((p) => (
                    <Badge key={p} variant="secondary" className="capitalize">{p === 'password' ? t('passwordProvider') : p}</Badge>
                  ))
                )}
              </div>
            </section>

            {/* Actions */}
            <section className="grid grid-cols-2 gap-2">
              <Button variant="outline" size="sm" onClick={onEdit}><Pencil className="mr-2 h-3.5 w-3.5" />{t('edit')}</Button>
              {user.isAnonymous ? (
                <p className="col-span-2 text-xs text-muted-foreground">{t('anonymousNote')}</p>
              ) : (
                <>
                  <Button variant="outline" size="sm" onClick={onReset}><KeyRound className="mr-2 h-3.5 w-3.5" />{t('setPassword')}</Button>
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => act(() => api.projects.sendRealmUserRecovery(projectId, user.id), t('recoverySent'))}>
                <Mail className="mr-2 h-3.5 w-3.5" />{t('sendRecovery')}
              </Button>
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => act(() => api.projects.sendRealmUserVerification(projectId, user.id), t('verifySent'))}>
                <Mail className="mr-2 h-3.5 w-3.5" />{t('sendVerify')}
              </Button>
                </>
              )}
              {!user.isAnonymous && (
                <div className="col-span-2 space-y-1.5">
                  {detail?.mfa && (
                    <p className="text-xs text-muted-foreground" data-testid="mfa-state">
                      {detail.mfa.enrolled
                        ? t('mfa.enrolled')
                        : detail.mfa.enrollmentRequired
                          ? t('mfa.required')
                          : t('mfa.off')}
                    </p>
                  )}
                  {detail?.mfa?.enrollmentRequired && !detail.mfa.enrolled ? (
                    <Button variant="outline" size="sm" className="w-full" disabled={busy}
                      onClick={() => act(() => api.projects.requireRealmUserMfa(projectId, user.id, false), t('mfa.removed'))}>
                      <ShieldCheck className="mr-2 h-3.5 w-3.5" />{t('mfa.remove')}
                    </Button>
                  ) : !detail?.mfa?.enrolled ? (
                    <Button variant="outline" size="sm" className="w-full" disabled={busy}
                      onClick={() => act(() => api.projects.requireRealmUserMfa(projectId, user.id, true), t('mfa.requireDone'))}>
                      <ShieldCheck className="mr-2 h-3.5 w-3.5" />{t('mfa.require')}
                    </Button>
                  ) : null}
                </div>
              )}
            </section>

            {/* Sessions */}
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-muted-foreground">{t('sessions')}</h3>
                {sessions.length > 0 && (
                  <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy}
                    onClick={() => act(() => api.projects.logoutRealmUser(projectId, user.id), t('signedOut'))}>
                    <LogOut className="mr-1 h-3.5 w-3.5" />{t('signOutAll')}
                  </Button>
                )}
              </div>
              {sessions.length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">{tShared('noSessions')}</p>
              ) : (
                <div className="space-y-2">
                  {sessions.map((s: RealmSession) => (
                    <div key={s.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-medium">
                          <Globe className="h-3.5 w-3.5 text-muted-foreground" />{s.ipAddress || t('unknownIp')}
                          {s.location && <span className="font-normal text-muted-foreground">· {s.location}</span>}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
                          <Monitor className="h-3 w-3" />
                          {t('session', { clients: (s.clients || []).join(', ') || '—', date: fmtTs(s.lastAccess) })}
                        </div>
                      </div>
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy}
                        onClick={async () => {
                          const ok = await confirmDialog({
                            title: tShared('revokeTitle'),
                            confirmText: tShared('revoke'),
                            description: user.email ? tShared('revokeConfirm', { name: user.email }) : tShared('revokeConfirmUnnamed'),
                            destructive: true,
                          });
                          if (ok) await act(() => api.projects.revokeRealmUserSession(projectId, user.id, s.id), tShared('revoked'));
                        }}>
                        {tShared('revoke')}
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
                <Trash2 className="mr-2 h-3.5 w-3.5" />{tShared('delete')}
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
  const t = useTranslations('projectAuth.sessions');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
  const errors = useRef(tErrors);
  errors.current = tErrors;
  const [sessions, setSessions] = useState<RealmSessionFull[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setSessions(await api.projects.realmSessions(projectId)); }
    catch (err: any) { toast.error(errorText(err, errors.current)); }
    finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  async function revoke(id: string, who?: string) {
    const ok = await confirmDialog({
      title: tShared('revokeTitle'),
      confirmText: tShared('revoke'),
      description: who ? tShared('revokeConfirm', { name: who }) : tShared('revokeConfirmUnnamed'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try { await api.projects.revokeRealmSession(projectId, id); toast.success(tShared('revoked')); await load(); }
    catch (err: any) { toast.error(errorText(err, tErrors)); }
    finally { setBusy(false); }
  }

  if (loading) {
    return <div className="flex h-32 items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" /></div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{t('count', { count: sessions.length })}</p>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="mr-2 h-3.5 w-3.5" />{tShared('refresh')}</Button>
      </div>
      {sessions.length === 0 ? (
        <div className="flex h-40 flex-col items-center justify-center rounded-lg border border-dashed">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-md text-brand-text" aria-hidden><Monitor className="h-6 w-6" /></span>
          <p className="font-medium">{tShared('noSessions')}</p>
        </div>
      ) : (
        <div className="rounded-md border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-4 py-2 text-left font-medium">{t('column.user')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('column.ip')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('column.location')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('column.clients')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('column.started')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('column.lastAccess')}</th>
                <th className="sticky right-0 bg-muted px-4 py-2 text-right font-medium">{t('column.actions')}</th>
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
                    <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy} onClick={() => revoke(s.id, s.username || s.userId || undefined)}>{tShared('revoke')}</Button>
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
  const t = useTranslations('projectAuth.mfa');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
  const errors = useRef(tErrors);
  errors.current = tErrors;
  const [users, setUsers] = useState<MfaUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setUsers(await api.projects.realmMfaUsers(projectId)); }
    catch (err: any) { toast.error(errorText(err, errors.current)); }
    finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  async function removeFactor(userId: string, credentialId: string, email: string, source?: string) {
    if (!(await confirmDialog({ title: t('resetTitle'), description: t('resetConfirm', { email }), confirmText: t('remove'), destructive: true }))) return;
    setBusy(true);
    try {
      if (source === 'basefyio') await api.projects.removeRealmUserAppMfa(projectId, userId);
      else await api.projects.removeRealmUserMfa(projectId, userId, credentialId);
      toast.success(t('removed'));
      await load();
    }
    catch (err: any) { toast.error(errorText(err, tErrors)); }
    finally { setBusy(false); }
  }

  if (loading) {
    return <div className="flex h-32 items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" /></div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 rounded-lg border border-info-border bg-info-subtle p-4 text-sm text-info-text">
        <Info className="h-4 w-4 shrink-0" />
        <p>{t('intro')}</p>
      </div>
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{t('count', { count: users.length })}</p>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="mr-2 h-3.5 w-3.5" />{tShared('refresh')}</Button>
      </div>
      {users.length === 0 ? (
        <div className="flex h-40 flex-col items-center justify-center rounded-lg border border-dashed">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-md text-brand-text" aria-hidden><ShieldCheck className="h-6 w-6" /></span>
          <p className="font-medium">{t('empty')}</p>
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
                      <Badge variant="outline" className="text-xs">{f.source === 'basefyio' ? t('sdk') : t('hosted')}</Badge>
                      <span className="text-muted-foreground">{f.userLabel || ''} {f.createdDate ? t('enrolled', { date: fmtDateOnly(f.createdDate) }) : ''}</span>
                    </div>
                    <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" disabled={busy} onClick={() => removeFactor(u.id, f.id, u.email, f.source)}>{t('remove')}</Button>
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
  const t = useTranslations('projectAuth.policies');
  const tErrors = useTranslations('errors');
  const errors = useRef(tErrors);
  errors.current = tErrors;
  const [pol, setPol] = useState<RealmPolicies | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.projects.getAuthPolicies(projectId)
      .then((p) => setPol({ ...p, password: { ...p.password, minLength: p.password.minLength || 6 } }))
      .catch((err) => toast.error(errorText(err, errors.current)))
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
      toast.success(t('saved'));
    } catch (err: any) { toast.error(errorText(err, tErrors)); }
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
            <h3 className="text-sm font-semibold">{t('bruteForce')}</h3>
            <p className="text-xs text-muted-foreground">{t('bruteForceHint')}</p>
          </div>
          <Toggle label={t('bruteForce')} checked={pol.bruteForceProtected} onChange={(v) => set({ bruteForceProtected: v })} />
        </div>
        {pol.bruteForceProtected && (
          <div className="grid gap-4 sm:grid-cols-2">
            <NumField label={t('maxFailures')} min={1} max={100} value={pol.failureFactor} onChange={(v) => set({ failureFactor: v })} />
            <NumField label={t('waitIncrement')} min={0} max={86400} value={pol.waitIncrementSeconds} onChange={(v) => set({ waitIncrementSeconds: v })} />
            <NumField label={t('maxWait')} min={0} max={86400} value={pol.maxFailureWaitSeconds} onChange={(v) => set({ maxFailureWaitSeconds: v })} />
            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <span className="text-sm">{t('lockout')}</span>
              <Toggle label={t('lockout')} checked={pol.permanentLockout} onChange={(v) => set({ permanentLockout: v })} />
            </div>
          </div>
        )}
      </div>

      {/* Refresh token rotation */}
      {pol.revokeRefreshToken !== undefined && (
        <div className="rounded-lg border p-6 space-y-2">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold">{t('singleUse')}</h3>
              <p className="text-xs text-muted-foreground">
                {t('singleUseHint')}
              </p>
            </div>
            <Toggle label={t('singleUse')} checked={pol.revokeRefreshToken} onChange={(v) => set({ revokeRefreshToken: v })} />
          </div>
        </div>
      )}

      {/* Password policy */}
      <div className="rounded-lg border p-6 space-y-4">
        <div>
          <h3 className="text-sm font-semibold">{t('password')}</h3>
          <p className="text-xs text-muted-foreground">{t('passwordHint')}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <NumField label={t('minLength')} min={6} max={128} value={pol.password.minLength} onChange={(v) => setPw({ minLength: v })} />
          <NumField label={t('history')} min={0} max={24} value={pol.password.historyCount} onChange={(v) => setPw({ historyCount: v })} />
          <NumField label={t('expiry')} min={0} max={3650} value={pol.password.expiryDays} onChange={(v) => setPw({ expiryDays: v })} />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <CheckRow label={t('uppercase')} checked={pol.password.requireUppercase} onChange={(v) => setPw({ requireUppercase: v })} />
          <CheckRow label={t('lowercase')} checked={pol.password.requireLowercase} onChange={(v) => setPw({ requireLowercase: v })} />
          <CheckRow label={t('digit')} checked={pol.password.requireDigits} onChange={(v) => setPw({ requireDigits: v })} />
          <CheckRow label={t('special')} checked={pol.password.requireSpecial} onChange={(v) => setPw({ requireSpecial: v })} />
        </div>
      </div>

      <Button onClick={save} disabled={saving || policyProblem}>{saving ? t('saving') : t('save')}</Button>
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
  const t = useTranslations('projectAuth.policies');
  const bad = (min != null && value < min) || (max != null && value > max) || !Number.isInteger(value);
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input type="number" value={value} min={min} max={max} aria-invalid={bad} className={bad ? 'border-destructive' : undefined}
        onChange={(e) => onChange(Number(e.target.value) || 0)} />
      {bad && <p className="text-xs text-destructive">{min != null && max != null ? t('numberBetween', { min, max }) : t('number')}</p>}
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

const PROVIDER_DEFS: { id: ProviderId; name: string; iconText: string }[] = [
  { id: 'google', name: 'Google', iconText: 'G' },
  { id: 'microsoft', name: 'Microsoft', iconText: 'M' },
  { id: 'apple', name: 'Apple', iconText: 'A' },
  { id: 'github', name: 'GitHub', iconText: 'GH' },
  { id: 'gitlab', name: 'GitLab', iconText: 'GL' },
  { id: 'linkedin', name: 'LinkedIn', iconText: 'in' },
  { id: 'facebook', name: 'Facebook', iconText: 'f' },
  { id: 'twitter', name: 'Twitter', iconText: 'X' },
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
        in{/* i18n-lint-disable-line -- logo */}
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
  const t = useTranslations('projectAuth.providers');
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
        <p>{t('intro')}</p>
      </div>

      <RedirectUrlsCard projectId={projectId} config={config} onSaved={onSaved} />

      {PROVIDER_DEFS.map((p) => (
        <ProviderCard
          key={p.id}
          projectId={projectId}
          provider={p.id}
          label={p.name}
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
  const t = useTranslations('projectAuth.providers.redirect');
  const tErrors = useTranslations('errors');
  const [urls, setUrls] = useState<string[]>(config.redirectUrls ?? []);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(next: string[]) {
    setSaving(true);
    try {
      const updated = await api.projects.updateAuthConfig(projectId, { redirectUrls: next });
      setUrls(updated.redirectUrls ?? next);
      onSaved(updated);
      toast.success(t('saved'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
        toast.error(t('needsHttps'));
        return;
      }
    } catch {
      toast.error(t('invalid'));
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
          <h3 className="text-sm font-semibold">{t('title')}</h3>
          <p className="text-xs text-muted-foreground">
            {t.rich('hint', { code: (chunks) => <code className="font-mono">{chunks}</code> })}
          </p>
        </div>
      </div>

      {urls.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('empty')}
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
                aria-label={t('remove', { url })}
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
          <Plus className="mr-1 h-4 w-4" /> {t('add')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t.rich('scope', { code: (chunks) => <code className="font-mono">{chunks}</code> })}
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
  const t = useTranslations('projectAuth.providers.card');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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
      toast.success(t(isEnabled ? 'enabled' : 'disabled', { provider: label }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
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
            <p className="text-xs text-muted-foreground">{t('hint', { provider: label })}</p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isEnabled}
          aria-label={t('enable', { provider: label })}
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
            <Label>{t('callback')}</Label>
            <div className="flex gap-2">
              <Input value={callbackUrl} readOnly className="font-mono text-xs bg-muted" />
              <Button variant="outline" size="icon" className="shrink-0" onClick={copyCallback} aria-label={t('copyCallback')}>
                {copied ? <Check className="h-4 w-4 text-success-text" /> : <Copy className="h-4 w-4" />}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t('callbackHint', { provider: label })}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{t('clientId')}</Label>
              <Input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder={t('clientIdPlaceholder', { provider: label })}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('clientSecret')}</Label>
              <Input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={hasSecret ? tShared('saved') : t('clientSecretPlaceholder')}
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
              <span className="font-medium">{t('trust', { provider: label })}</span>
              <span className="block text-xs text-muted-foreground">
                {t.rich('trustHint', { provider: label, code: (chunks) => <code>{chunks}</code> })}
              </span>
            </span>
          </label>

          <Button onClick={handleSave} disabled={saving || !clientId}>
            {saving ? tShared('saving') : t('save', { provider: label })}
          </Button>
        </div>
      )}

      {!isEnabled && enabled && (
        <div className="pt-2">
          <Button variant="outline" onClick={handleSave} disabled={saving}>
            {saving ? tShared('saving') : t('disable', { provider: label })}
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
  const t = useTranslations('projectAuth.settings');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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
    ? t('password.minLengthError') : null;
  const expiryEmpty = tokenExpiry.trim() === '';
  const expiryNum = expiryEmpty ? 0 : Number(tokenExpiry);
  const expiryError = !expiryEmpty && (!/^\d+$/.test(tokenExpiry.trim()) || expiryNum < 300 || expiryNum > 2000000000)
    ? t('password.expiryError') : null;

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
      toast.success(t('saved'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <KeyRound className="h-4 w-4 text-muted-foreground" />
          {t('registration')}
        </h3>
        <ToggleSetting
          label={t('signup.label')}
          description={t('signup.description')}
          checked={selfSignup}
          onChange={setSelfSignup}
        />
        <ToggleSetting
          label={t('anonymous.label')}
          description={t('anonymous.description')}
          checked={allowAnonymous}
          onChange={setAllowAnonymous}
        />
        <p className="text-xs text-muted-foreground">{t('savedBelow')}</p>
      </div>

      <BotProtectionCard projectId={projectId} config={config} onSaved={onSaved} />

      <HostedLoginCard projectId={projectId} />

      <PasskeysCard projectId={projectId} config={config} onSaved={onSaved} />

      <AuthUsersTableCard projectId={projectId} />

      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="h-4 w-4 text-muted-foreground" />
          {t('mfa.title')}
        </h3>
        <ToggleSetting
          label={t('mfa.label')}
          description={t('mfa.description')}
          checked={enforceMfa}
          onChange={setEnforceMfa}
        />
      </div>

      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Mail className="h-4 w-4 text-muted-foreground" />
          {t('verification.title')}
        </h3>
        <ToggleSetting
          label={t('verification.label')}
          description={t('verification.description')}
          checked={emailVerification}
          onChange={setEmailVerification}
        />
      </div>

      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Shield className="h-4 w-4 text-muted-foreground" />
          {t('password.title')}
        </h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{t('password.minLength')}</Label>
            <Input type="number" value={minPwLen} onChange={(e) => setMinPwLen(e.target.value)} min={6} max={128}
              aria-invalid={!!minPwError} className={minPwError ? 'border-destructive' : undefined} />
            {minPwError && <p className="text-xs text-destructive">{minPwError}</p>}
          </div>
          <div className="space-y-1.5">
            <Label>{t('password.expiry')}</Label>
            <Input type="number" value={tokenExpiry} onChange={(e) => setTokenExpiry(e.target.value)} min={300}
              placeholder={t('password.expiryPlaceholder')}
              aria-invalid={!!expiryError} className={expiryError ? 'border-destructive' : undefined} />
            {expiryError ? (
              <p className="text-xs text-destructive">{expiryError}</p>
            ) : expiryEmpty ? (
              <p className="text-xs text-muted-foreground">{t('password.expiryEmpty')}</p>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 rounded-lg border border-info-border bg-info-subtle p-4 text-sm text-info-text">
        <Info className="h-4 w-4 shrink-0" />
        <p>{t('note')}</p>
      </div>

      <Button onClick={handleSave} disabled={saving || !!minPwError || !!expiryError}>
        {saving ? tShared('saving') : t('save')}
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
  const t = useTranslations('projectAuth.settings.bot');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border p-6 space-y-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Bot className="h-4 w-4 text-muted-foreground" />
        {t('title')}
      </h3>
      <ToggleSetting
        label={t('label')}
        description={t('description')}
        checked={enabled}
        onChange={setEnabled}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="captcha-provider">{t('provider')}</Label>
          <FormSelect id="captcha-provider"
            className="h-9 w-full"
            value={provider}
            onChange={(e) => setProvider(e.target.value as 'turnstile' | 'hcaptcha')}
>
            <option value="turnstile">Cloudflare Turnstile</option>{/* i18n-lint-disable-line -- product name */}
            <option value="hcaptcha">hCaptcha</option>
          </FormSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="captcha-site-key">{t('siteKey')}</Label>
          <Input id="captcha-site-key" value={siteKey} onChange={(e) => setSiteKey(e.target.value)} placeholder={t('siteKeyPlaceholder')} autoComplete="off" />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="captcha-secret">{t('secretKey')}</Label>
          <Input id="captcha-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password"
            placeholder={secretSet ? t('secretKeep') : t('secretPaste')}
            aria-invalid={missingSecret} className={missingSecret ? 'border-destructive' : undefined} />
          <p className="text-xs text-muted-foreground">
            {secretSet ? t('secretStored') : t('secretNote')}
          </p>
          {missingSecret && <p className="text-xs text-destructive">{t('secretMissing')}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={saving || missingSecret}
          onClick={() => save({
            captchaEnabled: enabled,
            captchaProvider: provider,
            captchaSiteKey: siteKey.trim() || null,
            ...(secret.trim() ? { captchaSecretKey: secret.trim() } : {}),
          }, t('saved'))}>
          {saving ? tShared('saving') : t('save')}
        </Button>
        {secretSet && (
          <Button size="sm" variant="outline" disabled={saving}
            onClick={() => save({ captchaSecretKey: null }, t('removed'))}>
            {t('remove')}
          </Button>
        )}
        <span className="text-xs text-muted-foreground">{t('saveNote')}</span>
      </div>
    </div>
  );
}

/**
 * Where the hosted login page is (#365): passkeys, authenticator-app setup and social sign-in
 * run there, and nothing else in the dashboard said where "there" was.
 */
function HostedLoginCard({ projectId }: { projectId: string }) {
  const t = useTranslations('projectAuth.settings.hosted');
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

  async function copy(value: string, done: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(done);
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  const rows: { id: 'page' | 'passkey'; value: string }[] = info
    ? [
        { id: 'page', value: info.pageBase },
        { id: 'passkey', value: info.startUrl('passkey') },
      ]
    : [];

  const mono = (chunks: React.ReactNode) => <code className="font-mono">{chunks}</code>;

  return (
    <div className="rounded-lg border p-6 space-y-4" data-testid="hosted-login-card">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Globe className="h-4 w-4 text-muted-foreground" />
        {t('title')}
      </h3>
      <p className="text-xs text-muted-foreground">
        {info ? t.rich('introHost', { host: info.host, code: mono }) : t('intro')}{' '}
        {t.rich('usage', {
          providerCall: "signInWithProvider('google')",
          request: `GET …/auth/signin/<provider>?redirect_to=<${t('requestUrl')}>`,
          code: mono,
        })}
      </p>
      {failed && <p className="text-xs text-muted-foreground">{t('failed')}</p>}
      {rows.map((row) => (
        <div key={row.id} className="space-y-1">
          <Label className="text-xs">{t(`${row.id}.label`)}</Label>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-xs" title={row.value}>
              {row.value}
            </code>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label={t(`${row.id}.copy`)}
              onClick={() => void copy(row.value, t(`${row.id}.copied`))}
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
  const t = useTranslations('projectAuth.settings.passkeys');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
  const saved = config.passkeyEnabled ?? false;
  const [enabled, setEnabled] = useState(saved);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const updated = await api.projects.updateAuthConfig(projectId, { passkeyEnabled: enabled });
      onSaved(updated);
      setEnabled(updated.passkeyEnabled ?? false);
      toast.success(updated.passkeyEnabled ? t('on') : t('off'));
    } catch (err: any) {
      setEnabled(saved);
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border p-6 space-y-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <KeyRound className="h-4 w-4 text-muted-foreground" />
        {t('title')}
      </h3>
      <ToggleSetting
        label={t('label')}
        description={t('description')}
        checked={enabled}
        onChange={setEnabled}
      />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={saving || enabled === saved} onClick={save}>
          {saving ? tShared('saving') : t('save')}
        </Button>
      </div>
    </div>
  );
}

/** The read-only `auth.users` copy of the end users in the project database. Saved on its own. */
function AuthUsersTableCard({ projectId }: { projectId: string }) {
  const t = useTranslations('projectAuth.settings.usersTable');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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
      toast.success(updated.enabled ? t('on') : t('off'));
    } catch (err: any) {
      setEnabled(status?.enabled ?? false);
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border p-6 space-y-4" data-testid="auth-users-table-card">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Users className="h-4 w-4 text-muted-foreground" />
        {t('title')}
      </h3>
      {failed ? (
        <p className="text-xs text-muted-foreground">{t('failed')}</p>
      ) : !status ? (
        <p className="text-xs text-muted-foreground">{t('loading')}</p>
      ) : (
        <>
          <ToggleSetting
            label={t('label')}
            description={t('description')}
            checked={enabled}
            onChange={setEnabled}
          />
          {status.enabled && status.rows !== null && (
            <p className="text-xs text-muted-foreground">
              {status.syncedAt
                ? t('rowsSynced', { count: status.rows, date: formatDateTime(status.syncedAt) })
                : t('rows', { count: status.rows })}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={saving || enabled === status.enabled} onClick={save}>
              {saving ? tShared('saving') : t('save')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/* ────────────────────────────────────────────────────── Email Tab */
const SES_REGIONS = [
  'us-east-1', 'us-east-2', 'us-west-2', 'eu-west-1', 'eu-central-1',
  'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1',
] as const;

function EmailTab({
  projectId,
  config,
  onSaved,
}: {
  projectId: string;
  config: ProjectAuthConfig;
  onSaved: (c: ProjectAuthConfig) => void;
}) {
  const t = useTranslations('projectAuth.email');
  const tTemplates = useTranslations('projectAuth.templates');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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

  const [editingTemplate, setEditingTemplate] = useState<TemplateKey | null>(null);

  type TemplateKey = 'verify' | 'reset' | 'welcome' | 'invite' | 'magic_link' | 'change_email' | 'reauth';
  type SubjectField = keyof ProjectAuthConfig & `${string}Subject`;
  type BodyField = keyof ProjectAuthConfig & `${string}Body`;

  const templates: {
    key: TemplateKey;
    subjectField: SubjectField;
    bodyField: BodyField;
    defaultSubject: string;
    defaultBody: string;
    variables: string[];
  }[] = [
    {
      key: 'verify',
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
            {t('title')}
          </h3>
          <Badge variant="secondary">{t('optional')}</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {t('intro')}
        </p>

        <div className="space-y-1.5">
          <Label>{t('provider')}</Label>
          <FormSelect aria-label={t('provider')}
            className="h-9 w-full"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
>
            <option value="">{t('providers.default')}</option>
            <option value="smtp">{t('providers.smtp')}</option>
            <option value="tsmartsend">{t('providers.tsmartsend')}</option>
            {config.emailProvider === 'resend' && <option value="resend">{t('providers.resend')}</option>}
            <option value="sendgrid">SendGrid</option>{/* i18n-lint-disable-line -- product name */}
            <option value="ses">Amazon SES</option>{/* i18n-lint-disable-line -- product name */}
            <option value="none">{t('providers.none')}</option>
          </FormSelect>
        </div>

        {provider === 'none' && (
          <p className="text-sm text-muted-foreground">
            {t.rich('noneNote', { code: (chunks) => <code className="text-xs">{chunks}</code> })}
          </p>
        )}

        {provider === 'smtp' && (
          <div className="grid gap-4 sm:grid-cols-2">
            {([
              { key: 'host', placeholder: 'smtp.example.com', value: smtpHost, set: setSmtpHost, type: 'text' },
              { key: 'port', placeholder: '587', value: smtpPort, set: setSmtpPort, type: 'text' },
              { key: 'user', placeholder: 'user@example.com', value: smtpUser, set: setSmtpUser, type: 'text' },
              {
                key: 'pass',
                placeholder: config.smtpPass ? tShared('saved') : t('smtp.passPlaceholder'),
                value: smtpPass,
                set: setSmtpPass,
                type: 'password',
              },
            ] as const).map((f) => {
              const error = smtpTouched[f.key] ? smtpErrors[f.key] : undefined;
              return (
                <div key={f.key} className="space-y-1.5">
                  <Label htmlFor={`smtp-${f.key}`}>
                    {t(`smtp.${f.key}`)}
                    <span className="ml-0.5 text-destructive" aria-hidden>*</span>
                  </Label>
                  <Input
                    id={`smtp-${f.key}`}
                    type={f.type}
                    placeholder={f.placeholder}
                    value={f.value}
                    onChange={(e) => f.set(e.target.value)}
                    onBlur={() => setSmtpTouched((prev) => ({ ...prev, [f.key]: true }))}
                    required
                    aria-required
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `smtp-${f.key}-error` : undefined}
                  />
                  {error && (
                    <p id={`smtp-${f.key}-error`} className="text-xs text-destructive">
                      {t(`error.${error}`)}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {provider === 'tsmartsend' && (
          <div className="space-y-1.5">
            <Label>{t('emailApiKey')}</Label>
            <Input type="password" placeholder={config.tsmartsendApiKey ? tShared('saved') : 'ts_xxxx...'} value={tsmartsendApiKey} onChange={(e) => setTsmartsendApiKey(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              {t.rich('emailApiHelp', {
                link: (chunks) => <a href="https://app.tsmartsend.com/signup" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">{chunks}</a>,
              })}
            </p>
          </div>
        )}

        {provider === 'resend' && (
          <div className="space-y-1.5">
            <Label>{t('resendKey')}</Label>
            <Input type="password" placeholder={config.resendApiKey ? tShared('saved') : 're_xxxx...'} value={resendApiKey} onChange={(e) => setResendApiKey(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t.rich('keyFrom', { place: 'resend.com/api-keys', link: (chunks) => <a href="https://resend.com/api-keys" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">{chunks}</a> })}</p>
          </div>
        )}

        {provider === 'sendgrid' && (
          <div className="space-y-1.5">
            <Label>{t('sendgridKey')}</Label>
            <Input type="password" placeholder={config.sendgridApiKey ? tShared('saved') : 'SG.xxxx...'} value={sendgridApiKey} onChange={(e) => setSendgridApiKey(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t.rich('sendgridHelp', { link: (chunks) => <a href="https://app.sendgrid.com/settings/api_keys" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">{chunks}</a> })}</p>
          </div>
        )}

        {provider === 'ses' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{t('accessKey')}</Label>
              <Input type="password" placeholder={config.sesAccessKey ? tShared('saved') : 'AKIA...'} value={sesAccessKey} onChange={(e) => setSesAccessKey(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>{t('secretKey')}</Label>
              <Input type="password" placeholder={config.sesSecretKey ? tShared('saved') : t('secretKeyPlaceholder')} value={sesSecretKey} onChange={(e) => setSesSecretKey(e.target.value)} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>{t('region')}</Label>
              <FormSelect aria-label={t('region')}
                className="h-9 w-full"
                value={sesRegion}
                onChange={(e) => setSesRegion(e.target.value)}
>
                {SES_REGIONS.map((region) => <option key={region} value={region}>{t(`regions.${region}`)}</option>)}
              </FormSelect>
            </div>
          </div>
        )}

        {(provider || config.emailProvider) && (
          <>
            {provider && <div className="grid gap-4 sm:grid-cols-2 pt-2 border-t">
              <div className="space-y-1.5">
                <Label htmlFor="sender-email">{t('senderEmail')}</Label>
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
                    {t(`error.${senderError}`)}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>{t('senderName')}</Label>
                <Input placeholder={t('senderNamePlaceholder')} value={senderName} onChange={(e) => setSenderName(e.target.value)} />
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
                  toast.success(t('saved'));
                } catch (err: any) {
                  toast.error(errorText(err, tErrors));
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? tShared('saving') : t('save')}
            </Button>
            {smtpInvalid && (
              <p className="text-xs text-muted-foreground">{t('fixFields')}</p>
            )}
          </>
        )}

        {!provider && (
          <div className="flex items-center gap-2 rounded-lg border border-info-border bg-info-subtle p-3 text-sm text-info-text">
            <Info className="h-4 w-4 shrink-0" />
            <p>{t('builtIn')}</p>
          </div>
        )}
      </div>

      {/* Email Templates */}
      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Mail className="h-4 w-4 text-muted-foreground" />
          {tTemplates('title')}
        </h3>
        <p className="text-sm text-muted-foreground">
          {tTemplates.rich('intro', {
            otp: '{{otp}}',
            projectName: '{{project_name}}',
            verifyUrl: '{{verify_url}}',
            email: '{{email}}',
            code: (chunks) => <code className="rounded bg-muted px-1 text-xs">{chunks}</code>,
          })}
        </p>

        <div className="space-y-3">
          {templates.map((template) => (
            <div key={template.key} className="flex items-center justify-between rounded-md border p-4">
              <div className="flex-1 min-w-0 mr-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium">{tTemplates(`item.${template.key}.name`)}</p>
                  {config[template.subjectField] && (
                    <Badge variant="outline" className="text-xs">{tTemplates('customized')}</Badge>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{tTemplates(`item.${template.key}.description`)}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setEditingTemplate(template.key)}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" />
                {tTemplates('customize')}
              </Button>
            </div>
          ))}
        </div>
      </div>

      {/* SDK Usage Example */}
      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Info className="h-4 w-4 text-muted-foreground" />
          {t('sdkUsage')}
        </h3>
        <SdkCodeBlock />
      </div>

      {editingTemplate && (() => {
        const tpl = templates.find((template) => template.key === editingTemplate)!;
        return (
          <TemplateEditorDialog
            projectId={projectId}
            config={config}
            templateLabel={tTemplates(`item.${editingTemplate}.name`)}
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
  const t = useTranslations('projectAuth.templates.editor');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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
      toast.success(t('saved', { template: templateLabel }));
      onClose();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title', { template: templateLabel })}</DialogTitle>
          <DialogDescription>
            {t('variables')}{' '}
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
            <Label>{t('subject')}</Label>
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={defaultSubject}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>{t('body')}</Label>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowPreview(!showPreview)}
                className="h-7 text-xs"
              >
                <Eye className="mr-1 h-3 w-3" />
                {showPreview ? t('edit') : t('preview')}
              </Button>
            </div>

            {showPreview ? (
              <div className="rounded-md border bg-background p-4 min-h-[200px]">
                <p className="mb-2 text-xs font-medium text-muted-foreground">{t('previewSubject', { subject: applyVars(subject) })}</p>
                {/* Isolated, script-less frame: the email renders on its own white page, not with the app theme. */}
                <iframe
                  title={t('previewTitle')}
                  sandbox=""
                  className="h-[360px] w-full border-t bg-background pt-2"
                  srcDoc={`<!doctype html><meta charset="utf-8"><body style="margin:8px;background:#fff;color:#111;font:14px/1.5 system-ui,sans-serif">${sanitizeHtmlPreview(applyVars(body))}`}
                />
              </div>
            ) : (
              <Textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={`<h2>${t('bodyPlaceholder')}</h2>`}
                className="min-h-[200px] font-mono text-xs"
              />
            )}
          </div>
        </div>

        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="ghost" size="sm" onClick={() => { setSubject(defaultSubject); setBody(defaultBody); }} className="mr-auto">
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
            {t('reset')}
          </Button>
          <Button variant="outline" onClick={onClose}>{tShared('cancel')}</Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? tShared('saving') : t('save')}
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
  const t = useTranslations('projectAuth.email');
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
        aria-label={copied ? t('codeCopied') : t('copyCode')}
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
  const t = useTranslations('projectAuth.editUser');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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
      toast.success(t('updated'));
      onSaved();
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
            {t.rich('description', { email: user.email, strong: (chunks) => <span className="font-medium">{chunks}</span> })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="eu-first">{tShared('firstName')}</Label>
              <Input
                id="eu-first"
                value={form.firstName}
                onChange={(e) => setForm((p) => ({ ...p, firstName: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eu-last">{tShared('lastName')}</Label>
              <Input
                id="eu-last"
                value={form.lastName}
                onChange={(e) => setForm((p) => ({ ...p, lastName: e.target.value }))}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="eu-email">{tShared('emailRequired')}</Label>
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
              <Label htmlFor="eu-phone">{t('phone')}</Label>
              <Input
                id="eu-phone"
                value={form.phoneNumber}
                onChange={(e) => setForm((p) => ({ ...p, phoneNumber: e.target.value }))}
                placeholder="+1 555 0100"
              />
            </div>
            <label className="flex items-end justify-between gap-2 pb-1">
              <span className="text-sm">{t('phoneVerified')}</span>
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
              <p className="text-sm font-medium">{t('status')}</p>
              <p className="text-xs text-muted-foreground">{t('statusHint')}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.enabled}
              aria-label={t('enabled')}
              onClick={() => setForm((p) => ({ ...p, enabled: !p.enabled }))}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                form.enabled ? 'bg-primary' : 'bg-input'
              }`}
            >
              <span className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-background transition-transform ${form.enabled ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{tShared('cancel')}</Button>
            <Button type="submit" disabled={saving}>{saving ? tShared('saving') : t('save')}</Button>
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
  const t = useTranslations('projectAuth.resetPassword');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 6) {
      toast.error(tShared('passwordTooShort'));
      return;
    }
    setSaving(true);
    try {
      await api.projects.resetRealmUserPassword(projectId, user.id, password);
      toast.success(t('done'));
      setPassword('');
      onDone();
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
            {t.rich('description', { email: user.email, strong: (chunks) => <span className="font-medium">{chunks}</span> })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="rp-pass">{t('new')}</Label>
            <div className="relative">
              <Input
                id="rp-pass"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                placeholder={t('placeholder')}
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? tShared('hidePassword') : tShared('showPassword')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{tShared('cancel')}</Button>
            <Button type="submit" disabled={saving}>{saving ? t('busy') : t('submit')}</Button>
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
  const t = useTranslations('projectAuth.createUser');
  const tShared = useTranslations('projectAuth.shared');
  const tErrors = useTranslations('errors');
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
        ? t('emailMissing')
        : /^[^\s@]+@[^\s@]+$/.test(form.email.trim()) ? undefined : t('emailInvalid'),
      password: !form.password
        ? t('passwordMissing')
        : form.password.length < 6 ? tShared('passwordTooShort') : undefined,
    };
    setErrors(next);
    if (next.email || next.password) {
      document.getElementById(next.email ? 'cu-email' : 'cu-pass')?.focus();
      return;
    }
    setSaving(true);
    try {
      await api.projects.createRealmUser(projectId, form);
      toast.success(t('created'));
      setForm({ email: '', password: '', firstName: '', lastName: '' });
      onOpenChange(false);
      onCreated();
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
        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cu-first">{tShared('firstName')}</Label>
              <Input id="cu-first" value={form.firstName} onChange={(e) => update('firstName', e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cu-last">{tShared('lastName')}</Label>
              <Input id="cu-last" value={form.lastName} onChange={(e) => update('lastName', e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cu-email">{tShared('emailRequired')}</Label>
            <Input id="cu-email" type="email" value={form.email} onChange={(e) => update('email', e.target.value)} required
              aria-invalid={!!errors.email} aria-describedby={errors.email ? 'cu-email-error' : undefined}
              className={errors.email ? 'border-destructive' : undefined} />
            {errors.email && <p id="cu-email-error" role="alert" className="text-xs text-destructive">{errors.email}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cu-pass">{t('password')}</Label>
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
                aria-label={showPassword ? tShared('hidePassword') : tShared('showPassword')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {errors.password && <p id="cu-pass-error" role="alert" className="text-xs text-destructive">{errors.password}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{tShared('cancel')}</Button>
            <Button type="submit" disabled={saving}>{saving ? t('busy') : t('submit')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
