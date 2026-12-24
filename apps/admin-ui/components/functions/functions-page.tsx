'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Plus, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { CodeBlock } from '@/components/ui/code-block';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageHeader } from '@/components/ui/page-header';
import { DataTable } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { packTarGz, textToBytes } from '@/lib/functions-archive';
import {
  cliNewSnippet,
  slugProblem,
  type EdgeFunction,
} from '@/lib/functions';
import { getTemplate } from '@/lib/function-templates';
import { TemplatePicker } from './template-picker';
import { useFunctionsCapability } from './use-functions-capability';
import { EgressCard } from './egress-card';
import { AlertsCard } from './alerts-card';
import { DatabasePathCard } from './database-path-card';
import { FunctionsUnavailable } from './functions-unavailable';

export function FunctionsPage({ projectId }: { projectId: string }) {
  const capability = useFunctionsCapability(projectId);
  if (capability === 'loading') return <Skeleton className="h-40 w-full" />;
  if (capability === 'unavailable') return <FunctionsUnavailable projectId={projectId} />;
  return <FunctionsList projectId={projectId} />;
}

function FunctionsList({ projectId }: { projectId: string }) {
  const t = useTranslations('functions');
  const tErrors = useTranslations('errors');
  const [items, setItems] = useState<EdgeFunction[] | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(await api.functions.list(projectId));
    } catch (e) {
      setError({ cause: e });
      setItems((prev) => prev ?? []);
    }
  }, [projectId]);
  useLiveArea({ project: projectId }, ['functions', 'function-secrets'], load);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('list.title')}
        description={t('list.description')}
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden /> {t('list.new')}
          </Button>
        }
      />
      {error && (
        <Alert variant="danger" title={t('list.loadFailed')} action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('list.retry')}</Button>}>
          {errorText(error.cause, tErrors, { fallback: t('list.loadFailed') })}
        </Alert>
      )}
      {items === null ? (
        <Skeleton className="h-40 w-full" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Zap}
          title={t('list.emptyTitle')}
          description={t('list.emptyDescription')}
        >
          <div className="w-full max-w-md text-left">
            <CodeBlock code={cliNewSnippet('hello')} lang="shell" />
          </div>
          <Button onClick={() => setCreateOpen(true)}>{t('list.createInEditor')}</Button>
        </EmptyState>
      ) : (
        <DataTable caption={t('list.caption')}>
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t('list.name')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('list.status')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('list.access')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('list.version')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('list.updated')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((fn) => (
                <tr key={fn.id} className="border-b last:border-0">
                  <td className="px-3 py-2">
                    <Link
                      href={`/dashboard/projects/${projectId}/functions/${encodeURIComponent(fn.slug)}`}
                      className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {fn.slug}
                    </Link>
                    {fn.name && fn.name !== fn.slug && <span className="ml-2 text-muted-foreground">{fn.name}</span>}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={fn.enabled ? 'success' : 'neutral'}>{fn.enabled ? t('list.enabled') : t('list.disabled')}</Badge>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{t.has(`authMode.${fn.authMode}.label`) ? t(`authMode.${fn.authMode}.label`) : fn.authMode}</td>
                  <td className="whitespace-nowrap px-3 py-2">{fn.activeVersion != null ? `v${fn.activeVersion}` : t('list.notDeployed')}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{formatDateTime(fn.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
      )}
      <EgressCard projectId={projectId} />
      <AlertsCard projectId={projectId} />
      <DatabasePathCard projectId={projectId} />
      <CreateFunctionDialog
        projectId={projectId}
        open={createOpen}
        onOpenChange={setCreateOpen}
        existing={items?.map((f) => f.slug) ?? []}
      />
    </div>
  );
}

function CreateFunctionDialog({
  projectId,
  open,
  onOpenChange,
  existing,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existing: string[];
}) {
  const t = useTranslations('functions');
  const tErrors = useTranslations('errors');
  const tProblems = useTranslations('functions.problems');
  const router = useRouter();
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [templateId, setTemplateId] = useState('hello');
  const [touched, setTouched] = useState(false);
  const [createError, setCreateError] = useState<{ cause: unknown } | null>(null);
  const problem = slugProblem(slug, tProblems) ?? (existing.includes(slug) ? t('create.exists', { slug }) : null);

  useEffect(() => {
    if (open) {
      setSlug('');
      setTemplateId('hello');
      setTouched(false);
      setCreateError(null);
    }
  }, [open]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (problem) return;
    setBusy(true);
    setCreateError(null);
    try {
      const template = getTemplate(templateId);
      // Created with the access the template is written for (a webhook is public, a user-facing one needs sign-in).
      await api.functions.create(projectId, { slug, name: slug, authMode: template.authMode });
      // The function exists once created; the first version is the chosen template, built like any deploy.
      const archive = await packTarGz(template.files.map((f) => ({ path: f.path, data: textToBytes(f.content) })));
      await api.functions.deploy(projectId, slug, archive);
      toast.success(t('create.created', { slug }));
      router.push(`/dashboard/projects/${projectId}/functions/${encodeURIComponent(slug)}`);
    } catch (err) {
      // Shown inside the dialog: a toast alone can sit behind the overlay or other popups and go unseen.
      setCreateError({ cause: err });
      toast.error(errorText(err, tErrors, { fallback: t('create.failed') }));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={create} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t('create.title')}</DialogTitle>
            <DialogDescription>
              {t('create.description')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="fn-slug">{t('create.name')}</Label>
            <Input
              id="fn-slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value.trim().toLowerCase())}
              placeholder={t('create.namePlaceholder')}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={touched && !!problem}
              aria-describedby="fn-slug-help"
              autoFocus
            />
            <p id="fn-slug-help" className={touched && problem ? 'text-sm text-danger-text' : 'text-sm text-muted-foreground'}>
              {touched && problem ? problem : t('create.nameHelp')}
            </p>
          </div>
          <TemplatePicker id="fn-template" value={templateId} onChange={setTemplateId} />
          {createError && (
            <Alert variant="danger" title={t('create.failed')}>
              {errorText(createError.cause, tErrors, { fallback: t('create.failed') })}
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              {t('create.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden />} {t('create.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
