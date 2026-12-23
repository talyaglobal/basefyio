'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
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

export function FunctionDetail({ projectId, slug }: { projectId: string; slug: string }) {
  const capability = useFunctionsCapability(projectId);
  if (capability === 'loading') return <Skeleton className="h-40 w-full" />;
  if (capability === 'unavailable') return <FunctionsUnavailable projectId={projectId} />;
  return <Loaded projectId={projectId} slug={slug} />;
}

function Loaded({ projectId, slug }: { projectId: string; slug: string }) {
  const router = useRouter();
  const [fn, setFn] = useState<EdgeFunction | null>(null);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [tab, setTab] = useState('overview');
  const [deleting, setDeleting] = useState(false);
  // Once opened, the editor stays mounted: looking at Logs or Secrets must not throw unsaved code away.
  const [codeOpened, setCodeOpened] = useState(false);

  const reload = useCallback(async () => {
    try {
      setFn(await api.functions.get(projectId, slug));
      setError(null);
    } catch (e: any) {
      setError({ status: e?.status, message: e?.message || 'Could not load this function.' });
    }
  }, [projectId, slug]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const listHref = `/dashboard/projects/${projectId}/functions`;

  async function remove() {
    const ok = await confirmDialog({
      title: `Delete ${slug}?`,
      description: 'This removes the function, all its versions and its history. Calls to its address will stop working.',
      confirmText: 'Delete function',
      destructive: true,
      requireText: slug,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.functions.remove(projectId, slug);
      toast.success(`Function ${slug} deleted`);
      router.push(listHref);
    } catch (e: any) {
      toast.error(e?.message || 'Could not delete the function.');
      setDeleting(false);
    }
  }

  if (error && !fn) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader breadcrumb={[{ label: 'Functions', href: listHref }, { label: slug }]} title={slug} />
        <Alert
          variant={error.status === 404 ? 'neutral' : 'danger'}
          title={error.status === 404 ? 'This function does not exist.' : 'Could not load this function.'}
          action={error.status === 404 ? undefined : <Button size="sm" variant="outline" onClick={() => void reload()}>Retry</Button>}
        >
          {error.status === 404 ? 'It may have been deleted.' : error.message}
        </Alert>
      </div>
    );
  }
  if (!fn) return <Skeleton className="h-40 w-full" />;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        breadcrumb={[{ label: 'Functions', href: listHref }, { label: fn.slug }]}
        title={fn.slug}
        badge={<Badge variant={fn.enabled ? 'success' : 'neutral'}>{fn.enabled ? 'Enabled' : 'Disabled'}</Badge>}
        actions={
          <Button variant="destructive-outline" onClick={() => void remove()} disabled={deleting}>
            <Trash2 aria-hidden /> Delete
          </Button>
        }
      />
      <Tabs value={tab} onValueChange={(next) => { setTab(next); if (next === 'code') setCodeOpened(true); }}>
        <TabsList aria-label="Function sections">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="metrics">Metrics</TabsTrigger>
          <TabsTrigger value="code">Code</TabsTrigger>
          <TabsTrigger value="test">Test</TabsTrigger>
          <TabsTrigger value="invocations">Invocations</TabsTrigger>
          <TabsTrigger value="logs">Logs</TabsTrigger>
          <TabsTrigger value="versions">Versions</TabsTrigger>
          <TabsTrigger value="schedules">Schedules</TabsTrigger>
          <TabsTrigger value="triggers">Triggers</TabsTrigger>
          <TabsTrigger value="secrets">Secrets</TabsTrigger>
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
