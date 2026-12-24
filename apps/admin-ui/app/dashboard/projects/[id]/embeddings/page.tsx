'use client';

import { keyCardLabels } from '@/lib/embedding-key-card';
import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { providerLabel, providerRegion, retentionText, storageEngine, storageRegion } from '@/lib/i18n/embedding-disclosure';
import { errorText } from '@/lib/i18n/error-text';
import { formatDate, formatNumber } from '@/lib/format';
import {
  BrainCircuit,
  Check,
  Copy,
  Database,
  Eye,
  EyeOff,
  Globe,
  Key,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
} from 'lucide-react';
import { api } from '@/lib/api';
import type {
  EmbeddingDisclosure,
  EmbeddingProviderCatalogue,
  EmbeddingStatus,
  SetEmbeddingProviderBody,
} from '@/lib/embeddings';
import { useProject } from '@/contexts/project-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/alert';
import { PageHeader } from '@/components/ui/page-header';
import { copyText } from '@/lib/copy-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

/** Select value meaning "no project override — follow the platform setting". */
const PLATFORM_DEFAULT = '__platform__';
const REEMBED_POLL_MS = 5000;

export default function EmbeddingsPage() {
  const { project } = useProject();
  const t = useTranslations('embeddings');
  const tKey = useTranslations('embeddings.key');
  const serverTexts = useServerTexts();
  const tErrors = useTranslations('errors');
  const [status, setStatus] = useState<EmbeddingStatus | null>(null);
  const [disclosure, setDisclosure] = useState<EmbeddingDisclosure | null>(null);
  const [catalogue, setCatalogue] = useState<EmbeddingProviderCatalogue | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [toggling, setToggling] = useState(false);
  // The disable dialog: whether the stored embeddings go too (off by default).
  const [disableOpen, setDisableOpen] = useState(false);
  const [dropData, setDropData] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [keySaved, setKeySaved] = useState(false);
  // Provider form
  const [providerSel, setProviderSel] = useState(PLATFORM_DEFAULT);
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [formSeeded, setFormSeeded] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  // The provider's rejection (a key it does not accept) stays on the page, next to the buttons, after the toast is gone (#91).
  const [saveError, setSaveError] = useState<{ error: unknown; fallback: 'toast.keyFailed' | 'toast.switchFailed' } | null>(null);
  const [reembedding, setReembedding] = useState(false);
  // Public REST base (`<public api>/api/rest/v1`) as the backend reports it —
  // the global `/api` prefix and the production host are only known there.
  const [restUrl, setRestUrl] = useState(
    `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'}/api/rest/v1`,
  );

  const fetchStatus = useCallback(async () => {
    if (!project) return;
    try {
      const [s, d] = await Promise.all([
        api.embeddings.getStatus(project.id),
        api.embeddings.disclosure(project.id).catch(() => null),
      ]);
      setStatus(s);
      setDisclosure(d);
      setLoadError(null);
    } catch (err: any) {
      setLoadError({ error: err });
    } finally {
      setLoading(false);
    }
  }, [project]);
  useLiveArea({ project: project?.id }, ['embeddings'], fetchStatus);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (!project) return;
    api.embeddings
      .providers(project.id)
      .then(setCatalogue)
      .catch(() => undefined); // the provider card says so when the list is missing
  }, [project]);

  useEffect(() => {
    if (!project) return;
    api.projects
      .connect(project.id)
      .then((conn) => conn?.restUrl && setRestUrl(conn.restUrl))
      .catch(() => undefined); // keep the fallback; the status card reports real errors
  }, [project]);

  // Seed the provider form once from the saved configuration.
  useEffect(() => {
    if (!status || formSeeded) return;
    if (status.configSource === 'project') {
      setProviderSel(status.provider);
      setModel(status.model);
      setBaseUrl(status.baseUrl ?? '');
    } else {
      setProviderSel(PLATFORM_DEFAULT);
      setModel('');
      setBaseUrl('');
    }
    setFormSeeded(true);
  }, [status, formSeeded]);

  // Follow a running re-embed.
  const reembedActive =
    status?.reembed?.status === 'QUEUED' || status?.reembed?.status === 'RUNNING';
  useEffect(() => {
    if (!reembedActive) return;
    const timer = setInterval(fetchStatus, REEMBED_POLL_MS);
    return () => clearInterval(timer);
  }, [reembedActive, fetchStatus]);

  const selectedOption = useMemo(
    () =>
      catalogue?.providers.find(
        (p) => p.id === (providerSel === PLATFORM_DEFAULT ? status?.provider : providerSel),
      ) ?? null,
    [catalogue, providerSel, status?.provider],
  );

  const handleToggle = async (enabled: boolean) => {
    if (!project) return;
    if (!enabled) {
      setDropData(false);
      setDisableOpen(true);
      return;
    }
    setToggling(true);
    try {
      await api.embeddings.enable(project.id);
      toast.success(t('toast.enabled'));
      await fetchStatus();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('toast.toggleFailed') }));
    } finally {
      setToggling(false);
    }
  };

  const handleDisable = async () => {
    if (!project) return;
    if (dropData) {
      // A second confirmation: deleted embeddings cannot be brought back.
      const ok = await confirmDialog({
        title: t('purge.title'),
        description: t('purge.description'),
        confirmText: t('purge.confirm'),
        destructive: true,
        requireText: 'delete embeddings', // i18n-lint-disable-line -- the phrase to type, compared as it is
      });
      if (!ok) return;
    }
    setDisableOpen(false);
    setToggling(true);
    try {
      await api.embeddings.disable(project.id, { dropData });
      toast.success(dropData ? t('toast.disabledDeleted') : t('toast.disabled'));
      await fetchStatus();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('toast.toggleFailed') }));
    } finally {
      setToggling(false);
    }
  };

  const handleSaveApiKey = async () => {
    if (!project) return;
    // A key for a provider that is picked but not saved yet goes with the switch (#24).
    if (providerSel !== PLATFORM_DEFAULT && providerSel !== status?.provider && apiKey.trim()) {
      await handleSaveProvider();
      return;
    }
    setSavingKey(true);
    setSaveError(null);
    try {
      await api.embeddings.setApiKey(project.id, apiKey.trim() || null);
      toast.success(apiKey.trim() ? t('toast.keySaved') : t('toast.keyCleared'));
      setKeySaved(true);
      setApiKey('');
      setTimeout(() => setKeySaved(false), 2000);
      await fetchStatus();
    } catch (err: any) {
      setSaveError({ error: err, fallback: 'toast.keyFailed' });
      toast.error(errorText(err, tErrors, { fallback: t('toast.keyFailed') }));
    } finally {
      setSavingKey(false);
    }
  };

  const applyProvider = async (body: SetEmbeddingProviderBody) => {
    if (!project) return;
    const res = await api.embeddings.setProvider(project.id, body);
    toast.success(
      res.reembed.queued
        ? t('toast.providerSetReembed', { model: res.model, count: res.reembed.total, shown: formatNumber(res.reembed.total) })
        : t('toast.providerSet', { model: res.model }),
    );
    if (res.keyCleared) toast.info(t('toast.oldKeyRemoved'));
    if (body.apiKey) setApiKey('');
    setFormSeeded(false);
    await fetchStatus();
  };

  const handleSaveProvider = async () => {
    if (!project) return;
    // A key typed below for a newly picked provider travels with the switch and is
    // tried with it; without one the old vendor's key is removed by the server (#24).
    const pendingKey = providerSel !== PLATFORM_DEFAULT && providerSel !== status?.provider ? apiKey.trim() : '';
    const body: SetEmbeddingProviderBody =
      providerSel === PLATFORM_DEFAULT
        ? { provider: null }
        : {
            provider: providerSel,
            model: model.trim() || null,
            baseUrl: baseUrl.trim() || null,
            ...(pendingKey ? { apiKey: pendingKey } : {}),
          };
    setSavingProvider(true);
    setSaveError(null);
    try {
      await applyProvider(body);
    } catch (err: any) {
      if (err?.code === 'EMBEDDING_MODEL_CHANGE_REQUIRES_REEMBED') {
        const ok = await confirmDialog({
          title: t('switch.title'),
          description: errorText(err, tErrors),
          confirmText: t('switch.confirm'),
          destructive: true,
        });
        if (ok) {
          try {
            await applyProvider({ ...body, reembed: true });
          } catch (retryErr: any) {
            setSaveError({ error: retryErr, fallback: 'toast.switchFailed' });
            toast.error(errorText(retryErr, tErrors, { fallback: t('toast.switchFailed') }));
          }
        }
      } else {
        setSaveError({ error: err, fallback: 'toast.switchFailed' });
        toast.error(errorText(err, tErrors, { fallback: t('toast.switchFailed') }));
      }
    } finally {
      setSavingProvider(false);
    }
  };

  const handleReembed = async () => {
    if (!project) return;
    setReembedding(true);
    try {
      const res = await api.embeddings.reembed(project.id);
      toast.success(
        res.queued ? t('toast.reembedding', { count: res.total, shown: formatNumber(res.total) }) : t('toast.nothing'),
      );
      await fetchStatus();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('toast.reembedFailed') }));
    } finally {
      setReembedding(false);
    }
  };

  const copyToClipboard = (text: string, done: string) => copyText(text, done);

  if (!project) return null;

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // Without the status the form would show the platform default, and saving it would remove the project's own provider.
  if (!status) {
    return (
      <div className="space-y-6">
        <PageHeader title={t('title')} />
        <Alert
          variant="danger"
          title={t('loadFailedTitle')}
          action={<Button size="sm" variant="outline" onClick={() => void fetchStatus()}>{t('tryAgain')}</Button>}
        >
          {loadError && errorText(loadError.error, tErrors, { fallback: t('loadFailed') })}
        </Alert>
      </div>
    );
  }

  const restPath = restUrl.replace(/^https?:\/\/[^/]+/, '');
  const providerName = status?.providerName ?? 'OpenAI';
  // The key card follows the provider picked in the dropdown (saved or not).
  const keyCard = keyCardLabels(
    providerSel !== PLATFORM_DEFAULT && selectedOption ? { id: selectedOption.id, name: selectedOption.name } : null,
    status,
    tKey,
  );
  const saveErrorText = saveError && errorText(saveError.error, tErrors, { fallback: t(saveError.fallback) });
  const modelName = status?.model ?? 'text-embedding-3-small';
  const dims = disclosure?.provider.dimensions ?? status?.dimensions ?? null;
  const storedDims = disclosure?.provider.storedDimensions ?? status?.storedDimensions ?? null;
  const reembed = status?.reembed ?? null;
  const keyRequired = selectedOption ? selectedOption.requiresApiKey : status?.requiresApiKey ?? true;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
      />

      {/* Card 1: vector search toggle */}
      <div className="rounded-md border bg-card p-6" data-tour="project-embeddings-toggle">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
              <Database className="h-5 w-5 text-primary" />
            </div>
            <div>
              <h2 className="text-title-sm">{t('toggle.title')}</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {t.rich('toggle.help', { code: (chunks) => <code>{chunks}</code> })}
              </p>
            </div>
          </div>
          <Switch
            checked={status?.pgvectorEnabled ?? false}
            onCheckedChange={handleToggle}
            aria-label={t('toggle.aria')}
            disabled={toggling}
          />
        </div>

        {status?.pgvectorEnabled && (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
            <Badge variant="outline" className="gap-1.5">
              <Check className="h-3 w-3 text-success-text" />
              {t('toggle.enabled')}
            </Badge>
            {status.pgvectorEnabledAt && (
              <span className="text-xs text-muted-foreground">
                {t('toggle.since', { date: formatDate(status.pgvectorEnabledAt) })}
              </span>
            )}
            {status.embeddingCount != null && (
              <Badge variant="secondary" className="gap-1.5">
                <Sparkles className="h-3 w-3" />
                {t('toggle.count', { count: status.embeddingCount, shown: formatNumber(status.embeddingCount) })}
              </Badge>
            )}
          </div>
        )}

        {toggling && (
          <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {status?.pgvectorEnabled ? t('toggle.disabling') : t('toggle.creating')}
          </div>
        )}
      </div>

      {/* Platform key: plan and daily limit */}
      {status?.platformKeyAllowed === false && (
        <div className="rounded-md border border-warning/40 bg-warning/5 p-4 text-sm">
          {t('platformKey.blocked')}
        </div>
      )}
      {status?.platformKeyAllowed !== false && status?.dailyTokens?.limit != null && (
        <p className="text-xs text-muted-foreground">
          {t('platformKey.usage', { used: formatNumber(status.dailyTokens.used ?? 0), limit: formatNumber(status.dailyTokens.limit) })}
        </p>
      )}

      {/* Re-embed progress */}
      {reembed && reembed.status !== 'COMPLETED' && (
        <div
          className={`rounded-md border p-4 ${
            reembed.status === 'FAILED' ? 'border-destructive/40 bg-destructive/5' : 'bg-card'
          }`}
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-sm">
              {reembed.status === 'FAILED' ? (
                <RefreshCw className="h-4 w-4 text-destructive" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin" />
              )}
              <span>
                {reembed.status === 'FAILED'
                  ? t('reembed.failed', { done: formatNumber(reembed.done), count: reembed.total, shown: formatNumber(reembed.total) })
                  : reembed.status === 'QUEUED'
                    ? t('reembed.queued', { count: reembed.total, shown: formatNumber(reembed.total) })
                    : t('reembed.running', { done: formatNumber(reembed.done), count: reembed.total, shown: formatNumber(reembed.total), model: reembed.model })}
              </span>
            </div>
            {reembed.status === 'FAILED' && (
              <Button size="sm" variant="outline" onClick={handleReembed} disabled={reembedding}>
                {reembedding ? <Loader2 className="h-4 w-4 animate-spin" /> : t('retry')}
              </Button>
            )}
          </div>
          {reembed.status === 'FAILED' && reembed.error && (
            <p className="mt-2 text-xs text-muted-foreground">{serverTexts.text(reembed.error, reembed.errorCode)}</p>
          )}
          {reembed.status !== 'FAILED' && reembed.total > 0 && (
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded bg-muted">
              <div
                className="h-full bg-primary transition-colors"
                style={{ width: `${Math.min(100, Math.round((reembed.done / reembed.total) * 100))}%` }}
              />
            </div>
          )}
          {reembed.status !== 'FAILED' && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t('reembed.note')}
            </p>
          )}
        </div>
      )}

      {/* Card 2: Embedding provider */}
      <div className="rounded-md border bg-card p-6" data-tour="project-embeddings-provider">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-info/10">
            <Server className="h-5 w-5 text-info-text" />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-semibold">{t('provider.title')}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {t('provider.help')}
            </p>
          </div>
          {status && (
            <Badge variant="outline" className="shrink-0">
              {status.configSource === 'project' ? t('provider.override') : t('provider.platformDefault')}
            </Badge>
          )}
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="embedding-provider">{t('provider.label')}</Label>
            <Select
              value={providerSel}
              onValueChange={(v) => {
                setProviderSel(v);
                setSaveError(null);
              }}
            >
              <SelectTrigger id="embedding-provider">
                <SelectValue placeholder={t('provider.select')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={PLATFORM_DEFAULT}>
                  {catalogue
                    ? t('provider.platformDefaultWith', {
                        provider: catalogue.providers.find((p) => p.id === catalogue.platformProvider)?.name ?? catalogue.platformProvider,
                        model: catalogue.platformModel,
                      })
                    : t('provider.platformDefault')}
                </SelectItem>
                {(catalogue?.providers ?? []).map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {providerLabel(p.id, p.name, t)}
                    {p.selfHosted ? '' : ` · ${providerRegion(p, p.dataRegion, t)}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="embedding-model">{t('provider.model')}</Label>
            <Input
              id="embedding-model"
              value={model}
              disabled={providerSel === PLATFORM_DEFAULT}
              placeholder={
                providerSel === PLATFORM_DEFAULT
                  ? catalogue?.platformModel ?? t('provider.platformModel')
                  : t('provider.defaultModel', { model: selectedOption?.defaultModel ?? '' })
              }
              onChange={(e) => setModel(e.target.value)}
            />
          </div>
          {providerSel !== PLATFORM_DEFAULT && selectedOption?.supportsBaseUrl && (
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="embedding-base-url">{t('provider.endpoint')}</Label>
              <Input
                id="embedding-base-url"
                value={baseUrl}
                placeholder={
                  selectedOption.selfHosted
                    ? t('provider.selfHostedPlaceholder')
                    : t('provider.gatewayPlaceholder')
                }
                onChange={(e) => setBaseUrl(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {catalogue?.allowPrivateBaseUrl ? t('provider.hostsPrivate') : t('provider.hosts')}
              </p>
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button onClick={handleSaveProvider} disabled={savingProvider || !catalogue}>
            {savingProvider ? <Loader2 className="h-4 w-4 animate-spin" /> : t('provider.save')}
          </Button>
          {selectedOption && providerSel !== PLATFORM_DEFAULT && (
            <span className="text-xs text-muted-foreground">
              {selectedOption.requiresApiKey
                ? selectedOption.platformKeyAvailable
                  ? t('provider.usesPlatformKey', { name: selectedOption.name })
                  : t('provider.needsKey', { name: selectedOption.name })
                : t('provider.noKey')}
            </span>
          )}
          {!catalogue && (
            <span className="text-xs text-muted-foreground">{t('provider.unavailable')}</span>
          )}
        </div>
        {saveError && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {saveErrorText}
          </p>
        )}
        {status?.pgvectorEnabled && (status.embeddingCount ?? 0) > 0 && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t('provider.changeNote', { count: status.embeddingCount ?? 0, shown: formatNumber(status.embeddingCount) })}
          </p>
        )}
      </div>

      {/* Card 3: Provider API key */}
      <div className="rounded-md border bg-card p-6" data-tour="project-embeddings-api-key">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-warning/10">
            <Key className="h-5 w-5 text-warning-text" />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-semibold">{t('key.title', { name: keyCard.name })}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {keyRequired
                ? t('key.required')
                : t('key.optional')}
            </p>
            {providerSel !== PLATFORM_DEFAULT && selectedOption && selectedOption.id !== status?.provider && (
              <p className="mt-1 text-xs text-warning-text">
                {t('key.picked', { name: selectedOption.name, current: providerName })}
              </p>
            )}
          </div>
          {status?.hasApiKey && (
            <Badge variant="outline" className="shrink-0 gap-1.5">
              <Check className="h-3 w-3 text-success-text" />
              {status.keySource === 'project'
                ? t('key.project')
                : status.keySource === 'platform'
                  ? t('key.platform')
                  : t('key.none')}
            </Badge>
          )}
        </div>

        <div className="mt-4 space-y-2">
          <Label htmlFor="embedding-api-key">{t('key.label')}</Label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Input
                id="embedding-api-key"
                type={showKey ? 'text' : 'password'}
                placeholder={keyCard.placeholder}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setSaveError(null);
                }}
                aria-invalid={saveError ? true : undefined}
                aria-describedby={saveError ? 'embedding-save-error' : undefined}
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                aria-label={showKey ? t('key.hide') : t('key.show')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <Button onClick={handleSaveApiKey} disabled={savingKey}>
              {savingKey ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : keySaved ? (
                <Check className="h-4 w-4" />
              ) : (
                t('key.save')
              )}
            </Button>
          </div>
          {saveError && (
            <p id="embedding-save-error" className="text-xs text-destructive">
              {saveErrorText}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t('key.clearHint')}
          </p>
        </div>
      </div>

      {/* Card 4: Where your data goes */}
      <div className="rounded-md border bg-card p-6" data-tour="project-embeddings-data-flow">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-success/10">
            <Globe className="h-5 w-5 text-success-text" />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-semibold">{t('data.title')}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {t('data.help')}
            </p>
          </div>
          {disclosure?.provider.selfHosted && (
            <Badge variant="outline" className="shrink-0">{t('data.selfHosted')}</Badge>
          )}
        </div>

        {disclosure ? (
          <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">{t('data.provider')}</dt>
              <dd>
                {providerLabel(disclosure.provider.id, disclosure.provider.name, t)}
                <span className="text-muted-foreground"> · {disclosure.provider.endpointHost}</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('data.model')}</dt>
              <dd>
                <code className="rounded bg-muted px-1">{disclosure.provider.model}</code>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('data.dimensions')}</dt>
              <dd>
                {disclosure.provider.dimensions != null
                  ? disclosure.provider.padded && disclosure.provider.storedDimensions
                    ? t('data.padded', { dimensions: String(disclosure.provider.dimensions), stored: String(disclosure.provider.storedDimensions) })
                    : String(disclosure.provider.dimensions)
                  : disclosure.provider.storedDimensions
                    ? t('data.holds', { stored: String(disclosure.provider.storedDimensions) })
                    : t('data.unknown')}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('data.region')}</dt>
              <dd>
                {providerRegion(disclosure.provider, disclosure.dataRegion, t)}
                {disclosure.dataRegion.code && !disclosure.dataRegion.label.includes(disclosure.dataRegion.code) && (
                  <span className="text-muted-foreground"> ({disclosure.dataRegion.code})</span>
                )}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">{t('data.retention')}</dt>
              <dd>
                {retentionText(disclosure, t)}
                {disclosure.processing.policyUrl && (
                  <>
                    {' '}
                    <a
                      href={disclosure.processing.policyUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2"
                    >
                      {t('data.policy')}
                    </a>
                  </>
                )}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">{t('data.storage')}</dt>
              <dd>
                {storageEngine(disclosure, t)}
                <span className="text-muted-foreground"> {storageRegion(disclosure.storage.region, t)}</span>
              </dd>
            </div>
            {disclosure.fallback && (
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted-foreground">{t('data.failover')}</dt>
                <dd>
                  {providerLabel(disclosure.fallback.id, disclosure.fallback.name, t)} · {disclosure.fallback.model} · {providerRegion(disclosure.fallback, disclosure.fallback.dataRegion, t)}
                  {disclosure.fallback.vectorSpaceDiffers && (
                    <span className="text-muted-foreground">
                      {' '}
                      {t('data.differs')}
                    </span>
                  )}
                </dd>
              </div>
            )}
            {disclosure.status !== 'ok' && disclosure.statusMessage && (
              <div className="sm:col-span-2 text-destructive">{serverTexts.text(disclosure.statusMessage, disclosure.statusMessageCode)}</div>
            )}
          </dl>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">{t('data.unavailable')}</p>
        )}
      </div>

      {/* Card 5: API Usage Guide */}
      {status?.pgvectorEnabled && (
        <div className="rounded-md border bg-card p-6" data-tour="project-embeddings-api-reference">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-info-subtle">
              <BrainCircuit className="h-5 w-5 text-muted-foreground" />
            </div>
            <div>
              <h2 className="text-base font-semibold">{t('api.title')}</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {t('api.help')}
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4">
            {/* Endpoints */}
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t('api.endpoints')}</h3>
              <div className="space-y-1.5">
                {[
                  { method: 'POST', path: `${restPath}/embeddings`, desc: t('api.store') },
                  { method: 'POST', path: `${restPath}/embeddings/batch`, desc: t('api.storeMany') },
                  { method: 'POST', path: `${restPath}/embeddings/search`, desc: t('api.search') },
                  { method: 'DELETE', path: `${restPath}/embeddings`, desc: t('api.delete') },
                  { method: 'GET', path: `${restPath}/embeddings/status`, desc: t('api.status') },
                  { method: 'GET', path: `${restPath}/embeddings/disclosure`, desc: t('api.disclosure') },
                ].map((ep) => (
                  <div key={ep.path + ep.method} className="flex items-center gap-2 text-sm">
                    <span className="w-16 shrink-0 rounded bg-muted px-1.5 py-0.5 text-center text-xs font-mono font-medium">
                      {ep.method}
                    </span>
                    <code className="text-xs text-muted-foreground">{ep.path}</code>
                    <span className="ml-auto text-xs text-muted-foreground">{ep.desc}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* API Keys */}
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t('api.keys')}</h3>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="w-24 shrink-0 text-xs text-muted-foreground">{t('api.anonKey')}</span>
                  <code className="flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{project.anonKey}</code>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0"
                    onClick={() => copyToClipboard(project.anonKey, t('toast.anonCopied'))}
                    aria-label={t('api.copyAnon')}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-24 shrink-0 text-xs text-muted-foreground">{t('api.serviceKey')}</span>
                  <span className="flex-1 truncate text-xs text-muted-foreground">
                    {t.rich('api.serviceNote', { strong: (chunks) => <span className="font-medium">{chunks}</span> })}
                  </span>
                </div>
              </div>
            </div>

            {/* Quick Start */}
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t('api.quickStart')}</h3>
              <div className="relative">
                <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-xs leading-relaxed">
                  <code>{`// Store an embedding
const res = await fetch('${restUrl}/embeddings', {
  method: 'POST',
  headers: {
    'apikey': '<your-secret-key>',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    content: 'How to reset my password?',
    namespace: 'faq',
    metadata: { category: 'auth' },
  }),
});

// Search similar content
const results = await fetch('${restUrl}/embeddings/search', {
  method: 'POST',
  headers: {
    'apikey': '${project.anonKey.slice(0, 20)}...',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    query: 'forgot my password',
    namespace: 'faq',
    limit: 5,
    threshold: 0.3, // max cosine distance (0 = same meaning); default 0.5. 0.3 keeps similarity >= 0.7
  }),
});`}</code>
                </pre>
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute right-2 top-2 h-7 w-7"
                  aria-label={t('api.copyCode')}
                  onClick={() =>
                    copyToClipboard(
                      `// Store an embedding
const res = await fetch('${restUrl}/embeddings', {
  method: 'POST',
  headers: {
    'apikey': '<YOUR_SERVICE_KEY>',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    content: 'How to reset my password?',
    namespace: 'faq',
    metadata: { category: 'auth' },
  }),
});

