'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { DataTable } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/format';
import { secretProblem, type FunctionSecret } from '@/lib/functions';
import { errorText } from '@/lib/i18n/error-text';

/** Project-level secrets every function reads from its environment. A value is written once and never shown again. */
export function SecretsPanel({ projectId }: { projectId: string }) {
  const t = useTranslations('functions.secrets');
  const tProblems = useTranslations('functions.problems');
  const tErrors = useTranslations('errors');
  const [secrets, setSecrets] = useState<FunctionSecret[] | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setSecrets(await api.functions.secrets.list(projectId));
    } catch (e) {
      setError({ cause: e });
      setSecrets((prev) => prev ?? []);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const problem = secretProblem(name, value, tProblems);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (problem) return;
    setSaving(true);
    try {
      await api.functions.secrets.set(projectId, name, value);
      toast.success(t('saved', { name }));
      setName('');
      setValue('');
      setTouched(false);
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('saveFailed') }));
    } finally {
      // The value never lives longer than the request, saved or not.
      setSaving(false);
    }
  }

  async function remove(secretName: string) {
    const ok = await confirmDialog({
      title: t('deleteTitle', { name: secretName }),
      description: t('deleteDescription'),
      confirmText: t('deleteConfirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.functions.secrets.remove(projectId, secretName);
      toast.success(t('deleted', { name: secretName }));
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('deleteFailed') }));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        {t.rich('intro', { code: (chunks) => <code>{chunks}</code>, call: "Deno.env.get('NAME')" })}
      </p>
      {error && (
        <Alert variant="danger" title={t('loadFailed')} action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>}>
          {errorText(error.cause, tErrors, { fallback: t('loadFailed') })}
        </Alert>
      )}
      <form onSubmit={save} className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-start" autoComplete="off">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="secret-name">{t('name')}</Label>
          <Input
            id="secret-name"
            value={name}
            onChange={(e) => setName(e.target.value.toUpperCase())}
            placeholder="STRIPE_KEY"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={touched && !!problem}
            aria-describedby="secret-help"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="secret-value">{t('value')}</Label>
          <PasswordInput id="secret-value" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="new-password" aria-describedby="secret-help" />
        </div>
        <Button type="submit" className="sm:mt-[1.625rem]" disabled={saving} loading={saving}>
          {t('save')}
        </Button>
        <p id="secret-help" className={touched && problem ? 'text-sm text-danger-text sm:col-span-3' : 'text-sm text-muted-foreground sm:col-span-3'} role={touched && problem ? 'alert' : undefined}>
          {touched && problem ? problem : t('help')}
        </p>
      </form>
      {secrets === null ? (
        <Skeleton className="h-24 w-full" />
      ) : secrets.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <DataTable caption={t('caption')}>
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t('name')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('digest')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('updated')}</th>
                <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">{t('actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {secrets.map((s) => (
                <tr key={s.name} className="border-b last:border-0">
                  <td className="px-3 py-2"><code className="text-mono-sm">{s.name}</code></td>
                  <td className="px-3 py-2 text-muted-foreground"><code className="text-mono-sm">{s.digest}</code></td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(s.updatedAt)}</td>
                  <td className="px-3 py-2 text-right">
                    <Button size="icon-sm" variant="ghost" onClick={() => void remove(s.name)} aria-label={t('deleteLabel', { name: s.name })}>
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
      )}
    </div>
  );
}
