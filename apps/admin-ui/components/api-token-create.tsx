'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useDashboard } from '@/lib/dashboard-context';
import { PageHeader } from '@/components/ui/page-header';
import type { ApiTokenScopeGroup, CreatedApiToken } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { MCP_READ_ONLY_SCOPES, McpSetupBlocks, holdsMcpScope } from '@/components/mcp-setup';
import { ArrowLeft, KeyRound, Loader2, Copy, Check, ShieldCheck, Bot } from 'lucide-react';

// One id for every message on this form, so a new one replaces the old instead of piling up over the buttons.
const FORM_TOAST = 'api-token-form';
// Scopes only the MCP server honours: the REST routes for SQL and storage take the project's keys and
// answer 403 to any API token. They stay in the list (the MCP read-only preset needs them), but say so.
const MCP_ONLY_SCOPES = new Set(['sql:read', 'storage:read']);
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

export function ApiTokenCreate({ tokenId }: { tokenId?: string } = {}) {
  const router = useRouter();
  const isEdit = !!tokenId;
  const [groups, setGroups] = useState<ApiTokenScopeGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [scopes, setScopes] = useState<Set<string>>(new Set());
  // The day the saved token ends: the field holds a day only, so an unchanged one is not sent back.
  const [savedExpiry, setSavedExpiry] = useState('');
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  // A token reaches every organization of its owner unless it is tied to one (#535). New tokens
  // start tied to the active organization; "all" is an explicit choice.
  const { teams, activeTeamId } = useDashboard();
  const [orgChoice, setOrgChoice] = useState<string | null>(null);
  const orgId = orgChoice ?? (teams.some((t) => t.id === activeTeamId) ? activeTeamId : 'all');

  const load = useCallback(async () => {
    try {
      const [g, existing] = await Promise.all([
        api.apiTokens.scopes(),
        isEdit ? api.apiTokens.list() : Promise.resolve([]),
      ]);
      setGroups(g);
      // Read straight from the URL rather than useSearchParams, which would
      // need a Suspense boundary around this statically rendered page.
      if (!isEdit && new URLSearchParams(window.location.search).get('preset') === 'mcp') {
        const known = new Set(g.flatMap((x) => x.scopes.map((s) => s.scope)));
        setScopes(new Set(MCP_READ_ONLY_SCOPES.filter((s) => known.has(s))));
        setName((n) => n || 'mcp-agent');
      }
      if (isEdit) {
        const t = existing.find((x) => x.id === tokenId);
        if (!t) {
          toast.error('Token not found');
          router.push('/dashboard/account/api-tokens');
          return;
        }
        setName(t.name);
        setScopes(new Set(t.scopes));
        const day = t.expiresAt ? new Date(t.expiresAt).toISOString().slice(0, 10) : '';
        setExpiresAt(day);
        setSavedExpiry(day);
      }
    } catch (e: any) {
      toast.error(e?.message || 'Failed to load token');
    } finally {
      setLoading(false);
    }
  }, [isEdit, tokenId, router]);

  useEffect(() => {
    load();
  }, [load]);

  // All scope strings + a category → groups map, derived once per groups change.
  const allScopes = useMemo(
    () => groups.flatMap((g) => g.scopes.map((s) => s.scope)),
    [groups],
  );
  const categories = useMemo(() => {
    const map = new Map<string, ApiTokenScopeGroup[]>();
    for (const g of groups) {
      const list = map.get(g.category) ?? [];
      list.push(g);
      map.set(g.category, list);
    }
    return Array.from(map.entries());
  }, [groups]);

  const setMany = (list: string[], on: boolean) =>
    setScopes((prev) => {
      const next = new Set(prev);
      list.forEach((s) => (on ? next.add(s) : next.delete(s)));
      return next;
    });

  const toggleOne = (s: string) =>
    setScopes((prev) => {
      const next = new Set(prev);
      next.has(s) ? next.delete(s) : next.add(s);
      return next;
    });

  const groupScopes = (g: ApiTokenScopeGroup) => g.scopes.map((s) => s.scope);
  const categoryScopes = (gs: ApiTokenScopeGroup[]) => gs.flatMap(groupScopes);

  const allOn = allScopes.length > 0 && allScopes.every((s) => scopes.has(s));

  const mcpPreset = useMemo(
    () => MCP_READ_ONLY_SCOPES.filter((s) => allScopes.includes(s)),
    [allScopes],
  );
  const mcpPresetOn =
    mcpPreset.length > 0 && scopes.size === mcpPreset.length && mcpPreset.every((s) => scopes.has(s));
  const applyMcpPreset = () => {
    setScopes(new Set(mcpPreset));
    if (!name.trim()) setName('mcp-agent');
  };

  // A scope or name fix answers the earlier complaint; the toast must not outlive it.
  useEffect(() => {
    toast.dismiss(FORM_TOAST);
  }, [scopes, name, expiresAt]);

  const save = async () => {
    toast.dismiss(FORM_TOAST);
    if (!name.trim()) return toast.error('Name is required', { id: FORM_TOAST });
    if (scopes.size === 0) return toast.error('Enable at least one scope', { id: FORM_TOAST });
    const expiryChanged = expiresAt !== savedExpiry;
    if (expiryChanged && expiresAt && expiresAt < tomorrow()) {
      return toast.error('Choose an expiry date in the future, or leave it empty.', { id: FORM_TOAST });
    }
    setSaving(true);
    try {
      if (isEdit && tokenId) {
        await api.apiTokens.update(tokenId, {
          name: name.trim(),
          scopes: [...scopes],
          ...(expiryChanged ? { expiresAt: expiresAt || null } : {}),
        });
        toast.success('Token updated');
        router.push('/dashboard/account/api-tokens');
      } else {
        const res = await api.apiTokens.create({
          name: name.trim(),
          scopes: [...scopes],
          expiresAt: expiresAt || undefined,
          teamId: orgId === 'all' ? undefined : orgId,
        });
        setCreated(res);
      }
    } catch (e: any) {
      toast.error(e?.message || (isEdit ? 'Update failed' : 'Create failed'), { id: FORM_TOAST });
    } finally {
      setSaving(false);
    }
  };

  if (created) {
    return <SecretReveal token={created} onDone={() => router.push('/dashboard/account/api-tokens')} />;
  }

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        breadcrumb={[{ label: 'API Tokens', href: '/dashboard/account/api-tokens' }, { label: isEdit ? 'Edit API token' : 'Create API token' }]}
        title={isEdit ? 'Edit API token' : 'Create API token'}
        description={isEdit
          ? 'Change the name, permissions or expiry. The token secret stays the same.'
          : 'Turn on only the permissions this token needs.'}
      />

      <div className="space-y-1.5">
        <Label htmlFor="token-name">Token name</Label>
        <Input
          id="token-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="orders-agent"
          className="max-w-md"
          data-tour="api-token-form-name"
        />
      </div>

      {!isEdit && teams.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor="token-org">Organization</Label>
          <Select value={orgId} onValueChange={setOrgChoice}>
            <SelectTrigger id="token-org" className="max-w-md">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {teams.map((t) => (
                <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
              ))}
              <SelectItem value="all">All my organizations</SelectItem>
            </SelectContent>
          </Select>
          <p className="max-w-md text-xs text-muted-foreground">
            {orgId === 'all'
              ? 'This token can reach the projects of every organization you belong to.'
              : 'This token can only reach projects and settings of this organization.'}
          </p>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading permissions…
        </div>
      ) : (
        <div className="space-y-4">
          {!isEdit && mcpPreset.length > 0 && (
            <div className="flex flex-col gap-3 rounded-md border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between" data-tour="api-token-form-preset">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <Bot className="h-4 w-4 text-primary" /> MCP (read-only)
                </p>
                <p className="text-xs text-muted-foreground">
                  For an AI agent on the MCP server: reads teams, projects, tables, rows, storage listings,
                  auth users, functions and logs, and runs read-only SQL. Nothing that can change data.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={mcpPresetOn ? 'default' : 'outline'}
                  onClick={applyMcpPreset}
                  disabled={mcpPresetOn}
                >
                  {mcpPresetOn ? <Check className="mr-1 h-3.5 w-3.5" /> : null}
                  {mcpPresetOn ? 'Preset applied' : 'Use preset'}
                </Button>
                {mcpPresetOn && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setScopes(new Set())}>
                    Clear
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Master toggle */}
          <div className="flex items-center justify-between rounded-md border bg-muted/40 px-4 py-3" data-tour="api-token-form-all">
            <div>
              <p className="text-sm font-semibold">All permissions</p>
              <p className="text-xs text-muted-foreground">
                {scopes.size} of {allScopes.length} enabled
              </p>
            </div>
            <Switch
              checked={allOn}
              onCheckedChange={(on) => setMany(allScopes, on)}
              aria-label="All permissions"
            />
          </div>

          {categories.map(([category, gs], ci) => {
            const catScopes = categoryScopes(gs);
            const catAllOn = catScopes.every((s) => scopes.has(s));
            const catSome = !catAllOn && catScopes.some((s) => scopes.has(s));
            return (
              <div key={category} className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold text-muted-foreground">
                    {category}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setMany(catScopes, !catAllOn)}
                    className="text-xs font-medium text-link hover:underline"
                  >
                    {catAllOn ? 'Disable all' : catSome ? 'Enable rest' : 'Enable all'}
                  </button>
                </div>

                <div className="space-y-3">
                  {gs.map((g, gi) => {
                    const gScopes = groupScopes(g);
                    const gAllOn = gScopes.every((s) => scopes.has(s));
                    return (
                      <div key={g.resource} className="rounded-md border bg-card" data-tour={ci === 0 && gi === 0 ? 'api-token-form-group' : undefined}>
                        <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium">{g.label}</p>
                            {g.description && (
                              <p className="truncate text-xs text-muted-foreground">{g.description}</p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-xs text-muted-foreground">All</span>
                            <Switch
                              checked={gAllOn}
                              onCheckedChange={(on) => setMany(gScopes, on)}
                              aria-label={`All ${g.label} permissions`}
                            />
                          </div>
                        </div>
                        <div className="divide-y">
                          {g.scopes.map((s) => (
                            <div
                              key={s.scope}
                              className="flex items-center justify-between gap-3 px-4 py-2.5"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <code className="text-xs font-medium">{s.scope}</code>
                                  {MCP_ONLY_SCOPES.has(s.scope) && (
                                    <Badge
                                      variant="neutral"
                                      icon={false}
                                      title="Works on the MCP server only. The REST routes for SQL and storage take project keys and refuse API tokens."
                                    >
                                      MCP only
                                    </Badge>
                                  )}
                                </div>
                                <p className="truncate text-xs text-muted-foreground">
                                  {s.description}
                                </p>
                              </div>
                              <Switch
                                checked={scopes.has(s.scope)}
                                onCheckedChange={() => toggleOne(s.scope)}
                                aria-label={s.scope}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* Expiry */}
          <div className="space-y-1.5" data-tour="api-token-form-expiry">
            <Label htmlFor="token-exp">Expiry (optional)</Label>
            <DateInput
              id="token-exp"
              min={tomorrow()}
              value={expiresAt}
              onChange={setExpiresAt}
              className="max-w-[220px]"
            />
            <p className="text-xs text-muted-foreground">
              Leave empty for a token that never expires.
            </p>
          </div>
        </div>
      )}

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-background/95 py-3">
        <span className="text-xs text-muted-foreground">
          {scopes.size} scope{scopes.size === 1 ? '' : 's'} selected
        </span>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => router.push('/dashboard/account/api-tokens')} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving || loading} data-tour="api-token-form-save">
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {isEdit ? 'Save changes' : 'Create token'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SecretReveal({ token, onDone }: { token: CreatedApiToken; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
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
    <div className="max-w-3xl space-y-5">
      <PageHeader icon={<ShieldCheck className="text-success-text" />} title="Token created" />
      <div className="rounded-lg border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-warning-text">
        This is the only time the token is shown. Copy and store it securely — you won&apos;t be
        able to see it again.
      </div>
      <div>
        <Label className="mb-1.5 block">Token “{token.name}”</Label>
        <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
          <code className="min-w-0 flex-1 break-all text-xs">{token.token}</code>
          <Button aria-label="Copy token" size="sm" variant="outline" onClick={copy}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        {token.scopes.map((s) => (
          <span key={s} className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {s}
          </span>
        ))}
      </div>
      {holdsMcpScope(token.scopes) && <McpSetupBlocks />}
      <Button onClick={onDone}>Done</Button>
    </div>
  );
}
