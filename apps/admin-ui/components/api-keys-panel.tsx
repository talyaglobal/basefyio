'use client';

import { copyText } from '@/lib/copy-text';
import { useLiveArea } from '@/lib/use-live-refresh';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { api } from '@/lib/api';
import type { ProjectApiKeys } from '@/lib/types';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Check, Copy, Eye, KeyRound, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { formatDateTime } from '@/lib/format';

/** The arguments of a "last used: never / <date>" message. */
const when = (iso: string | null) => (iso ? { state: 'date', date: formatDateTime(iso) } : { state: 'never', date: '' });

/**
 * The project's server keys. The service_role key is masked; it can be revealed and copied
 * until an application first uses it, then it stays hidden — rotate it or create a secret key
 * for a new server. Secret keys are shown once, when they are created.
 */
export function ApiKeysPanel({ projectId, onKeysChanged }: { projectId: string; onKeysChanged?: () => void }) {
  const t = useTranslations('connectPage.apiKeys');
  const tErrors = useTranslations('errors');
  const [keys, setKeys] = useState<ProjectApiKeys | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [shownOnce, setShownOnce] = useState<ShownOnce | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setKeys(await api.projects.apiKeys(projectId));
      setLoadError(null);
    } catch (err: any) {
      setLoadError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    }
    // `t` changes with the language: the keys are not fetched again for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  useLiveArea({ project: projectId }, ['api-keys'], () => {
    // The key on screen may have been rotated by somebody else: never leave a dead key ready to copy.
    setRevealed(null);
    return load();
  });

  useEffect(() => {
    void load();
  }, [load]);

  async function reveal() {
    setBusy(true);
    try {
      setRevealed((await api.projects.revealServiceKey(projectId)).serviceKey);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('cannotShow') }));
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function rotateAnon() {
    const ok = await confirmDialog({
      title: t('rotateAnonTitle'),
      description: t('rotateAnonText'),
      confirmText: t('rotate'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.projects.rotateAnonKey(projectId);
      toast.success(t('anonRotated'));
      await load();
      onKeysChanged?.();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('rotationFailed') }));
    } finally {
      setBusy(false);
    }
  }

  async function rotate() {
    const ok = await confirmDialog({
      title: t('rotateServiceTitle'),
      description: t('rotateServiceText'),
      confirmText: t('rotate'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { serviceKey } = await api.projects.rotateServiceKey(projectId);
      setRevealed(null);
      setShownOnce({ title: { kind: 'newServiceKey' }, key: serviceKey });
      await load();
      onKeysChanged?.();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('rotationFailed') }));
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    setBusy(true);
    try {
      const created = await api.projects.createSecretKey(projectId, newName.trim());
      setCreating(false);
      setNewName('');
      setShownOnce({ title: { kind: 'secretKeyTitle', name: created.name }, key: created.key });
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('createFailed') }));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string, name: string) {
    const ok = await confirmDialog({
      title: t('revokeTitle'),
      description: t('revokeText', { name }),
      confirmText: t('revoke'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.projects.revokeSecretKey(projectId, id);
      toast.success(t('revoked'));
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('revokeFailed') }));
    }
  }

  const failed = loadError && (
    <Alert
      variant="danger"
      title={keys ? t('stale') : t('unavailable')}
      action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>}
    >
      {loadError}
    </Alert>
  );
  if (!keys) return failed || <div className="h-24 rounded-md border bg-muted/30" />;

  return (
    <div className="space-y-4">
      {failed}
      {/* anon key: public, always shown */}
      <div className="rounded-md border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">{t('anonTitle')}</p>
            <p className="text-xs text-muted-foreground">{t('anonText')}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => copyText(keys.anonKey, t('anonCopied'))}>
              <Copy className="mr-1 h-4 w-4" /> {t('copy')}
            </Button>
            {keys.canManage && (
              <Button variant="outline" size="sm" onClick={rotateAnon} disabled={busy}>
                <RotateCcw className="mr-1 h-4 w-4" /> {t('rotate')}
              </Button>
            )}
          </div>
        </div>
        <code className="block truncate rounded bg-muted px-2 py-1.5 font-mono text-xs">{keys.anonKey}</code>
      </div>

      {/* service_role key */}
      <div className="rounded-md border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">{t('serviceTitle')}</p>
            <p className="text-xs text-muted-foreground">{t('lastUsed', { state: when(keys.serviceKey.lastUsedAt).state, when: when(keys.serviceKey.lastUsedAt).date })}</p>
          </div>
          <div className="flex gap-2">
            {keys.serviceKey.revealable && !revealed && (
              <Button variant="outline" size="sm" onClick={reveal} disabled={busy}>
                <Eye className="mr-1 h-4 w-4" /> {t('reveal')}
              </Button>
            )}
            {revealed && (
              <Button variant="outline" size="sm" onClick={() => copyText(revealed, t('serviceCopied'))}>
                <Copy className="mr-1 h-4 w-4" /> {t('copy')}
              </Button>
            )}
            {keys.canManage && (
              <Button variant="outline" size="sm" onClick={rotate} disabled={busy}>
                <RotateCcw className="mr-1 h-4 w-4" /> {t('rotate')}
              </Button>
            )}
          </div>
        </div>
        <code className="block truncate rounded bg-muted px-2 py-1.5 font-mono text-xs">
          {revealed ?? keys.serviceKey.masked}
        </code>
        {!keys.serviceKey.revealable && (
          <p className="mt-2 text-xs text-muted-foreground">
            {t('inUse')}
          </p>
        )}
      </div>

      {/* secret keys */}
      <div className="rounded-md border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">{t('secretKeys')}</p>
            <p className="text-xs text-muted-foreground">
              {t('secretKeysText')}
            </p>
          </div>
          {keys.canManage && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="mr-1 h-4 w-4" /> {t('new')}
            </Button>
          )}
        </div>
        {keys.secretKeys.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">{t('none')}</p>
        ) : (
          <ul className="divide-y text-sm">
            {keys.secretKeys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="font-medium">{k.name}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">{k.hint}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('createdLastUsed', {
                      createdState: when(k.createdAt).state,
                      created: when(k.createdAt).date,
                      usedState: when(k.lastUsedAt).state,
                      used: when(k.lastUsedAt).date,
                    })}
                  </p>
                </div>
                {keys.canManage && (
                  <Button variant="ghost" size="sm" onClick={() => revoke(k.id, k.name)} aria-label={t('revokeLabel', { name: k.name })}>
                    <Trash2 className="h-4 w-4 text-danger-text" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!keys.canManage && (
          <p className="mt-2 text-xs text-muted-foreground">
            {t('needsPermission')}
          </p>
        )}
      </div>

      {/* new secret key: name */}
      <Dialog open={creating} onOpenChange={(open) => !busy && setCreating(open)}>
        <DialogContent aria-describedby={undefined} className="sm:max-w-md">
          <DialogTitle>{t('new')}</DialogTitle>
          <p className="text-sm text-muted-foreground">{t('nameHint')}</p>
          <Input
            autoFocus
            value={newName}
            maxLength={60}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && newName.trim() && void create()}
            placeholder={t('keyName')}
            aria-label={t('keyName')}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCreating(false)} disabled={busy}>
              {t('cancel')}
            </Button>
            <Button onClick={create} disabled={busy || !newName.trim()}>
              <KeyRound className="mr-1 h-4 w-4" /> {t('create')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* a key shown exactly once */}
      <ShownOnceDialog value={shownOnce} onClose={() => setShownOnce(null)} />
    </div>
  );
}

