'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { RESUMABLE_THRESHOLD } from '@/lib/upload-limits';
import { errorText } from '@/lib/i18n/error-text';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { copyText } from '@/lib/copy-text';
import { keepListed, latestRequest } from '@/lib/latest-request';
import { api, authorizedFetch } from '@/lib/api';
import { useLiveProjectRefresh } from '@/lib/use-live-refresh';
import type { StorageBucket, StorageObject, StoragePolicyMode, UploadProgress } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  ArrowLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  File,
  Folder,
  FolderInput,
  FolderPlus,
  Globe,
  HardDrive,
  LayoutGrid,
  List,
  X,
  Link2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatDate, formatDateTime, formatNumber } from '@/lib/format';
import { newBucketName } from '@/lib/bucket-name';
import { checkRename, type RenameCheck } from '@/lib/storage-rename';
import {
  SIZE_UNITS,
  SizeUnit,
  bytesToSize,
  describeLimits,
  isMimePattern,
  limitViolation,
  sizeLimitError,
  parseMimeList,
  sizeToBytes,
  StorageRefusal,
} from '@/lib/storage-limits';
import { FormSelect } from '@/components/ui/form-select';

// ── helpers ──────────────────────────────────────────────


type PolicyChoice = 'default' | StoragePolicyMode;

/** Why the name clash is asked about: one typed name, or how many files of an upload. */
type ConflictTitle = { name: string } | { count: number };

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function copyToClipboard(text: string, done: string) {
  void copyText(text, done);
}

/** A number inside a message is printed as it is; `count` only chooses the plural form. */
const counted = (count: number) => ({ count, shown: String(count) });

/** What to show for a failure: a refusal of our own in the reader's language, else the server's words. */
function useFailureText() {
  const t = useTranslations('storage');
  const tErrors = useTranslations('errors');
  return (err: unknown, fallback?: string) => {
    if (err instanceof StorageRefusal) return t(`refusal.${err.key}`, err.values);
    return errorText(err, tErrors, { fallback });
  };
}

/** Suggest a free name by appending _2, _3, … (keeping any file extension). */
function computeFreeName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0;
  const base = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : '';
  let i = 2;
  while (taken.has(`${base}_${i}${ext}`)) i++;
  return `${base}_${i}${ext}`;
}

// ── main component ───────────────────────────────────────

