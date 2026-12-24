'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { EdgeFunction } from '@/lib/functions';
import { useFunctionsCapability } from './use-functions-capability';
import { FunctionsUnavailable } from './functions-unavailable';
import { OverviewTab } from './overview-tab';
import { MetricsTab } from './metrics-tab';
import { CodeTab } from './code-tab';
import { TestTab } from './test-request-editor';
import { InvocationsTab } from './invocations-tab';
import { LogsTab } from './logs-tab';
import { VersionsTab } from './versions-tab';
import { SchedulesTab } from './schedules-tab';
import { TriggersTab } from './triggers-tab';
import { SecretsPanel } from './secrets-panel';
import { errorText } from '@/lib/i18n/error-text';

export function FunctionDetail({ projectId, slug }: { projectId: string; slug: string }) {
  const capability = useFunctionsCapability(projectId);
  if (capability === 'loading') return <Skeleton className="h-40 w-full" />;
  if (capability === 'unavailable') return <FunctionsUnavailable projectId={projectId} />;
  return <Loaded projectId={projectId} slug={slug} />;
}

function Loaded({ projectId, slug }: { projectId: string; slug: string }) {
  const router = useRouter();
  const t = useTranslations('functions.detail');
  const tErrors = useTranslations('errors');
  const [fn, setFn] = useState<EdgeFunction | null>(null);
  const [error, setError] = useState<{ status?: number; failure: unknown } | null>(null);
  const [tab, setTab] = useState('overview');
  const [deleting, setDeleting] = useState(false);
  // Once opened, the editor stays mounted: looking at Logs or Secrets must not throw unsaved code away.
  const [codeOpened, setCodeOpened] = useState(false);

  const reload = useCallback(async () => {
    try {
      setFn(await api.functions.get(projectId, slug));
      setError(null);
    } catch (e: any) {
      setError({ status: e?.status, failure: e });
    }
  }, [projectId, slug]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const listHref = `/dashboard/projects/${projectId}/functions`;

  async function remove() {
    const ok = await confirmDialog({
      title: t('deleteTitle', { slug }),
      description: t('deleteText'),
      confirmText: t('deleteConfirm'),
      destructive: true,
      requireText: slug,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.functions.remove(projectId, slug);
      toast.success(t('deleted', { slug }));
      router.push(listHref);
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('deleteFailed') }));
      setDeleting(false);
    }
  }

  if (error && !fn) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader breadcrumb={[{ label: t('breadcrumb'), href: listHref }, { label: slug }]} title={slug} />
        <Alert
          variant={error.status === 404 ? 'neutral' : 'danger'}
          title={error.status === 404 ? t('notFound') : t('loadFailed')}
          action={error.status === 404 ? undefined : <Button size="sm" variant="outline" onClick={() => void reload()}>{t('retry')}</Button>}
        >
          {error.status === 404 ? t('maybeDeleted') : errorText(error.failure, tErrors, { fallback: t('loadFailed') })}
        </Alert>
      </div>
    );
  }
  if (!fn) return <Skeleton className="h-40 w-full" />;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        breadcrumb={[{ label: t('breadcrumb'), href: listHref }, { label: fn.slug }]}
        title={fn.slug}
        badge={<Badge variant={fn.enabled ? 'success' : 'neutral'}>{fn.enabled ? t('enabled') : t('disabled')}</Badge>}
        actions={
          <Button variant="destructive-outline" onClick={() => void remove()} disabled={deleting}>
            <Trash2 aria-hidden /> {t('delete')}
          </Button>
        }
      />
      <Tabs value={tab} onValueChange={(next) => { setTab(next); if (next === 'code') setCodeOpened(true); }}>
        <TabsList aria-label={t('tabsLabel')}>
          <TabsTrigger value="overview">{t('tab.overview')}</TabsTrigger>
          <TabsTrigger value="metrics">{t('tab.metrics')}</TabsTrigger>
          <TabsTrigger value="code">{t('tab.code')}</TabsTrigger>
          <TabsTrigger value="test">{t('tab.test')}</TabsTrigger>
          <TabsTrigger value="invocations">{t('tab.invocations')}</TabsTrigger>
          <TabsTrigger value="logs">{t('tab.logs')}</TabsTrigger>
          <TabsTrigger value="versions">{t('tab.versions')}</TabsTrigger>
          <TabsTrigger value="schedules">{t('tab.schedules')}</TabsTrigger>
          <TabsTrigger value="triggers">{t('tab.triggers')}</TabsTrigger>
          <TabsTrigger value="secrets">{t('tab.secrets')}</TabsTrigger>
        </TabsList>
        <div className="pt-5">
          <TabsContent value="overview">
            <OverviewTab projectId={projectId} fn={fn} onChange={setFn} />
          </TabsContent>
          <TabsContent value="metrics">
            <MetricsTab projectId={projectId} slug={fn.slug} />
          </TabsContent>
          <TabsContent value="code" forceMount={codeOpened || undefined} className="data-[state=inactive]:hidden">
            <CodeTab projectId={projectId} fn={fn} onDeployed={() => void reload()} />
          </TabsContent>
          <TabsContent value="test">
            <TestTab projectId={projectId} fn={fn} />
          </TabsContent>
          <TabsContent value="invocations">
            <InvocationsTab projectId={projectId} slug={fn.slug} />
          </TabsContent>
          <TabsContent value="logs">
            <LogsTab projectId={projectId} slug={fn.slug} />
          </TabsContent>
          <TabsContent value="versions">
            <VersionsTab projectId={projectId} fn={fn} onChanged={() => void reload()} />
          </TabsContent>
          <TabsContent value="schedules">
            <SchedulesTab projectId={projectId} slug={fn.slug} />
          </TabsContent>
          <TabsContent value="triggers">
            <TriggersTab projectId={projectId} slug={fn.slug} />
          </TabsContent>
          <TabsContent value="secrets">
            <SecretsPanel projectId={projectId} />
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}