/** Which title the dialog carries: the words are chosen where it is drawn, so a change of language reaches them. */
type ShownOnce = { title: { kind: 'newServiceKey' } | { kind: 'secretKeyTitle'; name: string }; key: string };

function ShownOnceDialog({ value, onClose }: { value: ShownOnce | null; onClose: () => void }) {
  const t = useTranslations('connectPage.apiKeys');
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [value]);
  return (
    <Dialog open={!!value} onOpenChange={(open) => !open && onClose()}>
      {/* A click beside the dialog or Escape must not throw away a key that cannot be shown again. */}
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-lg"
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => !copied && e.preventDefault()}
      >
        <DialogTitle>{value?.title.kind === 'secretKeyTitle' ? t('secretKeyTitle', { name: value.title.name }) : value ? t('newServiceKey') : null}</DialogTitle>
        <p className="text-sm text-muted-foreground">
          {t('shownOnce')}
        </p>
        <code className="block break-all rounded bg-muted px-2 py-2 font-mono text-xs">{value?.key}</code>
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            onClick={async () => {
              if (!value) return;
              if (await copyText(value.key, t('keyCopied'))) setCopied(true);
            }}
          >
            {copied ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />}
            {copied ? t('copied') : t('copy')}
          </Button>
          <Button onClick={onClose}>{t('done')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
