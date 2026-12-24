'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { PageHeader } from '@/components/ui/page-header';
import { getAccessToken, parseJwt } from '@/lib/auth';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type { ApiToken, CreatedApiToken } from '@/lib/types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { holdsMcpScope } from '@/components/mcp-setup';
import { KeyRound, Plus, Copy, Loader2, RefreshCw, Trash2, Check, Pencil, Search } from 'lucide-react';
import { formatDate } from '@/lib/format';
import { apiTokenState, type ApiTokenState } from '@/lib/api-token-state';

function fmtDate(ts?: string | null) {
  return ts ? formatDate(ts) : '—';
}

/** Compact relative time like "3d ago" / "5m ago"; em dash when never. */
function useAgo() {
  const t = useTranslations('apiTokens.list.ago');
  return (ts?: string | null) => {
    if (!ts) return '—';
    const diff = Date.now() - new Date(ts).getTime();
    if (diff < 0) return t('justNow');
    const m = Math.floor(diff / 60000);
    if (m < 1) return t('justNow');
    if (m < 60) return t('minutes', { count: String(m) });
    const h = Math.floor(m / 60);
    if (h < 24) return t('hours', { count: String(h) });
    const d = Math.floor(h / 24);
    if (d < 30) return t('days', { count: String(d) });
    const mo = Math.floor(d / 30);
    if (mo < 12) return t('months', { count: String(mo) });
    return t('years', { count: String(Math.floor(mo / 12)) });
  };
}

type StatusFilter = 'all' | 'active' | 'revoked';

