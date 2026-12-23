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
import { holdsMcpScope } from '@/components/mcp-setup';
import { KeyRound, Plus, Copy, Loader2, RefreshCw, Trash2, Check, Pencil, Search } from 'lucide-react';
import { formatDate } from '@/lib/format';
import { apiTokenState, type ApiTokenState } from '@/lib/api-token-state';

function fmtDate(ts?: string | null) {
  return ts ? formatDate(ts) : '—';
}

/** Compact relative time like "3d ago" / "5m ago"; em dash when never. */
function ago(ts?: string | null) {
  if (!ts) return '—';
  const diff = Date.now() - new Date(ts).getTime();
  if (diff < 0) return 'just now';
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

type StatusFilter = 'all' | 'active' | 'revoked';

export function ApiTokens() {
  const router = useRouter();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const load = useCallback(async () => {
    try {
      setTokens(await api.apiTokens.list());
    } catch (e: any) {
      toast.error(e?.message || 'Failed to load API tokens');
    } finally {
      setLoading(false);
    }
  }, []);
  const me = useMemo(() => parseJwt(getAccessToken() ?? '')?.sub ?? '', []);
  useLiveArea({ user: me }, ['account'], load);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => {
    let active = 0;
    let revoked = 0;
    for (const t of tokens) (apiTokenState(t) === 'active' ? active++ : revoked++);
    return { all: tokens.length, active, revoked };
  }, [tokens]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tokens.filter((t) => {
      if (statusFilter === 'active' && apiTokenState(t) !== 'active') return false;
      if (statusFilter === 'revoked' && apiTokenState(t) === 'active') return false;
      if (q && !t.name.toLowerCase().includes(q) && !t.tokenPrefix.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tokens, search, statusFilter]);
  // The tour points at the actions of the first active row (revoked rows have Edit and Roll disabled).
  const firstActiveId = filtered.find((t) => t.status === 'active')?.id;

  const revoke = async (t: ApiToken) => {
    const isActive = t.status === 'active';
    const ok = await confirmDialog(
      isActive
        ? {
            title: 'Revoke token',
            description: `Revoke "${t.name}"? Any agent using it will immediately stop working. Revocation is permanent.`,
            confirmText: 'Revoke',
            destructive: true,
          }
        : {
            title: 'Remove token',
            description: `Remove the revoked token "${t.name}" from the list?`,
            confirmText: 'Remove',
            destructive: true,
          },
    );
    if (!ok) return;
    try {
      await api.apiTokens.revoke(t.id);
      toast.success(isActive ? 'Token revoked' : 'Token removed');
      load();
    } catch (e: any) {
      toast.error(e?.message || 'Revoke failed');
    }
  };

  const roll = async (t: ApiToken) => {
    const ok = await confirmDialog({
      title: 'Roll token',
      description: `Generate a new secret for "${t.name}"? The current secret stops working immediately.`,
      confirmText: 'Roll',
    });
    if (!ok) return;
    try {
      const res = await api.apiTokens.roll(t.id);
      setCreated(res);
      load();
    } catch (e: any) {
      toast.error(e?.message || 'Roll failed');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<KeyRound />}
        title="API Tokens"
        description="Scoped tokens for your agents and scripts to drive your account and projects over the API."
        actions={
          <Button onClick={() => router.push('/dashboard/account/api-tokens/new')} data-tour="api-tokens-create">
            <Plus className="mr-1 h-4 w-4" /> Create Token
          </Button>
        }
      />

      {/* Toolbar: search + status filter chips */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tokens…"
            className="h-9 w-full rounded-lg border bg-background pl-8 pr-3 text-sm outline-none focus:ring-1 focus:ring-primary/50"
          />
        </div>
        <div className="flex items-center gap-1.5" data-tour="api-tokens-status-filter">
          {([
            { key: 'all', label: 'All', n: counts.all },
            { key: 'active', label: 'Active', n: counts.active },
            { key: 'revoked', label: 'Revoked or expired', n: counts.revoked },
          ] as { key: StatusFilter; label: string; n: number }[]).map((f) => (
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
              {f.label}
              <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{f.n}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-md border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead data-tour={loading ? undefined : 'api-tokens-table'}>
              <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">Token</th>
                <th className="px-4 py-2.5 font-medium">Permissions</th>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">Last used</th>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">Created</th>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">Expires</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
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
                      ? 'No API tokens yet. Create one to let an agent use your account.'
                      : 'No tokens match your filter.'}
                  </td>
                </tr>
              ) : (
                filtered.map((t) => {
                  const shown = t.scopes.slice(0, 3);
                  const extra = t.scopes.length - shown.length;
                  return (
                    <tr key={t.id} className="border-b last:border-0 hover:bg-accent/40">
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium">{t.name}</div>
                        <code className="mt-0.5 inline-block rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          {t.tokenPrefix}…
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
                        {ago(t.lastUsedAt)}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap text-muted-foreground" title={fmtDate(t.createdAt)}>
                        {ago(t.createdAt)}
                      </td>
                      <td
                        className={`px-4 py-3 align-top whitespace-nowrap ${t.expiresAt && new Date(t.expiresAt).getTime() <= Date.now() ? 'text-danger-text' : 'text-muted-foreground'}`}
                        title={t.expiresAt ? fmtDate(t.expiresAt) : undefined}
                      >
                        {t.expiresAt ? (new Date(t.expiresAt).getTime() <= Date.now() ? 'Expired' : fmtDate(t.expiresAt)) : 'Never'}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <StatusBadge state={apiTokenState(t)} />
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex items-center justify-end gap-0.5" data-tour={t.id === firstActiveId ? 'api-tokens-row-actions' : undefined}>
                          <Button size="sm" variant="ghost" onClick={() => router.push(`/dashboard/account/api-tokens/${t.id}/edit`)} title="Edit" disabled={t.status !== 'active'}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => roll(t)} title="Roll secret" disabled={t.status !== 'active'}>
                            <RefreshCw className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => revoke(t)} title={t.status === 'active' ? 'Revoke' : 'Remove from list'}>
                            <Trash2 className={`h-3.5 w-3.5 ${t.status === 'active' ? 'text-danger-text' : 'text-muted-foreground'}`} />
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
      {state === 'active' ? 'Active' : state === 'expired' ? 'Expired' : 'Revoked'}
    </span>
  );
}

function SecretModal({ token, onClose }: { token: CreatedApiToken | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token.token);
    } catch {
      // The token is shown once: never claim a copy that did not happen.
      toast.error('Could not copy. Select the token and copy it by hand.');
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
          <DialogTitle>Copy your API token</DialogTitle>
          <DialogDescription className="text-danger-text">
            This is the only time the token is shown. Store it securely — you can&apos;t see it again.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
          <code className="min-w-0 flex-1 truncate text-xs">{token?.token}</code>
          <Button aria-label="Copy token" size="sm" variant="outline" onClick={copy}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </Button>
        </div>
        {/* A rolled secret replaces the old one in every client, so the setup is offered again. */}
        {token && holdsMcpScope(token.scopes) && (
          <p className="text-xs text-muted-foreground">
            Using this token with an AI agent? Get the setup and a ready prompt on the{' '}
            <Link href="/dashboard/account/mcp" className="underline">MCP page</Link>.
          </p>
        )}
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
