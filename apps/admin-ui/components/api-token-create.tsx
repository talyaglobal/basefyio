'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { permissionTexts, type PermissionTranslator } from '@/lib/api-token-scopes';
import { useDashboard } from '@/lib/dashboard-context';
import { errorText } from '@/lib/i18n/error-text';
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
  const t = useTranslations('apiTokens.form');
  const tErrors = useTranslations('errors');
  const permission = permissionTexts(useTranslations('apiTokens.permissions') as unknown as PermissionTranslator);
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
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
  const orgId = orgChoice ?? (teams.some((team) => team.id === activeTeamId) ? activeTeamId : 'all');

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
        const token = existing.find((x) => x.id === tokenId);
        if (!token) {
          toast.error(text.current.t('notFound'));
          router.push('/dashboard/account/api-tokens');
          return;
        }
        setName(token.name);
        setScopes(new Set(token.scopes));
        const day = token.expiresAt ? new Date(token.expiresAt).toISOString().slice(0, 10) : '';
        setExpiresAt(day);
        setSavedExpiry(day);
      }
    } catch (e: any) {
      toast.error(errorText(e, text.current.tErrors, { fallback: text.current.t('loadFailed') }));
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
    if (!name.trim()) return toast.error(t('nameRequired'), { id: FORM_TOAST });
    if (scopes.size === 0) return toast.error(t('scopeRequired'), { id: FORM_TOAST });
    const expiryChanged = expiresAt !== savedExpiry;
    if (expiryChanged && expiresAt && expiresAt < tomorrow()) {
      return toast.error(t('expiryPast'), { id: FORM_TOAST });
    }
    setSaving(true);
    try {
      if (isEdit && tokenId) {
        await api.apiTokens.update(tokenId, {
          name: name.trim(),
          scopes: [...scopes],
          ...(expiryChanged ? { expiresAt: expiresAt || null } : {}),
        });
        toast.success(t('updated'));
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
      toast.error(errorText(e, tErrors, { fallback: isEdit ? t('updateFailed') : t('createFailed') }), { id: FORM_TOAST });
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
        breadcrumb={[{ label: t('breadcrumb'), href: '/dashboard/account/api-tokens' }, { label: isEdit ? t('editTitle') : t('createTitle') }]}
        title={isEdit ? t('editTitle') : t('createTitle')}
        description={isEdit
          ? t('editDescription')
          : t('createDescription')}
      />

      <div className="space-y-1.5">
        <Label htmlFor="token-name">{t('name')}</Label>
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
          <Label htmlFor="token-org">{t('organization')}</Label>
          <Select value={orgId} onValueChange={setOrgChoice}>
            <SelectTrigger id="token-org" className="max-w-md">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {teams.map((team) => (
                <SelectItem key={team.id} value={team.id}>{team.name}</SelectItem>
              ))}
              <SelectItem value="all">{t('allOrganizations')}</SelectItem>
            </SelectContent>
          </Select>
          <p className="max-w-md text-xs text-muted-foreground">
            {orgId === 'all'
              ? t('reachAll')
              : t('reachOne')}
          </p>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : (
        <div className="space-y-4">
          {!isEdit && mcpPreset.length > 0 && (
            <div className="flex flex-col gap-3 rounded-md border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between" data-tour="api-token-form-preset">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <Bot className="h-4 w-4 text-primary" /> {t('preset.title')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('preset.text')}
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
                  {mcpPresetOn ? t('preset.applied') : t('preset.use')}
                </Button>
                {mcpPresetOn && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setScopes(new Set())}>
                    {t('preset.clear')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Master toggle */}
          <div className="flex items-center justify-between rounded-md border bg-muted/40 px-4 py-3" data-tour="api-token-form-all">
            <div>
              <p className="text-sm font-semibold">{t('all')}</p>
              <p className="text-xs text-muted-foreground">
                {t('enabled', { count: scopes.size, total: allScopes.length })}
              </p>
            </div>
            <Switch
              checked={allOn}
              onCheckedChange={(on) => setMany(allScopes, on)}
              aria-label={t('all')}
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
                    {permission.category(category)}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setMany(catScopes, !catAllOn)}
                    className="text-xs font-medium text-link hover:underline"
                  >
                    {catAllOn ? t('disableAll') : catSome ? t('enableRest') : t('enableAll')}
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
                            <p className="text-sm font-medium">{permission.label(g)}</p>
                            {g.description && (
                              <p className="text-xs text-muted-foreground">{permission.description(g)}</p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-xs text-muted-foreground">{t('groupAll')}</span>
                            <Switch
                              checked={gAllOn}
                              onCheckedChange={(on) => setMany(gScopes, on)}
                              aria-label={t('groupAllLabel', { group: permission.label(g) })}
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
                                      title={t('mcpOnlyHint')}
                                    >
                                      {t('mcpOnly')}
                                    </Badge>
                                  )}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                  {permission.scope(g, s)}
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
            <Label htmlFor="token-exp">{t('expiry')}</Label>
            <DateInput
              id="token-exp"
              min={tomorrow()}
              value={expiresAt}
              onChange={setExpiresAt}
              className="max-w-[220px]"
            />
            <p className="text-xs text-muted-foreground">
              {t('expiryHint')}
            </p>
          </div>
        </div>
      )}

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-background/95 py-3">
        <span className="text-xs text-muted-foreground">
          {t('selected', { count: scopes.size })}
        </span>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => router.push('/dashboard/account/api-tokens')} disabled={saving}>
            {t('cancel')}
          </Button>
          <Button onClick={save} disabled={saving || loading} data-tour="api-token-form-save">
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {isEdit ? t('save') : t('create')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SecretReveal({ token, onDone }: { token: CreatedApiToken; onDone: () => void }) {
  const t = useTranslations('apiTokens.created');
  const [copied, setCopied] = useState(false);
  const copy = async () => {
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
    <div className="max-w-3xl space-y-5">
      <PageHeader icon={<ShieldCheck className="text-success-text" />} title={t('title')} />
      <div className="rounded-lg border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-warning-text">
        {t('warning')}
      </div>
      <div>
        <Label className="mb-1.5 block">{t('token', { name: token.name })}</Label>
        <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
          <code className="min-w-0 flex-1 break-all text-xs">{token.token}</code>
          <Button aria-label={t('copy')} size="sm" variant="outline" onClick={copy}>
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
      <Button onClick={onDone}>{t('done')}</Button>
    </div>
  );
}
