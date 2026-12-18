'use client';

import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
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
import { packTarGz, textToBytes } from '@/lib/functions-archive';
import {
  AUTH_MODE_LABEL,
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
  const [items, setItems] = useState<EdgeFunction[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(await api.functions.list(projectId));
    } catch (e: any) {
      setError(e?.message || 'Could not load functions.');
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
        title="Functions"
        description="Server-side TypeScript that runs on demand at your project's own address."
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden /> New function
          </Button>
        }
      />
      {error && (
        <Alert variant="danger" title="Could not load functions." action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
          {error}
        </Alert>
      )}
      {items === null ? (
        <Skeleton className="h-40 w-full" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Zap}
          title="No functions yet"
          description="Write one in your editor and deploy it from the command line, or create one here."
        >
          <div className="w-full max-w-md text-left">
            <CodeBlock code={cliNewSnippet('hello')} lang="shell" />
          </div>
          <Button onClick={() => setCreateOpen(true)}>Create in the editor</Button>
        </EmptyState>
      ) : (
        <DataTable caption="Functions of this project">
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Name</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
                <th scope="col" className="px-3 py-2 font-medium">Access</th>
                <th scope="col" className="px-3 py-2 font-medium">Version</th>
                <th scope="col" className="px-3 py-2 font-medium">Updated</th>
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
                    <Badge variant={fn.enabled ? 'success' : 'neutral'}>{fn.enabled ? 'Enabled' : 'Disabled'}</Badge>
                  </td>
                  <td className="px-3 py-2">{AUTH_MODE_LABEL[fn.authMode] ?? fn.authMode}</td>
                  <td className="px-3 py-2">{fn.activeVersion != null ? `v${fn.activeVersion}` : 'Not deployed'}</td>
                  <td className="px-3 py-2 text-muted-foreground">{formatDateTime(fn.updatedAt)}</td>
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
  const router = useRouter();
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [templateId, setTemplateId] = useState('hello');
  const [touched, setTouched] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const problem = slugProblem(slug) ?? (existing.includes(slug) ? `A function named "${slug}" already exists.` : null);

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
      toast.success(`Function ${slug} created`);
      router.push(`/dashboard/projects/${projectId}/functions/${encodeURIComponent(slug)}`);
    } catch (err: any) {
      // Shown inside the dialog: a toast alone can sit behind the overlay or other popups and go unseen.
      const message = err?.message || 'Could not create the function.';
      setCreateError(message);
      toast.error(message);
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={create} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New function</DialogTitle>
            <DialogDescription>
              It starts from a template you can change in the Code tab. The name is part of its address and cannot be changed later.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="fn-slug">Name</Label>
            <Input
              id="fn-slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value.trim().toLowerCase())}
              placeholder="e.g. hello"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={touched && !!problem}
              aria-describedby="fn-slug-help"
              autoFocus
            />
            <p id="fn-slug-help" className={touched && problem ? 'text-sm text-danger-text' : 'text-sm text-muted-foreground'}>
              {touched && problem ? problem : 'Lower-case letters, digits, "-" and "_".'}
            </p>
          </div>
          <TemplatePicker id="fn-template" value={templateId} onChange={setTemplateId} />
          {createError && (
            <Alert variant="danger" title="Could not create the function.">
              {createError}
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden />} Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