// Search similar content
const results = await fetch('${restUrl}/embeddings/search', {
  method: 'POST',
  headers: {
    'apikey': '<YOUR_ANON_KEY>',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    query: 'forgot my password',
    namespace: 'faq',
    limit: 5,
    threshold: 0.3, // max cosine distance (0 = same meaning); default 0.5. 0.3 keeps similarity >= 0.7
  }),
});`,
                      t('toast.snippetCopied'),
                    )
                  }
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            {/* How it works */}
            <div className="rounded-lg bg-muted/50 p-4">
              <h3 className="text-sm font-medium">{t('api.how')}</h3>
              <ul className="mt-2 space-y-1.5 text-xs text-muted-foreground">
                <li className="flex items-start gap-2">
                  <Search className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>
                    {t.rich(dims == null ? 'api.convert' : storedDims != null && dims < storedDims ? 'api.convertPadded' : 'api.convertSized', {
                      dimensions: String(dims),
                      stored: String(storedDims),
                      provider: providerName,
                      model: modelName,
                      code: (chunks) => <code className="rounded bg-background px-1">{chunks}</code>,
                    })}
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <Database className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{t('api.stored')}</span>
                </li>
                <li className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{t('api.finds')}</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      )}
      <Dialog open={disableOpen} onOpenChange={setDisableOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('disable.title')}</DialogTitle>
            <DialogDescription>
              {t('disable.description')}
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={dropData}
              onChange={(e) => setDropData(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border accent-primary"
            />
            <span>
              {t('disable.alsoDelete')}
              <span className="block text-xs text-muted-foreground">
                {t('disable.alsoDeleteHint')}
              </span>
            </span>
          </label>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setDisableOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={handleDisable} disabled={toggling}>
              {dropData ? t('disable.confirmDelete') : t('disable.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