export function StorageBrowser({ projectId }: { projectId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // The open bucket lives in the address: a link opens it, the back button leaves it (#32).
  const activeBucket = searchParams.get('bucket');
  const setActiveBucket = (name: string | null) => {
    router.push(name ? `${pathname}?bucket=${encodeURIComponent(name)}` : pathname, { scroll: false });
  };

  if (activeBucket) {
    return (
      <BucketDetail
        projectId={projectId}
        bucketName={activeBucket}
        onBack={() => setActiveBucket(null)}
      />
    );
  }

  return (
    <BucketList
      projectId={projectId}
      onSelect={(name) => setActiveBucket(name)}
    />
  );
}

// ── Bucket list ──────────────────────────────────────────

function BucketList({
  projectId,
  onSelect,
}: {
  projectId: string;
  onSelect: (name: string) => void;
}) {
  const t = useTranslations('storage');
  const failure = useFailureText();
  // `failure` changes with the language; the list must not load again for that.
  const failureRef = useRef(failure);
  failureRef.current = failure;
  const [buckets, setBuckets] = useState<StorageBucket[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPublic, setNewPublic] = useState(false);
  // A new private bucket starts owner-only (#320); the creator can pick another rule here.
  const [newRule, setNewRule] = useState<PolicyChoice>('owner-only');
  const [newSize, setNewSize] = useState('');
  const [newUnit, setNewUnit] = useState<SizeUnit>('MB');
  const [newTypes, setNewTypes] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setBuckets(await api.storage.listBuckets(projectId));
    } catch (err: any) {
      toast.error(failureRef.current(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);
  useLiveProjectRefresh(projectId, ['storage.'], load);

  // The name the API accepts; the form says when it differs from what was typed instead of fixing it silently.
  const bucketName = newBucketName(newName);

  async function handleCreate() {
    if (!bucketName) return;
    let limits: { fileSizeLimit?: number; allowedMimeTypes?: string[] } = {};
    try {
      const size = sizeToBytes(newSize, newUnit);
      const types = parseMimeList(newTypes);
      const bad = types?.find((type) => !isMimePattern(type));
      if (bad) throw new Error(t('limits.notType', { type: bad }));
      limits = { ...(size ? { fileSizeLimit: size } : {}), ...(types ? { allowedMimeTypes: types } : {}) };
    } catch (err: any) {
      toast.error(failure(err));
      return;
    }
    try {
      await api.storage.createBucket(projectId, bucketName, newPublic, limits, newPublic ? undefined : newRule);
      toast.success(t('list.created', { name: bucketName }));
      setNewName('');
      setNewPublic(false);
      setNewRule('owner-only');
      setNewSize('');
      setNewTypes('');
      setCreating(false);
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  async function handleDelete(e: React.MouseEvent, name: string) {
    e.stopPropagation();
    if (!(await confirmDialog({ title: t('deleteBucket.title'), description: t('deleteBucket.confirm', { name }), confirmText: t('deleteBucket.button'), destructive: true, requireText: name }))) return;
    try {
      await api.storage.deleteBucket(projectId, name);
      toast.success(t('deleteBucket.done', { name }));
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  return (
    <div className="w-full min-w-0 space-y-4" data-tour={loading ? undefined : 'project-storage-root'}>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={load} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('refresh')}
            </Button>
            <Button size="sm" onClick={() => setCreating(true)} data-tour="project-storage-new-bucket">
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t('newBucket')}
            </Button>
          </>
        }
      />

      {creating && (
        <div className="space-y-3 rounded-md border bg-muted/30 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-[1_1_16rem] space-y-1.5">
            <label className="text-xs font-medium" htmlFor="new-bucket-name">{t('list.name')}</label>
            <Input
              id="new-bucket-name"
              placeholder={t('list.namePlaceholder')}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
              autoFocus
            />
            {bucketName !== newName.trim() && (
              <p className="text-xs text-warning-text">
                {t('list.nameNote', { name: bucketName })}
              </p>
            )}
          </div>
          <label className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={newPublic}
              onChange={(e) => setNewPublic(e.target.checked)}
              className="h-3.5 w-3.5 rounded"
            />
            {t('public')}
          </label>
          {!newPublic && (
            <FormSelect
              aria-label={t('list.ruleAria')}
              value={newRule}
              onChange={(e) => setNewRule(e.target.value as PolicyChoice)}

              title={t(`rules.help.${newRule}`)}
              className="max-w-full"
            >
              <option value="owner-only">{t('rules.ownerRecommended')}</option>
              <option value="authenticated-read">{t('rules.label.authenticated-read')}</option>
              <option value="owner-write">{t('rules.label.owner-write')}</option>
              <option value="default">{t('rules.defaultOption')}</option>
            </FormSelect>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="new-bucket-size">{t('list.maxSize')}</label>
            <SizeLimitInput id="new-bucket-size" value={newSize} unit={newUnit} onValue={setNewSize} onUnit={setNewUnit} />
          </div>
          <div className="min-w-0 flex-[1_1_16rem] space-y-1.5">
            <label className="text-xs font-medium" htmlFor="new-bucket-types">{t('list.types')}</label>
            <Input
              id="new-bucket-types"
              placeholder={t('list.typesPlaceholder')}
              value={newTypes}
              onChange={(e) => setNewTypes(e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={handleCreate} disabled={!bucketName}>
            {t('create')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setCreating(false); setNewName(''); setNewSize(''); setNewTypes(''); }}>
            {t('cancel')}
          </Button>
        </div>
        </div>
      )}

      <div className="rounded-md border [container-type:inline-size]">
        <div className="flex items-center gap-3 border-b bg-muted/30 px-4 py-2 text-xs font-medium text-muted-foreground" data-tour="project-storage-bucket-list">
          <span className="flex-1">{t('list.bucket')}</span>
          <span className="min-w-20 text-center">{t('list.access')}</span>
          <span className="hidden w-44 wider:block">{t('list.limits')}</span>
          <span className="hidden w-20 text-right wide:block">{t('list.objects')}</span>
          <span className="hidden w-24 text-right wide:block">{t('list.size')}</span>
          <span className="hidden w-44 text-right wide:block">{t('list.createdAt')}</span>
          <span className="w-10" />
        </div>

        {loading ? (
          <div className="flex h-32 items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : buckets.length === 0 ? (
          <div className="flex h-40 flex-col items-center justify-center gap-2 text-muted-foreground">
            <HardDrive className="h-8 w-8" />
            <p className="text-sm">{t('list.empty')}</p>
            <p className="text-xs">{t('list.emptyHint')}</p>
            {!creating && (
              <Button variant="outline" size="sm" className="mt-2" onClick={() => setCreating(true)}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                {t('newBucket')}
              </Button>
            )}
          </div>
        ) : (
          buckets.map((bucket) => (
            <div
              key={bucket.id}
              onClick={() => onSelect(bucket.name)}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3 text-sm hover:bg-muted/30 transition-colors cursor-pointer group wide:flex-nowrap"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <HardDrive className="h-4 w-4 shrink-0 text-primary" />
                <span className="min-w-0 truncate font-medium" title={bucket.name}>{bucket.name}</span>
              </div>

              <div className="flex min-w-20 justify-center">
                {bucket.public ? (
                  <Badge variant="secondary" className="gap-1 text-xs">
                    <Globe className="h-3 w-3" /> {t('public')}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="gap-1 text-xs">
                    <Lock className="h-3 w-3" /> {t('private')}
                  </Badge>
                )}
              </div>

              <span
                className="hidden w-44 truncate text-xs text-muted-foreground wider:block"
                title={describeLimits(bucket) ?? t('list.noLimits')}
              >
                {describeLimits(bucket) ?? '—'}
              </span>
              <span className="hidden w-20 text-right text-muted-foreground wide:block">
                {formatNumber(bucket.objectCount)}
              </span>
              <span className="hidden w-24 text-right text-muted-foreground wide:block">
                {formatBytes(bucket.totalSize)}
              </span>
              <span className="hidden w-44 text-right text-muted-foreground wide:block">
                {formatDateTime(bucket.createdAt)}
              </span>

              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-10 text-destructive hover:text-destructive wide:opacity-0 wide:focus-visible:opacity-100 wide:group-hover:opacity-100"
                aria-label={t('list.deleteAria', { name: bucket.name })}
                onClick={(e) => handleDelete(e, bucket.name)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
              {/* Without room for the columns, their values are a second line under the name. */}
              <p className="w-full pl-6 text-xs text-muted-foreground wide:hidden">
                {t('list.objects')} {formatNumber(bucket.objectCount)} · {formatBytes(bucket.totalSize)} · {formatDate(bucket.createdAt)}
              </p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ── Bucket detail (tabs: Files / Settings) ───────────────

function BucketDetail({
  projectId,
  bucketName,
  onBack,
}: {
  projectId: string;
  bucketName: string;
  onBack: () => void;
}) {
  const t = useTranslations('storage');
  const [tab, setTab] = useState<'files' | 'settings'>('files');
  const [bucketInfo, setBucketInfo] = useState<StorageBucket | null>(null);

  const loadBucketInfo = useCallback(async () => {
    try {
      const buckets = await api.storage.listBuckets(projectId);
      const found = buckets.find((b: StorageBucket) => b.name === bucketName);
      if (found) setBucketInfo(found);
    } catch {}
  }, [projectId, bucketName]);

  // Uploads and deletes change the counters: read them again whenever the tab changes.
  useEffect(() => { loadBucketInfo(); }, [loadBucketInfo, tab]);

  return (
    <div className="w-full min-w-0 space-y-4" data-tour="project-storage-root">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <Button variant="ghost" size="sm" onClick={onBack} data-tour="project-storage-back">
            <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
            {t('buckets')}
          </Button>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="min-w-0 break-words font-display text-title-lg tracking-normal">{bucketName}</h2>
            {bucketInfo && (
              bucketInfo.public ? (
                <Badge variant="secondary" className="gap-1 text-xs">
                  <Globe className="h-3 w-3" /> {t('public')}
                </Badge>
              ) : (
                <Badge variant="outline" className="gap-1 text-xs">
                  <Lock className="h-3 w-3" /> {t('private')}
                </Badge>
              )
            )}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b" data-tour="project-storage-tabs">
        <button
          onClick={() => setTab('files')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
            tab === 'files'
              ? 'border-primary text-primary'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          {t('tabs.files')}
        </button>
        <button
          onClick={() => setTab('settings')}
          className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
            tab === 'settings'
              ? 'border-primary text-primary'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          <Settings className="h-3.5 w-3.5" />
          {t('tabs.settings')}
        </button>
      </div>

      {tab === 'files' ? (
        <ObjectBrowser
          projectId={projectId}
          bucketName={bucketName}
          bucketInfo={bucketInfo}
        />
      ) : (
        <BucketSettings
          projectId={projectId}
          bucketName={bucketName}
          bucketInfo={bucketInfo}
          onUpdate={loadBucketInfo}
        />
      )}
    </div>
  );
}

// ── Bucket settings ──────────────────────────────────────

function BucketSettings({
  projectId,
  bucketName,
  bucketInfo,
  onUpdate,
}: {
  projectId: string;
  bucketName: string;
  bucketInfo: StorageBucket | null;
  onUpdate: () => void;
}) {
  const t = useTranslations('storage');
  const failure = useFailureText();
  const [toggling, setToggling] = useState(false);
  const [policyMode, setPolicyMode] = useState<PolicyChoice>('default');
  const [policySaving, setPolicySaving] = useState(false);

  // The bucket-wide rule (prefix ''). Prefix rules are set through the API.
  useEffect(() => {
    let cancelled = false;
    api.storage
      .getPolicies(projectId)
      .then((rows) => {
        if (cancelled) return;
        const row = rows.find((r) => r.bucket === bucketName && r.pathPrefix === '');
        setPolicyMode(row ? row.mode : 'default');
      })
      .catch(() => {
        /* rules are optional; keep showing the default */
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, bucketName]);

  async function handleTogglePublic() {
    if (!bucketInfo) return;
    if (
      !bucketInfo.public &&
      !(await confirmDialog({
        title: t('settings.publicTitle', { name: bucketName }),
        description: t('settings.publicWarning'),
        confirmText: t('settings.makePublic'),
        destructive: true,
      }))
    ) return;
    setToggling(true);
    try {
      await api.storage.updateBucket(projectId, bucketName, !bucketInfo.public);
      toast.success(!bucketInfo.public ? t('settings.nowPublic') : t('settings.nowPrivate'));
      onUpdate();
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setToggling(false);
    }
  }

  async function handlePolicyChange(next: PolicyChoice) {
    setPolicySaving(true);
    try {
      if (next === 'default') await api.storage.removePolicy(projectId, bucketName);
      else await api.storage.setPolicy(projectId, bucketName, next);
      setPolicyMode(next);
      toast.success(next === 'default' ? t('settings.ruleRemoved') : t('settings.ruleSet', { rule: t(`rules.label.${next}`) }));
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setPolicySaving(false);
    }
  }

  if (!bucketInfo) {
    return (
      <div className="flex h-32 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl">
      {/* General info */}
      <section className="rounded-md border">
        <div className="border-b px-4 py-3">
          <h3 className="text-sm font-semibold">{t('settings.general')}</h3>
        </div>
        <div className="divide-y">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-muted-foreground">{t('settings.bucketName')}</span>
            <span className="text-sm font-medium">{bucketName}</span>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-muted-foreground">{t('settings.objects')}</span>
            <span className="text-sm font-medium">{bucketInfo.objectCount}</span>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-muted-foreground">{t('settings.totalSize')}</span>
            <span className="text-sm font-medium">{formatBytes(bucketInfo.totalSize)}</span>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-muted-foreground">{t('settings.created')}</span>
            <span className="text-sm font-medium">{formatDateTime(bucketInfo.createdAt)}</span>
          </div>
        </div>
      </section>

      {/* Access */}
      <section className="rounded-md border">
        <div className="border-b px-4 py-3">
          <h3 className="text-sm font-semibold">{t('settings.accessControl')}</h3>
        </div>
        <div className="px-4 py-4 space-y-4">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-sm font-medium">
                {t('settings.publicBucket')}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {bucketInfo.public
                  ? t('settings.publicHint')
                  : t('settings.privateHint')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={bucketInfo.public}
              aria-label={t('settings.publicBucket')}
              onClick={handleTogglePublic}
              disabled={toggling}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
                bucketInfo.public ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-background ring-0 transition-transform ${
                  bucketInfo.public ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {bucketInfo.public && (
            <div className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2.5 text-xs">
              <p className="font-medium text-warning-text">
                {t('settings.publicBucket')}
              </p>
              <p className="mt-0.5 text-warning-text">
                {t('settings.publicNote')}
              </p>
            </div>
          )}

          {/* Access rule for API-key callers */}
          <div className="border-t pt-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium">{t('settings.ruleTitle')}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{t(`rules.help.${policyMode}`)}</p>
              </div>
              <FormSelect aria-label={t('settings.ruleTitle')}
                value={policyMode}
                disabled={policySaving || bucketInfo.public}
                onChange={(e) => handlePolicyChange(e.target.value as PolicyChoice)}
                className="h-8 shrink-0"
>
                <option value="default">{t('rules.label.default')}</option>
                <option value="authenticated-read">{t('rules.label.authenticated-read')}</option>
                <option value="owner-write">{t('rules.label.owner-write')}</option>
                <option value="owner-only">{t('rules.label.owner-only')}</option>
              </FormSelect>
            </div>
            {bucketInfo.public && (
              <p className="mt-2 text-xs text-muted-foreground">
                {t('settings.rulesPrivate')}
              </p>
            )}
            {policyMode === 'owner-only' && (
              <div className="mt-3 rounded-md border border-warning-border bg-warning-subtle px-3 py-2.5 text-xs">
                <p className="text-warning-text">
                  {t('settings.ownerNote')}
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      <UploadLimitsSection
        projectId={projectId}
        bucketName={bucketName}
        bucketInfo={bucketInfo}
        onUpdate={onUpdate}
      />

      {/* Danger zone */}
      <section className="rounded-md border border-danger-border">
        <div className="border-b border-danger-border px-4 py-3">
          <h3 className="text-sm font-semibold text-danger-text">{t('settings.danger')}</h3>
        </div>
        <div className="flex items-center justify-between px-4 py-4">
          <div>
            <p className="text-sm font-medium">{t('deleteBucket.title')}</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t('settings.dangerHint')}
            </p>
          </div>
          <Button
            variant="destructive"
            size="sm"
            onClick={async () => {
              if (!(await confirmDialog({ title: t('deleteBucket.title'), description: t('deleteBucket.confirm', { name: bucketName }), confirmText: t('deleteBucket.button'), destructive: true, requireText: bucketName }))) return;
              try {
                await api.storage.deleteBucket(projectId, bucketName);
                toast.success(t('deleteBucket.done', { name: bucketName }));
                window.location.reload();
              } catch (err: any) {
                toast.error(failure(err));
              }
            }}
          >
            <Trash2 className="mr-1.5 h-3.5 w-3.5" />
            {t('deleteBucket.button')}
          </Button>
        </div>
      </section>
    </div>
  );
}

// ── Upload limits ────────────────────────────────────────

function SizeLimitInput({
  id,
  value,
  unit,
  onValue,
  onUnit,
}: {
  id: string;
  value: string;
  unit: SizeUnit;
  onValue: (v: string) => void;
  onUnit: (u: SizeUnit) => void;
}) {
  const t = useTranslations('storage.limits');
  const failure = useFailureText();
  const refusal = sizeLimitError(value, unit);
  const error = refusal && failure(refusal);
  return (
    <div className="space-y-1">
    <div className="flex items-center gap-1.5">
      <Input
        id={id}
        inputMode="decimal"
        placeholder={t('noLimit')}
        value={value}
        onChange={(e) => onValue(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={`w-28 ${error ? 'border-destructive focus-visible:ring-destructive' : ''}`}
      />
      <FormSelect
        aria-label={t('unitAria')}
        value={unit}
        onChange={(e) => onUnit(e.target.value as SizeUnit)}
        className="h-9"
>
        {SIZE_UNITS.map((u) => (
          <option key={u} value={u}>{u}</option>
        ))}
      </FormSelect>
    </div>
    {error && (
      <p id={`${id}-error`} role="alert" className="max-w-[16rem] text-xs text-destructive">{error}</p>
    )}
    </div>
  );
}

function UploadLimitsSection({
  projectId,
  bucketName,
  bucketInfo,
  onUpdate,
}: {
  projectId: string;
  bucketName: string;
  bucketInfo: StorageBucket;
  onUpdate: () => void;
}) {
  const t = useTranslations('storage.limits');
  const failure = useFailureText();
  const initial = bytesToSize(bucketInfo.fileSizeLimit);
  const [size, setSize] = useState(initial.value);
  const [unit, setUnit] = useState<SizeUnit>(initial.unit);
  const [types, setTypes] = useState((bucketInfo.allowedMimeTypes ?? []).join(', '));
  const [saving, setSaving] = useState(false);
  const typesKey = (bucketInfo.allowedMimeTypes ?? []).join(',');

  // A reload of the bucket (after a save, or from another tab) shows what the server holds.
  useEffect(() => {
    const s = bytesToSize(bucketInfo.fileSizeLimit);
    setSize(s.value);
    setUnit(s.unit);
    setTypes(typesKey ? typesKey.split(',').join(', ') : '');
  }, [bucketInfo.fileSizeLimit, typesKey]);

  async function save() {
    let fileSizeLimit: number | null;
    let allowedMimeTypes: string[] | null;
    try {
      fileSizeLimit = sizeToBytes(size, unit);
      allowedMimeTypes = parseMimeList(types);
      const bad = allowedMimeTypes?.find((type) => !isMimePattern(type));
      if (bad) throw new Error(t('notType', { type: bad }));
    } catch (err: any) {
      toast.error(failure(err));
      return;
    }
    setSaving(true);
    try {
      await api.storage.updateBucketLimits(projectId, bucketName, { fileSizeLimit, allowedMimeTypes });
      toast.success(t('saved'));
      onUpdate();
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-md border">
      <div className="border-b px-4 py-3">
        <h3 className="text-sm font-semibold">{t('title')}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t('intro')}
        </p>
      </div>
      <div className="space-y-4 px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <label className="text-sm font-medium" htmlFor="bucket-size-limit">{t('maxSize')}</label>
            <p className="mt-0.5 text-xs text-muted-foreground">{t('maxSizeHint')}</p>
          </div>
          <SizeLimitInput id="bucket-size-limit" value={size} unit={unit} onValue={setSize} onUnit={setUnit} />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="bucket-mime-types">{t('types')}</label>
          <p className="text-xs text-muted-foreground">
            {t.rich('typesHint', { example: 'image/png, image/*, application/pdf', code: (chunks) => <code>{chunks}</code> })}
          </p>
          <textarea
            id="bucket-mime-types"
            rows={2}
            value={types}
            onChange={(e) => setTypes(e.target.value)}
            placeholder={t('anyType')}
            className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <div className="flex justify-end">
          <Button size="sm" onClick={save} disabled={saving || sizeLimitError(size, unit) !== null}>
            {saving ? t('saving') : t('save')}
          </Button>
        </div>
      </div>
    </section>
  );
}

// ── Object browser inside a bucket ───────────────────────

function ObjectBrowser({
  projectId,
  bucketName,
  bucketInfo,
}: {
  projectId: string;
  bucketName: string;
  bucketInfo: StorageBucket | null;
}) {
  const t = useTranslations('storage');
  const failure = useFailureText();
  // `failure` changes with the language; the folder must not load again for that.
  const failureRef = useRef(failure);
  failureRef.current = failure;
  const [objects, setObjects] = useState<StorageObject[]>([]);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // The open folder lives in the address (?bucket=…&prefix=…), so it can be shared and the back button works.
  const prefix = searchParams.get('prefix') ?? '';
  const setPrefix = (next: string) => {
    const q = new URLSearchParams(searchParams.toString());
    if (next) q.set('prefix', next);
    else q.delete('prefix');
    router.push(`${pathname}?${q.toString()}`, { scroll: false });
  };
  const [filterText, setFilterText] = useState('');
  const [viewMode, setViewModeState] = useState<'list' | 'grid'>('list');
  const [previewFile, setPreviewFile] = useState<StorageObject | null>(null);
  useEffect(() => {
    try {
      if (window.localStorage.getItem('storage-view') === 'grid') setViewModeState('grid');
    } catch {
      /* storage blocked: stay on the list */
    }
  }, []);
  const setViewMode = (m: 'list' | 'grid') => {
    setViewModeState(m);
    try {
      window.localStorage.setItem('storage-view', m);
    } catch {
      /* not persisted */
    }
  };
  const [sort, setSort] = useState<{ key: 'name' | 'size' | 'modified'; dir: 'asc' | 'desc' }>({ key: 'name', dir: 'asc' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [urlLoading, setUrlLoading] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [moveSources, setMoveSources] = useState<string[] | null>(null);
  const [moveDest, setMoveDest] = useState('');
  const [moving, setMoving] = useState(false);
  // Rename of one file in its own folder (#89).
  const [renaming, setRenaming] = useState<{ key: string; name: string } | null>(null);
  const [renameError, setRenameError] = useState<{ check: Extract<RenameCheck, { ok: false }> } | { error: unknown } | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ title: ConflictTitle; names: { desired: string; free: string }[]; canReplace?: boolean } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const dragItemsRef = useRef<string[]>([]);
  const conflictResolver = useRef<((a: 'rename' | 'skip' | 'cancel' | 'replace') => void) | null>(null);

  // Promise-based conflict prompt: resolves when the user picks an action.
  function askConflict(
    title: ConflictTitle,
    names: { desired: string; free: string }[],
    canReplace = false,
  ): Promise<'rename' | 'skip' | 'cancel' | 'replace'> {
    setConflict({ title, names, canReplace });
    return new Promise((resolve) => { conflictResolver.current = resolve; });
  }
  function resolveConflict(action: 'rename' | 'skip' | 'cancel' | 'replace') {
    setConflict(null);
    const r = conflictResolver.current;
    conflictResolver.current = null;
    r?.(action);
  }

  // Names already used at the current prefix (folders + files, type-agnostic).
  function existingNamesHere(): Set<string> {
    return new Set<string>([
      ...folders.map((f) => f.prefix!.slice(prefix.length).replace(/\/$/, '')),
      ...files.map((f) => f.name.slice(prefix.length)),
    ]);
  }

  const isPublic = bucketInfo?.public === true;

  // The folder on screen now: an upload that ends after the person has moved on reloads that one,
  // not the folder it was started in.
  const prefixRef = useRef(prefix);
  prefixRef.current = prefix;
  const requests = useRef(latestRequest()).current;
  /** `quiet` keeps the list on screen while it loads again. */
  const load = useCallback(async ({ quiet = false } = {}) => {
    const newest = requests.next();
    if (!quiet) setLoading(true);
    try {
      const list = await api.storage.listObjects(projectId, bucketName, prefixRef.current);
      if (!newest()) return;
      setObjects(list);
      // Files an app writes meanwhile must not clear what the person has ticked.
      setSelected((prev) => keepListed(prev, list.map((o) => o.prefix || o.name)));
    } catch (err: any) {
      if (newest()) toast.error(failureRef.current(err));
    } finally {
      if (newest()) setLoading(false);
    }
  }, [projectId, bucketName, requests]);

  useEffect(() => {
    setSelected(new Set());
    setFilterText('');
    void load();
  }, [load, prefix]);
  useLiveProjectRefresh(projectId, ['storage.'], () => load({ quiet: true }));

  const breadcrumbs = prefix ? prefix.split('/').filter(Boolean) : [];
  const folders = objects.filter((o) => o.prefix);
  const files = objects.filter((o) => !o.prefix && o.name);
  // What is shown: the current folder, filtered by the search box and sorted. Folders always
  // come first, by name; the sort applies to files (a folder has no size or date).
  const needle = filterText.trim().toLowerCase();
  const leaf = (key: string) => key.slice(prefix.length).replace(/\/$/, '').toLowerCase();
  const shownFolders = folders
    .filter((f) => !needle || leaf(f.prefix!).includes(needle))
    .sort((a, b) => leaf(a.prefix!).localeCompare(leaf(b.prefix!)));
  const shownFiles = files
    .filter((f) => !needle || leaf(f.name).includes(needle))
    .sort((a, b) => {
      const by =
        sort.key === 'size'
          ? (a.size ?? 0) - (b.size ?? 0)
          : sort.key === 'modified'
            ? new Date(a.lastModified).getTime() - new Date(b.lastModified).getTime()
            : leaf(a.name).localeCompare(leaf(b.name), undefined, { numeric: true });
      return sort.dir === 'asc' ? by : -by;
    });

  // Both folders (by prefix) and files (by name) are selectable, and only what is on screen: a tick
  // on something the search box hides would be deleted or moved unseen.
  const selectableKeys = [...shownFolders.map((f) => f.prefix!), ...shownFiles.map((f) => f.name)];
  function changeFilter(text: string) {
    setFilterText(text);
    const wanted = text.trim().toLowerCase();
    if (wanted) setSelected((prev) => new Set([...prev].filter((key) => leaf(key).includes(wanted))));
  }

  // Begin dragging: if the grabbed row is part of the current selection, drag
  // the whole selection; otherwise just that one item.
  function startDrag(key: string) {
    dragItemsRef.current = selected.has(key) && selected.size > 0 ? Array.from(selected) : [key];
  }

  async function handleDropMove(destPrefix: string) {
    const items = dragItemsRef.current;
    dragItemsRef.current = [];
    setDragOver(null);
    const sources = (items || []).filter((s) => {
      if (s === destPrefix) return false; // dropped on itself
      if (s.endsWith('/') && destPrefix.startsWith(s)) return false; // folder into its own subtree
      return true;
    });
    if (!sources.length) return;
    try {
      const { moved } = await api.storage.moveObjects(projectId, bucketName, sources, destPrefix);
      toast.success(t('files.moved', counted(moved)));
      setSelected(new Set());
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  // Big files go through a resumable session in chunks; small ones in one request.
  // Both report progress and stop when Cancel is pressed (#261).
  const uploadAbortRef = useRef<AbortController | null>(null);
  async function uploadOne(path: string, file: File) {
    const signal = uploadAbortRef.current?.signal;
    // The server decides; this only spares sending a file the bucket will refuse anyway.
    const refused = bucketInfo ? limitViolation(bucketName, bucketInfo, file) : null;
    if (refused) throw refused;
    try {
      if (file.size >= RESUMABLE_THRESHOLD) {
        await api.storage.uploadResumable(projectId, bucketName, path, file, setUploadProgress, signal);
      } else {
        await api.storage.upload(projectId, bucketName, path, file, { onProgress: setUploadProgress, signal });
      }
    } finally {
      setUploadProgress(null);
    }
  }

  async function handleUpload(fileList: FileList | null) {
    const all = Array.from(fileList ?? []);
    if (!all.length) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    // Resolve name clashes against what's already here (any type).
    const existing = existingNamesHere();
    const clashes = all.filter((f) => existing.has(f.name));
    let plan = all.map((f) => ({ file: f, name: f.name }));
    const fileNamesHere = new Set(files.map((f) => f.name.slice(prefix.length)));
    let replacing = false;

    if (clashes.length) {
      const taken = new Set(existing);
      const renameMap = new Map<File, string>();
      for (const f of clashes) {
        const free = computeFreeName(f.name, taken);
        taken.add(free);
        renameMap.set(f, free);
      }
      const action = await askConflict(
        { count: clashes.length },
        clashes.map((f) => ({ desired: f.name, free: renameMap.get(f)! })),
        clashes.every((f) => fileNamesHere.has(f.name)),
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (action === 'cancel') return;
      if (action === 'skip') plan = plan.filter((p) => !existing.has(p.name));
      // 'replace' keeps every name: the upload overwrites the file already there.
      if (action === 'replace') replacing = true;
      if (action === 'rename') {
        plan = plan.map((p) => (existing.has(p.name) ? { file: p.file, name: renameMap.get(p.file)! } : p));
      }
    }

    if (!plan.length) {
      toast.message(t('files.allSkipped'));
      return;
    }

    setUploading(true);
    uploadAbortRef.current = new AbortController();
    try {
      // Each file is independent: one failure never cancels the rest; Cancel stops them all.
      const failed: string[] = [];
      let firstError = '';
      let done = 0;
      let cancelled = false;
      for (const { file, name } of plan) {
        if (uploadAbortRef.current?.signal.aborted) {
          cancelled = true;
          break;
        }
        try {
          await uploadOne(prefix + name, file);
          done++;
        } catch (err: any) {
          if (err?.name === 'AbortError') {
            cancelled = true;
            break;
          }
          failed.push(name);
          if (!firstError) firstError = failure(err, t('files.uploadFailed'));
        }
      }
      if (cancelled) toast.message(t('files.cancelled', { done: String(done), total: String(plan.length) }));
      else if (failed.length === 0) toast.success(t(replacing ? 'files.uploadedReplacing' : 'files.uploaded', counted(plan.length)));
      else toast.error(t('files.partly', { done: String(done), total: String(plan.length), names: failed.join(', '), reason: firstError }));
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setUploading(false);
      uploadAbortRef.current = null;
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  // Upload a whole local folder, preserving its structure. Files carry a
  // webkitRelativePath like "myfolder/sub/file.png" — uploaded under the
  // current prefix so the same folder tree is recreated. On name clashes we
  // ask once whether to overwrite.
  async function handleUploadFolder(fileList: FileList | null) {
    const all = Array.from(fileList ?? []);
    if (!all.length) return;
    setUploading(true);
    uploadAbortRef.current = new AbortController();
    try {
      const targets = all.map((file) => ({
        file,
        path: prefix + ((file as any).webkitRelativePath || file.name),
      }));

      let toUpload = targets;
      try {
        const { existing } = await api.storage.findExisting(
          projectId,
          bucketName,
          targets.map((target) => target.path),
        );
        if (existing.length > 0) {
          const overwrite = await confirmDialog({
            title: t('files.existTitle'),
            description: t('files.existConfirm', { existing: String(existing.length), total: String(targets.length) }),
            confirmText: t('files.overwrite'),
            cancelText: t('files.skipExisting'),
          });
          if (!overwrite) {
            const existingSet = new Set(existing);
            toUpload = targets.filter((target) => !existingSet.has(target.path.replace(/^\/+/, '')));
          }
        }
      } catch {
        // Without the answer an upload could replace files unasked.
        toast.error(t('files.checkFailed'));
        return;
      }

      if (toUpload.length === 0) {
        toast.message(t('files.allSkipped'));
        return;
      }

      let done = 0;
      const failed: string[] = [];
      let firstError = '';
      let cancelled = false;
      for (const { file, path } of toUpload) {
        if (uploadAbortRef.current?.signal.aborted) {
          cancelled = true;
          break;
        }
        try {
          await uploadOne(path, file);
          done++;
        } catch (err: any) {
          if (err?.name === 'AbortError') {
            cancelled = true;
            break;
          }
          failed.push(path);
          if (!firstError) firstError = failure(err, t('files.uploadFailed'));
        }
      }
      if (cancelled) toast.message(t('files.cancelled', { done: String(done), total: String(toUpload.length) }));
      else if (failed.length === 0) toast.success(t('files.uploadedFolder', counted(done)));
      else toast.error(t('files.partly', { done: String(done), total: String(toUpload.length), names: failed.join(', '), reason: firstError }));
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setUploading(false);
      uploadAbortRef.current = null;
      if (folderInputRef.current) folderInputRef.current.value = '';
    }
  }

  async function handleCreateFolder() {
    const name = newFolderName.trim();
    if (!name) return;

    let finalName = name;
    const existing = existingNamesHere();
    if (existing.has(name)) {
      const free = computeFreeName(name, existing);
      const action = await askConflict(
        { name },
        [{ desired: name, free }],
      );
      if (action !== 'rename') return; // skip / cancel → don't create
      finalName = free;
    }

    try {
      await api.storage.createFolder(projectId, bucketName, prefix + finalName);
      toast.success(t('files.folderCreated', { name: finalName }));
      setNewFolderName('');
      setCreatingFolder(false);
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  async function handleMove() {
    if (!moveSources?.length) return;
    setMoving(true);
    try {
      const { moved } = await api.storage.moveObjects(projectId, bucketName, moveSources, moveDest);
      toast.success(t('files.moved', counted(moved)));
      setMoveSources(null);
      setMoveDest('');
      setSelected(new Set());
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setMoving(false);
    }
  }

  async function handleCopyPublicLink(path: string, target: 'bucket' | 'folder') {
    try {
      const { public: pub, url } = await api.storage.publicUrl(projectId, bucketName, path);
      if (!pub || !url) {
        toast.error(t('files.isPrivate'));
        return;
      }
      copyToClipboard(url, t('urlCopied'));
      // A public bucket serves its files, not a listing: the base URL only works with a file path after it.
      toast.success(t('files.baseCopied', { target }));
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  function startRename(key: string) {
    setRenaming({ key, name: key.replace(prefix, '') });
    setRenameError(null);
  }

  async function submitRename() {
    if (!renaming) return;
    const check = checkRename(renaming.key, renaming.name, objects.map((o) => o.name));
    if (!check.ok) {
      setRenameError({ check });
      return;
    }
    setRenameBusy(true);
    try {
      await api.storage.renameObject(projectId, bucketName, renaming.key, check.destination);
      toast.success(t('files.renamed', { name: check.destination.replace(prefix, '') }));
      setRenaming(null);
      await load();
    } catch (err: any) {
      // The server's reason (name taken, no permission) stays visible in the dialog.
      setRenameError({ error: err });
    } finally {
      setRenameBusy(false);
    }
  }

  async function handleDownload(objectName: string) {
    try {
      const res = await authorizedFetch(
        `/api/proxy/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects/download?path=${encodeURIComponent(objectName)}`,
      );
      if (!res.ok) throw new Error(t('files.downloadFailed', { status: String(res.status) }));
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = objectName.split('/').pop() || objectName;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  async function handleCopyUrl(objectName: string) {
    setUrlLoading(objectName);
    try {
      // Public bucket → permanent public URL; private → temporary signed URL.
      if (isPublic) {
        const { url } = await api.storage.publicUrl(projectId, bucketName, objectName);
        if (url) {
          copyToClipboard(url, t('urlCopied'));
          toast.success(t('files.publicCopied'));
          return;
        }
      }
      const { url } = await api.storage.downloadUrl(projectId, bucketName, objectName);
      copyToClipboard(url, t('urlCopied'));
      toast.success(t('files.temporaryCopied'));
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setUrlLoading(null);
    }
  }

  async function handleDeleteSelected() {
    if (selected.size === 0) return;
    if (!(await confirmDialog({ title: t('files.deleteItemsTitle'), description: t('files.deleteItemsConfirm', counted(selected.size)), destructive: true }))) return;
    try {
      await api.storage.deleteObjects(projectId, bucketName, Array.from(selected));
      toast.success(t('files.deleted', counted(selected.size)));
      setSelected(new Set());
      await load();
    } catch (err: any) {
      toast.error(failure(err));
    }
  }

  function toggleSelect(name: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected(
      selectableKeys.length > 0 && selected.size === selectableKeys.length
        ? new Set()
        : new Set(selectableKeys),
    );
  }

  return (
    <div className="w-full min-w-0 space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('refresh')}
        </Button>
        {selected.size > 0 && (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => { setMoveSources(Array.from(selected)); setMoveDest(''); }}
            >
              <FolderInput className="mr-1.5 h-3.5 w-3.5" />
              {t('files.move', { count: String(selected.size) })}
            </Button>
            <Button variant="destructive" size="sm" onClick={handleDeleteSelected}>
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              {t('files.deleteCount', { count: String(selected.size) })}
            </Button>
          </>
        )}
        {isPublic && (
          <Button
            variant="outline"
            size="sm"
            title={t('files.copyBaseTitle')}
            onClick={() => handleCopyPublicLink('', 'bucket')}
          >
            <Globe className="mr-1.5 h-3.5 w-3.5" />
            {t('files.publicLink')}
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={() => setCreatingFolder((v) => !v)} data-tour="project-storage-new-folder">
          <FolderPlus className="mr-1.5 h-3.5 w-3.5" />
          {t('files.newFolder')}
        </Button>
        <Button variant="outline" size="sm" onClick={() => folderInputRef.current?.click()} disabled={uploading}>
          <Folder className="mr-1.5 h-3.5 w-3.5" />
          {t('files.uploadFolder')}
        </Button>
        <Button size="sm" onClick={() => fileInputRef.current?.click()} disabled={uploading} data-tour="project-storage-upload">
          <Upload className="mr-1.5 h-3.5 w-3.5" />
          {uploading ? (uploadProgress ? t('files.uploadingPercent', { percent: String(uploadProgress.percent) }) : t('files.uploading')) : t('files.upload')}
        </Button>
        {uploading && (
          <Button size="sm" variant="outline" onClick={() => uploadAbortRef.current?.abort()}>
            {t('files.cancelUpload')}
          </Button>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => handleUpload(e.target.files)}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          className="hidden"
          // Non-standard but widely supported directory picker attributes.
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={(e) => handleUploadFolder(e.target.files)}
        />
      </div>

      {creatingFolder && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 px-3 py-2">
          <FolderPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCreateFolder();
              if (e.key === 'Escape') { setCreatingFolder(false); setNewFolderName(''); }
            }}
            placeholder={t('files.folderName')}
            className="h-8 min-w-0 flex-[1_1_10rem] rounded border bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <Button size="sm" onClick={handleCreateFolder} disabled={!newFolderName.trim()}>
            {t('create')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setCreatingFolder(false); setNewFolderName(''); }}>
            {t('cancel')}
          </Button>
        </div>
      )}

      {/* Breadcrumbs */}
      <div className="flex flex-wrap items-center gap-1 rounded-md border bg-muted/30 px-3 py-2 text-sm" data-tour="project-storage-path">
        <button
          onClick={() => setPrefix('')}
          onDragOver={(e) => { e.preventDefault(); setDragOver(':root:'); }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(null); }}
          onDrop={(e) => { e.preventDefault(); handleDropMove(''); }}
          className={`flex items-center gap-1 rounded px-1 font-medium text-link hover:underline ${dragOver === ':root:' ? 'bg-selected ring-1 ring-primary' : ''}`}
        >
          <HardDrive className="h-3.5 w-3.5" />
          {bucketName}
        </button>
        {breadcrumbs.map((crumb, i) => {
          const crumbPrefix = breadcrumbs.slice(0, i + 1).join('/') + '/';
          return (
          <span key={i} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            <button
              onClick={() => setPrefix(crumbPrefix)}
              onDragOver={(e) => { e.preventDefault(); setDragOver(crumbPrefix); }}
              onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(null); }}
              onDrop={(e) => { e.preventDefault(); handleDropMove(crumbPrefix); }}
              className={`rounded px-1 ${dragOver === crumbPrefix ? 'bg-selected ring-1 ring-primary' : i === breadcrumbs.length - 1 ? 'font-medium' : 'text-link hover:underline'}`}
            >
              {crumb}
            </button>
          </span>
          );
        })}
      </div>

      {/* Search and sort */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={filterText}
          onChange={(e) => changeFilter(e.target.value)}
          placeholder={t('files.search')}
          aria-label={t('files.search')}
          className="h-8 min-w-[12rem] flex-1 rounded border bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <FormSelect
          aria-label={t('files.sortAria')}
          value={sort.key}
          onChange={(e) => setSort((s) => ({ ...s, key: e.target.value as 'name' | 'size' | 'modified' }))}
          className="h-8"
>
          <option value="name">{t('files.sortName')}</option>
          <option value="size">{t('files.sortSize')}</option>
          <option value="modified">{t('files.sortModified')}</option>
        </FormSelect>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8"
          onClick={() => setSort((s) => ({ ...s, dir: s.dir === 'asc' ? 'desc' : 'asc' }))}
          title={sort.dir === 'asc' ? t('files.ascending') : t('files.descending')}
        >
          {sort.dir === 'asc' ? t('files.az') : t('files.za')}
        </Button>
        <div className="flex overflow-hidden rounded border" role="group" aria-label={t('files.view')}>
          <button
            type="button"
            title={t('files.listView')}
            aria-pressed={viewMode === 'list'}
            onClick={() => setViewMode('list')}
            className={`flex h-8 w-8 items-center justify-center ${viewMode === 'list' ? 'bg-muted text-primary' : 'text-muted-foreground hover:bg-muted/50'}`}
          >
            <List className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t('files.gridView')}
            aria-pressed={viewMode === 'grid'}
            onClick={() => setViewMode('grid')}
            className={`flex h-8 w-8 items-center justify-center border-l ${viewMode === 'grid' ? 'bg-muted text-primary' : 'text-muted-foreground hover:bg-muted/50'}`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* File list */}
      <div className="rounded-md border [container-type:inline-size]" data-tour="project-storage-files">
        <div className={`items-center gap-3 border-b bg-muted/30 px-4 py-2 text-xs font-medium text-muted-foreground ${viewMode === 'grid' ? 'hidden' : 'flex'}`}>
          <input
            type="checkbox"
            className="h-3.5 w-3.5 shrink-0 rounded"
            checked={selectableKeys.length > 0 && selected.size === selectableKeys.length}
            onChange={toggleSelectAll}
          />
          <span className="flex-1">{t('files.name')}</span>
          <span className="hidden w-24 text-right wide:block">{t('files.size')}</span>
          <span className="hidden w-44 text-right wide:block">{t('files.modified')}</span>
          <span className="hidden w-36 wide:block" />
        </div>

        {loading ? (
          <div className="flex h-32 items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : folders.length === 0 && files.length === 0 ? (
          <div className="flex h-32 flex-col items-center justify-center gap-2 text-muted-foreground">
            <Folder className="h-8 w-8" />
            <p className="text-sm">{t('files.empty')}</p>
            <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
              <Upload className="mr-1.5 h-3.5 w-3.5" />
              {t('files.uploadFiles')}
            </Button>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {needle && shownFolders.length === 0 && shownFiles.length === 0 && (
              <div className="col-span-full flex h-24 items-center justify-center text-sm text-muted-foreground">
                {t('files.noMatch', { filter: filterText })}
              </div>
            )}
            {shownFolders.map((folder) => (
              <div
                key={folder.prefix}
                onDragOver={(e) => { e.preventDefault(); setDragOver(folder.prefix!); }}
                onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(null); }}
                onDrop={(e) => { e.preventDefault(); handleDropMove(folder.prefix!); }}
                className={`flex items-center gap-2 rounded-md border p-3 text-sm ${dragOver === folder.prefix ? 'bg-selected ring-1 ring-primary' : 'hover:bg-muted/30'}`}
              >
                <input type="checkbox" className="h-3.5 w-3.5 rounded" checked={selected.has(folder.prefix!)} onChange={() => toggleSelect(folder.prefix!)} />
                <button onClick={() => setPrefix(folder.prefix!)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                  <Folder className="h-5 w-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-medium">{folder.prefix!.replace(prefix, '').replace(/\/$/, '')}</span>
                </button>
              </div>
            ))}
            {shownFiles.map((file) => {
              const fileName = file.name.replace(prefix, '');
              return (
                <div
                  key={file.name}
                  draggable
                  onDragStart={() => startDrag(file.name)}
                  className={`flex flex-col gap-2 rounded-md border p-3 text-sm ${selected.has(file.name) ? 'bg-selected' : 'hover:bg-muted/30'}`}
                >
                  <div className="flex items-center gap-2">
                    <input type="checkbox" className="h-3.5 w-3.5 rounded" checked={selected.has(file.name)} onChange={() => toggleSelect(file.name)} />
                    <button type="button" onClick={() => setPreviewFile(file)} className="flex min-w-0 flex-1 items-center gap-2 text-left" title={t('preview')}>
                      <FileIcon name={fileName} />
                      <span className="min-w-0 flex-1 truncate">{fileName}</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{formatBytes(file.size)}</span>
                    <div className="flex gap-1">
                      <Button variant="ghost" size="icon" className="h-6 w-6" title={t('copyUrl')} disabled={urlLoading === file.name} onClick={() => handleCopyUrl(file.name)}>
                        <Link2 className="h-3 w-3" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-6 w-6" title={t('rename')} aria-label={t('files.renameAria', { name: fileName })} onClick={() => startRename(file.name)}>
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-6 w-6" title={t('download')} onClick={() => handleDownload(file.name)}>
                        <Download className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div>
            {needle && shownFolders.length === 0 && shownFiles.length === 0 && (
              <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
                {t('files.noMatch', { filter: filterText })}
              </div>
            )}
            {shownFolders.map((folder) => {
              const folderChecked = selected.has(folder.prefix!);
              return (
              <div
                key={folder.prefix}
                draggable
                onDragStart={() => startDrag(folder.prefix!)}
                onDragOver={(e) => { e.preventDefault(); setDragOver(folder.prefix!); }}
                onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(null); }}
                onDrop={(e) => { e.preventDefault(); handleDropMove(folder.prefix!); }}
                className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2.5 text-sm transition-colors wide:flex-nowrap ${dragOver === folder.prefix ? 'bg-selected ring-1 ring-inset ring-primary' : folderChecked ? 'bg-selected' : 'hover:bg-muted/30'}`}
              >
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 shrink-0 rounded"
                  checked={folderChecked}
                  onChange={() => toggleSelect(folder.prefix!)}
                />
                <button
                  onClick={() => setPrefix(folder.prefix!)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {folder.prefix!.replace(prefix, '').replace(/\/$/, '')}
                  </span>
                </button>
                <span className="hidden w-24 text-right text-muted-foreground wide:block">—</span>
                <span className="hidden w-44 text-right text-muted-foreground wide:block">—</span>
                <div className="flex justify-end gap-1 wide:w-36">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    title={t('files.moveFolder')}
                    onClick={() => { setMoveSources([folder.prefix!]); setMoveDest(''); }}
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                  </Button>
                  {isPublic && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      title={t('files.copyFolderLink')}
                      onClick={() => handleCopyPublicLink(folder.prefix!, 'folder')}
                    >
                      <Globe className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
              );
            })}

            {shownFiles.map((file) => {
              const fileName = file.name.replace(prefix, '');
              const isChecked = selected.has(file.name);
              return (
                <div
                  key={file.name}
                  draggable
                  onDragStart={() => startDrag(file.name)}
                  className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2.5 text-sm transition-colors wide:flex-nowrap ${isChecked ? 'bg-selected' : 'hover:bg-muted/30'}`}
                >
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 shrink-0 rounded"
                    checked={isChecked}
                    onChange={() => toggleSelect(file.name)}
                  />
                  <FileIcon name={fileName} />
                  <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" title={t('preview')} onClick={() => setPreviewFile(file)}>
                    {fileName}
                  </button>
                  {/* Without room for the columns, size, date and actions are a second line under the name. */}
                  <div className="flex w-full items-center justify-between gap-3 pl-6 wide:contents">
                    <span className="text-xs text-muted-foreground wide:hidden">{formatBytes(file.size)} · {formatDate(file.lastModified)}</span>
                    <span className="hidden w-24 text-right text-muted-foreground wide:block">{formatBytes(file.size)}</span>
                    <span className="hidden w-44 text-right text-muted-foreground wide:block">{formatDateTime(file.lastModified)}</span>
                    <div className="flex shrink-0 justify-end gap-1 wide:w-36">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        title={t('copyUrl')}
                        disabled={urlLoading === file.name}
                        onClick={() => handleCopyUrl(file.name)}
                      >
                        {urlLoading === file.name ? (
                          <div className="h-3 w-3 animate-spin rounded-full border border-muted-foreground border-t-transparent" />
                        ) : (
                          <Link2 className="h-3.5 w-3.5" />
                        )}
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7" title={t('rename')} aria-label={t('files.renameAria', { name: fileName })} onClick={() => startRename(file.name)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7" title={t('download')} onClick={() => handleDownload(file.name)}>
                        <Download className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-destructive hover:text-destructive"
                        title={t('delete')}
                        onClick={async () => {
                          if (!(await confirmDialog({ title: t('files.deleteFileTitle'), description: t('files.deleteFileConfirm', { name: fileName }), destructive: true }))) return;
                          try {
                            await api.storage.deleteObjects(projectId, bucketName, [file.name]);
                            toast.success(t('files.fileDeleted', { name: fileName }));
                            await load();
                          } catch (err: any) {
                            toast.error(failure(err));
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {previewFile && (
        <FilePreviewDialog
          projectId={projectId}
          bucketName={bucketName}
          file={previewFile}
          label={previewFile.name.replace(prefix, '')}
          onClose={() => setPreviewFile(null)}
          onDownload={() => handleDownload(previewFile.name)}
        />
      )}

      {moveSources && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bf-scrim p-4" onClick={() => !moving && setMoveSources(null)}>
          <div className="w-full max-w-md rounded-lg border bg-card p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold">{t('files.moveTitle', counted(moveSources.length))}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('files.moveHint')}
            </p>
            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setMoveDest('')}
                  className={`rounded-md border px-2 py-1 text-xs ${moveDest === '' ? 'border-primary bg-selected text-primary' : 'hover:bg-muted'}`}
                >
                  {t('files.root')}
                </button>
                {folders
                  .filter((f) => !moveSources.includes(f.prefix!))
                  .map((f) => (
                    <button
                      key={f.prefix}
                      type="button"
                      onClick={() => setMoveDest(f.prefix!)}
                      className={`rounded-md border px-2 py-1 text-xs ${moveDest === f.prefix ? 'border-primary bg-selected text-primary' : 'hover:bg-muted'}`}
                    >
                      {f.prefix!.replace(prefix, '').replace(/\/$/, '')}
                    </button>
                  ))}
              </div>
              <input
                value={moveDest}
                onChange={(e) => setMoveDest(e.target.value)}
                placeholder={t('files.movePlaceholder')}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setMoveSources(null)} disabled={moving}>
                {t('cancel')}
              </Button>
              <Button size="sm" onClick={handleMove} disabled={moving}>
                {moving ? t('files.moving') : t('files.moveHere')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {renaming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bf-scrim p-4" onClick={() => !renameBusy && setRenaming(null)}>
          <form
            className="w-full max-w-md rounded-lg border bg-card p-5"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              void submitRename();
            }}
          >
            <h3 className="text-base font-semibold">{t('files.renameTitle')}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{t('files.renameHint')}</p>
            <input
              autoFocus
              value={renaming.name}
              onChange={(e) => {
                setRenaming({ ...renaming, name: e.target.value });
                setRenameError(null);
              }}
              aria-label={t('files.newName')}
              aria-invalid={renameError ? true : undefined}
              disabled={renameBusy}
              className="mt-3 h-9 w-full rounded-md border bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {renameError && (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {'check' in renameError
                  ? t(`renameRefusal.${renameError.check.key}`, renameError.check.values)
                  : failure(renameError.error, t('files.renameFailed'))}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setRenaming(null)} disabled={renameBusy}>
                {t('cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={renameBusy}>
                {renameBusy ? t('files.renaming') : t('rename')}
              </Button>
            </div>
          </form>
        </div>
      )}

      {conflict && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bf-scrim p-4" onClick={() => resolveConflict('cancel')}>
          <div className="w-full max-w-md rounded-lg border bg-card p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold">{t('files.conflictTitle')}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{'name' in conflict.title ? t('files.clashName', conflict.title) : t('files.clashTitle', counted(conflict.title.count))}</p>
            <div className="mt-3 max-h-48 space-y-1 overflow-auto rounded-md border bg-muted/20 p-2 text-xs">
              {conflict.names.map((n) => (
                <div key={n.desired} className="flex items-center justify-between gap-2">
                  <span className="truncate text-muted-foreground line-through">{n.desired}</span>
                  <span className="shrink-0 text-foreground">→ {n.free}</span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {t.rich('files.conflictHelp', { strong: (chunks) => <strong>{chunks}</strong> })}
              {conflict.canReplace && (
                <> {t.rich('files.conflictReplace', { strong: (chunks) => <strong>{chunks}</strong> })}</>
              )}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => resolveConflict('cancel')}>
                {t('cancel')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => resolveConflict('skip')}>
                {t('files.skip')}
              </Button>
              {conflict.canReplace && (
                <Button variant="outline" size="sm" onClick={() => resolveConflict('replace')}>
                  {t('files.replace')}
                </Button>
              )}
              <Button size="sm" onClick={() => resolveConflict('rename')}>
                {t('rename')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── File preview ─────────────────────────────────────────

type PreviewKind = 'image' | 'pdf' | 'text' | 'none';
const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;
const BINARY_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;

function previewKind(name: string): PreviewKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'].includes(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (['txt', 'md', 'json', 'csv', 'log', 'xml', 'yml', 'yaml', 'html', 'css', 'js', 'ts', 'tsx', 'sql', 'toml', 'ini', 'env'].includes(ext)) return 'text';
  return 'none';
}

function FilePreviewDialog({
  projectId,
  bucketName,
  file,
  label,
  onClose,
  onDownload,
}: {
  projectId: string;
  bucketName: string;
  file: StorageObject;
  label: string;
  onClose: () => void;
  onDownload: () => void;
}) {
  const t = useTranslations('storage');
  const failure = useFailureText();
  const kind = previewKind(file.name);
  const tooBig = file.size > (kind === 'text' ? TEXT_PREVIEW_MAX_BYTES : BINARY_PREVIEW_MAX_BYTES);
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<{ status: number } | { error: unknown } | null>(null);

  useEffect(() => {
    if (kind === 'none' || tooBig) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    (async () => {
      try {
        const res = await authorizedFetch(
          `/api/proxy/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects/download?path=${encodeURIComponent(file.name)}`,
        );
        if (!res.ok) {
          if (!cancelled) setError({ status: res.status });
          return;
        }
        if (kind === 'text') {
          const body = await res.text();
          if (!cancelled) setText(body);
        } else {
          const blob = await res.blob();
          // An SVG is shown through <img>, which does not run its scripts.
          objectUrl = URL.createObjectURL(blob);
          if (!cancelled) setUrl(objectUrl);
        }
      } catch (err: any) {
        if (!cancelled) setError({ error: err });
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, bucketName, file.name, kind, tooBig]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bf-scrim p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={t('previewDialog.aria', { name: label })}>
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-lg border bg-background" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b px-4 py-3">
          <h3 className="min-w-0 flex-1 text-sm font-semibold break-all">{label}</h3>
          <span className="text-xs text-muted-foreground">{formatBytes(file.size)}</span>
          <Button variant="outline" size="sm" onClick={onDownload}>
            <Download className="mr-1.5 h-3.5 w-3.5" />
            {t('download')}
          </Button>
          <Button variant="ghost" size="icon" className="h-7 w-7" title={t('previewDialog.close')} onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="min-h-[12rem] flex-1 overflow-auto p-4">
          {kind === 'none' ? (
            <p className="text-sm text-muted-foreground">{t('previewDialog.noPreview')}</p>
          ) : tooBig ? (
            <p className="text-sm text-muted-foreground">{t('previewDialog.tooLarge')}</p>
          ) : error ? (
            <p className="text-sm text-destructive">{'status' in error ? t('previewDialog.failed', { status: String(error.status) }) : failure(error.error)}</p>
          ) : kind === 'text' ? (
            text === null ? <p className="text-sm text-muted-foreground">{t('loading')}</p> : <pre className="whitespace-pre-wrap break-words text-xs">{text}</pre>
          ) : url === null ? (
            <p className="text-sm text-muted-foreground">{t('loading')}</p>
          ) : kind === 'image' ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt={label} className="mx-auto max-h-[70vh] max-w-full object-contain" />
          ) : (
            <iframe src={url} title={label} className="h-[70vh] w-full rounded border" />
          )}
        </div>
      </div>
    </div>
  );
}

function FileIcon({ name }: { name: string }) {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const imageExts = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico'];
  const codeExts = ['ts', 'tsx', 'js', 'jsx', 'json', 'html', 'css', 'py', 'go', 'rs'];

  let color = 'text-muted-foreground';
  if (imageExts.includes(ext)) color = 'text-success-text';
  else if (codeExts.includes(ext)) color = 'text-warning-text';
  else if (ext === 'pdf') color = 'text-danger-text';

  return <File className={`h-4 w-4 shrink-0 ${color}`} />;
}