export function ApiTokens() {
  const router = useRouter();
  const t = useTranslations('apiTokens.list');
  const tErrors = useTranslations('errors');
  const ago = useAgo();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const load = useCallback(async () => {
    try {
      setTokens(await api.apiTokens.list());
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('loadFailed') }));
    } finally {
      setLoading(false);
    }
    // `t` changes with the language: the list is not fetched again for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const me = useMemo(() => parseJwt(getAccessToken() ?? '')?.sub ?? '', []);
  useLiveArea({ user: me }, ['account'], load);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => {
    let active = 0;
    let revoked = 0;
    for (const token of tokens) (apiTokenState(token) === 'active' ? active++ : revoked++);
    return { all: tokens.length, active, revoked };
  }, [tokens]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tokens.filter((token) => {
      if (statusFilter === 'active' && apiTokenState(token) !== 'active') return false;
      if (statusFilter === 'revoked' && apiTokenState(token) === 'active') return false;
      if (q && !token.name.toLowerCase().includes(q) && !token.tokenPrefix.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tokens, search, statusFilter]);
  // The tour points at the actions of the first active row (revoked rows have Edit and Roll disabled).
  const firstActiveId = filtered.find((token) => token.status === 'active')?.id;

  const revoke = async (token: ApiToken) => {
    const isActive = token.status === 'active';
    const ok = await confirmDialog(
      isActive
        ? {
            title: t('revokeTitle'),
            description: t('revokeText', { name: token.name }),
            confirmText: t('revoke'),
            destructive: true,
          }
        : {
            title: t('removeTitle'),
            description: t('removeText', { name: token.name }),
            confirmText: t('remove'),
            destructive: true,
          },
    );
    if (!ok) return;
    try {
      await api.apiTokens.revoke(token.id);
      toast.success(isActive ? t('revoked') : t('removed'));
      load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('revokeFailed') }));
    }
  };

  const roll = async (token: ApiToken) => {
    const ok = await confirmDialog({
      title: t('rollTitle'),
      description: t('rollText', { name: token.name }),
      confirmText: t('roll'),
    });
    if (!ok) return;
    try {
      const res = await api.apiTokens.roll(token.id);
      setCreated(res);
      load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('rollFailed') }));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<KeyRound />}
        title={t('title')}
        description={t('description')}
        actions={
          <Button onClick={() => router.push('/dashboard/account/api-tokens/new')} data-tour="api-tokens-create">
            <Plus className="mr-1 h-4 w-4" /> {t('create')}
          </Button>
        }
      />

      {/* Toolbar: search + status filter chips */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('search')}
            className="h-9 w-full rounded-lg border bg-background pl-8 pr-3 text-sm outline-none focus:ring-1 focus:ring-primary/50"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5" data-tour="api-tokens-status-filter">
          {([
            { key: 'all', n: counts.all },
            { key: 'active', n: counts.active },
            { key: 'revoked', n: counts.revoked },
          ] as { key: StatusFilter; n: number }[]).map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setStatusFilter(f.key)}
              className={`flex items-center gap-1.5 rounded-sm border px-3 py-1 text-xs font-medium transition-colors ${
                statusFilter === f.key
                  ? 'border-primary bg-selected text-primary'
                  : 'border-border text-muted-foreground hover:bg-accent'
              }`}
            >
              {t(`filter.${f.key}`)}
              <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{f.n}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Table. `relative`: the hidden "Actions" heading is absolutely positioned, and without a positioned
          scroller it hangs off the page itself and widens it to the width of the table. */}
      <div className="overflow-hidden rounded-md border bg-card">
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <thead data-tour={loading ? undefined : 'api-tokens-table'}>
              <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">{t('column.token')}</th>
                <th className="px-4 py-2.5 font-medium">{t('column.permissions')}</th>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">{t('column.lastUsed')}</th>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">{t('column.created')}</th>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">{t('column.expires')}</th>
                <th className="px-4 py-2.5 font-medium">{t('column.status')}</th>
                <th className="sticky right-0 bg-subtle px-4 py-2.5"><span className="sr-only">{t('column.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                    <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-sm text-muted-foreground">
                    {tokens.length === 0
                      ? t('empty')
                      : t('noMatch')}
                  </td>
                </tr>
              ) : (
                filtered.map((token) => {
                  const shown = token.scopes.slice(0, 3);
                  const extra = token.scopes.length - shown.length;
                  return (
                    <tr key={token.id} className="border-b last:border-0 hover:bg-accent/40">
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium">{token.name}</div>
                        <code className="mt-0.5 inline-block rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          {token.tokenPrefix}…
                        </code>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex max-w-[280px] flex-wrap items-center gap-1">
                          {shown.map((s) => (
                            <span key={s} className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              {s}
                            </span>
                          ))}
                          {extra > 0 && (
                            <span className="text-xs font-medium text-muted-foreground">+{extra}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap text-muted-foreground">
                        {ago(token.lastUsedAt)}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap text-muted-foreground" title={fmtDate(token.createdAt)}>
                        {ago(token.createdAt)}
                      </td>
                      <td
                        className={`px-4 py-3 align-top whitespace-nowrap ${token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now() ? 'text-danger-text' : 'text-muted-foreground'}`}
                        title={token.expiresAt ? fmtDate(token.expiresAt) : undefined}
                      >
                        {token.expiresAt ? (new Date(token.expiresAt).getTime() <= Date.now() ? t('expired') : fmtDate(token.expiresAt)) : t('never')}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <StatusBadge state={apiTokenState(token)} />
                      </td>
                      <td className="sticky right-0 bg-card px-2 py-3 align-top">
                        <div className="flex items-center justify-end gap-0.5" data-tour={token.id === firstActiveId ? 'api-tokens-row-actions' : undefined}>
                          <Button size="sm" variant="ghost" onClick={() => router.push(`/dashboard/account/api-tokens/${token.id}/edit`)} title={t('edit')} disabled={token.status !== 'active'}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => roll(token)} title={t('rollSecret')} disabled={token.status !== 'active'}>
                            <RefreshCw className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => revoke(token)} title={token.status === 'active' ? t('revoke') : t('removeFromList')}>
                            <Trash2 className={`h-3.5 w-3.5 ${token.status === 'active' ? 'text-danger-text' : 'text-muted-foreground'}`} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <SecretModal token={created} onClose={() => setCreated(null)} />
    </div>
  );
}

function StatusBadge({ state }: { state: ApiTokenState }) {
  const t = useTranslations('apiTokens.list.state');
  const active = state === 'active';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-xs px-2 py-0.5 text-xs font-medium ${
        active
          ? 'bg-success-subtle text-success-text'
          : 'bg-danger-subtle text-danger-text'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-success' : 'bg-danger'}`} />
      {t(state === 'active' ? 'active' : state === 'expired' ? 'expired' : 'revoked')}
    </span>
  );
}

function SecretModal({ token, onClose }: { token: CreatedApiToken | null; onClose: () => void }) {
  const t = useTranslations('apiTokens.secret');
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token.token);
    } catch {
      // The token is shown once: never claim a copy that did not happen.
      toast.error(t('copyFailed'));
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Dialog open={!!token} onOpenChange={(v) => !v && onClose()}>
      {/* Shown once: only a button closes it, never a stray click or Escape. */}
      <DialogContent className="max-h-[90vh] max-w-lg grid-cols-[minmax(0,1fr)] overflow-y-auto" onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription className="text-danger-text">
            {t('warning')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
          <code className="min-w-0 flex-1 truncate text-xs">{token?.token}</code>
          <Button aria-label={t('copy')} size="sm" variant="outline" onClick={copy}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </Button>
        </div>
        {/* A rolled secret replaces the old one in every client, so the setup is offered again. */}
        {token && holdsMcpScope(token.scopes) && (
          <p className="text-xs text-muted-foreground">
            {t.rich('mcp', { link: (c) => <Link href="/dashboard/account/mcp" className="underline">{c}</Link> })}
          </p>
        )}
        <DialogFooter>
          <Button onClick={onClose}>{t('done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
